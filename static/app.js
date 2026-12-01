// 화면 코드(JavaScript)에서 오류가 나면 조용히 멈추지 않고 화면 아래 알림으로 알려준다.
// 창 안에서는 개발자 도구를 열기 어려워서, 무슨 일이 생겼는지 바로 보이게 하려는 것이다
window.addEventListener("error", function (e) {
    showToast("화면 오류: " + e.message);
});
// await 하다가 실패했는데 아무도 잡지 않은 오류도 같은 방식으로 알려준다
window.addEventListener("unhandledrejection", function (e) {
    showToast("화면 오류: " + (e.reason && e.reason.message ? e.reason.message : e.reason));
});

// ---------- 창을 닫기 전에 남은 글 저장하기 (docs/review-2026-11.md의 N30) ----------
// 메모와 노트는 쓰고 1~1.5초 뒤에 저장하므로, 그 전에 창을 닫으면 글이 사라질 수 있다.
// 그래서 창을 닫을 때 close_guard.py가 닫기를 잠깐 막고 prepareToClose를 부른 뒤, pendingWrites가 0이 되면 진짜로 닫는다.

// 지금 보내는 중인 쓰기 요청(GET이 아닌 fetch)의 수
let pendingWrites = 0;
const originalFetch = window.fetch;
// fetch를 한 겹 감싼다. 이 파일의 fetch 호출을 하나하나 고치지 않아도 모든 쓰기 요청을 셀 수 있고, 새 저장 코드가 생겨도 저절로 세어진다.
// 결과와 오류는 원래 fetch의 것을 그대로 돌려주므로 부르는 쪽은 달라지는 것이 없다
window.fetch = function (url, options) {
    const isWrite = Boolean(options && options.method && options.method.toUpperCase() !== "GET");
    const request = originalFetch.apply(window, arguments);
    if (isWrite) {
        pendingWrites++;
        // finally: 성공해도 실패해도 실행된다. 뒤의 catch는 "실패를 여기서 또 알리지 않게" 하는 것이다 (실패는 원래 부른 쪽이 처리한다)
        request.finally(function () {
            pendingWrites--;
        }).catch(function () {});
    }
    return request;
};

// 저장 대기 중인 글을 모두 지금 저장하기 시작한다. 하나가 오류를 내도 나머지는 저장해야 해서 한 단계씩 따로 잡는다.
// keepalive(창이 닫혀도 끝까지 가는 요청)는 쓰지 않는다. 내용이 64KB를 넘으면 브라우저가 거절하는데, 여기서는 창을 열어 둔 채 기다리므로 필요 없다
function prepareToClose() {
    const steps = [
        function () {
            // 쓰는 중인 칸에서 벗어나게 한다. 프로젝트·할 일·일정 메모, 단계 이름 고치기는 칸을 벗어날 때 저장한다
            if (document.activeElement && document.activeElement.blur) {
                document.activeElement.blur();
            }
        },
        function () {
            closeTimelinePopover();
        },
        function () {
            saveDayMemo();
        },
        function () {
            saveNote();
        },
    ];
    steps.forEach(function (step) {
        try {
            step();
        } catch (error) {
            console.error("창을 닫기 전 저장 중 오류:", error);
        }
    });
}

// 탭 버튼 6개와 탭 내용 6개를 모두 찾아서 변수에 담는다
const tabButtons = document.querySelectorAll(".tab-button");
const tabContents = document.querySelectorAll(".tab-content");

// 버튼을 하나씩 꺼내서, 각각 "클릭되면 할 일"을 등록한다
tabButtons.forEach(function (button) {
    button.addEventListener("click", function () {
        // 1. 모든 버튼과 내용에서 active를 뗀다
        tabButtons.forEach(function (b) {
            b.classList.remove("active");
        });
        tabContents.forEach(function (c) {
            c.classList.remove("active");
        });

        // 2. 클릭된 버튼에 active를 붙인다
        button.classList.add("active");

        // 3. 클릭된 버튼의 data-tab 값(예: "today")과 같은 id를 가진 내용에도 active를 붙인다
        const tabName = button.dataset.tab;
        document.getElementById(tabName).classList.add("active");

        // 4. 캘린더 탭으로 돌아왔을 때 달력 크기를 다시 계산시킨다.
        //    (숨겨져 있는 동안은 크기를 잴 수 없어서 달력이 찌그러질 수 있다)
        if (tabName === "calendar") {
            calendar.updateSize();
            refreshCalendarTasks();  // 다른 탭에서 할 일을 끝내거나 추가했을 수 있다
        }

        // 5. 오늘 탭을 열 때마다 일정과 할 일을 새로 불러온다. (날짜가 바뀌었거나, 폰에서 일정을 바꿨을 수 있다)
        if (tabName === "today") {
            loadToday();
        }

        // 6. 프로젝트 탭도 열 때마다 새로 불러온다. (오늘 탭에서 프로젝트에 연결해 추가한 할 일이 진행률에 반영되어야 한다)
        if (tabName === "projects") {
            loadProjects().catch(function (error) {
                showToast("프로젝트를 불러오지 못했습니다: " + error.message);
            });
        }

        // 7. 우선순위 탭도 열 때마다 새로 불러온다. (다른 탭에서 할 일을 끝내거나 추가했을 수 있다)
        if (tabName === "priority") {
            loadPriority().catch(function (error) {
                showToast("할 일을 불러오지 못했습니다: " + error.message);
            });
        }

        // 8. 노트 탭은 열 때 목록을 새로 받고, 다른 탭으로 나가기 전에는 고치던 노트를 저장한다
        if (tabName === "notes") {
            openNotesTab();
        } else {
            flushNote();
        }

        // 9. 설정 탭을 열 때마다 Google 연결 상태를 새로 확인한다
        if (tabName === "settings") {
            loadGoogleStatus();
        }
    });
});

// ---------- 캘린더 탭 ----------

// 체크를 꺼서 "숨기기로 한" 캘린더의 id를 모아두는 곳.
// Set은 중복 없이 값을 담는 상자다 (파이썬의 set과 같다)
const hiddenCalendarIds = new Set();

// 저장을 기다리지 않고 달력에 먼저 그린 새 일정들 (아래 "새 일정을 저장 전에 먼저 그리기").
// Map: 일정 번호 → { event: 먼저 그린 FullCalendar 일정, savedAt: 저장이 끝난 시각(아직이면 null) }.
// 달력이 처음 그려질 때 일정 함수가 이것을 읽으므로 달력보다 먼저 선언한다
const drawnBeforeSave = new Map();
// 달력이 일정을 불러온 횟수. FullCalendar는 불러오기가 겹치면 마지막 것의 결과만 쓰므로, 먼저 그린 일정도 마지막 불러오기에서만 넘긴다
let eventFetchCount = 0;

// 달력이 그려질 빈 칸(index.html의 id="calendar-view")을 찾는다
const calendarElement = document.getElementById("calendar-view");

// ----- 캘린더에 "할 일" 표시 (일정 아래에 구분선과 한 줄 요약) -----
// 날짜별 할 일 개수를 달력 칸의 일정 아래에 "할 일 6개 · 5 남음"으로 보여준다. 마우스를 올리면 목록이 뜨고, 누르면 오늘 탭의 그 날짜로 간다.
// 아래 변수들은 달력을 만드는 순간(calendar.render)에 불려 가는 함수들이 쓰므로, 달력보다 먼저 선언해 둔다.
let calendarTaskDays = {};      // 날짜 "2026-10-27" → 그날의 할 일들 [{id, content, done, project_name, project_color}]
let calendarTaskRange = null;   // 지금 받아 둔 기간 { start, end } (end는 포함하지 않는 날짜)
let calendarTaskRequest = 0;    // 가장 최근에 보낸 요청의 번호. 달을 빠르게 넘길 때 늦게 온 옛 응답을 버리려는 것이다
let calendarTaskRenderPending = false;  // 요약을 다시 붙이는 일이 이미 예약되어 있는지 (칸이 한꺼번에 여러 개 그려질 때 한 번만 하려는 것)
// 월간 보기에서 오늘 칸을 화면 가운데로 맞추는 일을 "언제까지" 계속할지 (Date.now() 기준 밀리초, 0이면 하지 않는다).
// 일정과 할 일 요약은 달력보다 조금 늦게 도착해서 위쪽 줄의 높이를 바꾸므로, 도착할 때마다 다시 맞춰야 오늘이 제자리에 온다
let centerTodayUntil = 0;
const CENTER_TODAY_SETTLE_MS = 2500;  // 달력이 그려진 뒤 일정과 요약이 도착하는 데 걸리는 시간을 넉넉히 잡은 값

// ----- 월간 보기의 줄 수 -----
// FullCalendar의 기본 월간 보기(dayGridMonth)는 항상 6줄로 맞추고 그 줄 수를 바꿀 방법이 없다(5주짜리 달은 다음 달 1주가 붙는다).
// 그래서 보이는 기간을 직접 계산하는 보기(MONTH_VIEW)를 만들어 쓴다: 그 달 1일이 있는 주부터 줄 수만큼의 주.
// 줄 수는 설정 탭에서 6줄 또는 7줄로 정한다. 7줄이면 5주짜리 달은 다음 달 2주, 6주짜리 달은 다음 달 1주가 붙어서 월말에도 앞날을 미리 볼 수 있다.
// 어느 쪽이든 그 달이 필요한 주 수보다 줄이지는 않는다(6줄로 정했는데 6주가 필요한 달이면 6줄). 그래야 달의 끝이 잘리지 않는다.
// monthRowsSetting은 달력을 만드는 순간(calendar.render)에 불려 가는 monthVisibleRange가 쓰므로, 달력보다 먼저 선언해 둔다
// (설정(settings)은 뒤에서 선언되어서 여기서는 쓸 수 없다. applySettings가 설정값을 이 변수에 옮겨 준다)
const MONTH_VIEW = "monthGrid";
let monthRowsSetting = 6;
let lastShownMonth = null;  // 월간 보기에서 마지막으로 보던 달(그 달의 아무 날짜). 주간/일간을 보다가 월간으로 돌아올 때 쓴다 (아래 "월간 보기 이동")

// year년 month월(0~11)의 날짜들이 일요일 시작 달력에서 몇 주에 걸치는지 (4~6)
function monthWeeksNeeded(year, month) {
    const firstWeekday = new Date(year, month, 1).getDay();  // 1일의 요일 (일요일이 0)
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    return Math.ceil((firstWeekday + daysInMonth) / 7);
}

// FullCalendar가 "이 날짜(currentDate)를 볼 때 보여줄 기간"을 물으면 대답하는 함수. end는 포함하지 않는 날짜다
function monthVisibleRange(currentDate) {
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();
    const first = new Date(year, month, 1);
    const start = new Date(year, month, 1 - first.getDay());  // 1일이 있는 주의 일요일
    const rows = Math.max(monthRowsSetting, monthWeeksNeeded(year, month));
    return { start: start, end: new Date(start.getFullYear(), start.getMonth(), start.getDate() + rows * 7) };
}

// 보이는 기간의 시작일(rangeStart)로 "지금 어느 달을 보고 있는지"를 알아낸다. 시작일은 1일이 있는 주의 일요일이라
// 그날부터 6일 뒤(그 주의 토요일)까지는 반드시 1일을 지나므로, 6일 뒤 날짜의 달이 보고 있는 달이다 (예: 9월 27일 시작 → 10월 3일 → 10월).
// FullCalendar가 알려주는 "현재 날짜"(calendar.getDate())는 이동할 때마다 보이는 기간의 시작일(이전 달 날짜일 수 있다)로 바뀌어서 쓰지 못한다.
// 돌려주는 값은 그 달의 아무 날짜(Date)다
function shownMonthDate(rangeStart) {
    return new Date(rangeStart.getFullYear(), rangeStart.getMonth(), rangeStart.getDate() + 6);
}

function isSameMonth(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

// FullCalendar 달력 객체를 만든다. 두 번째 칸에 설정을 적는다
const calendar = new FullCalendar.Calendar(calendarElement, {
    // 처음 열면 월간 보기
    initialView: MONTH_VIEW,

    // 달력 맨 위 줄: 왼쪽(이전/다음/오늘), 가운데(제목), 오른쪽(월/주/일 전환)
    headerToolbar: {
        left: "prev,next today",
        center: "title",
        right: MONTH_VIEW + ",timeGridWeek,timeGridDay",
    },

    // 월간 보기의 정의: 줄 수를 직접 정하는 보기(위 설명). 이전/다음 이동은 FullCalendar에 맡기지 않고 우리가 직접 한 달씩 옮긴다(아래 "월간 보기 이동")
    views: {
        [MONTH_VIEW]: {
            type: "dayGrid",
            visibleRange: monthVisibleRange,
            buttonText: "월간",
            // 제목은 기간("9월 27일 – 11월 14일")이 아니라 보고 있는 달("2026년 10월")로. 인자의 start는 보이는 기간의 시작일이다
            titleFormat: function (arg) {
                const shown = shownMonthDate(new Date(arg.start.year, arg.start.month, arg.start.day));
                return shown.getFullYear() + "년 " + (shown.getMonth() + 1) + "월";
            },
        },
    },

    // 보이는 기간에는 앞뒤 달의 날짜도 들어 있다. FullCalendar는 보이는 기간 밖의 날짜만 "다른 달"로 흐리게 칠하는데,
    // 이 보기에서는 보이는 기간이 곧 달력 전체라서 다른 달 날짜를 우리가 직접 흐리게 표시한다 (기존 월간 보기와 같은 모양으로)
    dayCellClassNames: function (arg) {
        if (arg.view.type === MONTH_VIEW && !isSameMonth(arg.date, shownMonthDate(arg.view.activeStart))) {
            return ["fc-day-other"];
        }
        return [];
    },

    // 한국어로 표시한다 (요일이 일, 월, 화... 로 나온다)
    locale: "ko",

    // 버튼 글자 중 일부는 한국어 기본값 대신 직접 정한다
    buttonText: { today: "오늘", month: "월간", week: "주간", day: "일간" },

    // 이전/다음 버튼에 마우스를 올리면 뜨는 설명. $0은 FullCalendar가 지금 보기에 맞춰 "달", "주", "일"로 바꿔 넣는다.
    // 키보드 ←/→로도 이동할 수 있다는 것을 알려준다 (아래 "키보드 화살표" 참고)
    buttonHints: { prev: "이전 $0 (←)", next: "다음 $0 (→)" },

    // 일정 앞에 붙는 시간 표기: 24시간제, 두 자리 맞춤 (예: 07:45, 19:45)
    eventTimeFormat: { hour: "2-digit", minute: "2-digit", hour12: false },

    // 주간/일간 보기 왼쪽의 시간 눈금도 같은 형식으로 맞춘다
    slotLabelFormat: { hour: "2-digit", minute: "2-digit", hour12: false },

    // 달력 높이: 창 높이에서 위쪽 탭 영역과 여백만큼 뺀 만큼 쓴다 (--chrome-height는 style.css에 정해둔 값)
    height: "calc(100vh - var(--chrome-height))",

    // 일정을 드래그로 옮기거나 끝을 늘리는 걸 허용한다. (쓸 수 없는 캘린더의 일정은 서버가 editable: false로 막아준다)
    editable: true,

    // 아래 네 개는 "사용자가 이런 동작을 했을 때 실행할 함수"를 FullCalendar에 등록하는 것이다.
    // 함수의 실제 내용은 이 파일 아래쪽에 있다
    dateClick: openAddDialog,        // 빈 날짜/시간 칸을 클릭
    eventClick: openEditDialog,      // 일정을 클릭
    eventDrop: saveEventTime,        // 일정을 다른 날짜/시간으로 드래그
    eventResize: saveEventTime,      // 일정의 끝을 잡아 길이를 바꿈

    // 일정이 화면에 그려질 때마다 마우스를 올렸을 때 뜨는 설명(툴팁)을 단다. 제목이 잘려 보여도 전체를 읽을 수 있다.
    // 시간 있는 일정은 "17:50–19:00  제목", 여러 날에 걸친 종일 일정은 "10/29 – 10/31  제목"
    eventDidMount: function (info) {
        info.el.title = describeEvent(info.event);
    },

    // 마우스가 일정 위에 올라가면 그 일정을 기억하고, 벗어나면 잊는다. Ctrl+C가 "어떤 일정을 복사할지" 알기 위해서다
    eventMouseEnter: function (info) {
        hoveredEvent = info.event;
    },
    eventMouseLeave: function () {
        hoveredEvent = null;
    },

    // 보이는 기간이 바뀔 때(달/주/일을 넘기거나 보기를 바꿀 때)마다 그 기간의 할 일을 받아 온다
    datesSet: function (info) {
        loadCalendarTasks(info.startStr.slice(0, 10), info.endStr.slice(0, 10));
        // 월간 보기에서 보고 있는 달이 오늘이 있는 달이면 오늘 칸을 화면 가운데로 가져온다 (달을 넘겼다가 돌아와도 맨 위로 가지 않는다).
        // 앞 달을 볼 때 맨 아래에 붙는 다음 달 주에 오늘이 들어 있어도 가운데로 가져오지 않는다(그 달이 아니라서)
        const now = new Date();
        if (info.view.type === MONTH_VIEW && isSameMonth(shownMonthDate(info.start), now)) {
            startCenteringOnToday();
        }
        syncMonthTodayButton(info);
    },
    // 일정이 다시 그려지거나 창 크기가 바뀌면 FullCalendar가 칸 안쪽을 다시 만들 수 있으므로, 할 일 요약을 다시 붙인다
    eventsSet: function () {
        renderCalendarTaskFooters();
    },
    windowResize: function () {
        renderCalendarTaskFooters();
    },
    // 날짜 칸이 새로 그려질 때마다(보기를 바꾼 직후 주간 보기의 "종일" 줄 칸 등) 요약을 붙인다.
    // 할 일 데이터가 칸보다 먼저 도착하는 경우가 있어서, 데이터가 올 때만 붙이면 빠지는 칸이 생긴다
    dayCellDidMount: function () {
        scheduleCalendarTaskFooters();
    },

    // 일정이 필요할 때마다 FullCalendar가 이 함수를 불러준다.
    // info: 지금 화면에 보이는 기간 정보, successCallback: 일정을 넘겨줄 때 부르는 함수
    events: async function (info, successCallback, failureCallback) {
        const fetchStarted = Date.now();  // 먼저 그린 일정을 이어받을 때 쓴다 (takeOverDrawnEvents)
        const fetchNumber = ++eventFetchCount;
        try {
            // Flask의 /api/events에 "이 기간의 일정 주세요" 하고 요청한다
            const response = await fetch(
                "/api/events?start=" + encodeURIComponent(info.startStr) +
                "&end=" + encodeURIComponent(info.endStr)
            );
            // 서버가 오류를 돌려줬다면(예: 인터넷 끊김) 오류로 취급한다. 서버가 알려준 이유가 있으면 그걸 쓴다
            if (!response.ok) {
                throw new Error(await errorMessageFrom(response));
            }
            // 받은 JSON 글자를 자바스크립트 리스트로 바꾼다
            const events = await response.json();

            // 이미 체크를 꺼둔 캘린더의 일정은, 달을 넘겨서 새로 불러올 때도 숨긴 채로 시작해야 한다.
            // display: "none"을 붙이면 FullCalendar가 그 일정을 그리지 않는다
            events.forEach(function (event) {
                if (hiddenCalendarIds.has(event.calendarId)) {
                    event.display = "none";
                }
            });

            // 먼저 그려 둔 새 일정 중 서버에서 같은 번호가 온 것은 빼서, 서버 것이 그 자리를 이어받게 한다 (두 개로 보이지 않게).
            // 이 뒤에 시작한 불러오기가 있으면 FullCalendar가 이 결과를 버리므로, 여기서 빼면 그 일정이 잠깐 사라진다. 그래서 마지막 것만
            if (fetchNumber === eventFetchCount) {
                takeOverDrawnEvents(events, info.start, info.end, fetchStarted);
            }

            // FullCalendar에게 일정을 넘겨주면 달력에 표시된다
            successCallback(events);
        } catch (error) {
            // 실패하면 콘솔에 이유를 남기고, 화면에는 알려준다
            console.error("일정을 불러오지 못했습니다:", error);
            showToast("일정을 불러오지 못했습니다: " + error.message);
            failureCallback(error);
        }
    },
});

// 준비한 달력을 실제로 화면에 그린다
calendar.render();

// ----- 월간 보기 이동 -----
// 이전/다음/보기 전환을 FullCalendar에 맡기면 이 보기에서는 어긋난다: FullCalendar는 이동할 때 "현재 날짜 + 1개월"을 계산하는데,
// 이 보기의 현재 날짜는 이동할 때마다 보이는 기간의 시작일(이전 달 날짜일 수 있다)로 바뀌어서, 12월에서 "다음"을 눌러도 12월에 머물고
// "이전"은 두 달씩 건너뛰었다(실제로 확인했다). 그래서 월간 보기에서는 "보고 있는 달"(shownMonthDate)을 기준으로 우리가 직접 한 달씩 옮긴다.
// 이전/다음 버튼과 키보드 ←/→는 모두 calendar.prev()/next()를 부르므로, 이 두 메서드를 바꿔 끼우면 둘 다 고쳐진다
function gotoShownMonth(delta) {
    const shown = shownMonthDate(calendar.view.activeStart);
    // 15일로 가는 이유: 그 달의 어느 날로 가든 같은 달이 보이지만, 1일 같은 날은 FullCalendar가 저장해 둔 현재 날짜와 같아서
    // "이미 거기 있다"고 보고 다시 그리지 않을 수 있다(줄 수 설정을 바꾸고 같은 달을 다시 그릴 때 필요하다)
    calendar.gotoDate(new Date(shown.getFullYear(), shown.getMonth() + delta, 15));
}
const nativeCalendarPrev = calendar.prev;
const nativeCalendarNext = calendar.next;
const nativeCalendarChangeView = calendar.changeView;
calendar.prev = function () {
    if (calendar.view.type === MONTH_VIEW) {
        gotoShownMonth(-1);
    } else {
        nativeCalendarPrev.call(calendar);
    }
};
calendar.next = function () {
    if (calendar.view.type === MONTH_VIEW) {
        gotoShownMonth(1);
    } else {
        nativeCalendarNext.call(calendar);
    }
};
// 보기를 바꿀 때(월간 ↔ 주간/일간)는 FullCalendar가 저장해 둔 "현재 날짜"에 맡기지 않고 날짜를 직접 정해 준다.
// 그 날짜는 보이는 기간의 시작일(이전 달일 수 있다)로 바뀌어 있어서, 맡기면 9월에서 주간으로 갔다가 월간으로 돌아올 때 8월이 나왔다(실제로 확인했다).
//  - 월간 → 주간/일간: 오늘이 보던 달이면 오늘, 아니면 그 달 8일(8일의 주는 항상 그 달 안에서 시작한다)
//  - 주간/일간 → 월간: 방금 보던 달(lastShownMonth)이 지금 보는 주/일과 겹치면 그 달로, 아니면 그 주의 수요일이 속한 달로
calendar.changeView = function (viewType, dateOrRange) {
    const current = calendar.view;
    if (dateOrRange === undefined && current.type === MONTH_VIEW && viewType !== MONTH_VIEW) {
        const shown = shownMonthDate(current.activeStart);
        const now = new Date();
        dateOrRange = isSameMonth(shown, now) ? now : new Date(shown.getFullYear(), shown.getMonth(), 8);
    } else if (dateOrRange === undefined && current.type !== MONTH_VIEW && viewType === MONTH_VIEW) {
        const start = current.activeStart;
        const end = current.activeEnd;
        const overlaps = lastShownMonth !== null &&
            new Date(lastShownMonth.getFullYear(), lastShownMonth.getMonth(), 1) < end &&
            new Date(lastShownMonth.getFullYear(), lastShownMonth.getMonth() + 1, 1) > start;
        // 주간이면 시작일 + 3일이 수요일이고, 일간이면 그날 하나뿐이라 시작일을 그대로 쓴다
        const middle = current.type === "timeGridDay" ? start : new Date(start.getFullYear(), start.getMonth(), start.getDate() + 3);
        dateOrRange = overlaps ? new Date(lastShownMonth.getFullYear(), lastShownMonth.getMonth(), 15) : middle;
    }
    return nativeCalendarChangeView.call(calendar, viewType, dateOrRange);
};

// "오늘" 버튼: FullCalendar는 오늘이 보이는 기간 안에 있으면 버튼을 꺼 버린다. 이 보기는 앞 달을 볼 때 다음 달 주도 보이므로
// (예: 9월을 보는데 아래에 10월 3일이 있다) 그때도 꺼져서 오늘 달로 돌아갈 수 없게 된다. 그래서 "보고 있는 달이 오늘의 달일 때만" 끈다
function syncMonthTodayButton(info) {
    if (info.view.type !== MONTH_VIEW) {
        return;
    }
    lastShownMonth = shownMonthDate(info.start);  // 주간/일간으로 갔다가 돌아올 때 이 달로 돌아오기 위해 기억해 둔다
    // 버튼은 이 함수를 부른 직후에 FullCalendar가 다시 그릴 수 있으므로, 한 박자 뒤에 맞춘다
    setTimeout(function () {
        const button = calendarElement.querySelector(".fc-today-button");
        if (button) {
            button.disabled = isSameMonth(shownMonthDate(info.start), new Date());
        }
    }, 0);
}

// 서버에서 이 기간의 날짜별 할 일을 받아 와서 달력에 붙인다. 실패해도 일정은 멀쩡히 보여야 하므로 조용히 넘어간다(콘솔에만 남김)
async function loadCalendarTasks(start, end) {
    calendarTaskRange = { start: start, end: end };
    const requestNumber = ++calendarTaskRequest;
    try {
        const response = await fetch("/api/task-days?start=" + start + "&end=" + end);
        if (!response.ok) {
            throw new Error(await errorMessageFrom(response));
        }
        const days = await response.json();
        if (requestNumber !== calendarTaskRequest) {
            return;  // 그 사이에 다른 달로 넘어갔다. 이 응답은 낡은 것이다
        }
        calendarTaskDays = days;
        renderCalendarTaskFooters();
    } catch (error) {
        console.error("달력에 보여줄 할 일을 불러오지 못했습니다:", error);
    }
}

// 칸이 여러 개 그려질 때 칸마다 부르지 않고, 화면을 그리기 직전에 한 번만 요약을 붙인다
function scheduleCalendarTaskFooters() {
    if (calendarTaskRenderPending) {
        return;
    }
    calendarTaskRenderPending = true;
    requestAnimationFrame(function () {
        calendarTaskRenderPending = false;
        renderCalendarTaskFooters();
    });
}

// 지금 보고 있는 기간의 할 일을 다시 받는다 (다른 탭에서 할 일을 끝내거나 추가했을 수 있어서, 캘린더 탭을 열 때 부른다)
function refreshCalendarTasks() {
    if (calendarTaskRange) {
        loadCalendarTasks(calendarTaskRange.start, calendarTaskRange.end);
    }
}

// 한 날짜의 요약 글자와 상태. 끝낸 것까지 모두 세고, 안 끝낸 것이 남아 있는지로 모양을 정한다
function summarizeTaskDay(tasks, dateText) {
    const remaining = tasks.filter(function (task) {
        return task.done !== 1;
    }).length;
    const today = toDateText(new Date());
    return {
        text: remaining > 0
            ? "할 일 " + tasks.length + "개 · " + remaining + " 남음"
            : "할 일 " + tasks.length + "개 · 완료",
        allDone: remaining === 0,
        overdue: remaining > 0 && dateText < today,  // 지난 날짜에 아직 못 끝낸 것이 있다
    };
}

// 달력의 모든 날짜 칸(월간 칸, 주간/일간 보기 위쪽의 "종일" 줄 칸)에 요약을 붙이거나 고치거나 지운다.
// 칸의 .fc-daygrid-day-bottom은 FullCalendar가 일정들 바로 아래에 만들어 두는 자리다. 일정이 많아져도 그 아래로 밀려난다
function renderCalendarTaskFooters() {
    calendarElement.querySelectorAll(".fc-daygrid-day[data-date]").forEach(function (cell) {
        const dateText = cell.dataset.date;
        const tasks = calendarTaskDays[dateText];
        const slot = cell.querySelector(".fc-daygrid-day-bottom");
        let footer = cell.querySelector(".cal-task-footer");
        if (!slot || !tasks || tasks.length === 0) {
            if (footer) {
                footer.remove();
            }
            return;
        }
        if (!footer) {
            footer = document.createElement("div");
            footer.className = "cal-task-footer";
            slot.appendChild(footer);
            attachCalendarTaskFooterEvents(footer);
        }
        const summary = summarizeTaskDay(tasks, dateText);
        footer.dataset.date = dateText;
        footer.textContent = summary.text;
        footer.classList.toggle("all-done", summary.allDone);
        footer.classList.toggle("overdue", summary.overdue);
    });
    // 요약을 붙이면 칸 높이가 달라지므로, 오늘 맞추기 시간이 남아 있으면 오늘을 다시 가운데로 맞춘다
    if (Date.now() < centerTodayUntil) {
        centerOnToday();
    }
}

// ----- 월간 보기에서 오늘 칸을 화면 가운데로 -----
// 칸 높이가 커서 달력 안쪽이 스크롤되는 상태에서, 한 달의 후반부에 있는 오늘을 직접 스크롤해서 찾지 않아도 되게 한다.
// 맞추는 중에 사용자가 직접 스크롤하면(아래 이벤트) 바로 멈춰서, 사용자가 옮긴 위치를 되돌리지 않는다
// 오늘 칸을 달력의 스크롤 영역 세로 가운데에 놓는다. 오늘이 안 보이는 기간이거나 달력이 안 보이는 탭이면 아무것도 하지 않는다
function centerOnToday() {
    const cell = calendarElement.querySelector(".fc-daygrid-day.fc-day-today");
    if (!cell) {
        return;
    }
    const scroller = cell.closest(".fc-scroller");
    if (!scroller || scroller.clientHeight === 0) {
        return;  // 다른 탭에 가려져 있어서 크기를 잴 수 없다
    }
    // 스크롤 영역 맨 위에서 오늘 칸 맨 위까지의 거리 = (화면에서의 위치 차이) + (이미 스크롤된 만큼)
    const cellTop = cell.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    // 칸의 가운데가 스크롤 영역의 가운데에 오도록 맞춘다. 범위를 넘으면 브라우저가 맨 위/맨 아래로 알아서 자른다
    scroller.scrollTop = cellTop - (scroller.clientHeight - cell.offsetHeight) / 2;
}

// 오늘 맞추기를 시작한다: 지금 한 번 맞추고, 정해진 시간 동안은 칸 높이가 바뀔 때마다 다시 맞춘다
function startCenteringOnToday() {
    centerTodayUntil = Date.now() + CENTER_TODAY_SETTLE_MS;
    requestAnimationFrame(centerOnToday);  // 달력이 화면에 그려진 직후에 맞춘다
}

// 사용자가 직접 스크롤하거나 달력을 만지기 시작하면 더는 자동으로 맞추지 않는다
["wheel", "pointerdown", "keydown", "touchstart"].forEach(function (eventName) {
    calendarElement.addEventListener(eventName, function () {
        centerTodayUntil = 0;
    }, { passive: true });
});
// ("오늘" 버튼은 따로 처리하지 않아도 된다: 다른 달에서 누르면 기간이 바뀌어 datesSet이 맡고,
//  이번 달을 보고 있을 때는 FullCalendar가 버튼을 눌리지 않게 막아 둔다)

// 말풍선: 마우스를 올리면 그날의 할 일 목록을 보여준다. 하나만 만들어 두고 계속 쓴다
const calendarTaskTip = document.createElement("div");
calendarTaskTip.className = "cal-task-tip";
calendarTaskTip.hidden = true;
document.body.appendChild(calendarTaskTip);
const CALENDAR_TIP_MAX_ITEMS = 12;  // 이보다 많으면 "외 N개"로 줄인다

function showCalendarTaskTip(footer) {
    const dateText = footer.dataset.date;
    const tasks = calendarTaskDays[dateText] || [];
    calendarTaskTip.replaceChildren();

    const [year, month, day] = dateText.split("-").map(Number);
    const title = document.createElement("div");
    title.className = "cal-task-tip-title";
    title.textContent = month + "월 " + day + "일 할 일";
    calendarTaskTip.appendChild(title);

    tasks.slice(0, CALENDAR_TIP_MAX_ITEMS).forEach(function (task) {
        const row = document.createElement("div");
        row.className = "cal-task-tip-row" + (task.done === 1 ? " done" : "");
        const dot = document.createElement("span");
        dot.className = "cal-task-tip-dot";
        dot.style.backgroundColor = task.project_color || "#9aa4b2";
        const name = document.createElement("span");
        name.className = "cal-task-tip-name";
        name.textContent = task.content;
        row.append(dot, name);
        if (task.project_name) {
            const project = document.createElement("span");
            project.className = "cal-task-tip-project";
            project.textContent = task.project_name;
            row.appendChild(project);
        }
        calendarTaskTip.appendChild(row);
    });
    if (tasks.length > CALENDAR_TIP_MAX_ITEMS) {
        const more = document.createElement("div");
        more.className = "cal-task-tip-more";
        more.textContent = "외 " + (tasks.length - CALENDAR_TIP_MAX_ITEMS) + "개";
        calendarTaskTip.appendChild(more);
    }
    const hint = document.createElement("div");
    hint.className = "cal-task-tip-hint";
    hint.textContent = "누르면 오늘 탭에서 이 날짜를 봅니다";
    calendarTaskTip.appendChild(hint);

    calendarTaskTip.hidden = false;
    // 요약 줄 바로 위에 띄운다. 위가 모자라면 아래로, 가로는 화면 안으로
    const rect = footer.getBoundingClientRect();
    let top = rect.top - calendarTaskTip.offsetHeight - 6;
    if (top < 8) {
        top = rect.bottom + 6;
    }
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - calendarTaskTip.offsetWidth - 8));
    calendarTaskTip.style.left = left + "px";
    calendarTaskTip.style.top = top + "px";
}

function hideCalendarTaskTip() {
    calendarTaskTip.hidden = true;
}

function attachCalendarTaskFooterEvents(footer) {
    footer.addEventListener("mouseenter", function () {
        showCalendarTaskTip(footer);
    });
    footer.addEventListener("mouseleave", hideCalendarTaskTip);
    // FullCalendar는 "click"이 아니라 마우스를 누르고(mousedown) 떼는 동작으로 날짜 클릭을 알아챈다.
    // 그래서 시작 단계인 mousedown(터치는 touchstart)을 여기서 막아야 요약을 눌렀을 때 새 일정 창이 같이 열리지 않는다
    ["mousedown", "touchstart"].forEach(function (type) {
        footer.addEventListener(type, function (event) {
            event.stopPropagation();
        });
    });
    // 요약을 누르면 오늘 탭의 그 날짜로 간다
    footer.addEventListener("click", function (event) {
        event.stopPropagation();
        hideCalendarTaskTip();
        openTodayOn(footer.dataset.date);
    });
}
// 달력이 스크롤되거나 다른 곳을 누르면 말풍선이 어긋나므로 닫는다
window.addEventListener("scroll", hideCalendarTaskTip, true);

// ---------- 일정 추가 / 수정 / 삭제 / 드래그 ----------

// index.html의 입력 창과 그 안의 칸들을 찾아둔다
const eventDialog = document.getElementById("event-dialog");
const eventDialogTitle = document.getElementById("event-dialog-title");
const eventTitleInput = document.getElementById("event-title");
const eventCalendarSelect = document.getElementById("event-calendar");
const eventAllDayCheckbox = document.getElementById("event-all-day");
const eventStartDate = document.getElementById("event-start-date");
const eventStartTime = document.getElementById("event-start-time");
const eventEndDate = document.getElementById("event-end-date");
const eventEndTime = document.getElementById("event-end-time");
const eventMemoInput = document.getElementById("event-memo");
const eventError = document.getElementById("event-error");
const eventDeleteButton = document.getElementById("event-delete");
const eventCancelButton = document.getElementById("event-cancel");
const eventSaveButton = document.getElementById("event-save");
const toastElement = document.getElementById("toast");

// 지금 마우스가 올라가 있는 일정과 날짜 칸("2026-10-18" 형식). 복사/붙여넣기에 쓴다
let hoveredEvent = null;
let hoveredDate = null;
// Ctrl+C로 복사해둔 일정 정보. null이면 복사한 게 없다
let copiedEvent = null;

// 지금 수정 중인 일정. null이면 "새 일정 추가" 모드다
let editingEvent = null;
// 창을 열 때 메모 칸에 채운 글자. 저장할 때 이것과 달라졌을 때만 메모를 보낸다.
// (Google Calendar 웹에서 서식을 넣어 쓴 설명은 우리 칸에 글자만 보이므로, 메모를 안 고쳤다면 원래 서식을 건드리지 않으려는 것이다)
let eventMemoInitial = "";
// 삭제 버튼을 한 번 눌러서 "정말 삭제?" 확인을 기다리는 중인지
let deleteArmed = false;
// 새 일정을 추가할 때 미리 선택해둘 캘린더의 id. loadCalendarList가 정한다
let defaultCalendarId = null;

// 숫자를 두 자리 글자로 만든다 (5 → "05")
function pad(number) {
    return String(number).padStart(2, "0");
}

// 자바스크립트 Date → "2026-10-18" (이 컴퓨터의 시간대 기준)
function toDateText(date) {
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
}

// 자바스크립트 Date → "14:30"
function toTimeText(date) {
    return pad(date.getHours()) + ":" + pad(date.getMinutes());
}

// Date의 날짜를 days만큼 더한 새 Date (시각은 0시로)
function addDays(date, days) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

// "2026-10-18"에 days일을 더한 글자 ("2026-10-19")
function addDaysToText(text, days) {
    const [year, month, day] = text.split("-").map(Number);
    return toDateText(new Date(year, month - 1, day + days));
}

// 일정의 메모(Google Calendar의 "설명" 칸)를 화면에 보일 글자로 바꾼다.
// 우리가 쓴 메모는 그냥 글자이지만, Google Calendar 웹에서 쓴 설명에는 <br>, <b>, <a> 같은 HTML이 섞여 올 수 있다.
// HTML이 보이면 태그를 걷어내고 글자만 남긴다. DOMParser는 글자를 HTML 문서로 읽어 주는 브라우저 도구인데,
// 화면에 붙이지 않은 채로 읽기만 하므로 안에 든 스크립트가 실행되지 않는다. (결과는 항상 textContent로만 화면에 넣는다)
function memoText(raw) {
    if (!raw) {
        return "";
    }
    // 완전한 태그(<b>, </p>, <br/>, <a href="...">)나 &amp; 같은 글자 코드가 있을 때만 HTML로 본다.
    // "3 < 5"나 "a<b" 같은 평범한 글자를 HTML로 오해해서 잘라먹지 않도록 일부러 엄격하게 본다
    if (!/<\/?[a-z][a-z0-9]*(\s[^>]*)?\/?>|&(amp|lt|gt|quot|nbsp|#\d+);/i.test(raw)) {
        return raw.trim();
    }
    const withBreaks = raw
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|li|h[1-6])>/gi, "\n");
    const doc = new DOMParser().parseFromString(withBreaks, "text/html");
    // <script>, <style> 안의 코드는 textContent에 글자로 딸려 오므로 먼저 없앤다
    doc.querySelectorAll("script, style").forEach(function (element) {
        element.remove();
    });
    return (doc.body.textContent || "").trim();
}

// 일정 하나를 툴팁용 글자로 만든다
function describeEvent(event) {
    let when = "";
    if (!event.allDay && event.start) {
        when = toTimeText(event.start) + (event.end ? "–" + toTimeText(event.end) : "");
    } else if (event.allDay && event.start && event.end) {
        // 종일 일정의 end는 "포함하지 않는 날짜"라서 하루를 빼야 마지막 날이 된다
        const last = addDays(event.end, -1);
        if (last > event.start) {
            when = (event.start.getMonth() + 1) + "/" + event.start.getDate() + " – " + (last.getMonth() + 1) + "/" + last.getDate();
        }
    }
    const text = when ? when + "  " + event.title : event.title;
    // 메모가 있으면 제목 아래에 이어 붙인다 (툴팁은 줄바꿈을 보여준다). 너무 길면 앞부분만
    const memo = memoText(event.extendedProps.description);
    if (!memo) {
        return text;
    }
    return text + "\n\n" + (memo.length > 200 ? memo.slice(0, 200) + "…" : memo);
}

// 화면 아래에 알림을 4초 동안 띄운다
let toastTimer = null;
function showToast(message, duration = 4000) {
    toastElement.textContent = message;
    toastElement.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
        toastElement.classList.remove("show");
    }, duration);
}

// 실패한 응답에서 화면에 보여줄 이유를 꺼낸다. 서버가 {"error": "이유"}를 담아 보냈으면 그 이유를,
// 아니면(서버 응답이 JSON이 아닌 경우 등) "서버 오류: 번호"를 돌려준다
async function errorMessageFrom(response) {
    try {
        const data = await response.json();
        if (data.error) {
            return data.error;
        }
    } catch (error) {
        // JSON이 아니면 아래의 기본 메시지를 쓴다
    }
    return "서버 오류: " + response.status;
}

// 서버에 JSON 요청을 보낸다. 실패하면 서버가 알려준 이유를 담은 Error를 던진다.
// method: "POST"(만들기), "PATCH"(일부 고치기), "DELETE"(지우기)
// 성공하면 서버가 돌려준 내용(JSON)을 돌려준다. 대부분은 쓰지 않고, 새로 만든 계획의 번호가 필요한 곳(되돌리기 기록)만 쓴다
async function sendRequest(url, method, body) {
    const response = await fetch(url, {
        method: method,
        // 보내는 내용이 JSON이라고 서버에 알려준다
        headers: { "Content-Type": "application/json" },
        // body가 있을 때만 JSON 글자로 바꿔서 붙인다
        body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
        const error = new Error(await errorMessageFrom(response));
        error.status = response.status;  // 응답 번호(404 등). 되돌리기(Ctrl+Z)가 "대상이 이미 없음"(404)을 알아보는 데 쓴다
        throw error;
    }
    try {
        return await response.json();
    } catch (error) {
        return null;  // 내용이 JSON이 아니면 돌려줄 것이 없다
    }
}

// ---------- 시간 입력칸 (직접 타이핑 + 5분 단위 선택창) ----------
// 브라우저 기본 시간칸(<input type="time">)은 "오전/오후 → 시 → 분" 칸이 따로 나뉘어 있어서, 칸을 누르면 맨 앞의 "오전"이 선택되고
// 숫자를 쳐도 아무 일도 안 일어난다. 그리고 시계 아이콘의 선택창은 분이 1분 단위로 나온다. 그래서 직접 만들었다:
//  - 입력 칸: 누르면 글자 전체가 선택되어 바로 타이핑할 수 있다. "1430", "930", "2:30pm", "오후 2시 30분" 어느 쪽으로 써도 "14:30"으로 정리된다
//  - 시계 아이콘: "시" 열과 "분" 열(00, 05, 10 … 55)이 있는 선택창을 연다
//  - ↑/↓ 키: 5분씩 (Shift를 같이 누르면 1시간씩)

function padTwo(number) {
    return String(number).padStart(2, "0");
}

// 글자로 쓴 시간을 "14:30" 모양(24시간)으로 바꾼다. 읽을 수 없으면 null
function parseTimeText(text) {
    let s = String(text).trim().toLowerCase();

    // 오전/오후(또는 am/pm)가 있으면 따로 떼어 둔다
    let meridiem = null;
    const meridiemMatch = /(오전|오후|a\.?m\.?|p\.?m\.?)/.exec(s);
    if (meridiemMatch) {
        meridiem = meridiemMatch[1] === "오후" || meridiemMatch[1][0] === "p" ? "pm" : "am";
        s = s.replace(meridiemMatch[0], "");
    }

    // 공백을 없애고, "시", ".", 전각 콜론을 ":"로 통일하고, "분"은 지운다. 예: "3시 30분" → "3:30"
    s = s.replace(/\s+/g, "").replace(/[시：.]/g, ":").replace(/분/g, "");

    let hour;
    let minute;
    let match;
    if ((match = /^(\d{1,2}):(\d{1,2})$/.exec(s))) {
        hour = Number(match[1]);  // "14:30", "9:5"
        minute = Number(match[2]);
    } else if ((match = /^(\d{1,2}):?$/.exec(s))) {
        hour = Number(match[1]);  // "14", "9시"
        minute = 0;
    } else if ((match = /^(\d{1,2})(\d{2})$/.exec(s))) {
        hour = Number(match[1]);  // 세네 자리 숫자: "930", "1430"
        minute = Number(match[2]);
    } else {
        return null;
    }

    // 오전/오후가 붙어 있고 시가 12 이하일 때만 12시간제로 계산한다 ("오후 14:00"처럼 이미 24시간제 값이면 그대로)
    if (meridiem && hour <= 12) {
        hour = meridiem === "pm" ? (hour % 12) + 12 : hour % 12;
    }
    if (hour > 23 || minute > 59) {
        return null;
    }
    return padTwo(hour) + ":" + padTwo(minute);
}

// 입력 칸의 글자를 "14:30" 모양으로 정리한다. 읽을 수 없으면 글자는 그대로 두고 칸 테두리를 빨갛게 한다
function normalizeTimeInput(input) {
    const parsed = parseTimeText(input.value);
    if (parsed) {
        input.value = parsed;
    }
    input.classList.toggle("invalid", !parsed);
    return parsed;
}

// 시간칸의 값을 확정한다: 글자를 "14:30" 모양으로 정리하고, 마지막으로 알린 값과 달라졌으면 change를 알린다.
// (브라우저가 직접 타이핑에는 칸을 떠날 때 change를 알려 주지만, Enter로 확정하거나 코드가 값을 바꾼 경우에는 우리가 알려야 한다.
// 같은 값으로 두 번 알려도 해가 없다. 읽는 쪽이 값이 같으면 같은 결과를 내기 때문이다)
function fireTimeChange(input) {
    input.dataset.committed = input.value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
}

function commitTimeInput(input) {
    const parsed = normalizeTimeInput(input);
    if (parsed && parsed !== input.dataset.committed) {
        fireTimeChange(input);
    }
    return parsed;
}

// 선택창은 일정 창 안에 하나만 만들어 두고 두 시간칸(시작, 끝)이 같이 쓴다. (모달 창 밖에 만들면 창 뒤에 가려진다)
const timePopup = document.createElement("div");
timePopup.className = "time-popup";
timePopup.hidden = true;
const timeHourColumn = makeTimeColumn("시", Array.from({ length: 24 }, function (_, h) {
    return { label: padTwo(h), key: "hour", value: h };
}));
const timeMinuteColumn = makeTimeColumn("분", Array.from({ length: 12 }, function (_, i) {
    return { label: padTwo(i * 5), key: "minute", value: i * 5 };  // 0, 5, 10 … 55
}));
timePopup.append(timeHourColumn, timeMinuteColumn);
eventDialog.appendChild(timePopup);
let timePopupInput = null;  // 선택창이 지금 어느 시간칸에 붙어 있는지 (닫혀 있으면 null)

function makeTimeColumn(title, options) {
    const column = document.createElement("div");
    column.className = "time-column";
    const heading = document.createElement("div");
    heading.className = "time-column-title";
    heading.textContent = title;
    column.appendChild(heading);
    options.forEach(function (option) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "time-option";
        button.textContent = option.label;
        button.dataset[option.key] = option.value;
        column.appendChild(button);
    });
    return column;
}

// 지금 칸의 시간에 맞는 시/분 항목을 강조하고, 그 항목이 보이게 열을 스크롤한다
function refreshTimePopup() {
    if (!timePopupInput) {
        return;
    }
    const parsed = parseTimeText(timePopupInput.value);
    const [hour, minute] = parsed ? parsed.split(":").map(Number) : [null, null];
    [[timeHourColumn, "hour", hour], [timeMinuteColumn, "minute", minute]].forEach(function (entry) {
        const column = entry[0];
        let selected = null;
        column.querySelectorAll(".time-option").forEach(function (option) {
            const isSelected = Number(option.dataset[entry[1]]) === entry[2];
            option.classList.toggle("selected", isSelected);
            if (isSelected) {
                selected = option;
            }
        });
        if (selected) {
            column.scrollTop = selected.offsetTop - column.clientHeight / 2 + selected.offsetHeight / 2;
        }
    });
}

function openTimePopup(input) {
    timePopupInput = input;
    timePopup.hidden = false;
    // 시간칸 바로 아래에 띄운다. 화면 아래가 모자라면 위로 띄운다
    const rect = input.closest(".time-field").getBoundingClientRect();
    const height = timePopup.offsetHeight;
    let top = rect.bottom + 4;
    if (top + height > window.innerHeight - 8) {
        top = Math.max(8, rect.top - height - 4);
    }
    timePopup.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - timePopup.offsetWidth - 8)) + "px";
    timePopup.style.top = top + "px";
    refreshTimePopup();
}

function closeTimePopup() {
    timePopup.hidden = true;
    timePopupInput = null;
}

// 선택창의 항목을 눌렀을 때: 시를 누르면 시만, 분을 누르면 분만 바꾼다. 분을 고르면 선택이 끝난 것이라 창을 닫는다
timePopup.addEventListener("click", function (event) {
    const option = event.target.closest(".time-option");
    if (!option || !timePopupInput) {
        return;
    }
    const [hour, minute] = (parseTimeText(timePopupInput.value) || "09:00").split(":").map(Number);
    const isHour = option.dataset.hour !== undefined;
    timePopupInput.value = padTwo(isHour ? Number(option.dataset.hour) : hour) + ":" + padTwo(isHour ? minute : Number(option.dataset.minute));
    timePopupInput.classList.remove("invalid");
    fireTimeChange(timePopupInput);  // 끝 시간이 따라 움직이도록 알린다
    refreshTimePopup();
    if (!isHour) {
        closeTimePopup();
    }
});

// 선택창을 눌러도 시간칸이 포커스를 잃지 않게 한다 (포커스를 잃으면 칸의 글자가 정리되면서 선택창이 어긋난다)
timePopup.addEventListener("mousedown", function (event) {
    event.preventDefault();
});

// 선택창 밖을 누르면 닫는다 (시계 아이콘은 스스로 열고 닫으므로 제외)
document.addEventListener("pointerdown", function (event) {
    if (!timePopup.hidden && !timePopup.contains(event.target) && !event.target.closest(".time-picker-button")) {
        closeTimePopup();
    }
}, true);
eventDialog.addEventListener("close", closeTimePopup);

// 시간칸 하나를 쓸 수 있게 만든다
function setupTimeField(input) {
    const button = input.closest(".time-field").querySelector(".time-picker-button");
    let justFocused = false;

    // 칸을 누르면 글자 전체가 선택되어서 바로 새로 타이핑할 수 있다.
    // (포커스 직후 마우스를 떼면 브라우저가 선택을 풀어 버리므로, 그 첫 mouseup만 막는다)
    input.addEventListener("focus", function () {
        justFocused = true;
        input.select();
    });
    input.addEventListener("mouseup", function (event) {
        if (justFocused) {
            event.preventDefault();
            justFocused = false;
        }
    });
    input.addEventListener("blur", function () {
        justFocused = false;
        commitTimeInput(input);
    });
    input.addEventListener("input", function () {
        input.classList.remove("invalid");
        if (timePopupInput === input) {
            refreshTimePopup();
        }
    });

    input.addEventListener("keydown", function (event) {
        if (event.isComposing) {
            return;
        }
        if (event.key === "Enter") {
            // Enter = 이 시간을 확정한다. 확정되면 타이핑 모드에서 나온다(포커스를 내려놓는다). 그러면 다음 Enter는 "일정 저장"이 된다.
            // 읽을 수 없는 글자면 칸에 남아서 빨간 테두리로 알리고, 고칠 수 있게 한다
            event.preventDefault();
            closeTimePopup();
            if (commitTimeInput(input)) {
                input.blur();
            }
        } else if (event.key === "Escape" && timePopupInput === input) {
            // 선택창이 열려 있을 때의 Esc는 선택창만 닫는다 (일정 창까지 닫히지 않게)
            event.preventDefault();
            event.stopPropagation();
            closeTimePopup();
        } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            // ↑/↓: 5분씩, Shift와 함께면 1시간씩. 하루를 넘어가면 반대쪽 끝으로 돌아온다
            event.preventDefault();
            const [hour, minute] = (parseTimeText(input.value) || "09:00").split(":").map(Number);
            const step = (event.shiftKey ? 60 : 5) * (event.key === "ArrowUp" ? 1 : -1);
            const total = (((hour * 60 + minute + step) % 1440) + 1440) % 1440;
            input.value = padTwo(Math.floor(total / 60)) + ":" + padTwo(total % 60);
            input.classList.remove("invalid");
            fireTimeChange(input);
            refreshTimePopup();
        }
    });

    // 시계 아이콘: 선택창을 열고 닫는다
    button.addEventListener("mousedown", function (event) {
        event.preventDefault();  // 아이콘을 눌러도 시간칸의 포커스가 그대로 있게 한다
    });
    button.addEventListener("click", function () {
        if (timePopupInput === input) {
            closeTimePopup();
            return;
        }
        normalizeTimeInput(input);
        input.focus({ preventScroll: true });
        openTimePopup(input);
    });
}
setupTimeField(eventStartTime);
setupTimeField(eventEndTime);

// ---------- 시작 시간을 바꾸면 끝 시간도 같이 움직이기 / 길이 버튼 ----------
// Google Calendar처럼, 시작 날짜나 시간을 바꾸면 "일정의 길이"는 그대로 두고 끝도 같이 옮긴다.
// 예: 9시~10시(1시간)에서 시작을 11시로 바꾸면 끝이 12시가 된다. 끝을 직접 고치면 그 새 길이를 기억해서 다음에 시작을 바꿀 때 쓴다.
// "길이" 줄의 버튼(15분, 30분, 1시간 …)을 누르면 시작 + 그 길이로 끝이 정해진다.

let eventDurationMs = 60 * 60 * 1000;  // 지금 일정의 길이(끝 − 시작). 종일 일정은 "며칠"을 밀리초로 바꿔 둔 값이다
const durationChips = document.querySelectorAll(".duration-chip");

// 날짜 칸과 시간 칸을 읽어 Date로 만든다. 종일 일정은 날짜만 본다. 비었거나 읽을 수 없으면 null
function readEventDateTime(dateInput, timeInput) {
    if (!dateInput.value) {
        return null;
    }
    const [year, month, day] = dateInput.value.split("-").map(Number);
    if (eventAllDayCheckbox.checked) {
        return new Date(year, month - 1, day);
    }
    const time = parseTimeText(timeInput.value);
    if (!time) {
        return null;
    }
    const [hour, minute] = time.split(":").map(Number);
    return new Date(year, month - 1, day, hour, minute);
}

// 지금 끝 − 시작과 같은 길이의 버튼을 강조한다
function updateDurationChips() {
    const start = readEventDateTime(eventStartDate, eventStartTime);
    const end = readEventDateTime(eventEndDate, eventEndTime);
    const actual = start && end ? end - start : null;
    durationChips.forEach(function (chip) {
        chip.classList.toggle("active", actual !== null && actual === Number(chip.dataset.minutes) * 60000);
    });
    updateSlotChips();  // 교시 버튼의 강조도 지금 시간에 맞춘다 (아래 "교시 버튼")
}

// 끝(날짜, 시간)을 직접 고쳤거나 창을 막 열었을 때: 지금의 끝 − 시작을 "일정의 길이"로 기억한다.
// 끝이 시작보다 빠르거나 읽을 수 없는 동안에는 기억해 둔 길이를 그대로 둔다
function updateDurationFromFields() {
    const start = readEventDateTime(eventStartDate, eventStartTime);
    const end = readEventDateTime(eventEndDate, eventEndTime);
    if (start && end) {
        if (eventAllDayCheckbox.checked) {
            if (end >= start) {
                eventDurationMs = Math.round((end - start) / 86400000) * 86400000;  // 서머타임 같은 1시간 오차는 반올림이 지운다
            }
        } else if (end > start) {
            eventDurationMs = end - start;
        }
    }
    updateDurationChips();
}

// 시작이 바뀌었을 때: 끝 = 시작 + 기억해 둔 길이
function moveEndWithStart() {
    const start = readEventDateTime(eventStartDate, eventStartTime);
    if (!start) {
        return;  // 시작이 비었거나 읽을 수 없는 동안에는 끝을 건드리지 않는다
    }
    if (eventAllDayCheckbox.checked) {
        eventEndDate.value = addDaysToText(eventStartDate.value, Math.round(eventDurationMs / 86400000));
    } else {
        const end = new Date(start.getTime() + eventDurationMs);
        eventEndDate.value = toDateText(end);   // 자정을 넘기면 끝 날짜도 다음 날로 바뀐다
        eventEndTime.value = toTimeText(end);
        eventEndTime.classList.remove("invalid");
    }
    updateDurationChips();
}

eventStartDate.addEventListener("change", moveEndWithStart);
eventStartTime.addEventListener("change", moveEndWithStart);
eventEndDate.addEventListener("change", updateDurationFromFields);
eventEndTime.addEventListener("change", updateDurationFromFields);

durationChips.forEach(function (chip) {
    chip.addEventListener("click", function () {
        if (!readEventDateTime(eventStartDate, eventStartTime)) {
            eventError.textContent = "시작 날짜와 시간을 먼저 입력하세요.";
            return;
        }
        eventError.textContent = "";
        eventDurationMs = Number(chip.dataset.minutes) * 60000;
        moveEndWithStart();
    });
});

// 종일이면 시간 칸과 길이 버튼을 숨긴다
function updateTimeInputs() {
    eventStartTime.closest(".time-field").hidden = eventAllDayCheckbox.checked;
    eventEndTime.closest(".time-field").hidden = eventAllDayCheckbox.checked;
    document.querySelector(".duration-row").hidden = eventAllDayCheckbox.checked;
    updateSlotRowVisibility();
    updateDurationFromFields();  // 종일 ↔ 시간 있는 일정을 오가면 길이를 그 방식으로 다시 읽는다
}
eventAllDayCheckbox.addEventListener("change", updateTimeInputs);

// ---------- 교시 버튼 (설정 탭의 "나만의 시간표") ----------
// 설정의 timeSlotGroups = [{name: "학교", slots: [{label: "1교시", start: "08:40", end: "09:30"}, ...]}, ...]
// 버튼을 한 번 누르면 그 교시의 시작~끝이 들어가고, 이어서 같은 시간표의 다른 교시를 누르면 두 교시 사이 전체(예: 1~3교시)가 된다.
// 그다음 누르면 다시 한 교시부터 시작한다. 날짜는 건드리지 않고, 끝 날짜는 시작 날짜와 같게 맞춘다.
const slotRow = document.querySelector(".slot-row");
const slotGroupsElement = document.getElementById("event-slot-groups");
// 범위의 첫 교시로 눌러 둔 버튼의 자리 {group: 시간표 번호, index: 교시 번호}. null이면 다음 누르기가 새 시작이다
let slotAnchor = null;

// 설정에서 쓸 수 있는 시간표만 꺼낸다: 이름·시각이 바르고 끝이 시작보다 늦은 교시만, 시작 순서로.
// (설정 탭에서 쓰는 중인 칸은 아직 비었거나 틀릴 수 있어서, 일정 창은 다 맞는 교시만 쓴다)
function usableSlotGroups() {
    const groups = Array.isArray(settings.timeSlotGroups) ? settings.timeSlotGroups : [];
    return groups.map(function (group) {
        const slots = (group.slots || []).filter(function (slot) {
            const start = parseTimeText(slot.start || "");
            const end = parseTimeText(slot.end || "");
            return (slot.label || "").trim() && start && end && start === slot.start && end === slot.end && end > start;
        }).slice().sort(function (a, b) {
            return a.start < b.start ? -1 : a.start > b.start ? 1 : 0;
        });
        return { name: (group.name || "").trim() || "시간표", slots: slots };
    }).filter(function (group) {
        return group.slots.length > 0;
    });
}

// 일정 창을 열 때마다 교시 버튼을 지금 설정으로 새로 만든다
function renderSlotChips() {
    slotAnchor = null;
    slotGroupsElement.innerHTML = "";
    const groups = usableSlotGroups();
    groups.forEach(function (group, groupIndex) {
        const line = document.createElement("div");
        line.className = "slot-group-line";
        // 시간표가 둘 이상일 때만 앞에 이름(학교, 학원 …)을 붙인다
        if (groups.length > 1) {
            const name = document.createElement("span");
            name.className = "slot-group-name";
            name.textContent = group.name;
            line.appendChild(name);
        }
        const chips = document.createElement("div");
        chips.className = "duration-chips";
        group.slots.forEach(function (slot, index) {
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = "duration-chip slot-chip";
            chip.textContent = slot.label;
            chip.title = slot.start + " ~ " + slot.end;  // 마우스를 올리면 시각이 보인다
            chip.dataset.group = groupIndex;
            chip.dataset.index = index;
            chip.dataset.start = slot.start;
            chip.dataset.end = slot.end;
            chip.addEventListener("click", function () {
                pickSlot(group, groupIndex, index);
            });
            chips.appendChild(chip);
        });
        line.appendChild(chips);
        slotGroupsElement.appendChild(line);
    });
    slotRow.dataset.empty = groups.length ? "" : "yes";
    updateSlotRowVisibility();
}

// 시간표가 없거나 종일 일정이면 교시 줄을 숨긴다
function updateSlotRowVisibility() {
    slotRow.hidden = slotRow.dataset.empty === "yes" || eventAllDayCheckbox.checked;
}

// 교시 버튼을 눌렀을 때: 한 교시, 또는 먼저 눌러 둔 교시와의 범위로 시작·끝을 넣는다
function pickSlot(group, groupIndex, index) {
    if (!eventStartDate.value) {
        eventError.textContent = "시작 날짜를 먼저 입력하세요.";
        return;
    }
    eventError.textContent = "";
    let first = index;
    let last = index;
    if (slotAnchor && slotAnchor.group === groupIndex && slotAnchor.index !== index) {
        // 두 번째 누르기: 먼저 누른 교시와 이번 교시 사이 전체
        first = Math.min(slotAnchor.index, index);
        last = Math.max(slotAnchor.index, index);
        slotAnchor = null;
    } else {
        slotAnchor = { group: groupIndex, index: index };
    }
    eventStartTime.value = group.slots[first].start;
    eventEndTime.value = group.slots[last].end;
    eventEndDate.value = eventStartDate.value;
    eventStartTime.dataset.committed = eventStartTime.value;
    eventEndTime.dataset.committed = eventEndTime.value;
    eventStartTime.classList.remove("invalid");
    eventEndTime.classList.remove("invalid");
    updateDurationFromFields();  // 새 길이를 기억하고, 길이·교시 버튼 강조를 맞춘다
}

// 지금 시작~끝 안에 들어가는 교시 버튼을 강조하고, 범위의 첫 교시로 눌러 둔 버튼에는 따로 표시를 한다
function updateSlotChips() {
    const sameDay = eventStartDate.value && eventStartDate.value === eventEndDate.value;
    const start = parseTimeText(eventStartTime.value);
    const end = parseTimeText(eventEndTime.value);
    slotGroupsElement.querySelectorAll(".slot-chip").forEach(function (chip) {
        const inside = Boolean(sameDay && start && end && chip.dataset.start >= start && chip.dataset.end <= end);
        chip.classList.toggle("active", inside);
        chip.classList.toggle("anchor", Boolean(slotAnchor && slotAnchor.group === Number(chip.dataset.group) && slotAnchor.index === Number(chip.dataset.index)));
    });
}

// 입력 창을 열고 칸들을 채운다. 추가/수정이 같이 쓴다
function showEventDialog(values) {
    editingEvent = values.event || null;
    deleteArmed = false;
    eventDeleteButton.textContent = "삭제";
    eventDeleteButton.hidden = !editingEvent;  // 수정할 때만 삭제 버튼을 보인다
    eventDialogTitle.textContent = editingEvent ? "일정 수정" : "일정 추가";

    eventTitleInput.value = values.title;
    eventMemoInitial = memoText(values.description);
    eventMemoInput.value = eventMemoInitial;
    eventAllDayCheckbox.checked = values.allDay;
    eventStartDate.value = values.startDate;
    eventStartTime.value = values.startTime;
    eventStartTime.dataset.committed = values.startTime;
    eventEndTime.dataset.committed = values.endTime;
    eventStartTime.classList.remove("invalid");
    eventEndTime.classList.remove("invalid");
    closeTimePopup();
    eventEndDate.value = values.endDate;
    eventEndTime.value = values.endTime;
    // 수정할 때는 일정이 속한 캘린더가 선택되어 있고, 다른 캘린더를 고르면 저장할 때 그 캘린더로 옮겨진다.
    // 새 일정은 기본 캘린더가 미리 선택되고, 직접 바꿀 수 있다
    eventCalendarSelect.value = values.calendarId || defaultCalendarId;
    eventError.textContent = "";
    renderSlotChips();  // 교시 버튼을 지금 설정으로 만든다 (updateTimeInputs가 강조를 맞춘다)
    updateTimeInputs();

    eventDialog.showModal();  // 창을 화면 위에 띄운다
    eventTitleInput.focus();
}

// 일정 추가의 기본값. 설정 탭에서 바꿀 수 있고, 설정을 불러오기 전에는 이 값을 쓴다 (서버 settings_store와 같은 값)
const EVENT_DEFAULT_START = "09:00";  // 월간 보기에서 날짜를 눌렀을 때의 시작 시각
const EVENT_DEFAULT_MINUTES = 60;     // 새 일정의 길이(분)

// 빈 날짜/시간 칸을 클릭했을 때: 새 일정 추가 창을 연다. info.date는 클릭한 칸의 시각이다
function openAddDialog(info) {
    const date = info.date;
    const minutes = settings.eventDefaultMinutes || EVENT_DEFAULT_MINUTES;
    // 설정의 기본 시작 시각. 종일 일정으로 열 때도 시각 칸에 미리 넣어 두어, 창에서 종일을 끄면 이 시각이 보인다
    const [hour, minute] = (parseTimeText(settings.eventDefaultStart || "") || EVENT_DEFAULT_START).split(":").map(Number);
    let allDay = false;
    let start;
    if (info.view.type === MONTH_VIEW) {
        // 월간 보기: 설정대로 종일 또는 기본 시각에 시작
        allDay = settings.eventDefaultAllDay === true;
        start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute);
    } else if (info.allDay) {
        // 주간/일간 보기 위쪽의 "종일" 줄을 클릭
        allDay = true;
        start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute);
    } else {
        // 주간/일간 보기의 시간 칸: 클릭한 시각부터
        start = date;
    }
    const end = new Date(start.getTime() + minutes * 60 * 1000);  // 시작 + 기본 길이

    showEventDialog({
        title: "",
        allDay: allDay,
        startDate: toDateText(start),
        startTime: toTimeText(start),
        endDate: toDateText(end),
        endTime: toTimeText(end),
    });
}

// 일정을 클릭했을 때: 그 일정의 값으로 채운 수정 창을 연다
function openEditDialog(info) {
    const event = info.event;
    // 저장을 기다리지 않고 먼저 그린 새 일정은 아직 Google에 없어서 고칠 수 없다
    if (event.extendedProps.saving) {
        showToast("아직 저장하는 중입니다. 잠시 뒤 다시 눌러 주세요.");
        return;
    }
    // 공휴일 캘린더처럼 쓸 수 없는 캘린더의 일정은 수정 창을 열지 않는다
    if (!event.extendedProps.canEdit) {
        showToast("이 캘린더의 일정은 수정할 수 없습니다.");
        return;
    }

    let endDate;
    let endTime;
    if (event.allDay) {
        // 종일 일정의 end는 "포함하지 않는 날짜"다. 화면에는 마지막 날을 보여주려고 하루를 뺀다
        endDate = event.end ? toDateText(addDays(event.end, -1)) : toDateText(event.start);
        endTime = "10:00";
    } else {
        const end = event.end || new Date(event.start.getTime() + 60 * 60 * 1000);
        endDate = toDateText(end);
        endTime = toTimeText(end);
    }

    showEventDialog({
        event: event,
        title: event.title,
        calendarId: event.extendedProps.calendarId,
        description: event.extendedProps.description,
        allDay: event.allDay,
        startDate: toDateText(event.start),
        startTime: event.allDay ? "09:00" : toTimeText(event.start),
        endDate: endDate,
        endTime: endTime,
    });
}

// 입력 창의 칸들을 읽어서 서버에 보낼 {allDay, start, end}로 만든다. 잘못됐으면 Error를 던진다
function readTimeFields() {
    const startDate = eventStartDate.value;
    const endDate = eventEndDate.value;
    if (!startDate || !endDate) {
        throw new Error("날짜를 입력하세요.");
    }

    if (eventAllDayCheckbox.checked) {
        if (endDate < startDate) {
            throw new Error("끝 날짜가 시작 날짜보다 빠릅니다.");
        }
        // 화면의 끝 날짜는 마지막 날이고, Google은 "포함하지 않는 날짜"를 원하므로 하루를 더한다
        return { allDay: true, start: startDate, end: addDaysToText(endDate, 1) };
    }

    // 칸에 쓴 글자를 "14:30" 모양으로 읽는다 (칸을 떠나기 전에 바로 저장 버튼을 눌러도 안전하도록 여기서도 한 번 더 읽는다)
    const startTime = normalizeTimeInput(eventStartTime);
    const endTime = normalizeTimeInput(eventEndTime);
    if (!eventStartTime.value.trim() || !eventEndTime.value.trim()) {
        throw new Error("시간을 입력하세요.");
    }
    if (!startTime || !endTime) {
        throw new Error("시간을 읽을 수 없습니다. 14:30 처럼 적어 주세요.");
    }
    const start = startDate + "T" + startTime;
    const end = endDate + "T" + endTime;
    // 같은 형식의 글자끼리는 글자 순서가 곧 시간 순서라서 그대로 비교할 수 있다
    if (end <= start) {
        throw new Error("끝 시간이 시작 시간보다 늦어야 합니다.");
    }
    return { allDay: false, start: start, end: end };
}

// ---------- 새 일정을 저장 전에 먼저 그리기 (docs/review-2026-11.md의 N26 ②) ----------
// 새 일정(붙여넣기, 일정 추가 창)은 Google 저장(0.4~1.4초)을 기다리지 않고 달력에 먼저 그린다.
// 일정 번호를 화면이 미리 정해서 서버에 보내므로, 먼저 그린 일정과 저장된 일정의 번호가 같다.
// 그래서 다시 불러온 일정이 도착하면 먼저 그린 것을 빼고 서버 것이 그 자리를 이어받는다 (깜빡이거나 두 개로 보이지 않는다).
// 저장하는 동안은 흐리게 보이고 누르거나 끌 수 없다(아직 Google에 없어서 고칠 수 없다). 실패하면 지운다.

// Google 일정 번호로 쓸 글자 32개(0-9, a-f)를 무작위로 만든다. Google은 영문 소문자와 숫자로 된 번호를 받는다
function newEventId() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, function (b) {
        return b.toString(16).padStart(2, "0");
    }).join("");
}

// 새 일정을 달력에 먼저 그리고 Google에 저장한다. body는 POST /api/events에 보낼 내용이다(번호는 여기서 붙인다).
// 저장에 실패하면 먼저 그린 일정을 지우고 오류를 던진다
async function createEventDrawnFirst(body) {
    body.id = newEventId();
    const color = (editableCalendars.find(function (cal) {
        return cal.id === body.calendarId;
    }) || {}).color;
    const event = calendar.addEvent({
        id: body.id,
        title: body.title,
        start: body.start,
        end: body.end,
        allDay: body.allDay,
        color: color,
        // 서버가 보내는 일정과 같은 값들 (툴팁, 복사, 캘린더 숨기기가 그대로 동작하게)
        calendarId: body.calendarId,
        canEdit: true,
        description: body.description,
        saving: true,                 // 저장하는 중: 누르면 안내만 한다 (openEditDialog)
        editable: false,              // 저장하는 중에는 끌 수 없다
        classNames: ["event-saving"], // 흐리게 보인다 (style.css)
        display: hiddenCalendarIds.has(body.calendarId) ? "none" : "auto",
    });
    drawnBeforeSave.set(body.id, { event: event, savedAt: null });

    try {
        await sendRequest("/api/events", "POST", body);
    } catch (error) {
        const entry = drawnBeforeSave.get(body.id);
        if (entry) {
            entry.event.remove();
            drawnBeforeSave.delete(body.id);
        }
        throw error;
    }

    // 저장이 끝났다. 서버 것이 이어받기 전이라도 평소 일정처럼 보이고 누를 수 있게 한다 (번호가 같아서 고쳐도 된다)
    const entry = drawnBeforeSave.get(body.id);
    if (entry) {
        entry.savedAt = Date.now();
        entry.event.setExtendedProp("saving", false);
        entry.event.setProp("editable", true);
        entry.event.setProp("classNames", []);
    }
    calendar.refetchEvents();  // 서버의 일정이 같은 번호로 이어받는다 (서버 기억에서 바로 와서 빠르다)
}

// 달력이 일정을 새로 받을 때(위 events 함수) 부른다. 먼저 그린 일정을 언제 빼는지 정한다:
//  - 서버에서 같은 번호가 왔으면 뺀다. 서버 것이 그 자리를 이어받는다
//  - 저장이 끝난 뒤에 시작한 불러오기인데 그 기간에 있어야 할 일정이 안 왔으면(그사이 다른 곳에서 지움) 뺀다
//  - 아직 저장 중이면 그대로 둔다 (15초마다 다시 불러와도 사라지지 않는다)
function takeOverDrawnEvents(serverEvents, rangeStart, rangeEnd, fetchStarted) {
    if (drawnBeforeSave.size === 0) {
        return;
    }
    const arrived = new Set(serverEvents.map(function (event) {
        return event.id;
    }));
    drawnBeforeSave.forEach(function (entry, eventId) {
        const event = entry.event;
        const inRange = event.start < rangeEnd && (event.end || event.start) > rangeStart;
        if (arrived.has(eventId) || (entry.savedAt !== null && fetchStarted > entry.savedAt && inRange)) {
            event.remove();
            drawnBeforeSave.delete(eventId);
        }
    });
}

// 저장/삭제 중에는 버튼을 눌러도 반응하지 않게 해서 중복 요청을 막는다
function setDialogBusy(busy) {
    eventSaveButton.disabled = busy;
    eventDeleteButton.disabled = busy;
    eventCancelButton.disabled = busy;
}

// 저장 버튼: 추가면 POST, 수정이면 PATCH를 보낸다
async function saveEvent() {
    const title = eventTitleInput.value.trim();
    if (!title) {
        eventError.textContent = "제목을 입력하세요.";
        return;
    }

    try {
        const timeFields = readTimeFields();
        setDialogBusy(true);
        eventError.textContent = "저장하는 중...";

        if (editingEvent) {
            const body = {
                calendarId: editingEvent.extendedProps.calendarId,
                title: title,
                ...timeFields,
            };
            // 메모는 창을 연 뒤 고쳤을 때만 보낸다. 다 지웠으면 빈 글자("")를 보내서 메모를 지운다
            if (eventMemoInput.value.trim() !== eventMemoInitial) {
                body.description = eventMemoInput.value.trim();
            }
            // 다른 캘린더를 골랐으면 서버가 내용을 고친 뒤 그 캘린더로 옮긴다
            const moved = eventCalendarSelect.value && eventCalendarSelect.value !== editingEvent.extendedProps.calendarId;
            if (moved) {
                body.destinationCalendarId = eventCalendarSelect.value;
            }
            await sendRequest("/api/events/" + encodeURIComponent(editingEvent.id), "PATCH", body);
            if (moved) {
                showToast("'" + title + "' 일정을 '" + eventCalendarSelect.selectedOptions[0].textContent + "' 캘린더로 옮겼습니다");
            }
        } else {
            const body = {
                calendarId: eventCalendarSelect.value,
                title: title,
                ...timeFields,
            };
            if (eventMemoInput.value.trim()) {
                body.description = eventMemoInput.value.trim();
            }
            // 새 일정은 저장을 기다리지 않는다: 창을 바로 닫고 달력에 먼저 그린다 (위 "새 일정을 저장 전에 먼저 그리기").
            // 저장에 실패하면 쓴 내용 그대로 창을 다시 열어서, 예전처럼 고쳐서 다시 저장할 수 있게 한다
            const typed = {
                title: eventTitleInput.value,
                description: eventMemoInput.value,
                calendarId: eventCalendarSelect.value,
                allDay: eventAllDayCheckbox.checked,
                startDate: eventStartDate.value,
                startTime: eventStartTime.value,
                endDate: eventEndDate.value,
                endTime: eventEndTime.value,
            };
            eventDialog.close();
            createEventDrawnFirst(body).then(reloadTimelineIfVisible, function (error) {
                if (eventDialog.open) {
                    // 그사이 다른 일정 창을 열었으면 그 창을 덮지 않고 알리기만 한다
                    showToast("'" + typed.title + "' 일정을 추가하지 못했습니다: " + error.message);
                    return;
                }
                showEventDialog(typed);
                eventError.textContent = error.message;
            });
            return;
        }

        eventDialog.close();
        calendar.refetchEvents();  // Google에서 일정을 다시 불러와서 화면을 맞춘다
        reloadTimelineIfVisible();  // 오늘 탭의 시간표에서 연 창이었다면 시간표도 새 내용으로
    } catch (error) {
        // 실패하면 창을 닫지 않고 이유를 보여준다. 입력한 내용이 남아 있어서 다시 시도할 수 있다
        eventError.textContent = error.message;
    } finally {
        setDialogBusy(false);
    }
}

// 삭제 버튼: 실수를 막기 위해 두 번 눌러야 지워진다
async function deleteEvent() {
    if (!deleteArmed) {
        deleteArmed = true;
        eventDeleteButton.textContent = "정말 삭제? (한 번 더)";
        return;
    }

    try {
        setDialogBusy(true);
        eventError.textContent = "삭제하는 중...";
        await sendRequest(
            "/api/events/" + encodeURIComponent(editingEvent.id) +
            "?calendarId=" + encodeURIComponent(editingEvent.extendedProps.calendarId),
            "DELETE"
        );
        eventDialog.close();
        calendar.refetchEvents();
        reloadTimelineIfVisible();
    } catch (error) {
        eventError.textContent = error.message;
    } finally {
        setDialogBusy(false);
    }
}

eventSaveButton.addEventListener("click", saveEvent);
eventDeleteButton.addEventListener("click", deleteEvent);
eventCancelButton.addEventListener("click", function () {
    eventDialog.close();
});
// 일정 창에서 Enter를 누르면:
//  - 제목 칸: 일정을 저장하고 창을 닫는다 (다른 입력 창들과 같다)
//  - 시간 칸: 그 시간을 확정하고 타이핑 모드에서 나온다 (시간칸 자신의 처리. 위의 setupTimeField)
//  - 날짜 칸: 마찬가지로 입력을 확정하고 타이핑 모드에서 나온다
//  - 버튼, 선택 칸(캘린더)에서: 그 버튼/선택 칸 본래의 동작
//  - 그 밖에, 어느 칸에서도 타이핑하고 있지 않을 때(종일 체크 뒤나 빈 곳 등): 일정을 저장하고 창을 닫는다
// 그래서 "시간 입력 → Enter(확정) → Enter(저장)"으로 이어진다.
// 한글을 조합하는 중의 Enter는 글자를 확정하는 키라서 건드리지 않는다 (제목의 마지막 글자를 확정하다가 저장돼 버리지 않게)
document.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" || e.isComposing || e.repeat || !eventDialog.open) {
        return;
    }
    const target = e.target;
    if (target.closest && target.closest(".time-field")) {
        return;  // 시간칸과 시계 아이콘은 자기 처리가 있다
    }
    if (["BUTTON", "SELECT", "TEXTAREA"].includes(target.tagName)) {
        return;
    }
    e.preventDefault();
    if (target.tagName === "INPUT" && target.type === "date") {
        target.blur();  // 날짜 입력을 확정하고 타이핑 모드에서 나온다
        return;
    }
    if (!eventSaveButton.disabled) {  // 저장/삭제 요청이 진행 중일 때 Enter를 또 눌러도 중복으로 저장하지 않는다
        saveEvent();
    }
});

// 일정을 드래그로 옮기거나 끝을 늘렸을 때: 바뀐 시간을 Google에 PATCH로 보낸다.
// FullCalendar는 이미 화면에서 일정을 옮겨둔 상태이므로, 실패하면 info.revert()로 되돌린다
async function saveEventTime(info) {
    const event = info.event;
    let timeFields;
    if (event.allDay) {
        const start = toDateText(event.start);
        // 끝이 없는 종일 일정은 하루짜리다
        const end = event.end ? toDateText(event.end) : addDaysToText(start, 1);
        timeFields = { allDay: true, start: start, end: end };
    } else {
        // 종일 일정을 시간 칸으로 끌어왔을 때처럼 끝이 없으면 1시간짜리로 만든다
        const end = event.end || new Date(event.start.getTime() + 60 * 60 * 1000);
        timeFields = {
            allDay: false,
            start: toDateText(event.start) + "T" + toTimeText(event.start),
            end: toDateText(end) + "T" + toTimeText(end),
        };
    }

    try {
        await sendRequest("/api/events/" + encodeURIComponent(event.id), "PATCH", {
            calendarId: event.extendedProps.calendarId,
            ...timeFields,
        });
    } catch (error) {
        info.revert();  // 일정을 원래 자리로 돌려놓는다
        showToast("일정을 옮기지 못했습니다: " + error.message);
    }
}

// ---------- 일정 복사 / 붙여넣기 ----------

// 마우스가 움직일 때마다, 지금 마우스 아래에 있는 날짜 칸이 어디인지 기억해둔다.
// FullCalendar는 날짜 칸마다 data-date="2026-10-18" 속성을 붙여두므로, 마우스 아래 요소에서
// 가장 가까운 data-date 달린 요소(closest)를 찾으면 된다. 월간/주간/일간 보기 모두 같은 방식이다
document.addEventListener("mouseover", function (e) {
    const cell = e.target.closest("[data-date]");
    hoveredDate = cell ? cell.dataset.date : null;
});

// Ctrl+C: 마우스가 올라가 있는 일정의 내용(제목, 시각, 길이)을 기억해둔다
function copyHoveredEvent() {
    if (!hoveredEvent) {
        return;
    }
    const event = hoveredEvent;

    // 길이를 저장해둔다. 종일 일정은 "며칠", 시간 있는 일정은 "몇 밀리초"
    let days = 1;
    let durationMs = 60 * 60 * 1000;
    if (event.allDay) {
        if (event.end) {
            // 하루는 24시간 = 86400000밀리초. Math.round는 반올림이다
            days = Math.round((event.end - event.start) / 86400000);
        }
    } else if (event.end) {
        durationMs = event.end - event.start;
    }

    copiedEvent = {
        title: event.title,
        description: memoText(event.extendedProps.description),  // 메모도 함께 복사한다 (서식은 빼고 글자만)
        // 쓸 수 없는 캘린더(공휴일 등)의 일정이면 null로 두고, 붙여넣을 때 기본 캘린더를 쓴다
        calendarId: event.extendedProps.canEdit ? event.extendedProps.calendarId : null,
        allDay: event.allDay,
        startTime: event.allDay ? null : toTimeText(event.start),
        days: days,
        durationMs: durationMs,
    };
    showToast("복사했습니다: " + event.title);
}

// Ctrl+V: 마우스가 올라가 있는 날짜 칸에, 복사해둔 일정을 새로 만든다
async function pasteCopiedEvent() {
    if (!copiedEvent) {
        showToast("복사한 일정이 없습니다. 일정 위에 마우스를 올리고 Ctrl+C를 눌러주세요.");
        return;
    }
    if (!hoveredDate) {
        showToast("붙여넣을 날짜 칸 위에 마우스를 올려주세요.");
        return;
    }

    // 붙여넣을 날짜 칸에 맞춰 시작/끝을 계산한다
    let start;
    let end;
    if (copiedEvent.allDay) {
        start = hoveredDate;
        end = addDaysToText(hoveredDate, copiedEvent.days);  // 끝은 "포함하지 않는 날짜"
    } else {
        // 날짜만 바뀌고, 시작 시각과 길이는 원래 그대로다
        const [year, month, day] = hoveredDate.split("-").map(Number);
        const [hour, minute] = copiedEvent.startTime.split(":").map(Number);
        const startDate = new Date(year, month - 1, day, hour, minute);
        const endDate = new Date(startDate.getTime() + copiedEvent.durationMs);
        start = toDateText(startDate) + "T" + toTimeText(startDate);
        end = toDateText(endDate) + "T" + toTimeText(endDate);
    }

    const body = {
        calendarId: copiedEvent.calendarId || defaultCalendarId,
        title: copiedEvent.title,
        allDay: copiedEvent.allDay,
        start: start,
        end: end,
    };
    if (copiedEvent.description) {
        body.description = copiedEvent.description;
    }
    // 저장을 기다리지 않고 달력에 먼저 그린다. 앞의 붙여넣기가 저장 중이어도 바로 이어서 붙여넣을 수 있다
    // (예전에는 앞 저장이 끝날 때까지 Ctrl+V를 말없이 무시했다. 키를 꾹 눌러 반복되는 것은 아래 keydown이 막는다)
    try {
        await createEventDrawnFirst(body);
        showToast("붙여넣었습니다: " + body.title);
    } catch (error) {
        showToast("붙여넣지 못했습니다: " + error.message);
    }
}

// 키보드를 눌렀을 때: Ctrl+C / Ctrl+V면 위의 복사/붙여넣기를 실행한다
document.addEventListener("keydown", function (e) {
    // 창이 하나라도 열려 있거나 글자 입력 칸에 커서가 있으면, 그 칸의 평소 복사/붙여넣기가 우선이다.
    // (예전에는 일정 창만 봤다. 아침 정리 창은 마우스가 일정 위에 있을 때 저절로 뜰 수 있어서, 창 뒤의 일정이 복사·붙여넣기되지 않게 모든 창을 본다)
    // (서식 칸(isContentEditable, 하루 메모)도 글자 입력 칸으로 본다. 하루 메모는 오늘 탭에 있어서 지금은 겹칠 일이 없지만, 칸이 늘어도 안전하게)
    if (document.querySelector("dialog[open]") || ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName) || document.activeElement.isContentEditable) {
        return;
    }
    // 캘린더 탭이 아닌 곳에서는 동작하지 않는다
    if (!document.getElementById("calendar").classList.contains("active")) {
        return;
    }

    if (e.ctrlKey && e.key.toLowerCase() === "c") {
        copyHoveredEvent();
    } else if (e.ctrlKey && e.key.toLowerCase() === "v" && !e.repeat) {
        // e.repeat: 키를 꾹 누르고 있어서 저절로 반복된 입력. 같은 일정이 여러 개 생기지 않게 무시한다
        pasteCopiedEvent();
    }
});

// ---------- 키보드 화살표로 이동 ----------

// 화살표 키를 "이동"으로 쓰면 안 되는 상황인가? 글자를 쓰는 칸, 선택 칸, 슬라이더 등은 화살표를 자기 용도로 쓰므로 건드리지 않는다.
// 체크박스와 버튼은 화살표를 쓰지 않으니, 방금 클릭해서 포커스가 남아 있어도 이동할 수 있게 허용한다
function arrowKeysBelongToElement() {
    // 일정 창, 프로젝트 창처럼 모달 창이 열려 있으면 화면 뒤의 달력은 움직이지 않는다
    if (document.querySelector("dialog[open]")) {
        return true;
    }
    const element = document.activeElement;
    if (!element || element === document.body) {
        return false;
    }
    if (element.tagName === "INPUT") {
        return element.type !== "checkbox";
    }
    return element.tagName === "SELECT" || element.tagName === "TEXTAREA" || element.isContentEditable;
}

// ←/→: 캘린더 탭에서는 이전/다음 달(주간 보기면 주, 일간 보기면 일), 오늘 탭에서는 전날/다음 날
document.addEventListener("keydown", function (e) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") {
        return;
    }
    // Ctrl, Alt, Shift, Win과 함께 누른 조합은 다른 용도(글자 단위 이동, 윈도우 단축키 등)이므로 건드리지 않는다
    if (e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) {
        return;
    }
    if (arrowKeysBelongToElement()) {
        return;
    }

    const goingBack = e.key === "ArrowLeft";
    if (document.getElementById("calendar").classList.contains("active")) {
        // prev()/next()는 FullCalendar가 지금 보기(월간/주간/일간)에 맞는 만큼 움직여준다
        if (goingBack) {
            calendar.prev();
        } else {
            calendar.next();
        }
    } else if (document.getElementById("today").classList.contains("active")) {
        (goingBack ? dayPrevButton : dayNextButton).click();
    } else {
        return;  // 프로젝트, 설정 탭에서는 아무것도 하지 않는다
    }
    e.preventDefault();  // 화면이 가로로 스크롤되는 등 브라우저의 기본 동작을 막는다
});

// ---------- 오늘 탭 ----------

const todayTitle = document.getElementById("today-title");
const todayTasksList = document.getElementById("today-tasks");
const overdueSection = document.getElementById("overdue-section");
const overdueTasksList = document.getElementById("overdue-tasks");
const taskInput = document.getElementById("task-input");
const taskAddButton = document.getElementById("task-add-button");
const taskProjectSelect = document.getElementById("task-project");
const tasksHeading = document.getElementById("tasks-heading");
const tasksTotal = document.getElementById("tasks-total");  // 제목 옆 "· 총 1시간 30분 남음" (loadTodayTasks가 채운다)
const dayPrevButton = document.getElementById("day-prev");
const dayNextButton = document.getElementById("day-next");
const dayTodayButton = document.getElementById("day-today");
const tasksColumn = document.getElementById("tasks-column");
const inboxColumn = document.getElementById("inbox-column");
const inboxList = document.getElementById("inbox-tasks");
const inboxInput = document.getElementById("inbox-input");
const inboxAddButton = document.getElementById("inbox-add-button");
const inboxCount = document.getElementById("inbox-count");

// 진짜 오늘 날짜("2026-10-19"). 탭을 열 때마다 새로 구한다. 켜둔 채 자정을 넘길 수도 있기 때문이다
let todayText = toDateText(new Date());
// 지금 화면이 보여주는 날짜. 탭을 처음 열면 오늘이고, ◀ ▶로 바꿀 수 있다. 일정, 할 일, 새 할 일 추가가 모두 이 날짜를 따른다
let viewedDate = todayText;
// 달력에서 할 일 요약을 눌러 "이 날짜로 오늘 탭을 열어 달라"고 했을 때, 탭이 열리면서 그 날짜를 보여주도록 잠깐 담아 두는 곳
let pendingTodayDate = null;

// 오늘 탭을 열고 dateText(예: "2026-10-25")의 일정과 할 일을 보여준다
function openTodayOn(dateText) {
    pendingTodayDate = dateText;
    document.querySelector("[data-tab=today]").click();
}

// 목록(<ul>)에 "내용이 없을 때" 보여줄 회색 안내 문장 한 줄을 넣는다
function showEmptyMessage(listElement, message) {
    const item = document.createElement("li");
    item.className = "today-empty";
    item.textContent = message;
    listElement.appendChild(item);
}

// ----- 시간표 (오늘 탭 왼쪽) -----
// 그날의 Google 일정(옅은 색 블록)과 "내 계획"(점선 블록)을 24시간 눈금 위에 놓는다. 지금 보고 있는 날짜(viewedDate)를 따라간다.
//  - 일정은 /api/events에서, 계획은 /api/time-blocks에서 받는다. 계획은 내 컴퓨터에만 저장하고 Google에는 보내지 않는다.
//  - 일정과 계획이 겹치면 폭을 나눠 나란히 놓는다(layoutOverlaps).
//  - 빈 곳을 끌면 그 시간만큼의 계획이 만들어지고(한 번 누르기만 하면 30분), 제목을 적고 Enter를 누르면 저장된다.
//  - 계획 블록은 끌어서 옮기고, 아래쪽 끝을 끌어서 길이를 바꾼다. 15분 단위로 맞춰진다.
//  - 오늘 할 일(또는 할 일 목록)의 할 일을 시간표로 끌어다 놓으면 그 할 일과 연결된 계획이 만들어진다.
//  - 블록을 누르면 작은 창이 뜬다. 일정이면 메모를 바로 쓰고(Enter 저장, Shift+Enter 줄바꿈), 계획이면 제목을 고치거나 지운다.
// 달력(FullCalendar)을 쓰지 않고 직접 만든 이유: 일정과 계획을 한 화면에 섞어 겹침까지 배치해야 하고,
// 할 일 끌어다 놓기가 이미 있는 포인터 이벤트 방식(beginTaskDrag)과 한 몸으로 움직여야 해서다.

// 시간표 확대/축소: 터치패드에서 두 손가락을 벌리거나 오므리면(브라우저에는 Ctrl+휠로 전달된다), 또는 [+] [−] 버튼으로 시간표를 늘이고 줄인다.
// 한 시간의 세로 길이가 커질수록 블록을 더 잘게 맞출 수 있어서, 충분히 확대하면 5분 단위, 그보다 작으면 15분 단위로 맞춰진다.
const TL_HOUR_MIN = 36;          // 가장 축소했을 때 한 시간의 세로 길이(px). 서버(settings_store.py)와 같은 값
const TL_HOUR_MAX = 160;         // 가장 확대했을 때. 서버와 같은 값
const TL_HOUR_DEFAULT = 64;      // 처음 값 (처음에 42px로 만들었는데 사용자가 너무 작다고 해서 키웠다). 서버와 같은 값
const TL_FINE_HOUR_PX = 120;     // 이만큼 확대하면 5분 단위로 맞춘다 (5분이 10px 이상이 되는 크기)
const TL_HALF_LINES_PX = 84;     // 이만큼 확대하면 30분 눈금(옅은 줄과 글자)도 보여준다
const TL_QUARTER_LINES_PX = 120; // 이만큼 확대하면 15분 줄도 보여준다
const TL_SCROLL_PAD = 10;        // .tl-scroll의 위쪽 안쪽 여백(px). style.css와 같은 값
let tlHourPx = TL_HOUR_DEFAULT;  // 지금 한 시간의 세로 길이(px). 두 손가락 동작은 조금씩 변하므로 소수일 수 있다

const TL_DEFAULT_LENGTH = 60;    // 걸리는 시간을 안 정한 할 일을 시간표에 넣을 때의 길이(분)의 처음 값. 설정 탭에서 바꾼 값(settings.planDefaultMinutes)이 있으면 그걸 쓴다(taskPlanLength). 서버 settings_store와 같은 값
const TL_CLICK_LENGTH = 30;      // 빈 곳을 한 번 눌렀을 때 만들어지는 길이(분)
const TL_CREATE_START_STEP = 5;  // 새 계획을 누르거나 끌기 시작한 자리를 맞추는 단위(분). 확대 정도와 관계없이 같다
const TL_DAY_MIN = 24 * 60;      // 하루의 분
const TL_MIN_PLAN_LENGTH = 5;    // 계획의 가장 짧은 길이(분). 서버(app.py의 TIME_BLOCK_MIN_LENGTH)와 같은 값
const TL_MIN_VISIBLE_PX = 16;    // 아주 짧은 블록도 눌러 볼 수 있게 보장하는 최소 높이(px). 기본 확대(64px/시간)에서 15분이 딱 이 높이다
// 블록 글자의 비율들 (style.css의 .tl-block, .tl-time과 같은 값). 설정 탭의 "글자 크기"가 바뀌면 두 줄에 필요한 높이도 바뀌므로
// 고정된 px 대신 지금 글자 크기에서 계산한다(fitBlockText). 기본 글자(16px)에서 두 줄은 약 44px, 사용자의 14px에서는 약 40px이다
const TL_BLOCK_FONT_RATIO = 0.9;   // 블록 글자 = 오늘 탭 글자의 0.9배
const TL_LINE_RATIO = 1.3;         // 블록의 줄 높이(line-height) = 글자의 1.3배
const TL_TIME_FONT_RATIO = 0.88;   // 시간 글자 = 블록 글자의 0.88배
const TL_BLOCK_EDGE_PX = 9;        // 블록의 위아래 여백(3px씩)과 계획의 점선 테두리(1.5px씩)를 더한 값
const TL_SHORT_PER_FONT = 5 / 3;   // 블록 높이가 블록 글자의 이 배(기본 글자 14.4px에서 24px)보다 작으면 글자를 줄인다
const TL_SMALLEST_FONT_PX = 11.52; // 짧은 블록에서 줄인 글자의 하한(px). 기본 글자(14.4px)의 80%다. 글자 크기 설정이 커도 16px 블록에 한 줄이 들어가게 한다

const timelineScroll = document.getElementById("timeline-scroll");
const timelineEl = document.getElementById("timeline");
const timelineLabels = document.getElementById("timeline-labels");
const timelineGrid = document.getElementById("timeline-grid");
const timelineAllDay = document.getElementById("timeline-allday");
const timelineZoomIn = document.getElementById("tl-zoom-in");
const timelineZoomOut = document.getElementById("tl-zoom-out");
const timelineSnapLabel = document.getElementById("tl-snap");

// 블록을 만들고 옮길 때 맞추는 단위(분)이자 끌어서 줄일 수 있는 가장 짧은 길이. 확대한 정도에 따라 5분 또는 15분이다
function snapStep() {
    return tlHourPx >= TL_FINE_HOUR_PX ? 5 : 15;
}

// 시간 눈금 글자를 만든다. 한 시간마다 있고, 충분히 확대하면 30분마다 작은 글자도 붙는다. 확대 정도가 바뀔 때마다 다시 만든다
function buildTimelineLabels() {
    timelineLabels.replaceChildren();
    function addLabel(min, minor) {
        const label = document.createElement("span");
        label.textContent = minToText(min);
        label.style.top = (min / 60 * tlHourPx) + "px";
        if (minor) {
            label.className = "tl-label-minor";
        }
        timelineLabels.appendChild(label);
    }
    for (let hour = 0; hour <= 24; hour++) {
        addLabel(hour * 60, false);
        if (hour < 24 && tlHourPx >= TL_HALF_LINES_PX) {
            addLabel(hour * 60 + 30, true);
        }
    }
}

// 지금 시간표가 보여주는 내용. date는 이 내용이 어느 날짜의 것인지, request는 가장 최근 요청의 번호(늦게 온 옛 응답을 버리려는 것)다.
// plansRequest는 계획을 받는 요청(loadTimeline과 reloadPlans 둘 다)의 번호다. 일정이 느려서 loadTimeline이 늦게 끝나면,
// 그 사이 reloadPlans가 받은 더 새 계획을 loadTimeline이 시작할 때 받은 옛 계획으로 덮지 않게 한다.
// renderDeferred는 끄는 동안 미뤄 둔 다시 그리기가 있다는 표시다(끌기가 끝나면 그린다)
const timeline = { date: null, events: [], plans: [], eventsFailed: false, needScroll: false, request: 0, plansRequest: 0, renderDeferred: false };
let timelineDrag = null;        // 끄는 중에만 값이 있다
let timelinePopover = null;     // 블록을 눌러 연 작은 창이 있으면 { el, key, onClose }
const EVENT_MEMO_SAVE_DELAY_MS = 1500;
const EVENT_MEMO_MAX = 8000;    // 서버(app.py의 EVENT_DESCRIPTION_MAX)와 같은 값
let pendingEventMemoSaves = 0;  // 지금 Google에 보내는 중인 메모 저장 개수

// ----- 작은 도구들 -----

// 0시부터의 분 → "16:30" (1440분은 "24:00")
function minToText(min) {
    return pad(Math.floor(min / 60)) + ":" + pad(min % 60);
}

// 길이(분) → "1시간 30분"
function durationText(min) {
    const hours = Math.floor(min / 60);
    const minutes = min % 60;
    return (hours ? hours + "시간" : "") + (hours && minutes ? " " : "") + (minutes ? minutes + "분" : "");
}

function clampNumber(value, low, high) {
    return Math.max(low, Math.min(high, value));
}

// 분 → 시간표 안에서의 세로 위치(px)와 그 반대
function minToY(min) {
    return min / 60 * tlHourPx;
}

// 화면의 세로 위치(clientY)가 시간표의 몇 분째를 가리키는지. 스크롤된 만큼은 getBoundingClientRect가 알아서 반영한다
function yToMin(clientY) {
    return (clientY - timelineGrid.getBoundingClientRect().top) / tlHourPx * 60;
}

function floorSnap(min) {
    return Math.floor(min / snapStep()) * snapStep();
}

function ceilSnap(min) {
    return Math.ceil(min / snapStep()) * snapStep();
}

function roundSnap(min) {
    return Math.round(min / snapStep()) * snapStep();
}

// ----- 확대/축소 -----

// 확대 정도(tlHourPx)를 화면에 반영한다: 눈금 간격(CSS 변수), 30분/15분 줄, 눈금 글자, "15분 단위" 표시, 버튼
function applyTimelineZoomVisuals() {
    timelineEl.style.setProperty("--tl-hour", tlHourPx + "px");
    timelineEl.classList.toggle("tl-half", tlHourPx >= TL_HALF_LINES_PX);
    timelineEl.classList.toggle("tl-quarter", tlHourPx >= TL_QUARTER_LINES_PX);
    buildTimelineLabels();
    timelineSnapLabel.textContent = snapStep() + "분 단위";
    timelineZoomIn.disabled = tlHourPx >= TL_HOUR_MAX;
    timelineZoomOut.disabled = tlHourPx <= TL_HOUR_MIN;
}
applyTimelineZoomVisuals();

let timelineZoomSaveTimer = null;

// 한 시간의 길이를 px로 바꾼다. anchorClientY(화면의 세로 위치)가 있으면 그 자리의 시각이 제자리에 있도록 스크롤을 맞춘다
// (손가락을 벌린 자리가 그대로 있고 주변이 늘어나는 것처럼 보이게). save가 true면 확대 정도를 설정에 저장한다
function setTimelineZoom(px, anchorClientY, save) {
    const next = clampNumber(px, TL_HOUR_MIN, TL_HOUR_MAX);
    if (next === tlHourPx) {
        return;
    }
    closeTimelinePopover();
    const anchorMin = anchorClientY === undefined ? null : yToMin(anchorClientY);
    tlHourPx = next;
    applyTimelineZoomVisuals();
    renderTimeline();  // 블록의 위치와 크기를 새 눈금에 맞춰 다시 그린다
    if (anchorMin !== null) {
        const offset = anchorClientY - timelineScroll.getBoundingClientRect().top - TL_SCROLL_PAD;
        timelineScroll.scrollTop = minToY(anchorMin) - offset;
    }
    if (save) {
        // 두 손가락 동작은 이벤트가 쏟아지므로, 멈추고 0.6초 뒤에 한 번만 저장한다
        clearTimeout(timelineZoomSaveTimer);
        timelineZoomSaveTimer = setTimeout(function () {
            settings.timelineHourPx = Math.round(tlHourPx);
            saveSettings();
        }, 600);
    }
}

// 시간표 위에서 Ctrl+휠(터치패드의 두 손가락 벌리기/오므리기): 확대/축소. 마우스 휠은 한 칸에 deltaY가 100쯤 와서 너무 크게 변하므로 ±30으로 제한한다.
// 끄는 중에는 무시한다(끌던 블록의 위치가 어긋나지 않게). Ctrl 없이 굴리면 평소처럼 스크롤된다
timelineScroll.addEventListener("wheel", function (e) {
    if (!e.ctrlKey) {
        return;
    }
    e.preventDefault();  // 앱 전체가 확대되는 브라우저의 기본 동작을 막는다
    if (timelineDrag) {
        return;
    }
    const delta = clampNumber(e.deltaY, -30, 30);
    setTimelineZoom(tlHourPx * Math.exp(-delta * 0.008), e.clientY, true);
}, { passive: false });

// [+] [−] 버튼: 한 번에 25%씩. 보이는 영역의 한가운데를 기준으로 늘이고 줄인다
function zoomTimelineByButton(factor) {
    const rect = timelineScroll.getBoundingClientRect();
    setTimelineZoom(tlHourPx * factor, rect.top + rect.height / 2, true);
}
timelineZoomIn.addEventListener("click", function () {
    zoomTimelineByButton(1.25);
});
timelineZoomOut.addEventListener("click", function () {
    zoomTimelineByButton(0.8);
});

// 저장해 둔 확대 정도를 불러온다. 프로그램을 켠 뒤 처음 오늘 탭을 열 때 한 번만 한다
// (탭을 열 때마다 하면, 방금 확대하고 저장이 끝나기 전에 탭을 옮겼을 때 옛 값으로 되돌아간다)
let timelineZoomLoaded = false;
function loadTimelineZoom() {
    if (timelineZoomLoaded) {
        return;
    }
    timelineZoomLoaded = true;
    const saved = settings.timelineHourPx;
    if (typeof saved === "number") {
        setTimelineZoom(saved, undefined, false);
    }
}

// "2026-10-28" → 이 컴퓨터 시간대의 그날 0시 (new Date("2026-10-28")은 UTC로 읽혀 하루 어긋날 수 있어서 직접 만든다)
function dateFromText(text) {
    const [year, month, day] = text.split("-").map(Number);
    return new Date(year, month - 1, day);
}

// 시간 있는 일정을 그날 0시부터의 (시작, 끝) 분으로 바꾼다. 하루를 넘나드는 일정은 그날 안으로 잘라서 본다
function eventMinutes(event, dateText) {
    const dayStart = dateFromText(dateText).getTime();
    const start = Math.round((new Date(event.start).getTime() - dayStart) / 60000);
    const end = Math.round((new Date(event.end).getTime() - dayStart) / 60000);
    return { start: clampNumber(start, 0, TL_DAY_MIN), end: clampNumber(end, 0, TL_DAY_MIN) };
}

// Google 일정 데이터를 일정 수정 창(openEditDialog)이 알아보는 모양(FullCalendar의 일정 객체와 같은 이름들)으로 바꿔 준다
function eventAsCalendarEvent(event) {
    const allDay = event.start.length === 10;
    return {
        id: event.id,
        title: event.title,
        allDay: allDay,
        start: allDay ? dateFromText(event.start) : new Date(event.start),
        end: allDay ? dateFromText(event.end) : new Date(event.end),
        extendedProps: { calendarId: event.calendarId, canEdit: event.canEdit, description: event.description },
    };
}

// ----- 겹침 배치 -----
// 시간이 겹치는 블록들을 한 묶음으로 보고, 묶음 안에서 겹치지 않게 칸(열)을 나눠 준다.
// 예: 둘이 겹치면 각각 폭의 절반, 셋이 한꺼번에 겹치면 3분의 1. 겹치지 않는 블록은 폭을 다 쓴다.
// 각 item에 col(몇 번째 칸)과 cols(그 묶음이 몇 칸으로 나뉘는지)을 채워 넣는다.
// "겹친다"의 기준은 시간이 아니라 **실제로 화면에 그려지는 크기**다. 19:15에 끝나는 블록과 19:15에 시작하는 블록은 붙어서 나란히 이어지고(분할하지 않는다),
// 짧은 블록은 최소 높이(TL_MIN_VISIBLE_PX)로 그려지므로 그 높이만큼은 차지하는 것으로 본다(그래야 그 아래 블록이 짧은 블록의 글자를 가리지 않는다).
// 확대/축소하면 같은 5분도 그려지는 높이가 달라지므로, 시간표를 다시 그릴 때마다 지금 크기로 계산한다.
// (처음에는 글자 크기를 신경 쓰느라 "짧은 블록은 무조건 30분으로 본다"고 했는데, 그러면 10분 떨어진 블록까지 분할돼서 너무 널널했다)
function layoutOverlaps(items) {
    const minVisibleMin = TL_MIN_VISIBLE_PX / tlHourPx * 60;  // 최소 높이를 분으로 바꾼 값
    items.forEach(function (item) {
        item.layoutEnd = Math.max(item.end, item.start + minVisibleMin);
    });
    items.sort(function (a, b) {
        return a.start - b.start || b.end - a.end;
    });

    let cluster = [];
    let clusterEnd = -1;
    let columnEnds = [];  // 각 칸이 마지막으로 차지한 끝 시각
    function closeCluster() {
        cluster.forEach(function (item) {
            item.cols = columnEnds.length;
        });
    }
    items.forEach(function (item) {
        if (item.start >= clusterEnd) {  // 앞 묶음과 이어지지 않으면 새 묶음을 시작한다
            closeCluster();
            cluster = [];
            columnEnds = [];
        }
        let column = columnEnds.findIndex(function (end) {
            return end <= item.start;
        });
        if (column === -1) {
            column = columnEnds.length;
            columnEnds.push(0);
        }
        columnEnds[column] = item.layoutEnd;
        item.col = column;
        cluster.push(item);
        clusterEnd = Math.max(clusterEnd, item.layoutEnd);
    });
    closeCluster();
}

// 블록 글자 한 개의 크기(px). 설정 탭의 "글자 크기"를 따르는 시간표의 글자 크기에서 구한다.
// getComputedStyle = 브라우저가 CSS를 모두 적용한 뒤의 실제 값을 읽는 함수다 (오늘 탭이 숨어 있어도 글자 크기는 읽힌다)
function blockFontPx() {
    return (parseFloat(getComputedStyle(timelineGrid).fontSize) || 16) * TL_BLOCK_FONT_RATIO;
}

// 블록 높이에 맞춰 글자 배치를 정한다. 블록을 그릴 때, 확대/축소할 때, 길이를 끄는 동안 매번 부른다.
// 1) 글자 크기: 블록이 짧으면(5분처럼 짧은 시간이거나 많이 축소했을 때) 제목이 블록 밖으로 잘리지 않도록
//    높이에 비례해 줄이되 최소 80%까지만 줄인다(많이 줄이면 안 읽힌다). 단 글자 크기 설정이 커서 80%도 11.5px보다 크면 11.5px까지 줄인다.
//    시간 글자도 같은 비율로 함께 작아진다. 아주 짧으면 위아래 여백과 줄 간격도 줄인다
// 2) 시간 위치: 제목과 시간 두 줄이 들어가면 시간을 제목 아래에 두고, 안 들어가면 제목 옆에 한 줄로 붙인다(tl-one-line)
// 3) 제목 줄 수: 두 줄 모양에서 제목이 길어 여러 줄로 넘어가면 시간이 아래로 밀려 잘린다. 시간 자리를 남기고 들어가는 줄 수만큼만 보여준다(--tl-lines).
//    블록이 아주 좁아 시간을 숨길 때(style.css의 @container)는 시간 자리까지 제목이 쓴다(--tl-lines-all)
function fitBlockText(element, heightPx) {
    const font = blockFontPx();
    const shortPx = font * TL_SHORT_PER_FONT;
    // 가장 작게 줄이는 비율: 보통은 80%, 글자 크기 설정이 기본보다 커서 80%가 11.52px을 넘으면 11.52px이 되는 비율
    // (0.01은 소수 계산의 아주 작은 오차 때문에 기본 글자에서 80%가 아닌 79.99%가 되는 것을 막는다)
    const smallest = font * 0.8 > TL_SMALLEST_FONT_PX + 0.01 ? TL_SMALLEST_FONT_PX / font : 0.8;
    const scale = clampNumber(heightPx / shortPx, smallest, 1);
    element.style.setProperty("--tl-fs", scale);
    element.classList.toggle("tl-short", heightPx < shortPx);

    const titleLine = font * scale * TL_LINE_RATIO;     // 제목 한 줄의 높이
    const timeLine = titleLine * TL_TIME_FONT_RATIO;    // 시간 한 줄의 높이
    const inside = heightPx - TL_BLOCK_EDGE_PX;          // 여백과 테두리를 뺀 글자 자리
    element.classList.toggle("tl-one-line", inside < titleLine + timeLine);
    element.style.setProperty("--tl-lines", Math.max(1, Math.floor((inside - timeLine) / titleLine)));
    element.style.setProperty("--tl-lines-all", Math.max(1, Math.floor(inside / titleLine)));
}

// 블록의 위치와 크기를 정한다 (세로는 시간, 가로는 겹침 배치)
function placeBlock(element, item) {
    const height = Math.max(minToY(item.end - item.start), TL_MIN_VISIBLE_PX);
    element.style.top = minToY(item.start) + "px";
    element.style.height = height + "px";
    fitBlockText(element, height);
    const width = 100 / (item.cols || 1);
    element.style.left = "calc(" + (item.col || 0) * width + "% + 2px)";
    element.style.width = "calc(" + width + "% - 4px)";
}

// ----- 불러오기와 그리기 -----

// 보고 있는 날짜의 일정과 계획을 받아서 그린다. 계획은 내 컴퓨터에서 바로 오고 일정은 Google을 거쳐 느릴 수 있어서 따로 기다린다.
// 인터넷이 끊겨 일정을 못 받아도 계획은 보인다
async function loadTimeline() {
    const date = viewedDate;
    const request = ++timeline.request;
    const plansRequest = ++timeline.plansRequest;
    async function getJson(url) {
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(await errorMessageFrom(response));
        }
        return response.json();
    }
    const [eventsResult, plansResult] = await Promise.allSettled([
        getJson("/api/events?start=" + date + "&end=" + addDaysToText(date, 1)),
        getJson("/api/time-blocks?date=" + date),
    ]);
    if (request !== timeline.request || date !== viewedDate) {
        return;  // 그 사이 다른 날로 넘어갔거나 더 새 요청이 있다
    }
    timeline.date = date;
    // 일정을 기다리는 동안 계획을 만들거나 지워서 reloadPlans가 더 새 계획을 받았으면, 이 계획(시작할 때 받은 것)은 옛것이라 쓰지 않는다
    if (plansRequest === timeline.plansRequest) {
        if (plansResult.status === "fulfilled") {
            timeline.plans = plansResult.value;
        } else {
            timeline.plans = [];
            showToast("계획을 불러오지 못했습니다: " + plansResult.reason.message);
        }
    }
    if (eventsResult.status === "fulfilled") {
        // 캘린더 탭에서 체크를 꺼둔 캘린더의 일정은 여기서도 보이지 않게 한다
        timeline.events = eventsResult.value.filter(function (event) {
            return !hiddenCalendarIds.has(event.calendarId);
        });
        timeline.eventsFailed = false;
    } else {
        console.error("일정을 불러오지 못했습니다:", eventsResult.reason);
        timeline.events = [];
        timeline.eventsFailed = true;
    }
    renderTimeline();
}

// 계획만 다시 받는다 (계획을 만들거나 고친 뒤. Google 일정은 그대로이므로 다시 받지 않는다)
async function reloadPlans() {
    const date = viewedDate;
    const request = ++timeline.plansRequest;
    try {
        const response = await fetch("/api/time-blocks?date=" + date);
        if (!response.ok) {
            throw new Error(await errorMessageFrom(response));
        }
        const plans = await response.json();
        if (request !== timeline.plansRequest || date !== viewedDate) {
            return;  // 그 사이 다른 날로 넘어갔거나 계획을 더 새로 받는 요청이 있다 (그 요청이 그린다)
        }
        timeline.date = date;
        timeline.plans = plans;
    } catch (error) {
        showToast("계획을 불러오지 못했습니다: " + error.message);
    }
    renderTimeline();
}

// 시간표와 할 일 목록을 함께 다시 불러온다 (reloadTodayAndInbox가 계획도 불러오므로 같은 일이다. 시간표 쪽 코드에서 읽기 쉽게 이름을 따로 둔다)
async function reloadTodayAndTimeline() {
    await reloadTodayAndInbox();
}

// 달력 탭에서 연 일정 수정 창이 저장/삭제된 뒤, 오늘 탭이 열려 있으면 시간표도 새 내용으로 맞춘다
function reloadTimelineIfVisible() {
    if (document.getElementById("today").classList.contains("active")) {
        loadTimeline().catch(function (error) {
            console.error("시간표를 불러오지 못했습니다:", error);
        });
    }
}

// 지금 쓰는 중이거나 끄는 중이면 true. 이때 동기화가 시간표를 다시 그리면 쓰던 글과 끌던 블록이 사라지므로 그 새로고침은 건너뛴다
function isTimelineBusy() {
    return timelineDrag !== null || timelinePopover !== null || pendingEventMemoSaves > 0 ||
        timelineGrid.querySelector(".tl-creating") !== null;
}

// 지금 내용(timeline)을 화면에 그린다
function renderTimeline() {
    // 끄는 중에는 그리지 않고 끌기가 끝난 뒤 그린다 (다시 그리면 끌던 블록이 사라지고 옛 자리에 새 블록이 생긴다)
    if (timelineDrag) {
        timeline.renderDeferred = true;
        return;
    }
    timeline.renderDeferred = false;
    // 새 계획의 제목을 쓰는 중이면 그 블록은 지우지 않고 나머지만 다시 그린다. 지우면 쓰던 글이 사라지고,
    // 그 순간 입력 칸이 포커스를 잃어서(blur) 반쯤 쓴 제목이 계획으로 저장된다. 확대/축소했을 수 있으니 위치만 새 눈금에 맞춘다
    const creating = timelineGrid.querySelector(".tl-creating");
    [...timelineGrid.children].forEach(function (child) {
        if (child !== creating) {
            child.remove();
        }
    });
    if (creating && creating.dataset.start) {
        placeBlock(creating, { start: Number(creating.dataset.start), end: Number(creating.dataset.end) });
    }
    timelineAllDay.replaceChildren();

    const allDay = [];
    const items = [];
    timeline.events.forEach(function (event) {
        if (event.start.length === 10) {
            allDay.push(event);
            return;
        }
        const range = eventMinutes(event, timeline.date);
        if (range.end <= range.start) {
            return;  // 그날 안에는 시간이 남지 않는 일정(전날 밤에 끝난 일정 등)
        }
        items.push({ kind: "event", data: event, start: range.start, end: range.end });
    });
    timeline.plans.forEach(function (plan) {
        items.push({ kind: "plan", data: plan, start: plan.start, end: plan.end });
    });
    layoutOverlaps(items);

    allDay.forEach(function (event) {
        timelineAllDay.appendChild(makeEventBlock(event, null));
    });
    if (timeline.eventsFailed) {
        const note = document.createElement("span");
        note.className = "today-empty";
        note.textContent = "일정을 불러오지 못했습니다.";
        timelineAllDay.appendChild(note);
    }
    timelineAllDay.hidden = allDay.length === 0 && !timeline.eventsFailed;

    items.forEach(function (item) {
        const block = item.kind === "event" ? makeEventBlock(item.data, item) : makePlanBlock(item.data, item);
        placeBlock(block, item);
        timelineGrid.appendChild(block);
    });

    // 작은 창이 열려 있는 블록은 계속 표시해 둔다
    if (timelinePopover) {
        const open = timelineGrid.querySelector('[data-key="' + timelinePopover.key + '"]') ||
            timelineAllDay.querySelector('[data-key="' + timelinePopover.key + '"]');
        if (open) {
            open.classList.add("selected");
            timelinePopover.anchor = open;  // 블록이 새로 만들어졌으니, 창이 따라갈 블록도 새것으로 바꾼다
        }
    }

    updateNowLine();
    refreshTaskSlots();
    if (timeline.needScroll && timelineScroll.clientHeight > 0) {
        scrollTimelineToDefault();
    }
}

// 처음 열었을 때(또는 날짜를 바꿨을 때) 보여줄 위치: 설정 탭의 "시간표 첫 위치"(기본 17:00)가 가운데에 오게 한다.
// 오늘이든 다른 날이든 같다. TL_SCROLL_PAD는 시간표 위쪽 여백이라 더해야 정확히 가운데다
const TIMELINE_CENTER_DEFAULT = "17:00";  // 서버 settings_store와 같은 값
// 기본 위치로 맞춘 뒤 사용자가 아직 시간표를 움직이지 않았으면 true다. 그동안 시간표 칸의 높이가 바뀌면 다시 가운데로 맞춘다.
// 예: 일정이 늦게 도착해 위에 종일 일정 줄이 생기면 칸이 줄어 가운데가 위로 밀린다
let timelineCenterHold = false;

function scrollTimelineToDefault() {
    timeline.needScroll = false;
    timelineCenterHold = true;
    centerTimelineOnSetting();
}

// 설정의 시각을 시간표 칸 가운데에 놓는다. 24:00 가까운 시각은 시간표 끝까지만 내려간다(브라우저가 알아서 멈춘다)
function centerTimelineOnSetting() {
    const text = parseTimeText(settings.timelineCenterTime || "") || TIMELINE_CENTER_DEFAULT;
    const [hour, minute] = text.split(":").map(Number);
    const top = minToY(hour * 60 + minute) + TL_SCROLL_PAD - timelineScroll.clientHeight / 2;
    timelineScroll.scrollTop = Math.max(0, top);
}

// ResizeObserver: 요소의 크기가 바뀌면 알려 주는 브라우저 기능. 시간표 칸 높이가 바뀌었을 때 위치를 다시 맞춘다
new ResizeObserver(function () {
    if (timelineCenterHold && !timelineDrag && timelineScroll.clientHeight > 0) {
        centerTimelineOnSetting();
    }
}).observe(timelineScroll);

// 사용자가 시간표를 스크롤하거나 누르면 그 뒤로는 저절로 움직이지 않는다
["wheel", "pointerdown", "keydown", "touchstart"].forEach(function (type) {
    timelineScroll.addEventListener(type, function () {
        timelineCenterHold = false;
    }, { passive: true });
});

// 지금 시각을 가리키는 빨간 줄 (오늘을 볼 때만)
function updateNowLine() {
    timelineGrid.querySelectorAll(".tl-now").forEach(function (line) {
        line.remove();
    });
    if (timeline.date !== toDateText(new Date())) {
        return;
    }
    const now = new Date();
    const line = document.createElement("div");
    line.className = "tl-now";
    line.style.top = minToY(now.getHours() * 60 + now.getMinutes()) + "px";
    timelineGrid.appendChild(line);
}
setInterval(function () {
    if (document.getElementById("today").classList.contains("active")) {
        updateNowLine();
        checkDayRollover();
    }
}, 60000);
// 노트북을 덮었다 열거나 최소화했던 창을 다시 열었을 때는 1분 타이머를 기다리지 않고 바로 확인한다
document.addEventListener("visibilitychange", function () {
    if (!document.hidden && document.getElementById("today").classList.contains("active")) {
        checkDayRollover();
    }
});

// 오늘 탭을 켜 둔 채 자정이 지나면 "오늘"이 바뀐다. todayText는 탭을 열 때만 새로 구하므로, 그냥 두면 어제가 계속 "오늘 할 일"로 보인다
// (그리고 빨간 현재 시각 줄도 사라진다). 날짜가 바뀐 것을 알아채면 오늘 탭을 다시 열 때와 똑같이 새로 불러온다.
function checkDayRollover() {
    if (toDateText(new Date()) === todayText) {
        return;
    }
    // 글자를 쓰는 중이거나 시간표를 끄는 중이면 건드리지 않고 다음 확인 때 다시 본다. (하루 메모는 textarea가 아니라 서식 칸(isContentEditable)이다)
    // 메모를 쓰다가 갑자기 다음 날의 빈 메모 칸으로 바뀌면 안 되기 때문이다. (할 일 입력 칸은 화면을 다시 그려도 지워지지 않으므로 제외한다)
    const active = document.activeElement;
    const typing = active && document.getElementById("today").contains(active) &&
        active.id !== "task-input" && active.id !== "inbox-input" &&
        (active.tagName === "TEXTAREA" || active.isContentEditable || (active.tagName === "INPUT" && active.type === "text"));
    if (typing || isTimelineBusy()) {
        return;
    }
    // 어제를 "오늘"로 보고 있었으면 새 오늘로 따라가고, 다른 날을 보고 있었으면 그 날짜를 그대로 둔다.
    // 어느 쪽이든 loadToday가 오늘 날짜(todayText)를 새로 구하고 제목, 버튼, 밀린 할 일, D-day를 새 오늘 기준으로 맞춘다
    pendingTodayDate = viewedDate === todayText ? null : viewedDate;
    loadToday().catch(function (error) {
        console.error("날짜가 바뀐 뒤 오늘 탭을 새로 불러오지 못했습니다:", error);
    });
}

// 오늘 할 일 줄 옆에 "16:30–18:30"을 붙인다 (시간표에 배치한 할 일이라는 표시). 시간표나 할 일 목록을 다시 그릴 때마다 맞춘다
function refreshTaskSlots() {
    const plansByTask = {};
    if (timeline.date === viewedDate) {
        timeline.plans.forEach(function (plan) {
            if (plan.taskId !== null) {
                (plansByTask[plan.taskId] = plansByTask[plan.taskId] || []).push(plan);
            }
        });
    }
    [todayTasksList, overdueTasksList].forEach(function (list) {
        list.querySelectorAll(".task-row[data-task-id]").forEach(function (row) {
            row.querySelectorAll(".task-slot").forEach(function (old) {
                old.remove();
            });
            const plans = plansByTask[row.dataset.taskId];
            // 시간표에 이미 들어간 할 일: 길이가 계획 블록으로 정해져 있으므로 "+ 길이"를 숨긴다(style.css의 .has-plan).
            // 이런 줄은 시간 글자("10:00–11:00")까지 붙어서 가장 붐비는 줄이라, "+ 길이"까지 있으면 마우스를 올렸을 때 이름이 두 줄로 접힌다.
            // 이미 정해 둔 "15분" 글자는 그대로 보인다
            row.classList.toggle("has-plan", !!plans);
            const anchor = row.querySelector(".task-content, .task-edit-input");
            if (!anchor) {
                return;
            }
            // 시간표에 아직 없는 오늘 할 일(끝내지 않은 것): 같은 자리에 "+ 시간"을 둔다. 마우스를 올린 줄에서만 보이고(style.css),
            // 누르면 시각을 써서 넣는 창이 열린다. 시간표를 아직 불러오는 중(다른 날짜)이거나 이름을 고치는 중이면 두지 않는다
            if (!plans) {
                if (list === todayTasksList && timeline.date === viewedDate && row.dataset.done === "0" && !row.classList.contains("editing")) {
                    const empty = document.createElement("span");
                    empty.className = "task-slot task-slot-empty";
                    empty.textContent = "+ 시간";
                    empty.title = "시각을 써서 시간표에 넣습니다 (끌어다 놓지 않아도 됩니다)";
                    // duration_min: 줄에 적어 둔 걸리는 시간(data-duration). 정해 두었으면 창의 처음 길이가 그 길이가 된다
                    const task = { id: Number(row.dataset.taskId), content: anchor.textContent, duration_min: Number(row.dataset.duration) || null };
                    empty.addEventListener("click", function () {
                        openNewPlanPopover(task, empty);
                    });
                    anchor.after(empty);
                }
                return;
            }
            plans.sort(function (a, b) {
                return a.start - b.start;
            });
            const slot = document.createElement("span");
            slot.className = "task-slot";
            slot.textContent = minToText(plans[0].start) + "–" + minToText(plans[0].end) + (plans.length > 1 ? " 외 " + (plans.length - 1) : "");
            // 누르면 시간표 블록을 누른 것과 같은 계획 작은 창이 이 글자 옆에 열린다. 계획이 여러 개면 가장 이른 계획의 창이다
            const firstPlan = plans[0];
            slot.title = "누르면 계획 창이 열립니다 (시간과 이름을 고칠 수 있습니다)";
            slot.addEventListener("click", function () {
                openPlanPopover(firstPlan, slot, { focusTime: true });
            });
            anchor.after(slot);
        });
    });
}

// ----- 블록 만들기 -----

// Google 일정 블록. item이 null이면 종일 일정(시간표 위의 알약)이다
function makeEventBlock(event, item) {
    const block = document.createElement("div");
    block.className = "tl-block tl-event";
    block.style.setProperty("--c", event.color);
    block.dataset.key = "e:" + event.id;

    const title = document.createElement("div");
    title.className = "tl-title";
    title.textContent = event.title;  // textContent: 제목에 < > 같은 글자가 있어도 HTML로 해석되지 않는다
    block.appendChild(title);

    const memo = memoText(event.description);
    let timeText = "종일";
    if (item) {
        // 시간 글자는 짧은 일정에도 늘 넣는다. 제목 아래에 둘지 옆에 둘지, 좁아서 숨길지는 블록 크기로 정한다(fitBlockText, style.css)
        timeText = minToText(item.start) + "–" + minToText(item.end);
        const time = document.createElement("div");
        time.className = "tl-time";
        time.textContent = timeText;
        block.appendChild(time);
    }
    if (memo) {
        const memoLine = document.createElement("div");
        memoLine.className = "tl-memo";
        memoLine.textContent = memo;
        block.appendChild(memoLine);
    }
    // 마우스를 올리면 전체 제목, 시간, 메모가 툴팁으로 뜬다 (블록이 작아 글자가 잘려도 읽을 수 있게)
    block.title = timeText + "  " + event.title + (memo ? "\n\n" + (memo.length > 200 ? memo.slice(0, 200) + "…" : memo) : "");
    block.addEventListener("click", function () {
        openEventPopover(event, block, timeText);
    });
    return block;
}

// 내 계획 블록: 끌어서 옮기고, 아래쪽 끝을 끌어서 길이를 바꾸고, 그냥 누르면 작은 창이 열린다
function makePlanBlock(plan, item) {
    const block = document.createElement("div");
    block.className = "tl-block tl-plan" + (plan.taskDone ? " done" : "");
    block.dataset.key = "p:" + plan.id;

    const title = document.createElement("div");
    title.className = "tl-title";
    title.textContent = plan.title;
    block.appendChild(title);
    // 시간 글자는 늘 넣는다. 두 줄이 들어가면 제목 아래, 안 들어가면 제목 옆이다(fitBlockText). 10분 계획에도 시간이 보인다
    const time = document.createElement("div");
    time.className = "tl-time";
    time.textContent = minToText(item.start) + "–" + minToText(item.end);
    block.appendChild(time);
    const handle = document.createElement("div");
    handle.className = "tl-resize";
    block.appendChild(handle);

    block.title = minToText(plan.start) + "–" + minToText(plan.end) + "  " + plan.title + "\n끌어서 옮기고, 아래쪽 끝을 끌어서 길이를 바꿉니다";
    block.addEventListener("pointerdown", function (e) {
        beginPlanDrag(e, block, plan);
    });
    return block;
}

// ----- 끌기 도우미 -----

// 포인터 끌기 하나를 지켜본다. 4px 넘게 움직여야 끌기로 보고, 그 전에 손을 떼면 "그냥 누른 것"이다(moved가 false).
// 우선순위 탭, 프로젝트, 할 일 끌기와 같은 포인터 이벤트 방식이다. Esc를 누르면 취소한다.
// handlers: { move(event), end(event, moved), cancel() }
function trackTimelineDrag(startEvent, handlers) {
    if (startEvent.pointerType === "mouse" && startEvent.button !== 0) {
        return;
    }
    const drag = { startX: startEvent.clientX, startY: startEvent.clientY, moved: false };
    timelineDrag = drag;

    function onMove(e) {
        if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < PROJECT_DRAG_THRESHOLD) {
            return;
        }
        drag.moved = true;
        autoScrollTimeline(e.clientY);
        handlers.move(e);
    }
    function stop() {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onCancel);
        document.removeEventListener("keydown", onKey);
        timelineDrag = null;
    }
    // 끄는 동안 미뤄 둔 다시 그리기(renderTimeline)가 있으면, 끝내기 처리(end/cancel)가 다 끝난 뒤 그린다.
    // end가 저장하고 다시 받아 그리는 경우(계획 옮기기)는 그때 이미 그렸으므로 다시 그리지 않는다
    function drawDeferred(result) {
        Promise.resolve(result).finally(function () {
            if (timeline.renderDeferred) {
                renderTimeline();
            }
        });
    }
    function onUp(e) {
        stop();
        drawDeferred(handlers.end(e, drag.moved));
    }
    function onCancel() {
        stop();
        drawDeferred(handlers.cancel());
    }
    function onKey(e) {
        if (e.key === "Escape") {
            onCancel();
        }
    }
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onCancel);
    document.addEventListener("keydown", onKey);
}

// 끌다가 시간표의 위/아래 끝에 가까워지면 그쪽으로 스크롤한다 (끌 때 움직이는 동안만 일어난다)
function autoScrollTimeline(clientY) {
    const rect = timelineScroll.getBoundingClientRect();
    if (clientY < rect.top + 24) {
        timelineScroll.scrollTop -= 14;
    } else if (clientY > rect.bottom - 24) {
        timelineScroll.scrollTop += 14;
    }
}

// ----- 계획 만들기 / 옮기기 / 길이 바꾸기 / 지우기 -----

// 계획을 만든다. 만들어진 계획({ id, date, start, end, title, ... })을 돌려준다
async function createPlan(start, end, title, taskId) {
    const body = { date: viewedDate, start: start, end: end };
    if (taskId) {
        body.taskId = taskId;
    } else {
        body.title = title;
    }
    return await sendRequest("/api/time-blocks", "POST", body);
}

// 빈 곳을 끌어서(또는 눌러서) 새 계획을 만든다: 끈 만큼, 누르기만 하면 30분짜리 블록에 제목 입력 칸이 열린다.
// 누른 자리는 확대 정도와 관계없이 가장 가까운 5분에 맞춘다(16:44를 누르면 16:45). 끌고 있는 쪽 끝은 지금 단위(5분 또는 15분)에 맞춘다
timelineGrid.addEventListener("pointerdown", function (e) {
    if (e.target.closest(".tl-block")) {
        return;  // 블록 위에서 시작한 끌기는 그 블록의 몫이다
    }
    closeTimelinePopover();
    const anchor = clampNumber(Math.round(yToMin(e.clientY) / TL_CREATE_START_STEP) * TL_CREATE_START_STEP, 0, TL_DAY_MIN);
    let range = null;
    const ghost = document.createElement("div");
    ghost.className = "tl-block tl-plan tl-creating";

    trackTimelineDrag(e, {
        move: function (ev) {
            const current = yToMin(ev.clientY);
            const step = snapStep();  // 최소 길이는 맞추는 단위(5분 또는 15분)와 같다
            let low, high;
            if (current >= anchor) {  // 아래로 끌면 누른 자리가 시작이다
                low = anchor;
                high = Math.max(ceilSnap(current), low + step);
            } else {                  // 위로 끌면 누른 자리가 끝이다
                high = anchor;
                low = Math.min(floorSnap(current), high - step);
            }
            // 하루 밖으로 나가지 않게 자른다. 잘려도 최소 길이는 지킨다
            if (low < 0) {
                low = 0;
                high = Math.max(high, step);
            }
            if (high > TL_DAY_MIN) {
                high = TL_DAY_MIN;
                low = Math.min(low, TL_DAY_MIN - step);
            }
            range = { start: low, end: high };
            placeBlock(ghost, range);
            if (!ghost.isConnected) {
                timelineGrid.appendChild(ghost);
            }
        },
        end: function (ev, moved) {
            if (!moved) {
                const start = clampNumber(anchor, 0, TL_DAY_MIN - TL_CLICK_LENGTH);
                range = { start: start, end: start + TL_CLICK_LENGTH };
            }
            openPlanCreator(ghost, range.start, range.end);
        },
        cancel: function () {
            ghost.remove();
        },
    });
});

// 새 계획 블록 안에 제목 입력 칸을 연다. Enter나 다른 곳을 누르면 저장하고, Esc나 빈 칸이면 취소한다
function openPlanCreator(block, start, end) {
    placeBlock(block, { start: start, end: end });
    block.dataset.start = start;  // 쓰는 동안 시간표를 다시 그리면(renderTimeline) 이 시간으로 자리를 다시 맞춘다
    block.dataset.end = end;
    block.replaceChildren();
    block.classList.add("tl-typing");  // 제목을 쓰는 동안만 입력 칸이 잘리지 않는 높이를 보장한다
    const input = document.createElement("input");
    input.type = "text";
    input.className = "tl-title-input";
    input.maxLength = 200;
    input.placeholder = "계획 (예: 토익 공부)";
    block.appendChild(input);
    if (!block.isConnected) {
        timelineGrid.appendChild(block);
    }
    input.focus();

    let finished = false;
    async function finish(save) {
        if (finished) {
            return;  // Enter로 끝낸 뒤 입력 칸이 사라지면서 생기는 blur는 무시한다
        }
        finished = true;
        const text = input.value.trim();
        block.remove();
        if (!save || !text) {
            return;
        }
        try {
            const plan = await createPlan(start, end, text, null);
            rememberPlanCreated(plan, text);  // Ctrl+Z로 이 계획을 지울 수 있게 기록한다
        } catch (error) {
            showToast("계획을 만들지 못했습니다: " + error.message);
        }
        await reloadPlans();
    }
    input.addEventListener("keydown", function (e) {
        if (e.isComposing) {
            return;  // 한글을 조합하는 중의 Enter는 글자를 확정하는 키다
        }
        if (e.key === "Enter") {
            e.preventDefault();
            finish(true);
        } else if (e.key === "Escape") {
            e.preventDefault();
            finish(false);
        }
    });
    input.addEventListener("blur", function () {
        finish(true);
    });
}

// 계획 블록을 끌어서 옮기거나(몸통) 길이를 바꾼다(아래쪽 끝). 4px도 안 움직이고 놓으면 그냥 누른 것이라 작은 창이 열린다
function beginPlanDrag(e, block, plan) {
    if (e.target.closest("input, button, textarea")) {
        return;
    }
    const resizing = e.target.closest(".tl-resize") !== null;
    const length = plan.end - plan.start;
    const pressedAt = yToMin(e.clientY);  // 누른 순간 포인터가 가리킨 시각. 여기서 얼마나 움직였는지(delta)로 새 위치를 정한다
    let next = { start: plan.start, end: plan.end };

    trackTimelineDrag(e, {
        move: function (ev) {
            const delta = roundSnap(yToMin(ev.clientY) - pressedAt);
            if (resizing) {
                next = { start: plan.start, end: clampNumber(plan.end + delta, plan.start + snapStep(), TL_DAY_MIN) };
            } else {
                const start = clampNumber(plan.start + delta, 0, TL_DAY_MIN - length);
                next = { start: start, end: start + length };
            }
            block.classList.add("dragging");
            block.style.top = minToY(next.start) + "px";
            const dragHeight = Math.max(minToY(next.end - next.start), TL_MIN_VISIBLE_PX);
            block.style.height = dragHeight + "px";
            fitBlockText(block, dragHeight);  // 길이를 바꾸는 동안 글자 크기와 시간 위치(아래/옆)도 따라간다
            const time = block.querySelector(".tl-time");
            if (time) {
                time.textContent = minToText(next.start) + "–" + minToText(next.end);
            }
        },
        end: async function (ev, moved) {
            block.classList.remove("dragging");
            if (!moved) {
                openPlanPopover(plan, block);
                return;
            }
            if (next.start !== plan.start || next.end !== plan.end) {
                try {
                    await sendRequest("/api/time-blocks/" + plan.id, "PATCH", { start: next.start, end: next.end });
                    // Ctrl+Z로 원래 시간으로 돌릴 수 있게 기록한다
                    rememberUndo({
                        requests: [{ url: "/api/time-blocks/" + plan.id, method: "PATCH", body: { start: plan.start, end: plan.end } }],
                        message: "'" + plan.title + "'을(를) " + minToText(plan.start) + "–" + minToText(plan.end) + "(으)로 되돌렸습니다",
                    });
                } catch (error) {
                    showToast("계획을 옮기지 못했습니다: " + error.message);
                }
            }
            await reloadPlans();  // 서버에 있는 실제 모습으로 다시 그린다 (실패했으면 제자리로 돌아온다)
        },
        cancel: function () {
            block.classList.remove("dragging");
            renderTimeline();
        },
    });
}

// ----- 블록을 눌렀을 때 뜨는 작은 창 -----

function closeTimelinePopover() {
    if (!timelinePopover) {
        return;
    }
    const popover = timelinePopover;
    timelinePopover = null;
    if (popover.onClose) {
        popover.onClose();  // 쓰던 메모가 있으면 저장한다
    }
    popover.el.remove();
    document.querySelectorAll(".tl-block.selected").forEach(function (block) {
        block.classList.remove("selected");
    });
}

// 작은 창을 블록 옆(오른쪽, 자리가 없으면 왼쪽)에 놓는다. 화면 밖으로 나가지 않게 맞춘다
function positionPopover(popover, anchor) {
    const rect = anchor.getBoundingClientRect();
    const width = popover.offsetWidth;
    let left = rect.right + 10;
    if (left + width > window.innerWidth - 8) {
        left = rect.left - width - 10;
    }
    left = clampNumber(left, 8, Math.max(8, window.innerWidth - width - 8));
    const top = clampNumber(rect.top, 8, Math.max(8, window.innerHeight - popover.offsetHeight - 8));
    popover.style.left = left + "px";
    popover.style.top = top + "px";
}

// 작은 창을 열고 화면에 붙인다. 같은 블록의 창이 이미 열려 있으면 닫는다(다시 누르면 닫힘)
function showTimelinePopover(key, anchor, build) {
    if (timelinePopover && timelinePopover.key === key) {
        closeTimelinePopover();
        return;
    }
    closeTimelinePopover();
    const el = document.createElement("div");
    el.className = "tl-popover";
    timelinePopover = { el: el, key: key, onClose: null, anchor: anchor };
    // 어느 블록의 창인지 파란 테두리로 보여준다. 가운데 시간 글자에서 열었으면(anchor가 블록이 아님) 시간표의 그 블록에 테두리를 그린다
    const shownBlock = anchor.classList.contains("tl-block") ? anchor : timelineGrid.querySelector('[data-key="' + key + '"]');
    if (shownBlock) {
        shownBlock.classList.add("selected");
    }
    document.body.appendChild(el);
    build(el, timelinePopover);
    positionPopover(el, anchor);
}

// 작은 창 밖을 누르면 닫는다 (다른 블록을 누르면 그 블록의 클릭이 새 창을 연다)
document.addEventListener("pointerdown", function (e) {
    // 가운데 할 일 옆의 시간 글자(.task-slot)와 걸리는 시간 글자·"+ 길이"(.task-duration)도
    // 블록처럼 그 자리의 클릭이 창을 열고 닫으므로 여기서 닫지 않는다
    if (timelinePopover && !timelinePopover.el.contains(e.target) && !e.target.closest(".tl-block, .task-slot, .task-duration")) {
        closeTimelinePopover();
    }
}, true);
timelineScroll.addEventListener("scroll", closeTimelinePopover);
// 시간 글자에서 연 창은 할 일 목록 옆에 떠 있으므로, 그 목록을 스크롤해도 닫는다(닫히면서 저장한다)
document.querySelector("#tasks-column .column-scroll").addEventListener("scroll", closeTimelinePopover);
document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && timelinePopover && !e.target.closest(".tl-popover")) {
        closeTimelinePopover();
    }
});

function makePopoverButton(text, onClick, className) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    if (className) {
        button.className = className;
    }
    button.addEventListener("click", onClick);
    return button;
}

// Google 일정의 작은 창: 제목과 시간, 메모 칸, [일정 수정…] [닫기]
function openEventPopover(event, block, timeText) {
    showTimelinePopover("e:" + event.id, block, function (el, popover) {
        const title = document.createElement("h3");
        title.textContent = event.title;
        const sub = document.createElement("p");
        sub.className = "tl-pop-sub";
        sub.textContent = timeText;
        el.append(title, sub);

        const canEdit = Boolean(event.canEdit);
        // text: 입력 칸의 글, saved: Google에 저장된 것으로 아는 글. 둘이 다르면 아직 저장 전(또는 저장 실패)이다
        const memo = { text: memoText(event.description), saved: memoText(event.description), saving: false, again: false, failed: false };

        // 메모를 Google에 저장한다. 저장하는 사이에 또 고쳤으면 끝난 뒤 한 번 더 저장한다
        async function saveMemo() {
            if (memo.saving) {
                memo.again = true;
                return;
            }
            if (memo.text === memo.saved) {
                return;
            }
            memo.saving = true;
            memo.failed = false;
            pendingEventMemoSaves++;
            const text = memo.text;
            try {
                await sendRequest("/api/events/" + encodeURIComponent(event.id), "PATCH", {
                    calendarId: event.calendarId,
                    description: text,
                });
                memo.saved = text;
                event.description = text;  // 이 블록을 만든 데이터도 맞춰 둔다
                calendar.refetchEvents();  // 캘린더 탭의 툴팁도 새 메모를 보여주도록
            } catch (error) {
                memo.failed = true;
                showToast("메모를 저장하지 못했습니다: " + error.message);
            } finally {
                memo.saving = false;
                pendingEventMemoSaves--;
                if (!memo.failed) {
                    renderTimeline();  // 블록에 새 메모를 보여준다
                }
                if (memo.again) {
                    memo.again = false;
                    if (!memo.failed) {
                        saveMemo();
                    }
                }
            }
        }

        if (canEdit) {
            const label = document.createElement("label");
            label.className = "tl-pop-label";
            label.textContent = "메모";
            const input = document.createElement("textarea");
            input.rows = 1;
            input.maxLength = EVENT_MEMO_MAX;
            input.placeholder = "예: 노트 가져가기";
            input.value = memo.text;
            label.htmlFor = "tl-pop-memo";
            input.id = "tl-pop-memo";
            const tip = document.createElement("p");
            tip.className = "tl-pop-tip";
            tip.textContent = "Enter 저장 · Shift+Enter 줄바꿈";
            el.append(label, input, tip);

            // 글이 늘어나는 만큼 입력 칸도 높아진다 (+2는 위아래 테두리). 창 높이가 변하니 위치도 다시 맞춘다
            function fitHeight() {
                input.style.height = "auto";
                input.style.height = (input.scrollHeight + 2) + "px";
                positionPopover(el, popover.anchor);
            }
            fitHeight();
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);  // 커서를 글 맨 끝에

            let timer = null;
            input.addEventListener("input", function () {
                fitHeight();
                clearTimeout(timer);
                timer = setTimeout(function () {
                    memo.text = input.value.trim();
                    saveMemo();
                }, EVENT_MEMO_SAVE_DELAY_MS);
            });
            // 다른 곳을 누르면 바로 저장한다 (창은 그대로 둔다. [일정 수정…]을 누르려다 입력 칸을 벗어날 수도 있으니까)
            input.addEventListener("blur", function () {
                clearTimeout(timer);
                memo.text = input.value.trim();
                saveMemo();
            });
            // Enter: 저장하고 창을 닫는다. 줄바꿈은 Shift+Enter. 한글을 조합하는 중의 Enter는 마지막 글자를 확정하는 키라서 건드리지 않는다
            input.addEventListener("keydown", function (e) {
                if (e.isComposing) {
                    return;
                }
                if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) {
                    e.preventDefault();
                    closeTimelinePopover();
                }
            });
            popover.onClose = function () {
                clearTimeout(timer);
                memo.text = input.value.trim();
                saveMemo();
            };
        } else if (memo.text) {
            const readonly = document.createElement("p");
            readonly.className = "tl-pop-readonly";
            readonly.textContent = memo.text;
            el.appendChild(readonly);
        }

        const buttons = document.createElement("div");
        buttons.className = "tl-pop-buttons";
        if (canEdit) {
            buttons.appendChild(makePopoverButton("일정 수정…", function () {
                closeTimelinePopover();
                openEditDialog({ event: eventAsCalendarEvent(event) });
            }));
        }
        buttons.appendChild(makePopoverButton("닫기", closeTimelinePopover));
        el.appendChild(buttons);
    });
}

// 계획 시간 칸의 글자를 분(0~1440)으로 바꾼다. 읽을 수 없으면 null. "1430", "2:30pm", "오후 2시 30분" 등은 parseTimeText가 읽는다.
// 끝 칸(isEnd)은 하루의 끝도 받아야 한다: "24:00"(parseTimeText는 24시를 받지 않아서 앞의 24를 0으로 바꿔 본다)과 "00:00"을 24:00으로 읽는다
function parsePlanTime(text, isEnd) {
    const parsed = parseTimeText(text);
    if (parsed) {
        const [hour, minute] = parsed.split(":").map(Number);
        const min = hour * 60 + minute;
        return isEnd && min === 0 ? TL_DAY_MIN : min;
    }
    if (isEnd && parseTimeText(String(text).trim().replace(/^24/, "0")) === "00:00") {
        return TL_DAY_MIN;
    }
    return null;
}

// 계획 작은 창의 시간 칸 하나를 만든다. 누르면 글자 전체가 선택되어 바로 새로 쓸 수 있다(일정 창의 시간 칸과 같다)
function makePlanTimeInput(value, label) {
    const input = document.createElement("input");
    input.type = "text";
    input.value = value;
    input.maxLength = 20;
    input.setAttribute("aria-label", label);
    let justFocused = false;
    input.addEventListener("focus", function () {
        justFocused = true;
        input.select();
    });
    // 포커스 직후 마우스를 떼면 브라우저가 선택을 풀어 버리므로 그 첫 mouseup만 막는다
    input.addEventListener("mouseup", function (e) {
        if (justFocused) {
            e.preventDefault();
            justFocused = false;
        }
    });
    input.addEventListener("input", function () {
        input.classList.remove("invalid");
    });
    return input;
}

// 길이 칸의 글자를 분으로 바꾼다. 읽을 수 없거나 0 이하면 null.
// 읽는 모양: "90"(분), "90분", "90m", "1:30", "2시간", "1.5h", "1시간 30분", "1h30", "1h30m" (띄어쓰기와 대소문자는 상관없다)
// match: 글자가 정규식(/…/ 모양의 글자 규칙)에 맞으면 맞은 조각들을, 안 맞으면 null을 돌려준다. ^와 $는 "처음부터 끝까지 전부"라는 뜻이다
function parseDurationText(text) {
    const t = String(text).trim().toLowerCase().replace(/\s+/g, "");
    let m;
    let minutes = null;
    if ((m = t.match(/^(\d+)(?:m|min|분)?$/))) {
        minutes = Number(m[1]);                                    // "90", "90분"
    } else if ((m = t.match(/^(\d+):(\d{1,2})$/)) && Number(m[2]) < 60) {
        minutes = Number(m[1]) * 60 + Number(m[2]);                // "1:30"
    } else if ((m = t.match(/^(\d+(?:\.\d+)?)(?:h|시간)$/))) {
        minutes = Math.round(parseFloat(m[1]) * 60);               // "2시간", "1.5h"
    } else if ((m = t.match(/^(\d+)(?:h|시간)(\d+)(?:m|분)?$/))) {
        minutes = Number(m[1]) * 60 + Number(m[2]);                // "1시간30분", "1h30"
    }
    return minutes > 0 ? minutes : null;
}

// 계획 작은 창의 시간 줄: [시작] – [끝] [길이]. 기존 계획 창(openPlanPopover)과 새 계획 창(openNewPlanPopover)이 같이 쓴다.
//  - 시작을 바꾸면 끝이 같은 길이만큼 따라 움직이고(일정 창과 같다), 끝을 바꾸면 길이가 바뀌고, 길이를 바꾸면 끝이 바뀐다.
//    끝이 하루 끝(24:00)을 넘으면 거기서 자른다.
//  - 세 칸 모두 ↑/↓는 5분씩, Shift와 함께면 1시간씩.
//  - 칸의 값은 칸을 떠날 때(blur)나 commit(칸)을 부를 때 확정된다. 창은 Enter를 받으면 먼저 commit을 부른다.
// 돌려주는 값: { row(화면에 붙일 줄), startInput, endInput, lengthInput, readTimes, commit, handleArrow }
function makePlanTimeRow(start, end) {
    const row = document.createElement("div");
    row.className = "tl-pop-times";
    const startInput = makePlanTimeInput(minToText(start), "시작 시간");
    const endInput = makePlanTimeInput(minToText(end), "끝 시간");
    const lengthInput = makePlanTimeInput(durationText(end - start), "길이");
    lengthInput.classList.add("tl-pop-length-input");
    lengthInput.title = "길이: 90, 1:30, 1시간 30분, 1h30처럼 쓰면 끝이 따라옵니다";
    const dash = document.createElement("span");
    dash.textContent = "–";
    row.append(startInput, dash, endInput, lengthInput);

    let length = end - start;  // 시작을 바꿀 때 끝을 이만큼 뒤에 둔다. 끝이나 길이를 바꾸면 새로 정해진다

    // 시작·끝 칸을 읽어 { start, end }를 돌려준다. 읽을 수 없거나 너무 짧거나 길이 칸이 틀렸으면 { error }
    function readTimes() {
        const s = parsePlanTime(startInput.value, false);
        const e = parsePlanTime(endInput.value, true);
        if (s === null || e === null) {
            return { error: "시간을 읽을 수 없습니다. 14:30이나 1430처럼 써 주세요." };
        }
        if (lengthInput.classList.contains("invalid")) {
            return { error: "길이를 읽을 수 없습니다. 90이나 1시간 30분처럼 써 주세요." };
        }
        if (e - s < TL_MIN_PLAN_LENGTH) {
            return { error: "끝은 시작보다 " + TL_MIN_PLAN_LENGTH + "분 이상 늦어야 합니다." };
        }
        return { start: s, end: e };
    }
    // 길이 칸을 지금 시작·끝에 맞춘다 (시작·끝이 틀렸으면 그대로 둔다)
    function showLength() {
        const s = parsePlanTime(startInput.value, false);
        const e = parsePlanTime(endInput.value, true);
        if (s !== null && e !== null && e - s >= TL_MIN_PLAN_LENGTH) {
            lengthInput.value = durationText(e - s);
            lengthInput.classList.remove("invalid");
        }
    }
    // 칸의 글자를 "14:30" 모양으로 정리한다. 읽을 수 없으면 글자는 그대로 두고 빨간 칸으로 알린다
    function tidy(input, isEnd) {
        const min = parsePlanTime(input.value, isEnd);
        if (min !== null) {
            input.value = minToText(min);
        }
        input.classList.toggle("invalid", min === null);
        return min;
    }
    // 끝을 시작 + length로 놓는다. 하루 끝을 넘으면 24:00에서 자른다
    function placeEnd(s) {
        if (s !== null && s + TL_MIN_PLAN_LENGTH <= TL_DAY_MIN) {
            endInput.value = minToText(Math.min(s + length, TL_DAY_MIN));
            endInput.classList.remove("invalid");
        }
    }
    function commitStart() {
        placeEnd(tidy(startInput, false));
        showLength();
    }
    function commitEnd() {
        const e = tidy(endInput, true);
        const s = parsePlanTime(startInput.value, false);
        if (e !== null && s !== null && e - s >= TL_MIN_PLAN_LENGTH) {
            length = e - s;
        }
        showLength();
    }
    function commitLength() {
        const minutes = parseDurationText(lengthInput.value);
        lengthInput.classList.toggle("invalid", minutes === null);
        if (minutes === null) {
            return;
        }
        length = Math.max(minutes, TL_MIN_PLAN_LENGTH);
        placeEnd(parsePlanTime(startInput.value, false));
        showLength();
    }
    startInput.addEventListener("blur", commitStart);
    endInput.addEventListener("blur", commitEnd);
    lengthInput.addEventListener("blur", commitLength);

    // Enter나 ↑/↓를 누른 칸의 값을 확정한다(칸을 떠날 때 blur가 하는 일과 같다). 시간 칸이 아니면 아무 일도 하지 않는다
    function commit(input) {
        if (input === startInput) {
            commitStart();
        } else if (input === endInput) {
            commitEnd();
        } else if (input === lengthInput) {
            commitLength();
        }
    }
    // ↑/↓ 키: 시간 칸이면 5분(Shift면 1시간)씩 움직이고 true를 돌려준다. 다른 키나 다른 칸이면 false
    function handleArrow(e, input) {
        if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || ![startInput, endInput, lengthInput].includes(input)) {
            return false;
        }
        e.preventDefault();
        const step = (e.shiftKey ? 60 : 5) * (e.key === "ArrowUp" ? 1 : -1);
        if (input === lengthInput) {
            const s = parsePlanTime(startInput.value, false);
            const current = parseDurationText(lengthInput.value) || length;
            const most = s === null ? TL_DAY_MIN : TL_DAY_MIN - s;  // 하루 끝을 넘는 길이는 만들지 않는다
            lengthInput.value = durationText(clampNumber(current + step, TL_MIN_PLAN_LENGTH, Math.max(most, TL_MIN_PLAN_LENGTH)));
        } else {
            const isEnd = input === endInput;
            const current = parsePlanTime(input.value, isEnd);
            const base = current === null ? (isEnd ? end : start) : current;
            input.value = minToText(isEnd ? clampNumber(base + step, TL_MIN_PLAN_LENGTH, TL_DAY_MIN) : clampNumber(base + step, 0, TL_DAY_MIN - TL_MIN_PLAN_LENGTH));
        }
        commit(input);
        input.select();
        return true;
    }

    return { row: row, startInput: startInput, endInput: endInput, lengthInput: lengthInput, readTimes: readTimes, commit: commit, handleArrow: handleArrow };
}

// 내 계획의 작은 창: 제목, 시작·끝 시간, (할 일과 연결됐으면) 완료 체크, [삭제] [닫기].
//  - 제목과 시간은 Enter를 누르거나 창이 닫힐 때(다른 곳을 누름, 시간표나 할 일 목록 스크롤, 확대 등) 바뀌었으면 저장한다. Esc는 되돌리고 닫는다.
//  - 할 일과 연결된 계획의 제목은 그 할 일의 이름이다(서버가 할 일 이름을 보내 준다). 고치면 할 일 이름이 바뀌어서 가운데 칸과 프로젝트 탭에도 새 이름이 나온다.
//  - 시간 칸: 시작을 바꾸면 끝이 같은 길이만큼 따라 움직이고(일정 창과 같다), 끝을 바꾸면 길이가 바뀐다. ↑/↓는 5분씩, Shift와 함께면 1시간씩.
// anchor: 창을 붙일 곳(보통 블록 자신. 가운데 할 일 옆의 시간 글자에서 열면 그 글자)
// options.focusTime: 시간 글자에서 열었을 때 true. 제목 대신 시작 시간 칸에 커서를 둔다
function openPlanPopover(plan, anchor, options) {
    options = options || {};
    showTimelinePopover("p:" + plan.id, anchor, function (el, popover) {
        const linked = plan.taskId !== null;

        const titleInput = document.createElement("input");
        titleInput.type = "text";
        titleInput.className = "tl-title-input";
        titleInput.maxLength = 200;
        titleInput.value = plan.title;
        titleInput.setAttribute("aria-label", linked ? "할 일 이름" : "계획 제목");
        el.appendChild(titleInput);

        // 시간 줄: [시작] – [끝] [길이] (makePlanTimeRow)
        const time = makePlanTimeRow(plan.start, plan.end);
        const startInput = time.startInput;
        const endInput = time.endInput;
        const readTimes = time.readTimes;
        const commitStartOrEnd = time.commit;  // 쓰던 시간 칸(시작·끝·길이)의 값을 확정한다
        el.appendChild(time.row);

        if (linked) {
            const tip = document.createElement("p");
            tip.className = "tl-pop-tip";
            tip.textContent = "할 일과 연결됨 · 이름을 고치면 할 일 이름도 바뀝니다";
            el.appendChild(tip);
        }

        if (linked) {
            // 연결된 할 일의 완료를 시간표에서 바로 체크한다
            const row = document.createElement("label");
            row.className = "tl-pop-check";
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.checked = plan.taskDone;
            checkbox.addEventListener("change", function () {
                // 체크한 것만 Ctrl+Z로 되돌린다(체크 풀기는 원래 끝낸 시각을 되살릴 수 없어서 기록하지 않는다).
                // 가운데 목록에 있는 할 일만 기록한다. 그 목록에는 하위 단계가 없는 할 일만 나온다(하위 단계까지 함께 끝내는 경우를 빼려는 것)
                const inList = todayTasksList.querySelector('.task-row[data-task-id="' + plan.taskId + '"]') !== null;
                const undo = checkbox.checked && inList ? taskCheckUndo(plan.taskId, plan.title) : null;
                updateTask(plan.taskId, { done: checkbox.checked }, reloadTodayAndTimeline, undo);
            });
            row.append(checkbox, "할 일 완료");
            el.appendChild(row);
        }

        // 창이 닫힐 때 바뀐 것을 저장한다. 제목과 시간은 따로 보낸다(하나가 실패해도 다른 하나는 저장되게)
        // skipUndo: true면 Ctrl+Z 기록을 남기지 않는다([할 일로 만들기]가 부를 때. 그 동작은 통째로 되돌리지 않기로 했다)
        popover.onClose = async function (skipUndo) {
            // 시간 칸에 쓰다가 바로 다른 곳을 누르면 칸을 떠나기(blur) 전에 창이 닫힌다. 쓰던 칸을 먼저 확정해야 시작을 바꿨을 때 끝도 따라 움직인다
            commitStartOrEnd(document.activeElement);
            const text = titleInput.value.trim();
            const newTitle = text && text !== plan.title ? text : null;  // 비우면 저장하지 않고 원래 이름을 둔다
            const times = readTimes();
            let newTimes = null;
            if (times.error) {
                if (startInput.value !== minToText(plan.start) || endInput.value !== minToText(plan.end)) {
                    showToast("시간은 바꾸지 않았습니다: " + times.error);
                }
            } else if (times.start !== plan.start || times.end !== plan.end) {
                newTimes = times;
            }
            if (!newTitle && !newTimes) {
                return;
            }
            // Ctrl+Z로 되돌릴 요청들. 저장에 성공한 것만 담는다(이름과 시간을 함께 고쳤으면 한 번의 Ctrl+Z로 둘 다 돌린다)
            const undoRequests = [];
            if (linked && newTitle) {
                try {
                    await sendRequest("/api/tasks/" + plan.taskId, "PATCH", { content: newTitle });
                    undoRequests.push({ url: "/api/tasks/" + plan.taskId, method: "PATCH", body: { content: plan.title } });
                } catch (error) {
                    showToast("할 일 이름을 고치지 못했습니다: " + error.message);
                }
            }
            const changes = {};
            const undoChanges = {};
            if (newTimes) {
                changes.start = newTimes.start;
                changes.end = newTimes.end;
                undoChanges.start = plan.start;
                undoChanges.end = plan.end;
            }
            if (!linked && newTitle) {
                changes.title = newTitle;
                undoChanges.title = plan.title;
            }
            if (Object.keys(changes).length > 0) {
                try {
                    await sendRequest("/api/time-blocks/" + plan.id, "PATCH", changes);
                    undoRequests.push({ url: "/api/time-blocks/" + plan.id, method: "PATCH", body: undoChanges });
                } catch (error) {
                    showToast("계획을 고치지 못했습니다: " + error.message);
                }
            }
            if (undoRequests.length > 0 && skipUndo !== true) {
                let what;
                if (newTitle && newTimes) {
                    what = "'" + plan.title + "'의 이름과 시간(" + minToText(plan.start) + "–" + minToText(plan.end) + ")을";
                } else if (newTitle) {
                    what = "이름을 '" + plan.title + "'(으)로";
                } else {
                    what = "'" + plan.title + "'을(를) " + minToText(plan.start) + "–" + minToText(plan.end) + "(으)로";
                }
                rememberUndo({ requests: undoRequests, message: what + " 되돌렸습니다" });
            }
            // 할 일 이름을 바꿨으면 가운데 할 일 목록도 새로 받는다(계획도 함께 받는다). 아니면 계획만 받는다
            await (linked && newTitle ? reloadTodayAndTimeline() : reloadPlans());
        };

        // 네 칸 공통 키: Enter = 저장하고 닫기, Esc = 되돌리고 닫기. 시간 칸은 ↑/↓로 5분씩(Shift면 1시간씩) 움직인다
        [titleInput, startInput, endInput, time.lengthInput].forEach(function (input) {
            input.addEventListener("keydown", function (e) {
                if (e.isComposing) {
                    return;  // 한글을 조합하는 중의 Enter는 글자를 확정하는 키다
                }
                if (e.key === "Enter") {
                    e.preventDefault();
                    commitStartOrEnd(input);
                    const times = readTimes();
                    if (times.error) {
                        // 시간이 틀렸으면 닫지 않고 빨간 칸으로 알린다(고칠 수 있게)
                        showToast(times.error);
                        markTimeError(time);
                        return;
                    }
                    closeTimelinePopover();
                } else if (e.key === "Escape") {
                    e.preventDefault();
                    popover.onClose = null;  // 아무것도 저장하지 않는다
                    closeTimelinePopover();
                } else {
                    time.handleArrow(e, input);
                }
            });
        });

        if (options.focusTime) {
            startInput.focus();
        } else {
            titleInput.focus();
            titleInput.select();
        }

        // 삭제 버튼: 일정이나 할 일 삭제와 같이 두 번 눌러야 지워진다. 한 번 누르고 3초 동안 안 누르면 원래대로 돌아간다
        const buttons = document.createElement("div");
        buttons.className = "tl-pop-buttons";
        let armed = false;
        let armTimer = null;
        const deleteButton = makePopoverButton("삭제", async function () {
            if (!armed) {
                armed = true;
                deleteButton.textContent = "정말?";
                armTimer = setTimeout(function () {
                    armed = false;
                    deleteButton.textContent = "삭제";
                }, 3000);
                return;
            }
            clearTimeout(armTimer);
            popover.onClose = null;  // 지우는 계획의 제목과 시간을 저장하려 하지 않게
            closeTimelinePopover();
            try {
                await sendRequest("/api/time-blocks/" + plan.id, "DELETE");
            } catch (error) {
                showToast("계획을 지우지 못했습니다: " + error.message);
            }
            await reloadPlans();
        }, "danger");
        const spacer = document.createElement("span");
        spacer.className = "spacer";
        buttons.append(deleteButton, spacer);

        // [할 일로 만들기]: 빈칸에 만든 계획(할 일과 연결 안 됨)만. 그날의 할 일을 번호 없이 만들고 이 계획과 연결한다.
        // 빈칸 계획을 저절로 할 일로 만들지 않는 건, "점심" 같은 계획까지 밀린 할 일·우선순위 탭·달력 요약에 쌓이기 때문이다. 필요한 것만 사용자가 고른다
        if (!linked) {
            const makeTaskButton = makePopoverButton("할 일로 만들기", async function () {
                // 고치던 제목과 시간을 먼저 저장한다. 할 일 이름은 서버가 블록에 저장된 제목으로 정하기 때문이다.
                // 시간이 틀렸으면 Enter처럼 창을 닫지 않고 알린다(고칠 수 있게)
                commitStartOrEnd(document.activeElement);
                const times = readTimes();
                if (times.error) {
                    showToast(times.error);
                    return;
                }
                const name = titleInput.value.trim() || plan.title;  // 비운 제목은 저장하지 않으므로(onClose) 원래 제목이 이름이 된다
                const saveEdits = popover.onClose;
                popover.onClose = null;  // 아래에서 직접 기다리며 저장하므로, 창이 닫힐 때 또 저장하지 않게
                closeTimelinePopover();
                await saveEdits(true);  // true: 이 저장은 Ctrl+Z 기록에 남기지 않는다 ([할 일로 만들기]는 되돌리지 않는 동작이라, 반쪽만 되돌아가지 않게)
                try {
                    await sendRequest("/api/time-blocks/" + plan.id + "/make-task", "POST");
                    showToast("'" + name + "'을(를) 할 일로 만들었습니다 (번호 없이)");
                } catch (error) {
                    showToast("할 일로 만들지 못했습니다: " + error.message);
                }
                await reloadTodayAndTimeline();  // 가운데 할 일 목록과 시간표(연결된 계획 모양)를 함께 새로 그린다
            });
            makeTaskButton.className = "tl-make-task";
            makeTaskButton.title = "이 계획으로 그날의 할 일을 만들고 연결합니다 (번호 없이 목록 끝에 들어갑니다)";
            buttons.appendChild(makeTaskButton);
        }

        buttons.appendChild(makePopoverButton("닫기", closeTimelinePopover));
        el.appendChild(buttons);
    });
}

// 시간 줄이 틀렸을 때(readTimes가 error) 어느 칸이 문제인지 빨간 칸으로 보여 준다. 이미 빨간 칸이 있으면 그대로 두고, 없으면 끝 칸을 빨갛게 한다
// (둘 다 읽히는데 끝이 시작보다 빠른 경우)
function markTimeError(time) {
    if (!time.startInput.classList.contains("invalid") && !time.lengthInput.classList.contains("invalid")) {
        time.endInput.classList.add("invalid");
    }
}

// 시간 정하기 창의 처음 시작 시각: 오늘을 보고 있으면 지금 시각을 5분 단위로 올린 값(14:23 → 14:25), 다른 날이면 09:00.
// 계획 길이(length분, 할 일의 걸리는 시간이나 기본 1시간)가 하루 안에 들어가도록 그보다 늦게는 잡지 않는다(1시간이면 23:00까지)
function defaultNewPlanStart(length) {
    let start = 9 * 60;
    if (viewedDate === todayText) {
        const now = new Date();
        start = Math.ceil((now.getHours() * 60 + now.getMinutes()) / 5) * 5;
    }
    return Math.min(start, TL_DAY_MIN - length);
}

// 시간표에서 그 시각이 보이지 않으면 보이도록 스크롤한다(칸 위쪽 1/3쯤에 오게). 이미 보이면 움직이지 않는다
function revealTimelineMinute(min) {
    const y = minToY(min) + TL_SCROLL_PAD;
    if (y < timelineScroll.scrollTop || y > timelineScroll.scrollTop + timelineScroll.clientHeight - 30) {
        timelineCenterHold = false;  // 사용자가 정한 자리로 옮긴 것이므로, 칸 높이가 바뀌어도 설정 위치로 되돌리지 않는다
        timelineScroll.scrollTop = Math.max(0, y - timelineScroll.clientHeight / 3);
    }
}

// 시간 정하기 창: 아직 시간표에 없는 오늘 할 일을 마우스로 끌지 않고 시각을 써서 넣는다(할 일 줄의 "+ 시간"을 누르면 열린다).
//  - 시작·끝·길이 칸은 계획 창과 같다(makePlanTimeRow). 처음에는 시작 칸이 선택되어 있어서 바로 "1430"처럼 쓰면 된다.
//  - Enter나 [넣기]를 눌러야 만든다. 다른 곳을 누르거나 Esc로 닫으면 아무것도 만들지 않는다(실수로 계획이 생기지 않게).
//    계획 창은 닫힐 때 저장하지만, 그건 이미 있는 계획을 고치는 것이라 다르다.
// task: { id, content, duration_min }, anchor: 창을 붙일 곳("+ 시간" 글자). 걸리는 시간을 정해 둔 할 일이면 처음 길이가 그 길이다
function openNewPlanPopover(task, anchor) {
    showTimelinePopover("n:" + task.id, anchor, function (el) {
        const title = document.createElement("h3");
        title.textContent = task.content;
        el.appendChild(title);

        const length = taskPlanLength(task);
        const start = defaultNewPlanStart(length);
        const time = makePlanTimeRow(start, start + length);
        el.appendChild(time.row);

        const tip = document.createElement("p");
        tip.className = "tl-pop-tip";
        tip.textContent = "시작이나 길이를 쓰고 Enter를 누르면 시간표에 넣습니다";
        el.appendChild(tip);

        async function create() {
            time.commit(document.activeElement);  // 쓰던 칸을 먼저 확정한다(시작을 바꿨으면 끝이 따라오게)
            const times = time.readTimes();
            if (times.error) {
                showToast(times.error);
                markTimeError(time);
                return;
            }
            closeTimelinePopover();
            try {
                const plan = await createPlan(times.start, times.end, null, task.id);
                rememberPlanCreated(plan, task.content);  // Ctrl+Z로 이 계획을 지울 수 있게(할 일은 그대로 남는다)
                showToast("'" + task.content + "'을(를) " + minToText(times.start) + "–" + minToText(times.end) + "에 넣었습니다");
            } catch (error) {
                showToast("시간표에 넣지 못했습니다: " + error.message);
            }
            await reloadPlans();  // 시간표를 다시 그리면 할 일 옆 "+ 시간"도 "14:30–15:30"으로 바뀐다(refreshTaskSlots)
            revealTimelineMinute(times.start);
        }

        [time.startInput, time.endInput, time.lengthInput].forEach(function (input) {
            input.addEventListener("keydown", function (e) {
                if (e.isComposing) {
                    return;
                }
                if (e.key === "Enter") {
                    e.preventDefault();
                    create();
                } else if (e.key === "Escape") {
                    e.preventDefault();
                    closeTimelinePopover();
                } else {
                    time.handleArrow(e, input);
                }
            });
        });

        const buttons = document.createElement("div");
        buttons.className = "tl-pop-buttons";
        const spacer = document.createElement("span");
        spacer.className = "spacer";
        buttons.append(spacer, makePopoverButton("닫기", closeTimelinePopover), makePopoverButton("넣기", create, "primary"));
        el.appendChild(buttons);

        time.startInput.focus();  // 포커스되면 글자 전체가 선택된다(makePlanTimeInput)
    });
}

// ----- 할 일을 시간표로 끌어다 놓기 -----
// 할 일 끌기(beginTaskDrag)가 시간표 위에서 끝나면 부른다. 보고 있는 날짜의 할 일이 아니면(할 일 목록, 밀린 할 일) 먼저 그 날짜로 정한다.
// 끄는 동안에는 놓일 자리를 점선 상자로 미리 보여 준다.

let timelineDropPreview = null;

// length: 만들어질 계획의 길이(분). 끄는 할 일의 걸리는 시간이거나 기본 1시간이다(taskPlanLength)
function showTimelineDropPreview(start, text, length) {
    if (!timelineDropPreview) {
        timelineDropPreview = document.createElement("div");
        timelineDropPreview.className = "tl-drop-preview";
        timelineGrid.appendChild(timelineDropPreview);
    }
    timelineDropPreview.style.top = minToY(start) + "px";
    timelineDropPreview.style.height = minToY(length) + "px";
    timelineDropPreview.textContent = minToText(start) + "  " + text;
}

function hideTimelineDropPreview() {
    if (timelineDropPreview) {
        timelineDropPreview.remove();
        timelineDropPreview = null;
    }
}

// 포인터 위치에 놓을 때의 시작 시각 (15분 단위, length분짜리 블록이 하루 안에 들어오도록 맞춘다)
function dropStartMinutes(clientY, length) {
    return clampNumber(floorSnap(yToMin(clientY)), 0, TL_DAY_MIN - length);
}

async function dropTaskOnTimeline(task, start) {
    try {
        const sameDate = task.date === viewedDate;
        if (!sameDate) {
            await sendRequest("/api/tasks/" + task.id, "PATCH", { date: viewedDate });
        }
        const end = start + taskPlanLength(task);  // 걸리는 시간을 정해 둔 할 일은 그 길이, 아니면 1시간
        const plan = await createPlan(start, end, null, task.id);
        // 그날의 할 일을 놓은 것만 Ctrl+Z로 되돌린다. 다른 날(밀린 할 일, 할 일 목록)에서 온 할 일은 날짜까지 바뀌어서
        // 계획만 지우면 반쪽만 되돌아가므로 기록하지 않는다
        if (sameDate) {
            rememberPlanCreated(plan, task.content);
        }
        showToast("'" + task.content + "'을(를) " + minToText(start) + "–" + minToText(end) + "에 배치했습니다");
    } catch (error) {
        showToast("시간표에 놓지 못했습니다: " + error.message);
    }
    await reloadTodayAndInbox();
}

// 할 일 한 줄(<li>)을 만든다. 오늘 탭과 프로젝트 카드가 같이 쓴다. options는 이런 값들을 담은 묶음이다:
//   reload: 할 일을 바꾸거나 지운 뒤 목록을 다시 불러오는 함수 (오늘 탭이면 loadTodayTasks, 프로젝트 탭이면 loadProjects)
//   moveLabel/moveDate: 날짜를 옮기는 버튼("내일로" 등)의 글자와 옮겨 갈 날짜. moveLabel이 없으면 버튼을 안 만든다
//   showDate: 줄에 날짜를 같이 보일지 (밀린 할 일, 프로젝트의 날짜 잡힌 단계)
//   showProject: 줄에 프로젝트 이름표를 같이 보일지 (오늘 탭)
//   editDeadline: 마감일을 바꾸는 버튼을 둘지 (프로젝트 카드). false면 마감일이 있을 때 글자로만 보여준다
//   derived: 하위 단계가 있는 단계인지. true면 체크박스를 잠그고(하위 단계를 다 끝내면 저절로 체크됨) 날짜 옮기기를 막는다
//   countText: 줄에 붙일 "2/3" 같은 하위 단계 진행 글자
//   extraButtons: 삭제 버튼 앞에 더 넣을 버튼들의 리스트 (프로젝트 카드의 "+ 하위")
//   unscheduleOnly: 오늘 탭에서 쓴다. 프로젝트에 연결된 할 일은 지우는 대신 "오늘에서만 빼기"(날짜 제거)로 바꾼다
//   toInbox: 오늘 탭에서 쓴다. 프로젝트 없는 할 일에 "목록으로"(날짜를 빼서 할 일 목록으로 돌려보내기) 버튼을 둔다
//   dragFrom: "inbox"(할 일 목록의 줄)나 "loose"(오늘 탭의 프로젝트 없는 할 일 줄)이면 그 줄을 끌어서 옮길 수 있다
//   undoable: 오늘 탭에서 쓴다. 체크, 번호 빼기·넣기, 이름 고치기를 Ctrl+Z로 되돌릴 수 있게 기록한다
function makeTaskRow(task, options) {
    const item = document.createElement("li");
    item.className = "task-row";
    item.dataset.taskId = task.id;  // 시간표에 배치한 할 일 옆에 시간을 붙일 때(refreshTaskSlots) 이 줄을 찾는 이름표
    item.dataset.done = task.done === 1 ? "1" : "0";  // 끌어서 순서를 바꿀 때 끝내지 않은 줄만 골라내는 이름표(taskInsertIndex)
    if (options.dragFrom) {
        item.classList.add("task-draggable");
        item.addEventListener("pointerdown", function (e) {
            beginTaskDrag(e, item, task, options.dragFrom);
        });
    }

    // 완료 체크박스. 체크하면 서버에 done을 저장하고 목록을 다시 불러온다 (끝낸 것은 아래로 내려간다)
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = task.done === 1;
    checkbox.disabled = !!options.derived;  // 하위 단계가 있는 단계는 직접 체크하지 않는다
    checkbox.addEventListener("change", function () {
        // 오늘 탭에서 체크한 것은 Ctrl+Z로 되돌릴 수 있게 기록한다. 체크를 푼 것은 원래 끝낸 시각을 되살릴 수 없어서 기록하지 않는다
        const undo = options.undoable && checkbox.checked ? taskCheckUndo(task.id, task.content) : null;
        updateTask(task.id, { done: checkbox.checked }, options.reload, undo);
    });

    const content = document.createElement("span");
    content.className = "task-content" + (task.done === 1 ? " done" : "");
    content.textContent = task.content;

    // 오늘 탭 목록에서만: 끝내지 않은 할 일에 "1, 2, 3…" 번호를 붙인다. 끌어서 순서를 바꾸면 번호가 따라 바뀐다.
    // 번호는 모두 같은 모양(파란색)이다. 1번에 붙는 "first" 이름표는 모양에 쓰지 않고 화면 시험(order_test)이 1번을 알아보는 데만 쓴다. 끝낸 할 일과 오늘 탭 밖(밀린 할 일, 프로젝트 카드)에는 loadTodayTasks 등이 rank를 주지 않는다.
    // rank가 "none"이면 번호에서 뺀 할 일이다("점심"처럼 순서를 매길 필요 없는 일). 번호 자리에 점을 두어 체크박스 줄을 맞춘다(글자는 "·"이고, 보이는 모양은 style.css가 그리는 회색 동그라미).
    // 번호나 점을 누르면 번호에서 빼거나 다시 넣는다. <button>이라서 누르기가 줄 끌기로 이어지지 않는다(beginTaskDrag가 버튼을 건너뛴다)
    if (options.rank) {
        const unranked = options.rank === "none";
        const rank = document.createElement("button");
        rank.type = "button";
        rank.className = "task-rank" + (options.rank === 1 ? " first" : "") + (unranked ? " none" : "");
        rank.textContent = unranked ? "·" : options.rank;
        rank.title = unranked
            ? "번호 없는 할 일 (누르면 번호를 붙입니다)"
            : options.rank + "번째로 할 일 (누르면 번호에서 뺍니다. 줄을 끌어서 순서를 바꿉니다)";
        rank.addEventListener("click", function () {
            // Ctrl+Z로 반대로 돌릴 수 있게 기록한다 (번호는 오늘 탭에만 있다)
            const undo = {
                requests: [{ url: "/api/tasks/" + task.id, method: "PATCH", body: { no_rank: unranked } }],
                message: unranked
                    ? "'" + task.content + "'을(를) 다시 번호에서 뺐습니다"
                    : "'" + task.content + "'에 다시 번호를 붙였습니다",
            };
            updateTask(task.id, { no_rank: !unranked }, options.reload, undo);
        });
        item.classList.add("has-rank");  // 메모를 체크박스 글자 줄에 맞추려고 (style.css의 .task-memo-box)
        item.appendChild(rank);
    }
    item.append(checkbox, content);

    // 이름 고치기: 이름을 두 번 클릭하거나 줄의 "수정" 버튼을 누르면 이름 자리가 입력 칸으로 바뀐다.
    // Enter나 다른 곳을 누르면 저장하고, Esc는 취소한다. 비우면 저장하지 않고 원래대로 둔다(지우기는 "삭제" 버튼으로 한다)
    function startEditing() {
        if (item.classList.contains("editing")) {
            return;
        }
        item.classList.add("editing");
        const input = document.createElement("input");
        input.type = "text";
        input.className = "task-edit-input";
        input.value = task.content;
        let finished = false;

        async function finish(save) {
            if (finished) {
                return;  // Enter로 끝낸 뒤 입력 칸이 사라지면서 생기는 blur는 무시한다
            }
            finished = true;
            const text = input.value.trim();
            if (!save || !text || text === task.content) {
                input.replaceWith(content);
                item.classList.remove("editing");
                return;
            }
            try {
                await sendRequest("/api/tasks/" + task.id, "PATCH", { content: text });
                if (options.undoable) {
                    // Ctrl+Z로 원래 이름으로 돌릴 수 있게 기록한다 (오늘 탭에서 고친 것만)
                    rememberUndo({
                        requests: [{ url: "/api/tasks/" + task.id, method: "PATCH", body: { content: task.content } }],
                        message: "이름을 '" + task.content + "'(으)로 되돌렸습니다",
                    });
                }
                task.content = text;
                await options.reload();  // 목록을 다시 그리면 새 이름으로 나온다
            } catch (error) {
                showToast("이름을 고치지 못했습니다: " + error.message);
                input.replaceWith(content);
                item.classList.remove("editing");
            }
        }

        input.addEventListener("keydown", function (e) {
            if (e.isComposing) {
                return;  // 한글을 조합하는 중의 Enter는 글자를 확정하는 키다 (오늘 탭 입력칸과 같은 이유)
            }
            if (e.key === "Enter") {
                e.preventDefault();
                finish(true);
            } else if (e.key === "Escape") {
                e.preventDefault();
                finish(false);
            }
        });
        input.addEventListener("blur", function () {
            finish(true);
        });
        content.replaceWith(input);
        input.focus();
        input.select();
    }
    content.addEventListener("dblclick", startEditing);
    content.title = "두 번 클릭해서 이름 고치기";

    if (options.countText) {
        const count = document.createElement("span");
        count.className = "task-count";
        count.textContent = options.countText;
        item.appendChild(count);
    }

    // 걸리는 시간("15분"): 오늘 탭의 목록(그날 할 일, 밀린 할 일, 할 일 목록)에서만 다룬다(options.editDuration).
    // 정해 두었으면 줄에 늘 보이는 작은 회색 글자이고, 누르면 길이를 고르는 작은 창이 열린다.
    // 아직 안 정했으면 같은 자리에 "+ 길이"가 있다. "+ 시간"처럼 마우스를 올린 줄에서만 보이고, 안 보일 때도 자리는 차지한다(style.css).
    // 처음에는 마우스를 올리면 뜨는 버튼 묶음에 "길이" 버튼을 넣었는데, 시간과 프로젝트 이름표가 있는 줄에서는 버튼이 하나 늘어난 만큼
    // 줄이 넘쳐서 마우스를 올릴 때마다 이름이 두 줄로 접히며 줄이 들썩였다(tl_test가 잡음). 그래서 자리를 미리 잡아 두는 방식으로 바꿨다.
    // 끝낸 할 일에는 두지 않는다. data-duration은 "+ 시간" 창(refreshTaskSlots)이 이 줄의 길이를 읽어 가는 이름표다
    if (options.editDuration) {
        item.dataset.duration = task.duration_min || "";
        if (task.duration_min) {
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = "task-duration";
            chip.textContent = durationText(task.duration_min);
            chip.title = "걸릴 시간 (누르면 바꿉니다)";
            chip.addEventListener("click", function () {
                openTaskDurationPopover(task, chip, options);
            });
            item.appendChild(chip);
        } else if (task.done !== 1) {
            const add = document.createElement("button");
            add.type = "button";
            add.className = "task-duration task-duration-empty";
            add.textContent = "+ 길이";
            add.title = "몇 분 걸릴지 정하기 (시각은 정하지 않습니다)";
            add.addEventListener("click", function () {
                openTaskDurationPopover(task, add, options);
            });
            item.appendChild(add);
        }
    }

    // 프로젝트에 연결된 할 일이면 프로젝트 색 동그라미와 이름을 붙인다. 하위 단계면 상위 단계 이름도 같이 붙는다
    if (options.showProject && task.project_name) {
        item.appendChild(makeProjectChip(task.project_name, task.project_color, task.parent_content));
    }

    // 마우스를 올렸을 때만 줄 오른쪽에 뜨는 버튼들을 모아두는 묶음 (모양은 style.css의 .task-actions).
    // 버튼이 줄마다 항상 늘어서 있으면 화면이 복잡해서, 평소에는 숨겨두고 필요할 때만 보이게 한다
    const actions = document.createElement("span");
    actions.className = "task-actions";

    // 메모: 줄 아래 칸에 작은 회색 글씨로 보인다 (모양은 style.css의 .task-memo-box. 메모가 있을 때만 줄이 두 줄이 된다).
    // 메모가 없을 때는 마우스를 올리면 뜨는 "메모" 버튼으로 쓰기 시작한다 (메모가 생기면 버튼은 CSS로 숨겨진다)
    const memoBox = makeInlineMemo({
        text: task.memo,
        placeholder: "예: 준비물, 참고 링크",
        maxLength: TASK_MEMO_MAX,
        boxClass: "task-memo-box",
        viewClass: "task-memo",
        inputClass: "task-memo-input",
        save: async function (text) {
            await sendRequest("/api/tasks/" + task.id, "PATCH", { memo: text });
            task.memo = text;
        },
    });
    item.appendChild(memoBox);
    const memoButton = document.createElement("button");
    memoButton.className = "task-memo-button";
    memoButton.textContent = "메모";
    memoButton.title = "이 할 일에 메모 붙이기";
    memoButton.addEventListener("click", memoBox.startEditing);
    actions.appendChild(memoButton);

    // 마감일: 프로젝트 카드에서는 눌러서 바꿀 수 있는 버튼, 그 밖에서는 글자로만 보여준다.
    // 마감일이 정해져 있으면 줄에 항상 보이고, 아직 없으면 "마감일" 버튼이 마우스를 올렸을 때만 뜬다
    if (options.editDeadline) {
        const deadlineControl = makeDeadlineControl(task, options.reload);
        (task.deadline ? item : actions).appendChild(deadlineControl);
    } else if (task.deadline) {
        const deadline = describeDeadline(task.deadline);
        const deadlineText = document.createElement("span");
        deadlineText.className = "task-deadline" + (deadline.urgent && task.done !== 1 ? " urgent" : "");
        deadlineText.textContent = "마감 " + deadline.short;
        item.appendChild(deadlineText);
    }

    if (options.showDate && task.date) {
        const date = document.createElement("span");
        date.className = "task-date";
        date.textContent = task.date.slice(5).replace("-", "/");  // "2026-10-17" → "10/17"
        item.appendChild(date);
    }

    // 끝낸 할 일은 옮길 필요가 없으므로 버튼을 만들지 않는다
    if (task.done !== 1 && options.moveLabel) {
        const moveButton = document.createElement("button");
        moveButton.textContent = options.moveLabel;
        moveButton.addEventListener("click", function () {
            updateTask(task.id, { date: options.moveDate }, options.reload);
        });
        actions.appendChild(moveButton);
    }

    (options.extraButtons || []).forEach(function (button) {
        actions.appendChild(button);
    });

    // 오늘 탭의 프로젝트 할 일: 지우면 프로젝트의 단계까지 사라지므로, 지우는 대신 오늘 목록에서만 뺀다.
    // 날짜(date)만 비우면 단계는 프로젝트 카드에 그대로 남는다. 끝낸 할 일은 "오늘 한 일의 기록"이라서 빼기 버튼을 두지 않는다
    // (지우고 싶으면 프로젝트 카드에서 지운다)
    if (options.unscheduleOnly && task.project_id) {
        if (task.done !== 1 && task.date) {
            const removeButton = document.createElement("button");
            removeButton.textContent = "빼기";
            removeButton.title = "오늘 할 일에서만 빼고, 프로젝트에는 그대로 남겨둡니다";
            removeButton.addEventListener("click", function () {
                updateTask(task.id, { date: null }, options.reload);
            });
            actions.appendChild(removeButton);
        }
        if (actions.children.length > 0) {
            item.appendChild(actions);
        }
        return item;
    }

    // 오늘 탭의 프로젝트 없는 할 일: 날짜를 빼서 "할 일 목록"으로 돌려보낸다(나중으로 미루기). 끝낸 것과 날짜 없는 것은 해당 없다
    if (options.toInbox && !task.project_id && task.done !== 1 && task.date) {
        const inboxButton = document.createElement("button");
        inboxButton.textContent = "목록으로";
        inboxButton.title = "날짜를 빼고 '할 일 목록'으로 돌려보냅니다";
        inboxButton.addEventListener("click", function () {
            updateTask(task.id, { date: null }, options.reload);
        });
        actions.appendChild(inboxButton);
    }

    // 삭제 버튼: 일정 삭제와 같이 두 번 눌러야 지워진다. 한 번 누르고 3초 동안 안 누르면 원래대로 돌아간다
    const deleteButton = document.createElement("button");
    deleteButton.className = "danger";
    deleteButton.textContent = "삭제";
    let armed = false;
    let armTimer = null;
    deleteButton.addEventListener("click", async function () {
        if (!armed) {
            armed = true;
            deleteButton.textContent = "정말?";
            armTimer = setTimeout(function () {
                armed = false;
                deleteButton.textContent = "삭제";
            }, 3000);
            return;
        }
        clearTimeout(armTimer);
        try {
            await sendRequest("/api/tasks/" + task.id, "DELETE");
            await options.reload();
        } catch (error) {
            showToast("할 일을 지우지 못했습니다: " + error.message);
        }
    });
    actions.appendChild(deleteButton);
    item.appendChild(actions);

    return item;
}

// ----- 할 일의 걸리는 시간 -----
// "몇 시부터 몇 시까지"는 정하지 않고 "15분 걸릴 것"만 적어 두는 값(tasks.duration_min, 2026-11-23 사용자 요청).
// 할 일 줄의 "15분" 글자나 "+ 길이"를 누르면 작은 창이 열린다. 자주 쓰는 길이 버튼을 누르면 바로 저장되고,
// 그 밖의 길이는 칸에 "40", "1:30", "1시간 20분"처럼 쓰고 Enter(또는 [정하기])로 저장한다. 읽는 방법은 계획 창의 길이 칸과 같다(parseDurationText).
// 시간표 계획 창과 같은 작은 창(showTimelinePopover)을 써서, 창 밖을 누르거나 Esc를 누르면 닫히는 방식도 같다.
const TASK_DURATION_PRESETS = [15, 30, 45, 60, 90, 120];  // 창에 버튼으로 늘어놓는 길이(분)
const TASK_DURATION_MIN = 5;         // 가장 짧은 길이(분). 서버(app.py의 TASK_DURATION_MIN)와 같은 값
const TASK_DURATION_MAX = 12 * 60;   // 가장 긴 길이(분). 서버와 같은 값

// task: 할 일 한 줄의 내용(서버에서 받은 것), anchor: 창을 붙일 곳, options: makeTaskRow의 options(reload, undoable를 쓴다)
function openTaskDurationPopover(task, anchor, options) {
    const current = task.duration_min || null;  // 지금 정해 둔 길이. 안 정했으면 null

    // min이 null이면 길이를 지운다. 오늘 탭에서 바꾼 것이면 Ctrl+Z로 원래 길이로 되돌릴 수 있게 기록한다
    async function save(min) {
        closeTimelinePopover();
        if (min === current) {
            return;  // 같은 값을 다시 고른 것은 바뀐 게 없으므로 저장도 기록도 하지 않는다
        }
        const undo = options.undoable ? {
            requests: [{ url: "/api/tasks/" + task.id, method: "PATCH", body: { duration_min: current } }],
            message: "'" + task.content + "'의 걸리는 시간을 " + (current ? durationText(current) + "(으)로" : "정하기 전으로") + " 되돌렸습니다",
        } : null;
        await updateTask(task.id, { duration_min: min }, options.reload, undo);
    }

    showTimelinePopover("d:" + task.id, anchor, function (el) {
        const title = document.createElement("h3");
        title.textContent = task.content;
        const sub = document.createElement("p");
        sub.className = "tl-pop-sub";
        sub.textContent = "얼마나 걸릴까요? 시간표로 끌어다 놓으면 이 길이로 들어갑니다";
        el.append(title, sub);

        // 자주 쓰는 길이 버튼들. 일정 창의 길이 버튼과 같은 모양이고, 지금 길이와 같은 버튼은 파랗게 강조한다(active)
        const chips = document.createElement("div");
        chips.className = "duration-chips";
        TASK_DURATION_PRESETS.forEach(function (min) {
            const chip = makePopoverButton(durationText(min), function () {
                save(min);
            }, "duration-chip" + (min === current ? " active" : ""));
            chips.appendChild(chip);
        });
        el.appendChild(chips);

        // 직접 쓰는 칸. 버튼에 없는 길이(예: 40분)가 정해져 있으면 그 값을 미리 넣어 둔다
        const input = document.createElement("input");
        input.type = "text";
        input.className = "task-duration-input";
        input.placeholder = "직접 쓰기: 40, 1:30, 1시간 20분";
        input.value = current && !TASK_DURATION_PRESETS.includes(current) ? durationText(current) : "";
        el.appendChild(input);

        function saveTyped() {
            const min = parseDurationText(input.value);
            if (min === null || min < TASK_DURATION_MIN || min > TASK_DURATION_MAX) {
                input.classList.add("invalid");
                showToast("길이는 " + TASK_DURATION_MIN + "분에서 " + (TASK_DURATION_MAX / 60) + "시간 사이로, 40이나 1시간 20분처럼 써 주세요.");
                return;
            }
            save(min);
        }

        input.addEventListener("input", function () {
            input.classList.remove("invalid");
        });
        input.addEventListener("keydown", function (e) {
            if (e.isComposing) {
                return;  // 한글을 조합하는 중의 Enter는 글자를 확정하는 키다
            }
            if (e.key === "Enter") {
                e.preventDefault();
                saveTyped();
            } else if (e.key === "Escape") {
                e.preventDefault();
                closeTimelinePopover();
            }
        });

        const buttons = document.createElement("div");
        buttons.className = "tl-pop-buttons";
        if (current) {
            buttons.appendChild(makePopoverButton("길이 지우기", function () {
                save(null);
            }));
        }
        const spacer = document.createElement("span");
        spacer.className = "spacer";
        buttons.append(spacer, makePopoverButton("닫기", closeTimelinePopover), makePopoverButton("정하기", saveTyped, "primary"));
        el.appendChild(buttons);

        input.focus();  // 창이 열리면 바로 "40"처럼 쓸 수 있게 한다
    });
}

// 끝내지 않은 할 일들의 걸리는 시간을 더해 제목 옆에 "· 총 1시간 30분 남음"으로 보여 준다(2026-11-23 사용자가 고른 문구. 처음의 "남은 1시간 30분"은 뜻이 안 와닿는다고 함).
// 길이를 안 정한 할 일은 더할 수 없으므로 빼고 더하고, 그런 할 일이 있으면 마우스를 올렸을 때 몇 개가 빠졌는지 알려 준다.
// 길이를 정한 할 일이 하나도 없으면 비워 둔다(길이를 안 쓰는 날에는 아무것도 보이지 않게)
function showTasksTotal(openTasks) {
    let total = 0;
    let missing = 0;
    openTasks.forEach(function (task) {
        if (task.duration_min) {
            total += task.duration_min;
        } else {
            missing++;
        }
    });
    if (total === 0) {
        tasksTotal.textContent = "";
        tasksTotal.title = "";
        return;
    }
    tasksTotal.textContent = "· 총 " + durationText(total) + " 남음";
    tasksTotal.title = "끝내지 않은 할 일의 걸리는 시간 합계" + (missing ? " (길이를 안 정한 " + missing + "개는 빼고 더했습니다)" : "");
}

// 할 일을 시간표에 넣을 때의 계획 길이(분): 걸리는 시간을 정해 두었으면 그 길이, 아니면 설정 탭의 "시간표에 넣을 때 기본 길이"
// (settings.planDefaultMinutes, 설정을 아직 못 받았으면 1시간). 하루(24시간)보다 길 수는 없다
function taskPlanLength(task) {
    return task.duration_min ? Math.min(task.duration_min, TL_DAY_MIN) : (settings.planDefaultMinutes || TL_DEFAULT_LENGTH);
}

// 서버에서 할 일 목록을 받아와서 오른쪽에 그린다
async function loadTodayTasks() {
    const date = viewedDate;  // loadTimeline과 같은 이유로, 요청 시점의 날짜를 기억해둔다
    const response = await fetch("/api/tasks?date=" + date);
    if (!response.ok) {
        throw new Error("서버 오류: " + response.status);
    }
    const data = await response.json();
    if (date !== viewedDate) {
        return;
    }
    const isToday = date === todayText;

    // 그날의 할 일: 버튼은 날짜를 다음 날로 바꾼다. 날짜가 보고 있는 날과 다른 항목
    // (예: 17일에 적고 19일에 끝낸 일)은 원래 날짜를 같이 보여준다
    todayTasksList.innerHTML = "";
    if (data.tasks.length === 0) {
        showEmptyMessage(todayTasksList, isToday ? "오늘 할 일이 없습니다." : "할 일이 없습니다.");
    }
    // 끝내지 않은 할 일의 번호를 화면 순서대로 기억해 둔다 (끌어서 순서를 바꿀 때 새 순서를 만드는 데 쓴다).
    // 번호에서 뺀 할 일(no_rank)도 자리는 그대로라서 여기에 함께 넣는다. 그래야 끌기 코드가 번호 없는 줄을 따로 다루지 않아도 된다
    const openTasks = data.tasks.filter(function (task) {
        return task.done !== 1;
    });
    todayTaskOrder = openTasks.map(function (task) {
        return task.id;
    });
    todayUnrankedIds = new Set(openTasks.filter(function (task) {
        return task.no_rank === 1;
    }).map(function (task) {
        return task.id;
    }));
    // 끝내지 않은 할 일에는 하나뿐이어도 늘 번호 칸이 있다(번호 또는 점). 예전에는 하나뿐이면 번호를 숨겼는데, 그러면 하나 남은 할 일의
    // 점을 눌러 번호를 붙인 순간 번호 칸이 사라져서 다시 점으로 돌릴 수 없었다(2026-11-10 사용자 요청으로 바꿈).
    // 번호는 번호 있는 할 일만 1, 2, 3…으로 센다. 번호 없는 줄은 건너뛴다
    let rankCounter = 0;
    data.tasks.forEach(function (task) {
        const isOpen = task.done !== 1;
        let rank = null;
        if (isOpen) {
            if (task.no_rank === 1) {
                rank = "none";
            } else {
                rankCounter++;
                rank = rankCounter;
            }
        }
        todayTasksList.appendChild(makeTaskRow(task, {
            rank: rank,
            reload: reloadTodayAndInbox,
            moveLabel: isToday ? "내일로" : "다음 날로",
            moveDate: addDaysToText(date, 1),
            showDate: task.date !== date,
            showProject: true,
            unscheduleOnly: true,
            toInbox: true,
            // 끌 수 있는 할 일: 프로젝트 없는 할 일("loose")은 시간표나 "할 일 목록"으로, 프로젝트 할 일("project")은 시간표로(또는 작은 달력 날짜로)
            dragFrom: task.done === 1 ? null : (task.project_id ? "project" : "loose"),
            undoable: true,
            editDuration: true,
        }));
    });
    showTasksTotal(openTasks);  // 제목 옆 "· 총 1시간 30분 남음"

    loadMiniTaskDays();  // 할 일이 바뀌었을 수 있으니 작은 달력의 점도 새로 받는다

    // 밀린 할 일은 "오늘 기준"의 개념이라서 오늘을 볼 때만 보인다. 있을 때만 구역을 보이고, "오늘로" 버튼은 날짜를 오늘로 바꾼다
    overdueTasksList.innerHTML = "";
    overdueSection.hidden = !isToday || data.overdue.length === 0;
    if (isToday) {
        data.overdue.forEach(function (task) {
            overdueTasksList.appendChild(makeTaskRow(task, {
                reload: reloadTodayAndInbox,
                moveLabel: "오늘로",
                moveDate: todayText,
                showDate: true,
                showProject: true,
                unscheduleOnly: true,
                toInbox: true,
                dragFrom: task.project_id ? "project" : "loose",
                undoable: true,
                editDuration: true,
            }));
        });
    }
    refreshTaskSlots();  // 시간표에 배치한 할 일 옆에 "16:30–18:30"을 붙인다
}

// 할 일의 일부(완료 여부, 날짜)를 바꾸고 reload()로 목록을 다시 불러온다.
// undo: Ctrl+Z 기록(rememberUndo에 넣을 묶음). 주면 바꾸기에 성공했을 때만 기록한다
async function updateTask(taskId, changes, reload, undo) {
    try {
        await sendRequest("/api/tasks/" + taskId, "PATCH", changes);
        if (undo) {
            rememberUndo(undo);
        }
    } catch (error) {
        showToast("할 일을 바꾸지 못했습니다: " + error.message);
    }
    // 성공이든 실패든 서버에 있는 실제 모습으로 화면을 맞춘다
    await reload();
}

// 프로젝트 이름표: 프로젝트 색 동그라미 + 이름. 오늘 탭의 할 일 줄에 쓴다.
// parentContent(상위 단계 이름)가 있으면 "프로젝트 › 상위 단계"로 보여줘서, 하위 단계가 어느 일의 일부인지 알 수 있게 한다
function makeProjectChip(name, color, parentContent) {
    const chip = document.createElement("span");
    chip.className = "project-chip";

    const dot = document.createElement("span");
    dot.className = "event-dot";
    dot.style.backgroundColor = color;

    chip.append(dot, parentContent ? name + " › " + parentContent : name);  // 글자는 append로 넣으면 HTML이 아니라 그냥 글자로 들어간다
    return chip;
}

// 마감일을 바꾸는 버튼을 만든다 (프로젝트 카드의 단계 줄). 마감일이 없으면 "마감일", 있으면 "마감 11/18 (D-30)"이 적혀 있다.
// 누르면 날짜 고르는 창이 열린다. <input type="date">를 투명하게 버튼 위에 겹쳐두고 showPicker()로 그 창을 연다.
// 마감일이 있을 때는 옆에 지우는 ✕ 버튼도 붙는다
function makeDeadlineControl(task, reload) {
    const wrapper = document.createElement("span");
    wrapper.className = "deadline-control";

    const input = document.createElement("input");
    input.type = "date";
    input.className = "deadline-input";
    input.value = task.deadline || "";

    const button = document.createElement("button");
    if (task.deadline) {
        const deadline = describeDeadline(task.deadline);
        button.textContent = "마감 " + deadline.short;
        // 마감이 임박했거나 지났는데 아직 안 끝낸 단계만 빨갛게 강조한다
        if (deadline.urgent && task.done !== 1) {
            button.className = "urgent";
        }
    } else {
        button.textContent = "마감일";
    }
    button.title = "마감일 정하기";
    button.addEventListener("click", function () {
        try {
            input.showPicker();  // 날짜 고르는 창을 연다
        } catch (error) {
            // showPicker를 쓸 수 없는 환경이면, 날짜 칸을 그대로 보여줘서 직접 입력할 수 있게 한다
            input.classList.add("visible");
            input.focus();
        }
    });
    // 날짜를 고르면(change) 서버에 저장하고 목록을 다시 불러온다
    input.addEventListener("change", function () {
        updateTask(task.id, { deadline: input.value || null }, reload);
    });
    wrapper.append(input, button);

    if (task.deadline) {
        const clear = document.createElement("button");
        clear.className = "clear";  // 줄에 마우스를 올렸을 때만 보이게 하려고 style.css가 찾는 이름
        clear.textContent = "✕";
        clear.title = "마감일 지우기";
        clear.addEventListener("click", function () {
            updateTask(task.id, { deadline: null }, reload);
        });
        wrapper.appendChild(clear);
    }
    return wrapper;
}

// ----- 작은 달력 -----
// 오늘 탭 왼쪽 위의 한 달짜리 달력. 날짜를 누르면 그날의 일정과 할 일로 넘어가서, ◀ ▶로 하루씩 넘기지 않고도 멀리 있는 날로 갈 수 있다.
// 지금 보고 있는 날은 파란 바탕, 오늘은 테두리 고리, 할 일이 있는 날은 작은 점(안 끝낸 것이 있으면 파랑, 모두 끝냈으면 회색)으로 보인다.
// 달을 넘기는 ‹ ›는 달력만 움직이고, 보고 있는 날은 바꾸지 않는다. ◀ ▶나 날짜 누르기로 날이 바뀌면 달력도 그 달로 따라간다.
// 할 일 목록의 할 일을 끌어다 날짜 칸에 놓으면 그 날짜로 정해진다. FullCalendar는 쓰지 않고 직접 만든다(한 달 격자 하나면 되고, 오늘 탭의 날짜 이동과 한 몸으로 움직여야 해서)

const miniCalendar = document.getElementById("mini-calendar");
const MINI_WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];  // 큰 캘린더(한국어 설정)와 같이 일요일부터 시작한다
let miniMonth = null;      // 지금 달력이 보여주는 달 { year, month(0~11) }
let miniTaskDays = {};     // 날짜 → { open: 안 끝낸 개수, done: 끝낸 개수 }. 점을 찍으려고 서버에서 받아 둔다
let miniRequest = 0;       // 가장 최근 요청의 번호. 늦게 도착한 옛 응답이 새 달을 덮지 않게 한다 (캘린더 탭의 할 일 요약과 같은 이유)

// 보고 있는 날짜의 달로 달력을 맞춘다 (showDay가 부른다)
function syncMiniCalendar() {
    const [year, month] = viewedDate.split("-").map(Number);
    miniMonth = { year: year, month: month - 1 };
    renderMiniCalendar();
}

// 달력 상자를 다시 그린다: 머리줄(‹ 2026년 10월 ›), 요일 줄, 6주 × 7일 격자
function renderMiniCalendar() {
    if (!miniMonth) {
        return;
    }
    miniCalendar.innerHTML = "";

    const head = document.createElement("div");
    head.className = "mini-head";
    const prev = document.createElement("button");
    prev.className = "mini-nav";
    prev.textContent = "‹";
    prev.title = "이전 달";
    prev.addEventListener("click", function () {
        moveMiniMonth(-1);
    });
    const next = document.createElement("button");
    next.className = "mini-nav";
    next.textContent = "›";
    next.title = "다음 달";
    next.addEventListener("click", function () {
        moveMiniMonth(1);
    });
    const title = document.createElement("span");
    title.className = "mini-title";
    title.textContent = miniMonth.year + "년 " + (miniMonth.month + 1) + "월";
    head.append(prev, title, next);

    const grid = document.createElement("div");
    grid.className = "mini-grid";
    MINI_WEEKDAYS.forEach(function (name) {
        const label = document.createElement("span");
        label.className = "mini-weekday";
        label.textContent = name;
        grid.appendChild(label);
    });

    // 그 달 1일이 들어 있는 주의 일요일부터 6주(42일)를 그린다. 앞뒤 달의 날짜는 흐리게 보인다
    const first = new Date(miniMonth.year, miniMonth.month, 1);
    const start = addDays(first, -first.getDay());
    for (let i = 0; i < 42; i++) {
        const date = addDays(start, i);
        const dateText = toDateText(date);
        const button = document.createElement("button");
        button.className = "mini-day";
        button.dataset.date = dateText;
        button.textContent = date.getDate();
        button.title = (date.getMonth() + 1) + "월 " + date.getDate() + "일";
        if (date.getMonth() !== miniMonth.month) {
            button.classList.add("other-month");
        }
        if (dateText === todayText) {
            button.classList.add("today");
        }
        if (dateText === viewedDate) {
            button.classList.add("selected");
        }
        button.addEventListener("click", function () {
            if (dateText !== viewedDate) {
                showDay(dateText);
            }
        });
        grid.appendChild(button);
    }
    miniCalendar.append(head, grid);
    paintMiniDots();
    loadMiniTaskDays();
}

// 달만 넘긴다(보고 있는 날은 그대로). 보고 있는 날이 다른 달에 있으면 달력에 파란 칸이 안 보일 뿐이다
function moveMiniMonth(delta) {
    const next = new Date(miniMonth.year, miniMonth.month + delta, 1);
    miniMonth = { year: next.getFullYear(), month: next.getMonth() };
    renderMiniCalendar();
}

// 보이는 42일의 할 일 개수를 서버에서 받아 점을 찍는다. 내 컴퓨터 DB만 읽으므로 빠르다. 할 일을 바꿀 때마다(loadTodayTasks) 다시 불러온다
async function loadMiniTaskDays() {
    const cells = miniCalendar.querySelectorAll(".mini-day");
    if (cells.length === 0) {
        return;
    }
    const start = cells[0].dataset.date;
    const end = addDaysToText(cells[cells.length - 1].dataset.date, 1);  // end는 포함하지 않는 날짜
    const request = ++miniRequest;
    try {
        const response = await fetch("/api/task-days?start=" + start + "&end=" + end);
        if (!response.ok) {
            return;
        }
        const days = await response.json();
        if (request !== miniRequest) {
            return;  // 그 사이 달이 또 바뀌었다면 이 응답은 버린다
        }
        miniTaskDays = {};
        Object.keys(days).forEach(function (dateText) {
            const tasks = days[dateText];
            const done = tasks.filter(function (task) {
                return task.done === 1;
            }).length;
            miniTaskDays[dateText] = { open: tasks.length - done, done: done };
        });
        paintMiniDots();
    } catch (error) {
        // 점은 덤이라서 실패해도 달력은 그대로 쓸 수 있다
    }
}

// 받아 둔 개수대로 날짜 칸에 점을 붙였다 뗀다
function paintMiniDots() {
    miniCalendar.querySelectorAll(".mini-day").forEach(function (button) {
        const old = button.querySelector(".mini-dot");
        if (old) {
            old.remove();
        }
        const info = miniTaskDays[button.dataset.date];
        if (info) {
            const dot = document.createElement("span");
            dot.className = "mini-dot" + (info.open === 0 ? " done" : "");
            button.appendChild(dot);
            button.title = button.title.split(" · ")[0] + " · 할 일 " + (info.open + info.done) + "개" + (info.open > 0 ? " (" + info.open + " 남음)" : " (완료)");
        }
    });
}

// ----- 할 일 목록(수집함) -----
// 날짜를 아직 정하지 않은 할 일(프로젝트 없는 것만)을 모아 두는 오른쪽 패널. 먼저 줄줄이 적어 두고, 나중에 날짜를 정해 준다.
// 날짜를 정하는 방법은 둘이다: (1) 줄에 마우스를 올리면 나오는 [오늘] [내일] [날짜…] 버튼, (2) 줄을 가운데 "할 일" 칸으로 끌어다 놓기(보고 있는 날짜로 정해진다).
// 반대로 오늘 탭의 프로젝트 없는 할 일을 이 칸으로 끌어다 놓거나 "목록으로" 버튼을 누르면 날짜가 빠져서 다시 이 목록으로 돌아온다

// 오늘 탭의 할 일과 할 일 목록을 함께 다시 불러온다 (할 일이 이쪽 목록과 저쪽 목록 사이를 오가기 때문에 둘 다 맞춰야 한다)
// 시간표의 계획 블록도 함께 맞춘다: 할 일을 지우면 그 블록도 지워지고, 끝내면 블록도 끝낸 모양이 되기 때문이다
async function reloadTodayAndInbox() {
    await Promise.all([loadTodayTasks(), loadInbox(), reloadPlans()]);
}

async function loadInbox() {
    const response = await fetch("/api/inbox");
    if (!response.ok) {
        throw new Error("서버 오류: " + response.status);
    }
    const tasks = await response.json();
    inboxList.innerHTML = "";
    inboxCount.textContent = tasks.length > 0 ? "(" + tasks.length + ")" : "";
    if (tasks.length === 0) {
        showEmptyMessage(inboxList, "날짜를 정하지 않은 할 일이 없습니다.");
    }
    tasks.forEach(function (task) {
        inboxList.appendChild(makeTaskRow(task, {
            reload: reloadTodayAndInbox,
            dragFrom: "inbox",
            editDuration: true,
            extraButtons: [
                makeAssignButton("오늘", function () { return todayText; }, task),
                makeAssignButton("내일", function () { return addDaysToText(todayText, 1); }, task),
                makeDatePickButton(task),
            ],
        }));
    });
}

// 할 일의 날짜를 정하고(PATCH) 두 목록을 다시 불러온다. 몇 월 며칠로 갔는지 알려 줘서, 가운데 목록에 안 보이는 날짜여도 잘 갔다는 것을 안다
async function assignTaskDate(task, dateText) {
    try {
        await sendRequest("/api/tasks/" + task.id, "PATCH", { date: dateText });
        const label = dateText === todayText ? "오늘" : dateText.slice(5).replace("-", "/");
        showToast("'" + task.content + "'을(를) " + label + " 할 일로 정했습니다");
    } catch (error) {
        showToast("날짜를 정하지 못했습니다: " + error.message);
    }
    await reloadTodayAndInbox();
}

// [오늘] [내일] 같은 버튼. getDate는 누른 순간의 날짜를 돌려주는 함수다 (자정을 넘겨 켜 둬도 맞도록 미리 계산해 두지 않는다)
function makeAssignButton(label, getDate, task) {
    const button = document.createElement("button");
    button.textContent = label;
    button.title = "이 할 일을 " + label + "로 정하기";
    button.addEventListener("click", function () {
        assignTaskDate(task, getDate());
    });
    return button;
}

// [날짜…] 버튼: 누르면 날짜 고르는 창이 열리고, 고르면 그 날짜로 정한다. 마감일 버튼과 같은 방식(투명한 <input type="date">를 겹쳐 두고 showPicker()로 연다)
function makeDatePickButton(task) {
    const wrapper = document.createElement("span");
    wrapper.className = "date-pick";
    const input = document.createElement("input");
    input.type = "date";
    input.tabIndex = -1;
    const button = document.createElement("button");
    button.textContent = "날짜…";
    button.title = "날짜를 골라서 정하기";
    button.addEventListener("click", function () {
        try {
            input.showPicker();
        } catch (error) {
            input.style.pointerEvents = "auto";  // showPicker를 쓸 수 없는 환경이면 날짜 칸을 그대로 눌러서 고른다
            input.style.opacity = "1";
            input.focus();
        }
    });
    input.addEventListener("change", function () {
        if (input.value) {
            assignTaskDate(task, input.value);
        }
    });
    wrapper.append(input, button);
    return wrapper;
}

// 입력 칸의 글자를 날짜 없는 할 일로 추가한다. 연달아 적을 수 있게 추가한 뒤에도 입력 칸에 커서를 둔다
async function addInboxTask() {
    const content = inboxInput.value.trim();
    if (!content) {
        return;
    }
    try {
        await sendRequest("/api/tasks", "POST", { content: content, date: null, projectId: null });
        inboxInput.value = "";
        await loadInbox();
    } catch (error) {
        showToast("할 일을 추가하지 못했습니다: " + error.message);
    }
    inboxInput.focus();
}

inboxAddButton.addEventListener("click", addInboxTask);
inboxInput.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.isComposing) {  // 한글 조합 중의 Enter는 글자를 확정하는 키라서 무시한다 (오늘 탭 입력칸과 같은 이유)
        addInboxTask();
    }
});

// ----- 할 일 끌어다 놓기 -----
// 프로젝트 끌기, 우선순위 탭과 같은 포인터 이벤트 방식이다. 다만 줄이 다시 그려져도(다른 곳에서 목록을 새로 불러와도) 끌기가 끊기지 않게
// 이벤트를 줄이 아니라 document에 건다. 줄 안의 체크박스, 버튼, 입력칸을 누른 것은 끌기가 아니고, 4px 넘게 움직여야 끌기로 본다.
//   할 일 목록 → 가운데 "할 일" 칸: 보고 있는 날짜로 정한다
//   오늘 탭의 프로젝트 없는 할 일 → 오른쪽 "할 일 목록" 칸: 날짜를 뺀다

let taskDrag = null;  // 끄는 중에만 값이 있다: { task, item, from, startX, startY, ghost, hover, insertIndex, dropMin, stepList }

// ----- 오늘 할 일 순서 바꾸기 -----
// 오늘 탭의 "오늘 할 일" 목록에서 줄을 끌어다 같은 목록의 다른 자리에 놓으면 그 자리로 순서가 바뀌고(서버에 날짜별로 저장된다),
// 끝내지 않은 할 일 앞에 1, 2, 3… 번호가 붙는다. "밀린 할 일"이나 "할 일 목록"의 줄을 이 목록에 놓으면 오늘 할 일이 되면서 그 자리에 들어간다.
// 끄는 동안에는 놓일 자리에 파란 줄이 보인다. 끝낸 할 일은 항상 맨 아래에 있고 끌 수 없다.
let todayTaskOrder = [];  // 끝내지 않은 오늘 할 일의 번호들, 지금 화면의 순서대로 (loadTodayTasks가 채운다)
let todayUnrankedIds = new Set();  // 그중 번호에서 뺀(no_rank) 할 일들의 번호 (loadTodayTasks가 채운다. 놓은 뒤 알림의 "N번째"를 셀 때 쓴다)

// "오늘 할 일" 목록이 들어 있는 스크롤 상자 (밀린 할 일과 오늘 할 일이 함께 들어 있다). 여기에 놓으면 순서가 정해진다
function tasksListArea() {
    return document.querySelector("#tasks-column .column-scroll");
}

// 포인터(clientY)가 있는 자리가 끝내지 않은 오늘 할 일들 중 몇 번째 앞인지 구한다. 끌고 있는 줄은 뺀다.
// 줄들을 위에서부터 보면서, 줄의 가운데 선이 포인터보다 위에 있는 줄이 몇 개인지 센다 (그 개수가 곧 들어갈 자리)
function taskInsertIndex(clientY, draggedItem) {
    const rows = Array.from(todayTasksList.querySelectorAll(".task-row")).filter(function (row) {
        return row.dataset.done !== "1" && row !== draggedItem;
    });
    let index = 0;
    for (const row of rows) {
        const rect = row.getBoundingClientRect();
        if (clientY > rect.top + rect.height / 2) {
            index++;
        } else {
            break;
        }
    }
    return { index: index, rows: rows };
}

// 놓일 자리에 파란 줄을 보여 준다. 줄은 스크롤 상자 안에 절대 위치로 놓여서 목록의 배치를 밀지 않는다
function showTaskDropLine(index, rows) {
    const area = tasksListArea();
    let line = area.querySelector(".task-drop-line");
    if (!line) {
        line = document.createElement("div");
        line.className = "task-drop-line";
        area.appendChild(line);
    }
    let y;
    if (rows.length === 0) {
        y = todayTasksList.getBoundingClientRect().top;
    } else if (index < rows.length) {
        y = rows[index].getBoundingClientRect().top;
    } else {
        y = rows[rows.length - 1].getBoundingClientRect().bottom;
    }
    line.style.top = (y - area.getBoundingClientRect().top + area.scrollTop) + "px";
}

function hideTaskDropLine() {
    const line = tasksListArea().querySelector(".task-drop-line");
    if (line) {
        line.remove();
    }
}

// 줄을 오늘 할 일 목록의 index번째 자리에 놓는다. 이미 목록에 있던 줄이면 순서만 바꾸고,
// 밀린 할 일이나 할 일 목록에서 온 줄이면 먼저 날짜를 보고 있는 날짜로 정한 뒤 그 자리에 넣는다
async function dropTaskOnList(task, index, alreadyInList) {
    const previousOrder = todayTaskOrder.slice();  // 옮기기 전 순서 (Ctrl+Z로 되돌릴 때 쓴다)
    const ids = todayTaskOrder.filter(function (id) {
        return id !== task.id;
    });
    ids.splice(Math.min(index, ids.length), 0, task.id);
    try {
        if (!alreadyInList && task.date !== viewedDate) {
            await sendRequest("/api/tasks/" + task.id, "PATCH", { date: viewedDate });  // 날짜가 바뀌면 서버가 이전 순서를 비운다
        }
        await sendRequest("/api/tasks/order", "PUT", { date: viewedDate, ids: ids });
        // 같은 목록 안에서 순서만 바꾼 것은 Ctrl+Z로 이전 순서로 돌릴 수 있게 기록한다. 다른 목록에서 끌어온 것은 날짜도 바뀌어서 기록하지 않는다.
        // 제자리에 놓았으면(순서가 그대로) 기록하지 않는다
        if (alreadyInList && ids.join(",") !== previousOrder.join(",")) {
            rememberUndo({
                requests: [{ url: "/api/tasks/order", method: "PUT", body: { date: viewedDate, ids: previousOrder } }],
                message: "할 일 순서를 되돌렸습니다",
            });
        }
        if (!alreadyInList) {
            // "N번째"는 화면의 번호와 같게, 앞에 있는 줄 중 번호 있는 것만 센다. 번호 없는 할 일이면 몇 번째인지 말하지 않는다
            const dayText = (viewedDate === todayText ? "오늘" : viewedDate.slice(5).replace("-", "/")) + " 할 일";
            if (task.no_rank === 1) {
                showToast("'" + task.content + "'을(를) " + dayText + "로 정했습니다");
            } else {
                const position = ids.slice(0, ids.indexOf(task.id)).filter(function (id) {
                    return !todayUnrankedIds.has(id);
                }).length + 1;
                showToast("'" + task.content + "'을(를) " + dayText + " " + position + "번째로 정했습니다");
            }
        }
    } catch (error) {
        showToast("순서를 바꾸지 못했습니다: " + error.message);
    }
    await reloadTodayAndInbox();  // 서버에 있는 실제 순서로 화면을 맞춘다 (실패했으면 제자리로 돌아온다)
}

// ---------- Ctrl+Z 되돌리기 (오늘 탭) ----------
// 오늘 탭에서 한 동작 중 위험이 낮은 것만 Ctrl+Z로 하나씩 되돌린다(최근 20개). 앱을 켜 둔 동안만 기억한다(새로 켜면 비어 있다).
//  - 되돌리는 것: 계획 옮기기·길이 바꾸기·시간 고치기, 계획 만들기(→ 지우기), 계획·할 일 이름 고치기, 같은 목록 안의 순서 바꾸기,
//    할 일 체크(→ 체크 풀기), 번호 빼기·넣기
//  - 되돌리지 않는 것: 날짜가 바뀌는 동작("내일로", 다른 목록에서 끌어오기 등), 체크 풀기, 지우기, [할 일로 만들기], 정리 창, Google 일정.
//    날짜가 바뀌면 서버가 순서와 다른 날의 계획을 함께 지우는 등, 요청 하나로는 원래대로 돌릴 수 없어서다(docs/feature-plan-2026-11.md 단계 9)
// 기록 하나는 "되돌릴 때 보낼 요청들"이다. 동작을 할 때(서버 저장에 성공한 뒤) 미리 만들어 둔다. 그래서 DB가 바뀐 내용을 따로 기억하지 않아도 된다.
// 글자 칸에 커서가 있으면 그 칸의 평소 Ctrl+Z(글자 되돌리기)가 우선이다. 끄는 중, 작은 창이나 다른 창이 열려 있을 때도 동작하지 않는다

const UNDO_LIMIT = 20;  // 기억하는 최대 개수. 넘으면 가장 오래된 것부터 버린다
// 되돌리기 기록들(가장 최근 것이 맨 뒤). 하나의 모양: { requests: [{ url, method, body }], message: 되돌린 뒤 알림 글자, date: 그 동작을 한 날짜(보고 있던 날) }
let undoStack = [];
let undoRunning = false;  // 되돌리는 중이면 true (Ctrl+Z를 빠르게 여러 번 눌러도 하나씩 차례로)

// 되돌리기 기록을 하나 더한다. 그 동작을 할 때 보고 있던 날짜를 함께 적는다(다른 날을 보면서 되돌리면 알림에 날짜를 붙이려고)
function rememberUndo(entry) {
    entry.date = viewedDate;
    undoStack.push(entry);
    if (undoStack.length > UNDO_LIMIT) {
        undoStack.shift();  // shift(): 리스트의 맨 앞(가장 오래된 것)을 빼낸다
    }
}

// 새로 만든 계획의 되돌리기 = 그 계획 지우기. 연결된 할 일은 지우지 않는다(계획만 사라진다)
function rememberPlanCreated(plan, title) {
    if (!plan || typeof plan.id !== "number") {
        return;  // 서버가 만든 계획을 돌려주지 않았으면 무엇을 지울지 모르므로 기록하지 않는다
    }
    rememberUndo({
        requests: [{ url: "/api/time-blocks/" + plan.id, method: "DELETE" }],
        message: "'" + title + "' 계획을 지웠습니다 (만들기 되돌림)",
    });
}

// 할 일 체크의 되돌리기 = 체크 풀기
function taskCheckUndo(taskId, name) {
    return {
        requests: [{ url: "/api/tasks/" + taskId, method: "PATCH", body: { done: false } }],
        message: "'" + name + "'의 체크를 풀었습니다",
    };
}

// 가장 최근 기록 하나를 되돌린다
async function undoLast() {
    if (undoRunning) {
        return;
    }
    const entry = undoStack.pop();  // pop(): 리스트의 맨 뒤(가장 최근 것)를 빼낸다
    if (!entry) {
        showToast("되돌릴 것이 없습니다");
        return;
    }
    undoRunning = true;
    try {
        // 요청이 여럿이면 차례로 보낸다. 모두 "원래 값으로 정하기"라서 같은 요청을 두 번 보내도 결과가 같다(실패 뒤 다시 시도해도 안전하다)
        for (const request of entry.requests) {
            await sendRequest(request.url, request.method, request.body);
        }
        const where = entry.date !== viewedDate ? " (" + entry.date.slice(5).replace("-", "/") + ")" : "";
        showToast(entry.message + where);
    } catch (error) {
        if (error.status === undefined || error.status >= 500) {
            // 서버에 닿지 않았거나 서버가 잠깐 탈이 난 것: 기록을 돌려놓아서 다시 Ctrl+Z로 시도할 수 있게 한다
            undoStack.push(entry);
            showToast("되돌리지 못했습니다: " + error.message);
        } else if (error.status === 404) {
            // 그 사이 계획이나 할 일을 지웠다: 되돌릴 대상이 없으므로 기록을 버린다
            showToast("되돌릴 대상이 이미 없습니다 (지워진 계획이나 할 일)");
        } else {
            showToast("되돌리지 못했습니다: " + error.message);
        }
    }
    try {
        await reloadTodayAndTimeline();  // 할 일 목록과 시간표를 서버의 실제 모습으로 다시 그린다
    } finally {
        undoRunning = false;
    }
}

document.addEventListener("keydown", function (e) {
    // Ctrl+Z만 (Ctrl+Shift+Z, Alt 조합은 아니다). 한글 입력 상태에서는 e.key가 "ㅋ"일 수 있어서 키의 자리(e.code)로도 본다.
    // 꾹 눌러서 저절로 반복된 입력(e.repeat)은 무시한다(여러 개가 한꺼번에 되돌아가지 않게)
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.repeat) {
        return;
    }
    if (e.code !== "KeyZ" && e.key.toLowerCase() !== "z") {
        return;
    }
    if (!document.getElementById("today").classList.contains("active")) {
        return;  // 오늘 탭에서만
    }
    // 창(대화상자)이 열려 있거나 글자 칸에 커서가 있으면 그 칸의 평소 되돌리기가 우선이다 (체크박스·버튼에 포커스가 남은 것은 괜찮다)
    if (arrowKeysBelongToElement()) {
        return;
    }
    // 끄는 중, 시간표 작은 창이나 새 계획 칸이 열려 있으면 하지 않는다(그 동작과 뒤섞이지 않게)
    if (timelineDrag || taskDrag || timelinePopover || timelineGrid.querySelector(".tl-creating")) {
        return;
    }
    e.preventDefault();
    undoLast();
});

// ----- 프로젝트 단계 순서 바꾸기 -----
// 프로젝트 카드 안의 단계(맨 위 단계, 하위 단계)를 끌어서 같은 묶음 안의 다른 자리에 놓으면 순서가 바뀌고 서버에 저장된다.
// 맨 위 단계는 맨 위 단계들끼리, 하위 단계는 같은 상위 단계 아래에서만 옮긴다. 끝낸 단계는 항상 맨 아래에 있고 끌 수 없다.
// 순서를 정한 적 없는 단계는 마감일이 빠른 순으로 보인다(서버가 정렬한다. app.py의 step_sort_key).
// 끌기 상태(taskDrag)와 이벤트는 오늘 할 일 끌기와 같은 것을 쓰고, from이 "step"일 때만 아래 함수들이 일한다.

// 같은 묶음의 끝내지 않은 줄들 (끌고 있는 줄은 빼고 싶으면 except를 준다)
function stepRows(list, except) {
    return Array.from(list.children).filter(function (row) {
        return row.classList.contains("task-row") && row.dataset.done !== "1" && row !== except;
    });
}

// 줄 하나가 차지하는 아래쪽 끝. 하위 단계가 있는 단계는 그 아래 하위 단계 묶음(sub-wrapper)까지 한 덩어리로 본다
function stepBlockBottom(row) {
    const next = row.nextElementSibling;
    return (next && next.classList.contains("sub-wrapper") ? next : row).getBoundingClientRect().bottom;
}

// 끄는 동안 호출된다: 포인터가 이 묶음 위에 있으면 놓일 자리에 파란 줄을 보여 주고, 화면 위/아래 끝에 가까우면 페이지를 스크롤한다
function moveStepDrag(e, drag) {
    const list = drag.item.parentElement;
    const listRect = list.getBoundingClientRect();
    const cardRect = list.closest(".project-card").getBoundingClientRect();
    // 줄 목록의 위아래로 조금 여유를 둔다 (맨 위로 옮기거나 맨 아래로 보낼 때 정확히 줄 위에 놓지 않아도 되게)
    const inside = e.clientX >= cardRect.left && e.clientX <= cardRect.right
        && e.clientY >= listRect.top - 24 && e.clientY <= listRect.bottom + 24;
    hideStepDropLine();
    drag.stepList = inside ? list : null;
    if (inside) {
        const rows = stepRows(list, drag.item);
        let index = 0;
        for (const row of rows) {
            const rect = row.getBoundingClientRect();
            if (e.clientY > rect.top + rect.height / 2) {
                index++;
            } else {
                break;
            }
        }
        drag.insertIndex = index;
        let y;
        if (rows.length === 0) {
            y = listRect.top;
        } else if (index < rows.length) {
            y = rows[index].getBoundingClientRect().top;
        } else {
            y = stepBlockBottom(rows[rows.length - 1]);
        }
        const line = document.createElement("div");
        line.className = "task-drop-line";
        line.style.top = (y - listRect.top) + "px";
        list.appendChild(line);
    }
    if (e.clientY < 40) {
        window.scrollBy(0, -14);
    } else if (e.clientY > window.innerHeight - 40) {
        window.scrollBy(0, 14);
    }
}

function hideStepDropLine() {
    document.querySelectorAll(".project-card .task-drop-line").forEach(function (line) {
        line.remove();
    });
}

// 단계를 목록의 index번째 자리에 놓는다. 순서가 그대로면 서버에 묻지 않는다
async function dropStepOnList(task, list, index) {
    const before = stepRows(list).map(function (row) {
        return Number(row.dataset.taskId);
    });
    const ids = before.filter(function (id) {
        return id !== task.id;
    });
    ids.splice(Math.min(index, ids.length), 0, task.id);
    if (ids.join(",") === before.join(",")) {
        return;
    }
    try {
        // parentId가 null이면 맨 위 단계들의 순서, 숫자면 그 단계의 하위 단계들의 순서
        await sendRequest("/api/projects/" + task.project_id + "/steps/order", "PUT", { parentId: task.parent_id, ids: ids });
    } catch (error) {
        showToast("순서를 바꾸지 못했습니다: " + error.message);
    }
    await loadProjects();  // 서버에 있는 실제 순서로 화면을 맞춘다 (실패했으면 제자리로 돌아온다)
}

function beginTaskDrag(e, item, task, from) {
    if (e.pointerType === "mouse" && e.button !== 0) {
        return;
    }
    if (item.classList.contains("editing") || e.target.closest("button, input, select, textarea, .task-memo-box, .deadline-control, .date-pick")) {
        return;
    }
    taskDrag = { task: task, item: item, from: from, startX: e.clientX, startY: e.clientY, ghost: null, hover: null };
    document.addEventListener("pointermove", moveTaskDrag);
    document.addEventListener("pointerup", endTaskDrag);
    document.addEventListener("pointercancel", cancelTaskDrag);
    document.addEventListener("keydown", cancelTaskDragOnEscape);
}

// 이 끌기에서 놓을 수 있는 칸. 어디서 끌었든(from) 시간표(계획이 된다)와 작은 달력의 날짜 칸(그 날짜로 정해진다)에는 놓을 수 있다.
//  - 할 일 목록("inbox")에서 온 것: 가운데 "할 일" 칸(보고 있는 날짜로 정해진다)
//  - 오늘 탭의 프로젝트 없는 할 일("loose"): 오른쪽 "할 일 목록" 칸(날짜가 빠진다)
//  - 오늘 탭의 프로젝트 할 일("project"): 날짜를 뺄 수 없으니(프로젝트 카드에서 다룬다) 위의 두 곳뿐이다
function taskDropTarget(x, y, from) {
    const element = document.elementFromPoint(x, y);
    if (!element) {
        return null;
    }
    const target = element.closest(".tl-grid") || element.closest(".mini-day");
    if (target) {
        return target;
    }
    // 오늘 할 일 목록 위: 어디서 끌었든 그 자리로 순서가 정해진다 (오늘 할 일이면 순서만 바뀌고, 다른 곳에서 온 줄은 오늘 할 일이 된다)
    const listArea = element.closest("#tasks-column .column-scroll");
    if (listArea) {
        return listArea;
    }
    if (from === "inbox") {
        return element.closest("#tasks-column");
    }
    return from === "loose" ? element.closest("#inbox-column") : null;
}

function moveTaskDrag(e) {
    const drag = taskDrag;
    if (!drag) {
        return;
    }
    if (!drag.ghost) {
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < PROJECT_DRAG_THRESHOLD) {
            return;
        }
        drag.ghost = document.createElement("div");
        drag.ghost.className = "task-ghost";
        drag.ghost.textContent = drag.task.content;
        document.body.appendChild(drag.ghost);
        drag.item.classList.add("drag-source");
        document.body.classList.add("task-dragging");
    }
    drag.ghost.style.left = (e.clientX + 14) + "px";
    drag.ghost.style.top = (e.clientY + 14) + "px";

    if (drag.from === "step") {
        moveStepDrag(e, drag);  // 프로젝트 단계는 날짜가 아니라 순서만 바꾼다
        return;
    }

    const target = taskDropTarget(e.clientX, e.clientY, drag.from);
    if (target !== drag.hover) {
        if (drag.hover) {
            drag.hover.classList.remove("drop-hover");
        }
        if (target) {
            target.classList.add("drop-hover");
        }
        drag.hover = target;
    }

    // 시간표 위에서는 놓일 자리(15분 단위)를 점선 상자로 미리 보여 준다
    if (drag.hover && drag.hover.classList.contains("tl-grid")) {
        drag.dropMin = dropStartMinutes(e.clientY, taskPlanLength(drag.task));
        showTimelineDropPreview(drag.dropMin, drag.task.content, taskPlanLength(drag.task));
    } else {
        hideTimelineDropPreview();
    }

    // 오늘 할 일 목록 위에서는 놓일 자리에 파란 줄을 보여 주고, 목록의 위/아래 끝에 가까우면 그쪽으로 스크롤한다
    if (drag.hover && drag.hover === tasksListArea()) {
        const place = taskInsertIndex(e.clientY, drag.item);
        drag.insertIndex = place.index;
        showTaskDropLine(place.index, place.rows);
        const rect = drag.hover.getBoundingClientRect();
        if (e.clientY < rect.top + 28) {
            drag.hover.scrollTop -= 12;
        } else if (e.clientY > rect.bottom - 28) {
            drag.hover.scrollTop += 12;
        }
    } else {
        hideTaskDropLine();
    }
}

// 끌기를 마무리한다. drop이 true이고 놓을 수 있는 칸 위였다면 날짜를 바꾼다
function finishTaskDrag(drop) {
    const drag = taskDrag;
    if (!drag) {
        return;
    }
    taskDrag = null;
    document.removeEventListener("pointermove", moveTaskDrag);
    document.removeEventListener("pointerup", endTaskDrag);
    document.removeEventListener("pointercancel", cancelTaskDrag);
    document.removeEventListener("keydown", cancelTaskDragOnEscape);
    document.body.classList.remove("task-dragging");
    drag.item.classList.remove("drag-source");
    if (drag.ghost) {
        drag.ghost.remove();
    }
    if (drag.hover) {
        drag.hover.classList.remove("drop-hover");
    }
    hideTimelineDropPreview();
    hideTaskDropLine();
    hideStepDropLine();
    if (drag.from === "step") {
        if (drop && drag.ghost && drag.stepList) {
            dropStepOnList(drag.task, drag.stepList, drag.insertIndex || 0);
        }
        return;
    }
    if (!drop || !drag.hover || !drag.ghost) {
        return;
    }
    if (drag.hover.classList.contains("tl-grid")) {
        dropTaskOnTimeline(drag.task, drag.dropMin);  // 시간표에 놓으면 그 시간의 계획이 된다
        return;
    }
    if (drag.hover === tasksListArea()) {
        // 오늘 할 일 목록에 놓으면 그 자리로 순서가 정해진다 (이 목록의 줄이었는지는 끌기를 시작한 줄이 어디 있는지로 안다)
        dropTaskOnList(drag.task, drag.insertIndex || 0, todayTasksList.contains(drag.item));
        return;
    }
    const hoverDate = drag.hover.dataset ? drag.hover.dataset.date : null;
    if (hoverDate) {
        assignTaskDate(drag.task, hoverDate);  // 작은 달력의 날짜 칸(data-date)이면 그 날짜로 정한다
    } else if (drag.from === "inbox") {
        assignTaskDate(drag.task, viewedDate);  // 가운데 "할 일" 칸이면 보고 있는 날짜로 정한다
    } else {
        updateTask(drag.task.id, { date: null }, reloadTodayAndInbox);
    }
}

function endTaskDrag() {
    finishTaskDrag(true);
}

function cancelTaskDrag() {
    finishTaskDrag(false);
}

function cancelTaskDragOnEscape(e) {
    if (e.key === "Escape") {
        finishTaskDrag(false);
    }
}

// 입력 칸의 글자를 지금 보고 있는 날의 할 일로 추가한다 (▶로 내일을 열고 적으면 내일 계획이 된다)
// 들어갈 자리(번호 있는 마지막 할 일 바로 뒤)는 서버가 정한다(database.place_after_last_ranked)
async function addTask() {
    const content = taskInput.value.trim();
    if (!content) {
        return;
    }
    try {
        await sendRequest("/api/tasks", "POST", {
            content: content,
            date: viewedDate,
            // 고른 프로젝트가 있으면 그 번호를 보내서 연결한다. "프로젝트 없음"(빈 글자)이면 null
            projectId: taskProjectSelect.value ? Number(taskProjectSelect.value) : null,
        });
        taskInput.value = "";
        await loadTodayTasks();
    } catch (error) {
        showToast("할 일을 추가하지 못했습니다: " + error.message);
    }
}

taskAddButton.addEventListener("click", addTask);
taskInput.addEventListener("keydown", function (e) {
    // isComposing: 한글을 조합하는 중(마지막 글자가 아직 확정되지 않음)에 누른 Enter는 무시한다.
    // 그렇지 않으면 마지막 글자가 잘리거나 한 번 더 입력되는 일이 생긴다
    if (e.key === "Enter" && !e.isComposing) {
        addTask();
    }
});

// 보여줄 날짜를 dateText("2026-10-19")로 바꾸고, 제목과 버튼을 맞춘 뒤 그날의 일정과 할 일을 불러온다
function showDay(dateText) {
    viewedDate = dateText;
    const isToday = dateText === todayText;

    // "2026-10-19" → 이 컴퓨터 시간대의 Date. (new Date("2026-10-19")는 UTC 0시로 해석되어 하루 어긋날 수 있어서 직접 만든다)
    const [year, month, day] = dateText.split("-").map(Number);
    todayTitle.textContent = new Date(year, month - 1, day).toLocaleDateString("ko-KR", {
        year: "numeric", month: "long", day: "numeric", weekday: "long",
    });
    tasksHeading.textContent = isToday ? "오늘 할 일" : "할 일";
    dayTodayButton.hidden = isToday;
    syncMiniCalendar();  // 작은 달력도 보고 있는 날짜의 달로 맞추고, 그날을 표시한다

    // 그날의 시간표와 할 일은 내용이 바뀌기 전의 것이 남아 보이지 않게 먼저 비운다.
    // 시간표는 새 내용이 오면 처음 보여줄 위치(오늘이면 지금 시각 근처, 아니면 07:00)로 스크롤하도록 표시해 둔다
    closeTimelinePopover();
    timeline.date = null;
    timeline.events = [];
    timeline.plans = [];
    timeline.eventsFailed = false;
    timeline.needScroll = true;
    renderTimeline();
    todayTasksList.innerHTML = "";
    overdueSection.hidden = true;

    // 하루 메모: 보고 있던 날짜의 메모를 먼저 저장하고(아래 loadDayMemo 안에서), 이 날짜의 메모를 불러온다
    loadDayMemo(dateText);

    // 할 일은 내 컴퓨터에서 바로 오고, 일정은 Google을 거쳐 느릴 수 있다. 서로 기다리지 않게 따로 불러온다
    // (인터넷이 끊겨 일정이 실패해도 할 일과 내 계획은 보인다)
    loadTodayTasks().catch(function (error) {
        showToast("할 일을 불러오지 못했습니다: " + error.message);
    });
    loadTimeline().catch(function (error) {
        console.error("시간표를 불러오지 못했습니다:", error);
    });
}

// ----- 하루 메모 -----
// 날짜마다 하나씩 적는 자유 메모. 일정과 상관없는 그날의 생각, 챙길 것 등을 적는다. 내 컴퓨터(studyflow.db)에만 저장하고 Google에는 보내지 않는다.
// 입력을 멈추고 1초 뒤, 또는 다른 곳을 누르거나 다른 날로 넘길 때 저절로 저장된다. 내용을 모두 지우면 메모가 사라진다.
//
// 서식(2026-11-20): Ctrl+B 굵게, Ctrl+I 기울임, Ctrl+5 취소선. 그래서 칸이 textarea가 아니라 서식 칸(contenteditable인 <div>)이다.
//  - 저장 모양: 칸 안의 HTML(<b>, <i>, <strike>, 줄바꿈 등)을 DOMPurify로 거른 글자를 format "html"로 보낸다.
//  - 서식 기능 전에 쓴 메모는 서버에 format "text"(글자 그대로)로 남아 있다. 글자 그대로 칸에 넣어 보여 주고(white-space: pre-wrap이라 줄바꿈이 보인다),
//    사용자가 고칠 때만 "html"로 저장한다. 그냥 보기만 하면 옛 메모를 다시 저장하지 않는다.
//  - textarea가 저절로 해 주던 일(value, disabled, 예시 글자, 글자 수 한계, 붙여넣기는 글자만)을 아래 함수들이 대신한다.
const dayMemoInput = document.getElementById("day-memo");
const dayMemoStatus = document.getElementById("day-memo-status");
const DAY_MEMO_SAVE_DELAY_MS = 1000;
const DAY_MEMO_MAX = 20000;  // 보이는 글자 수 한계. 서버(app.py의 DAY_MEMO_MAX)와 같은 값

// 서식 메모에 남겨 두는 태그. 굵게(b, strong), 기울임(i, em), 취소선(s, strike), 줄(br, div, p).
// 그 밖의 태그(span, img, script 등)와 모든 속성(style, onclick 등)은 지운다. 태그를 지워도 안의 글자는 남는다(script 같은 위험한 것은 글자도 지운다)
const DAY_MEMO_TAGS = ["b", "strong", "i", "em", "s", "strike", "br", "div", "p"];

function cleanDayMemoHtml(html) {
    return DOMPurify.sanitize(html, { ALLOWED_TAGS: DAY_MEMO_TAGS, ALLOWED_ATTR: [] });
}

// 칸의 지금 내용을 저장할 모양(HTML 글자)으로 돌려준다. 보이는 글자가 없으면(띄어쓰기·줄바꿈뿐이어도) ""(= 메모 지우기).
// textContent = 태그를 빼고 글자만 이어 붙인 것
function dayMemoContent() {
    if (dayMemoInput.textContent.trim() === "") {
        return "";
    }
    return cleanDayMemoHtml(dayMemoInput.innerHTML);
}

// 칸이 비어 있으면 예시 글자를 보이게 한다 (style.css의 #day-memo.empty::before)
function updateDayMemoEmpty() {
    dayMemoInput.classList.toggle("empty", dayMemoInput.textContent === "");
}

// 서버에서 받은 메모를 칸에 채운다. format이 "html"이 아니면(서식 기능 전의 메모) 글자 그대로 넣는다
function fillDayMemo(content, format) {
    dayMemoCaret = null;  // 새 글을 채우면 기억한 커서 자리는 버린다(다음에 들어오면 글의 끝에서 시작. textarea와 같다)
    if (format === "html") {
        dayMemoInput.innerHTML = cleanDayMemoHtml(content);
    } else {
        dayMemoInput.textContent = content;
    }
    updateDayMemoEmpty();
}

// 칸을 쓸 수 있게 하거나 잠근다 (textarea의 disabled 대신). 잠글 때 커서가 칸에 있으면 빼낸다
function setDayMemoEnabled(enabled) {
    dayMemoInput.contentEditable = enabled ? "true" : "false";
    dayMemoInput.classList.toggle("disabled", !enabled);
    dayMemoInput.setAttribute("aria-disabled", String(!enabled));
    if (!enabled && document.activeElement === dayMemoInput) {
        dayMemoInput.blur();
    }
}

let dayMemoDate = null;     // 입력 칸의 글이 어느 날짜의 것인지. null이면 불러오는 중이라 칸을 쓸 수 없다
let dayMemoSaved = "";      // 서버에 저장된 것으로 아는 내용 (dayMemoContent()와 같은 모양)
let dayMemoTimer = null;    // "입력을 멈추고 1초 뒤 저장"을 기다리는 타이머
// 저장 요청들을 한 줄로 세워 하나씩 보낸다. 날짜를 빠르게 넘길 때 요청이 뒤섞여 옛 내용이 새 내용을 덮어쓰는 일을 막으려는 것이다.
// Promise는 "나중에 끝나는 일"을 담는 자바스크립트 상자이고, .then(...)으로 "이 일이 끝나면 다음 일"을 이어 붙인다
let dayMemoQueue = Promise.resolve();

function setDayMemoStatus(text, isError) {
    dayMemoStatus.textContent = text;
    dayMemoStatus.classList.toggle("error", Boolean(isError));
}

// 입력 칸의 내용을 저장한다. 바뀐 게 없으면 아무것도 하지 않는다.
// keepalive가 true면(창이 닫히는 중) 줄을 서지 않고 바로 보내고, 창이 닫혀도 요청이 끝까지 가도록 한다
function saveDayMemo(keepalive) {
    clearTimeout(dayMemoTimer);
    if (dayMemoDate === null) {
        return dayMemoQueue;
    }
    // 보내는 순간의 날짜와 내용을 지금 붙잡아 둔다. 줄을 서서 기다리는 사이에 날짜가 바뀌어도 이 날짜에 저장되어야 한다
    const date = dayMemoDate;
    const content = dayMemoContent();
    if (content === dayMemoSaved) {
        return dayMemoQueue;
    }
    setDayMemoStatus("저장 중…");

    async function send() {
        try {
            const response = await fetch("/api/day-memo", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ date: date, content: content, format: "html" }),
                keepalive: Boolean(keepalive),
            });
            if (!response.ok) {
                throw new Error(await errorMessageFrom(response));
            }
            if (dayMemoDate === date) {
                dayMemoSaved = content;
                // 보내는 사이에 더 썼다면 아직 "수정 중"이다 (곧 다음 저장이 일어난다)
                setDayMemoStatus(dayMemoContent() === content ? "저장됨" : "수정 중…");
            }
        } catch (error) {
            showToast("메모를 저장하지 못했습니다: " + error.message);
            if (dayMemoDate === date) {
                setDayMemoStatus("저장 실패", true);
                dayMemoTimer = setTimeout(saveDayMemo, 5000);  // 5초 뒤 다시 시도한다
            }
        }
    }

    if (keepalive) {
        return send();
    }
    dayMemoQueue = dayMemoQueue.then(send);  // send는 오류를 스스로 처리하므로 줄이 중간에 끊기지 않는다
    return dayMemoQueue;
}

// dateText 날짜의 메모를 불러와 입력 칸에 채운다. 날짜가 바뀔 때마다(showDay) 부른다
async function loadDayMemo(dateText) {
    // 보고 있던 날짜의 메모에 저장 안 한 글이 있으면, 칸을 비우기 전에 먼저 저장 요청을 줄에 세운다
    saveDayMemo();
    dayMemoDate = null;
    dayMemoSaved = "";
    fillDayMemo("", "text");
    setDayMemoEnabled(false);
    setDayMemoStatus("");
    try {
        // 거르는 도구(DOMPurify, static/lib/purify.min.js)를 못 읽었으면 서식 메모를 안전하게 보이거나 저장할 수 없다. 칸을 잠가 둔다(아래 catch)
        if (typeof DOMPurify === "undefined") {
            throw new Error("DOMPurify를 불러오지 못했습니다");
        }
        await dayMemoQueue;  // 방금 세운 저장이 끝난 뒤에 읽어야 같은 날로 돌아왔을 때 옛 내용이 보이지 않는다
        const response = await fetch("/api/day-memo?date=" + dateText);
        if (!response.ok) {
            throw new Error(await errorMessageFrom(response));
        }
        const data = await response.json();
        if (dateText !== viewedDate) {
            return;  // 그 사이 다른 날로 넘어갔다
        }
        dayMemoDate = dateText;
        fillDayMemo(data.content, data.format);
        // 서버의 글자 그대로가 아니라 "칸에 채운 뒤의 모양"을 저장된 내용으로 기억한다.
        // 그래야 옛 메모(text)를 보기만 했을 때나 브라우저가 HTML을 조금 다르게 적었을 때 바뀐 것으로 잘못 알고 저장하지 않는다
        dayMemoSaved = dayMemoContent();
        setDayMemoEnabled(true);
    } catch (error) {
        console.error("하루 메모를 불러오지 못했습니다:", error);
        if (dateText === viewedDate) {
            // 못 읽은 채로 쓰면 기존 메모를 덮어쓸 수 있으므로 칸을 잠가 둔다
            setDayMemoStatus("불러오지 못했어요", true);
        }
    }
}

dayMemoInput.addEventListener("input", function () {
    updateDayMemoEmpty();
    setDayMemoStatus("수정 중…");
    clearTimeout(dayMemoTimer);
    dayMemoTimer = setTimeout(saveDayMemo, DAY_MEMO_SAVE_DELAY_MS);
});
// 커서 자리 되살리기: textarea는 칸마다 커서 자리를 기억해서, 다시 들어오면(Tab 키 등) 그 자리에서 이어 쓰고, 새 글을 채우면 끝에서 시작했다.
// 서식 칸은 그냥 두면 들어올 때마다 글의 맨 앞에 커서가 가서 이어 쓴 글이 앞에 붙는다. 그래서 칸에서 나갈 때의 커서 자리를 기억해 두고,
// 마우스가 아닌 방법으로 들어오면 되살린다(기억이 없으면 글의 끝). 마우스로 누른 경우에는 브라우저가 누른 자리에 커서를 두므로 건드리지 않는다.
// Range = 글 안의 한 구간(또는 한 자리). cloneRange로 복사해 둔다
let dayMemoCaret = null;
let dayMemoPointerDown = false;
dayMemoInput.addEventListener("pointerdown", function () {
    dayMemoPointerDown = true;
});
// 칸 밖에서 손을 떼도 풀리게 문서 전체에서 듣는다 (true = 다른 코드보다 먼저 듣기. 아무것도 막지 않는다)
document.addEventListener("pointerup", function () {
    dayMemoPointerDown = false;
}, true);
document.addEventListener("pointercancel", function () {
    dayMemoPointerDown = false;
}, true);

// 다른 곳을 누르면 기다리지 않고 바로 저장한다. 나가기 전의 커서 자리도 기억해 둔다
dayMemoInput.addEventListener("blur", function () {
    const selection = window.getSelection();
    dayMemoCaret = selection.rangeCount && selection.anchorNode !== dayMemoInput && dayMemoInput.contains(selection.anchorNode)
        ? selection.getRangeAt(0).cloneRange() : null;
    saveDayMemo();
});
dayMemoInput.addEventListener("focus", function () {
    if (dayMemoPointerDown) {
        return;
    }
    let range = dayMemoCaret;
    // 기억한 자리의 글이 그 사이 사라졌으면(다른 날의 메모를 채움 등) 쓰지 않는다
    if (!range || !dayMemoInput.contains(range.startContainer) || !dayMemoInput.contains(range.endContainer)) {
        range = document.createRange();
        range.selectNodeContents(dayMemoInput);
        range.collapse(false);  // false = 끝으로 모은다
    }
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
});
// 창이 가려지거나 닫히기 직전에 저장 안 한 글이 있으면 서둘러 저장한다
document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
        saveDayMemo(true);
    }
});
window.addEventListener("pagehide", function () {
    saveDayMemo(true);
});

// 서식 단축키. 키의 자리(e.code)로 봐서 한글 입력 상태에서도 된다. Ctrl과 함께, Shift·Alt·Win 없이 누를 때만.
// Ctrl+U(밑줄)는 브라우저가 저절로 밑줄을 넣지만, 남기는 태그가 아니라서 저장하면 사라지므로 아무 일도 안 하게 막는다(null)
const DAY_MEMO_SHORTCUTS = { KeyB: "bold", KeyI: "italic", Digit5: "strikeThrough", Numpad5: "strikeThrough", KeyU: null };
dayMemoInput.addEventListener("keydown", function (e) {
    if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || !(e.code in DAY_MEMO_SHORTCUTS)) {
        return;
    }
    e.preventDefault();  // 브라우저가 스스로 하는 서식(Ctrl+B 등)과 두 번 겹치지 않게
    const command = DAY_MEMO_SHORTCUTS[e.code];
    // 꾹 눌러서 저절로 반복된 입력(e.repeat)은 무시한다 (굵게가 켜졌다 꺼졌다 깜빡이지 않게)
    if (command && !e.repeat && dayMemoInput.isContentEditable) {
        // execCommand: 고른 글자에(고른 게 없으면 이제부터 쓸 글자에) 서식을 켜거나 끈다. 브라우저의 되돌리기(Ctrl+Z)에도 들어간다.
        // 오래된 방법이라 "앞으로 바뀔 수 있음"으로 표시되어 있지만, 서식 칸에서 되돌리기와 함께 쓸 수 있는 방법은 아직 이것뿐이다
        document.execCommand(command);
    }
});

// 칸 안에서 고른 글자의 수 (글자 수 한계를 잴 때 바뀔 부분을 빼려고)
function dayMemoSelectedLength() {
    const selection = window.getSelection();
    if (!selection.rangeCount || !dayMemoInput.contains(selection.anchorNode)) {
        return 0;
    }
    return selection.toString().length;
}

// 글자 text를 커서 자리에 넣는다(고른 글자가 있으면 바꾼다). 서식 없이 글자만 들어가고, 되돌리기(Ctrl+Z)에도 들어간다.
// 넣으면 한계를 넘으면 넣지 않고 알린다
function insertDayMemoText(text) {
    text = text.replace(/\r\n?/g, "\n");  // 윈도우의 줄바꿈(\r\n)을 \n 하나로
    if (text === "") {
        return;
    }
    if (dayMemoInput.textContent.length - dayMemoSelectedLength() + text.length > DAY_MEMO_MAX) {
        showToast("메모는 " + DAY_MEMO_MAX + "자까지 쓸 수 있습니다.");
        return;
    }
    document.execCommand("insertText", false, text);
}

// 붙여넣기: 웹 페이지나 워드에서 복사한 글의 색·크기·링크 같은 서식은 빼고 글자만 넣는다
dayMemoInput.addEventListener("paste", function (e) {
    e.preventDefault();
    insertDayMemoText((e.clipboardData && e.clipboardData.getData("text/plain")) || "");
});

// 끌어다 놓기: 칸 안에서 고른 글을 끌어 옮기는 것은 브라우저에 맡긴다(서식도 같이 옮겨진다).
// 밖에서 끌어온 것은 글자만 놓은 자리에 넣고, 파일처럼 글자가 없는 것은 받지 않는다
let dayMemoDragInside = false;
dayMemoInput.addEventListener("dragstart", function () {
    dayMemoDragInside = true;
});
dayMemoInput.addEventListener("dragend", function () {
    dayMemoDragInside = false;
});
dayMemoInput.addEventListener("drop", function (e) {
    if (dayMemoDragInside) {
        return;
    }
    e.preventDefault();
    const text = e.dataTransfer ? e.dataTransfer.getData("text/plain") : "";
    if (!text || !dayMemoInput.isContentEditable) {
        return;
    }
    dayMemoInput.focus();
    // caretRangeFromPoint: 화면의 한 점에 해당하는 글자 사이 자리. 놓은 자리에 커서를 옮긴 뒤 넣는다
    const range = document.caretRangeFromPoint(e.clientX, e.clientY);
    if (range && dayMemoInput.contains(range.startContainer)) {
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
    }
    insertDayMemoText(text);
});

// 글자 수 한계: 쓰는 글자가 한계를 넘게 하면 들어가지 않게 막는다(textarea의 maxLength 대신).
// 한글을 조합하는 중의 입력(insertCompositionText)은 브라우저가 막을 수 없게 되어 있어서 그대로 둔다(그만큼 조금 넘을 수 있다)
dayMemoInput.addEventListener("beforeinput", function (e) {
    if (!e.inputType.startsWith("insert") || e.inputType === "insertCompositionText") {
        return;
    }
    const added = typeof e.data === "string" ? e.data.length : 1;
    if (dayMemoInput.textContent.length - dayMemoSelectedLength() + added > DAY_MEMO_MAX) {
        e.preventDefault();
        showToast("메모는 " + DAY_MEMO_MAX + "자까지 쓸 수 있습니다.");
    }
});

// 오늘 탭을 처음 열 때 실행된다 (탭을 누를 때마다). 항상 "진짜 오늘"로 시작한다
async function loadToday() {
    todayText = toDateText(new Date());

    // 숨길 캘린더 목록(hiddenCalendarIds)이 설정에서 불러와진 뒤에 일정을 걸러야 한다
    await settingsReady;
    loadTimelineZoom();  // 저장해 둔 시간표 확대 정도 (처음 한 번만)

    // 달력에서 특정 날짜를 보려고 온 것이면 그 날짜를, 아니면 오늘을 보여준다 (탭을 열 때마다 오늘로 돌아오는 원래 동작은 그대로)
    showDay(pendingTodayDate || todayText);
    pendingTodayDate = null;

    // 오른쪽 "할 일 목록"(날짜 없는 할 일)도 새로 불러온다
    loadInbox().catch(function (error) {
        showToast("할 일 목록을 불러오지 못했습니다: " + error.message);
    });

    // 할 일 입력줄의 프로젝트 선택 칸도 최신 프로젝트 목록으로 채운다
    loadProjects().catch(function (error) {
        console.error("프로젝트 목록을 불러오지 못했습니다:", error);
    });

    // D-day 줄도 새로 그린다. 날짜가 바뀌었을 수 있어서 D-숫자가 달라질 수 있다
    loadDdays().catch(function (error) {
        console.error("D-day를 불러오지 못했습니다:", error);
    });
}

// ◀ ▶ 버튼: 보고 있는 날에서 하루 전/후로 넘긴다. "오늘로 돌아가기"는 진짜 오늘로 간다
dayPrevButton.addEventListener("click", function () {
    showDay(addDaysToText(viewedDate, -1));
});
dayNextButton.addEventListener("click", function () {
    showDay(addDaysToText(viewedDate, 1));
});
dayTodayButton.addEventListener("click", function () {
    showDay(todayText);
});

// ---------- D-day ----------
// 오늘 탭 맨 위의 "기말고사 D-50" 줄. D-day는 이름과 날짜만 있는 작은 데이터이고, 프로젝트의 마감일과는 별개다.

const ddayStrip = document.getElementById("dday-strip");
const ddayDialog = document.getElementById("dday-dialog");
const ddayDialogTitle = document.getElementById("dday-dialog-title");
const ddayNameInput = document.getElementById("dday-name");
const ddayDateInput = document.getElementById("dday-date");
const ddayColorInput = document.getElementById("dday-color");
const ddaySwatchRow = document.getElementById("dday-swatch-row");
const ddaySwatches = document.getElementById("dday-color-swatches");
const ddayError = document.getElementById("dday-error");
const ddayDeleteButton = document.getElementById("dday-delete");

// 마지막으로 서버에서 받은 D-day 목록 (날짜 순)
let ddaysCache = [];
// 수정 중인 D-day. null이면 "새 D-day" 모드다
let editingDday = null;
// 삭제 버튼을 한 번 눌러서 "정말 삭제?" 확인을 기다리는 중인지
let ddayDeleteArmed = false;
// 이미 지난 D-day도 같이 보여줄지. 지난 것은 평소에 숨기고, 이 스위치로만 볼 수 있다
let showPastDdays = false;

// 오늘부터 그날까지 며칠 남았는지. 오늘이면 0, 내일이면 1, 어제면 -1
function daysUntil(dateText) {
    const [year, month, day] = dateText.split("-").map(Number);
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    // 날짜끼리 빼면 밀리초가 나온다. 하루(86400000밀리초)로 나눠서 며칠인지 센다. (써머타임 때문에 생기는 1시간 오차는 반올림이 지워준다)
    return Math.round((new Date(year, month - 1, day) - todayStart) / 86400000);
}

// 남은 날 글자: 50일 남음 "D-50", 오늘 "D-DAY", 3일 지남 "D+3"
function ddayLabel(days) {
    if (days > 0) {
        return "D-" + days;
    }
    return days === 0 ? "D-DAY" : "D+" + (-days);
}

// 서버에서 D-day 목록을 받아와서 줄을 다시 그린다
async function loadDdays() {
    const response = await fetch("/api/ddays");
    if (!response.ok) {
        throw new Error(await errorMessageFrom(response));
    }
    ddaysCache = await response.json();
    renderDdays();
}

// D-day 줄을 그린다: 남은 날이 적은 순서의 알약들, (지난 것이 있으면) 토글, 추가 버튼
function renderDdays() {
    ddayStrip.innerHTML = "";

    const upcoming = [];
    const past = [];
    ddaysCache.forEach(function (dday) {
        (daysUntil(dday.date) >= 0 ? upcoming : past).push(dday);
    });
    // 지난 것은 가장 최근에 지난 것이 먼저 오게 뒤집는다. (서버는 날짜가 빠른 순으로 준다)
    past.reverse();

    upcoming.forEach(function (dday) {
        ddayStrip.appendChild(makeDdayChip(dday, false));
    });

    if (showPastDdays) {
        past.forEach(function (dday) {
            ddayStrip.appendChild(makeDdayChip(dday, true));
        });
    }

    // 지난 D-day는 평소에 숨겨두는데, 숨기면 날짜를 고쳐서 되살릴 방법이 없어진다. 그래서 있을 때만 보이는 토글을 둔다
    if (past.length > 0) {
        const toggle = document.createElement("button");
        toggle.className = "dday-toggle";
        toggle.textContent = showPastDdays ? "지난 D-day 숨기기" : "지난 D-day " + past.length + "개 보기";
        toggle.addEventListener("click", function () {
            showPastDdays = !showPastDdays;
            renderDdays();
        });
        ddayStrip.appendChild(toggle);
    }

    const addButton = document.createElement("button");
    addButton.className = "dday-add";
    addButton.textContent = "+ D-day";
    addButton.title = "D-day 추가 (예: 기말고사)";
    addButton.addEventListener("click", function () {
        openDdayDialog(null);
    });
    ddayStrip.appendChild(addButton);
}

// D-day 알약 하나. 누르면 수정 창이 열린다
function makeDdayChip(dday, isPast) {
    const days = daysUntil(dday.date);
    const chip = document.createElement("button");
    chip.className = "dday-chip" + (isPast ? " past" : "") + (!isPast && days <= 7 ? " urgent" : "");
    chip.title = dday.name + " · " + dday.date + " (눌러서 수정)";

    const dot = document.createElement("span");
    dot.className = "dday-dot";
    dot.style.backgroundColor = dday.color;

    const name = document.createElement("span");
    name.className = "dday-name";
    name.textContent = dday.name;

    const label = document.createElement("span");
    label.className = "dday-days";
    label.textContent = ddayLabel(days);

    chip.append(dot, name, label);
    chip.addEventListener("click", function () {
        openDdayDialog(dday);
    });
    return chip;
}

// D-day 추가/수정 창을 연다. dday가 없으면 새 D-day
function openDdayDialog(dday) {
    editingDday = dday || null;
    ddayDeleteArmed = false;
    ddayDeleteButton.textContent = "삭제";
    ddayDeleteButton.hidden = !editingDday;
    ddayDialogTitle.textContent = editingDday ? "D-day 수정" : "새 D-day";

    ddayNameInput.value = editingDday ? editingDday.name : "";
    ddayDateInput.value = editingDday ? editingDday.date : "";
    ddayColorInput.value = editingDday ? editingDday.color : PROJECT_COLORS[ddaysCache.length % PROJECT_COLORS.length];
    renderDdaySwatches();
    ddayError.textContent = "";

    ddayDialog.showModal();
    ddayNameInput.focus();
}

// 저장 버튼: 새 D-day면 POST, 수정이면 PATCH
async function saveDday() {
    const name = ddayNameInput.value.trim();
    if (!name) {
        ddayError.textContent = "이름을 입력하세요.";
        return;
    }
    if (!ddayDateInput.value) {
        ddayError.textContent = "날짜를 고르세요.";
        return;
    }

    const body = { name: name, date: ddayDateInput.value, color: ddayColorInput.value };
    try {
        ddayError.textContent = "저장하는 중...";
        if (editingDday) {
            await sendRequest("/api/ddays/" + editingDday.id, "PATCH", body);
        } else {
            await sendRequest("/api/ddays", "POST", body);
        }
        ddayDialog.close();
        await loadDdays();
    } catch (error) {
        ddayError.textContent = error.message;
    }
}

// 삭제 버튼: 일정, 할 일, 프로젝트와 같이 두 번 눌러야 지워진다
async function deleteDday() {
    if (!ddayDeleteArmed) {
        ddayDeleteArmed = true;
        ddayDeleteButton.textContent = "정말 삭제? (한 번 더)";
        return;
    }
    try {
        await sendRequest("/api/ddays/" + editingDday.id, "DELETE");
        ddayDialog.close();
        await loadDdays();
    } catch (error) {
        ddayError.textContent = error.message;
    }
}

document.getElementById("dday-save").addEventListener("click", saveDday);
document.getElementById("dday-cancel").addEventListener("click", function () {
    ddayDialog.close();
});
ddayDeleteButton.addEventListener("click", deleteDday);
ddayNameInput.addEventListener("keydown", function (e) {
    // 한글 조합 중의 Enter는 무시한다 (다른 입력 칸과 같은 이유)
    if (e.key === "Enter" && !e.isComposing) {
        saveDday();
    }
});

// ---------- 프로젝트 탭 ----------

const projectListElement = document.getElementById("project-list");
const projectAddButton = document.getElementById("project-add-button");
const projectDialog = document.getElementById("project-dialog");
const projectDialogTitle = document.getElementById("project-dialog-title");
const projectMemoInput = document.getElementById("project-memo");
const projectNameInput = document.getElementById("project-name");
const projectDeadlineInput = document.getElementById("project-deadline");
const projectColorInput = document.getElementById("project-color");
const projectSwatchRow = document.getElementById("project-swatch-row");
const projectSwatches = document.getElementById("project-color-swatches");
const projectError = document.getElementById("project-error");
const projectDeleteButton = document.getElementById("project-delete");
const projectArchiveButton = document.getElementById("project-archive");
const projectFolderSelect = document.getElementById("project-folder");
const folderDialog = document.getElementById("folder-dialog");
const folderDialogTitle = document.getElementById("folder-dialog-title");
const folderNameInput = document.getElementById("folder-name");
const folderError = document.getElementById("folder-error");
const folderDeleteButton = document.getElementById("folder-delete");

// 새 프로젝트 창에 미리 골라둘 색들 (서버의 PROJECT_COLORS와 같은 목록). 프로젝트 수에 따라 차례로 쓴다
const PROJECT_COLORS = ["#4a7cff", "#e8590c", "#2f9e44", "#ae3ec9", "#d6336c", "#1098ad", "#f08c00"];

// 마지막으로 서버에서 받은 프로젝트 목록 (마감일 순). 화면을 다시 그리거나 선택 칸을 채울 때 쓴다
let projectsCache = [];
// 마지막으로 서버에서 받은 폴더 목록 (만든 순서). 프로젝트는 folderId로 어느 폴더에 들어 있는지 알려준다 (폴더 없음은 null)
let foldersCache = [];
// 수정 중인 프로젝트. null이면 "새 프로젝트" 모드다
let editingProject = null;
// 삭제 버튼을 한 번 눌러서 "정말 삭제?" 확인을 기다리는 중인지
let projectDeleteArmed = false;
// 안 끝낸 단계가 남은 프로젝트에서 보관 버튼을 한 번 눌러서 "그래도 보관?" 확인을 기다리는 중인지
let projectArchiveArmed = false;
// 목록 맨 아래 "끝난 프로젝트"(보관한 프로젝트들) 구역을 펼쳐 두었는지. 앱을 켤 때마다 접힌 채로 시작한다(저장하지 않는다)
let archivedSectionOpen = false;
// 단계를 추가한 직후 다시 그린 카드에서, 입력 칸에 커서를 되돌려둘 프로젝트 번호. 단계를 연달아 입력하기 편하게 하려는 것이다
let projectToFocus = null;
// "+ 하위"로 하위 단계 입력 칸을 열어둔 단계의 번호들. 하위 단계를 연달아 적을 수 있게, 다시 그려도 열린 채로 둔다
const openSubAdd = new Set();
// 하위 단계를 추가한 직후, 다시 그린 입력 칸에 커서를 되돌려둘 단계 번호
let subToFocus = null;
// 메모 때문에 미룬 다시 그리기. null: 없음, "render": 받아 둔 목록으로 그리기, "reload": 서버에서 새로 받아 그리기 (아래 renderProjects 앞 설명 참고)
let projectDeferred = null;
// 프로젝트 메모 저장이 끝날 때마다 1씩 는다. 저장 전에 읽은 목록 응답을 알아보는 데 쓴다
let projectMemoSaves = 0;

// 서버에서 프로젝트 목록(진행률과 단계 포함)을 받아와서 화면을 다시 그린다.
// 오늘 탭의 할 일 줄이나 프로젝트 카드에서 할 일을 바꾼 뒤에도 이 함수로 새로고침한다
async function loadProjects(options) {
    const savesAtStart = projectMemoSaves;
    // 프로젝트와 폴더를 동시에 받는다
    const [projectsResponse, foldersResponse] = await Promise.all([fetch("/api/projects"), fetch("/api/folders")]);
    if (!projectsResponse.ok) {
        throw new Error("서버 오류: " + projectsResponse.status);
    }
    if (!foldersResponse.ok) {
        throw new Error("서버 오류: " + foldersResponse.status);
    }
    const projects = await projectsResponse.json();
    const folders = await foldersResponse.json();
    // 메모를 쓰거나 저장하는 중이면 이 응답은 쓰지 않고, 끝난 뒤 새로 받아서 그린다. 저장 전 내용일 수 있기 때문이다
    if (projectMemoBusy()) {
        renderProjects(options);  // 그리기는 미뤄지고, 빈틈 메우기 옵션만 기억된다
        projectDeferred = "reload";
        return;
    }
    // 메모 저장이 끝나기 전에 읽은 응답이 이제야 왔다. 옛 메모일 수 있으니 바로 다시 받는다
    if (savesAtStart !== projectMemoSaves) {
        return loadProjects(options);
    }
    projectDeferred = null;
    projectsCache = projects;
    foldersCache = folders;
    renderProjects(options);  // options: 카드가 빠지거나 옮겨졌을 때의 "다시 쌓기 + 미끄러지는 움직임" 옵션 (renderProjects 설명 참고)
    fillProjectSelect();
}

// 오늘 탭 입력줄의 프로젝트 선택 칸을 프로젝트 목록으로 채운다. 고르고 있던 프로젝트는 그대로 유지한다
function fillProjectSelect() {
    const previous = taskProjectSelect.value;
    taskProjectSelect.innerHTML = "";
    taskProjectSelect.add(new Option("프로젝트 없음", ""));
    // 보관한(끝난) 프로젝트는 새 할 일을 붙일 곳이 아니라서 고르는 칸에 넣지 않는다
    const activeProjects = projectsCache.filter(function (project) {
        return !project.archived;
    });
    // 폴더에 없는 프로젝트를 먼저 놓고, 폴더에 든 프로젝트는 폴더 이름의 묶음(optgroup)으로 보여준다
    activeProjects.filter(function (project) {
        return project.folderId === null;
    }).forEach(function (project) {
        taskProjectSelect.add(new Option(project.name, project.id));
    });
    foldersCache.forEach(function (folder) {
        const inside = activeProjects.filter(function (project) {
            return project.folderId === folder.id;
        });
        if (inside.length === 0) {
            return;
        }
        const group = document.createElement("optgroup");
        group.label = folder.name;
        inside.forEach(function (project) {
            group.appendChild(new Option(project.name, project.id));
        });
        taskProjectSelect.appendChild(group);
    });
    taskProjectSelect.value = previous;
    // 그 사이 지워지거나 보관한 프로젝트였다면 아무것도 선택되지 않은 상태가 되므로 "프로젝트 없음"으로 돌린다
    if (taskProjectSelect.value !== previous) {
        taskProjectSelect.value = "";
    }
}

// 마감일 글자와 급한지 여부를 만든다. 예: { text: "2026-12-31 (D-73)", urgent: false }
function describeDeadline(deadline) {
    const [year, month, day] = deadline.split("-").map(Number);
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    // 날짜끼리 빼면 밀리초가 나온다. 하루(86400000밀리초)로 나눠서 며칠 남았는지 센다
    const days = Math.round((new Date(year, month - 1, day) - todayStart) / 86400000);

    let remaining;
    if (days > 0) {
        remaining = "D-" + days;
    } else if (days === 0) {
        remaining = "오늘 마감";
    } else {
        remaining = (-days) + "일 지남";
    }
    // 마감이 7일 이내이거나 이미 지났으면 빨간색으로 강조한다.
    // short는 할 일 줄에 쓰는 짧은 글자다. 예: "11/18 (D-30)"
    return {
        text: deadline + " (" + remaining + ")",
        short: deadline.slice(5).replace("-", "/") + " (" + remaining + ")",
        urgent: days <= 7,
    };
}

// 줄 안에서 바로 쓰는 메모 (프로젝트 카드의 메모, 할 일 줄의 메모가 함께 쓴다).
// 메모가 있으면 작은 회색 글씨로 보이고, 글자를 누르면 그 자리에서 고친다. 일정 메모와 같은 방식이다:
// Enter를 누르면 저장하고 입력을 끝내고(줄바꿈은 Shift+Enter, 한글 조합 중의 Enter는 글자 확정이라 건드리지 않는다),
// 입력을 멈추고 1.5초가 지나거나 다른 곳을 눌러도, Esc를 눌러도 저장한다. 모두 지우면 메모가 사라진다.
// options:
//   text: 처음 메모 / placeholder: 입력 칸의 예시 글자 / maxLength: 최대 글자 수 (서버와 같은 값)
//   boxClass, viewClass, inputClass: 상자, 메모 글자, 입력 칸에 붙일 CSS 이름 (모양은 style.css)
//   addClass, addTitle: 메모가 없을 때 보여줄 [+ 메모] 버튼의 CSS 이름과 설명. 안 주면 버튼 없이 빈 상자가 된다
//     (이때는 바깥에서 box.startEditing()을 불러서 입력을 시작한다. 할 일 줄의 "메모" 버튼이 그렇게 쓴다)
//   save(text): 서버에 저장하는 함수 (async). 실패하면 던지면 된다. 이 함수가 던지는 오류 글은 알림으로 보여준다
//   onSettled: 입력 칸이 닫히거나 저장이 끝날 때마다 부를 함수 (없어도 된다). 정말 끝났는지는 box.isBusy()로 본다
const INLINE_MEMO_SAVE_DELAY_MS = 1500;
const PROJECT_MEMO_MAX = 5000;  // 서버(app.py의 PROJECT_MEMO_MAX)와 같은 값
const TASK_MEMO_MAX = 2000;  // 서버(app.py의 TASK_MEMO_MAX)와 같은 값

function makeInlineMemo(options) {
    const box = document.createElement("div");
    box.className = options.boxClass;
    // text: 화면에 보이는 메모, saved: 서버에 저장된 것으로 아는 메모. 둘이 다르면 아직 저장 전(또는 저장 실패)이다
    const memo = { text: options.text || "", saved: options.text || "", saving: false, again: false, failed: false };

    // 메모를 글자로 보여주는 상태로 그린다 (입력 칸이 있었다면 걷어낸다)
    function render() {
        box.replaceChildren();
        if (memo.text) {
            const view = document.createElement("div");
            view.className = options.viewClass + (memo.failed ? " unsaved" : "");
            view.textContent = memo.text;  // textContent: 메모에 < > 같은 글자가 있어도 HTML로 해석되지 않는다
            view.title = memo.failed ? "저장되지 않았어요. 눌러서 고치면 다시 저장합니다" : "눌러서 메모 고치기";
            view.addEventListener("click", startEditing);
            box.appendChild(view);
        } else if (options.addClass) {
            const add = document.createElement("button");
            add.type = "button";
            add.className = options.addClass;
            add.textContent = "+ 메모";
            add.title = options.addTitle;
            add.addEventListener("click", startEditing);
            box.appendChild(add);
        }
    }

    // 서버에 저장한다. 저장하는 사이에 또 고쳤으면 끝난 뒤 한 번 더 저장한다
    async function save() {
        if (memo.saving) {
            memo.again = true;
            return;
        }
        if (memo.text === memo.saved) {
            return;
        }
        memo.saving = true;
        memo.failed = false;
        const text = memo.text;
        try {
            await options.save(text);
            memo.saved = text;
        } catch (error) {
            memo.failed = true;
            showToast("메모를 저장하지 못했습니다: " + error.message);
        } finally {
            memo.saving = false;
            if (!box.querySelector("textarea")) {
                render();  // 저장 결과(실패 표시)를 반영한다
            }
            if (memo.again) {
                memo.again = false;
                if (!memo.failed) {
                    save();
                }
            }
            if (options.onSettled) {
                options.onSettled();
            }
        }
    }

    function startEditing() {
        if (box.querySelector("textarea")) {
            return;
        }
        box.replaceChildren();
        const input = document.createElement("textarea");
        input.className = options.inputClass;
        input.rows = 1;
        input.maxLength = options.maxLength;
        input.placeholder = options.placeholder;
        input.value = memo.text;
        box.appendChild(input);

        // 글이 늘어나는 만큼 입력 칸도 높아진다 (+2는 위아래 테두리)
        function fitHeight() {
            input.style.height = "auto";
            input.style.height = (input.scrollHeight + 2) + "px";
        }
        fitHeight();
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);  // 커서를 글 맨 끝에

        let timer = null;
        input.addEventListener("input", function () {
            fitHeight();
            clearTimeout(timer);
            timer = setTimeout(function () {
                memo.text = input.value.trim();
                save();
            }, INLINE_MEMO_SAVE_DELAY_MS);
        });
        // 입력 칸을 벗어나면(다른 곳을 누르거나 Enter, Esc) 바로 저장하고 글자로 보여주는 상태로 돌아간다
        input.addEventListener("blur", function () {
            clearTimeout(timer);
            memo.text = input.value.trim();
            render();
            save();
            if (options.onSettled) {
                options.onSettled();
            }
        });
        input.addEventListener("keydown", function (e) {
            if (e.isComposing) {
                return;
            }
            if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) {
                e.preventDefault();
                input.blur();
            }
        });
    }

    box.startEditing = startEditing;
    // 입력 칸이 열려 있거나 저장 중이면 true (저장 중에 또 고친 것이 있으면 앞 저장이 끝난 뒤 이어서 저장하므로 계속 true다)
    box.isBusy = function () {
        return memo.saving || !!box.querySelector("textarea");
    };
    render();
    return box;
}

// 프로젝트 카드의 메모: 진행률 아래. 메모가 없으면 카드에 마우스를 올렸을 때 나오는 [+ 메모]를 눌러서 쓴다. 수정 창(수정 버튼)에도 같은 메모 칸이 있다.
function makeProjectMemo(project) {
    return makeInlineMemo({
        text: project.memo,
        placeholder: "예: 제출 형식, 연락처, 참고 링크",
        maxLength: PROJECT_MEMO_MAX,
        boxClass: "project-memo-box",
        viewClass: "project-memo",
        inputClass: "project-memo-input",
        addClass: "project-memo-add",
        addTitle: "이 프로젝트에 메모 붙이기",
        save: async function (text) {
            // 수정 창이 열 때 읽는 값도 맞춰 둔다. 저장 중에 창을 열어도 옛 메모가 나오지 않도록 보내기 전에 바꾸고, 실패하면 되돌린다
            const previous = project.memo;
            project.memo = text;
            try {
                await sendRequest("/api/projects/" + project.id, "PATCH", { memo: text });
            } catch (error) {
                project.memo = previous;
                throw error;
            } finally {
                projectMemoSaves++;
            }
        },
        onSettled: drawDeferredProjectsSoon,
    });
}

// 프로젝트 카드 하나를 만든다
function makeProjectCard(project) {
    const card = document.createElement("div");
    // 보관한(끝난) 프로젝트의 카드는 흐리게 보인다 (style.css의 .project-card.archived)
    card.className = "project-card" + (project.archived ? " archived" : "");
    card.dataset.projectId = project.id;  // 카드가 어느 열에 있었는지 기억할 때 쓰는 이름표 (아래 "프로젝트 카드 배치")
    card.style.borderLeftColor = project.color;

    // 맨 윗줄: 이름, 마감일, 수정 버튼
    const head = document.createElement("div");
    head.className = "project-card-head";
    // 카드의 맨 윗줄(이름이 있는 줄)을 잡고 끌면 폴더로 옮길 수 있다. 폴더가 하나도 없으면 옮길 곳이 없으니 끌기를 켜지 않는다.
    // 보관한 프로젝트는 "끝난 프로젝트" 구역에 모여 있어서 폴더로 옮겨도 보이지 않으므로 끌기를 켜지 않는다 (폴더는 수정 창에서 바꿀 수 있다)
    if (foldersCache.length > 0 && !project.archived) {
        card.classList.add("draggable");
        head.addEventListener("pointerdown", function (e) {
            beginProjectDrag(e, head, card, project);
        });
    }

    const name = document.createElement("span");
    name.className = "project-name";
    name.textContent = project.name;
    head.appendChild(name);

    if (project.deadline) {
        const deadline = describeDeadline(project.deadline);
        const deadlineText = document.createElement("span");
        // 끝난 프로젝트는 마감이 지났어도 급한 일이 아니므로 빨간색으로 강조하지 않는다
        deadlineText.className = "project-deadline" + (deadline.urgent && !project.archived ? " urgent" : "");
        deadlineText.textContent = deadline.text;
        head.appendChild(deadlineText);
    }

    const editButton = document.createElement("button");
    editButton.textContent = "수정";
    editButton.addEventListener("click", function () {
        openProjectDialog(project);
    });
    head.appendChild(editButton);
    card.appendChild(head);

    // 진행률 줄: progress bar와 퍼센트 글자.
    // progress bar는 바깥 상자(회색 바탕) 안에 안쪽 상자(색 채움)를 두고, 안쪽 상자의 width를 %로 정하면 된다
    const progressRow = document.createElement("div");
    progressRow.className = "progress-row";
    const bar = document.createElement("div");
    bar.className = "progress-bar";
    const fill = document.createElement("div");
    fill.className = "progress-fill";
    fill.style.width = project.percent + "%";
    fill.style.backgroundColor = project.color;
    bar.appendChild(fill);
    const percentText = document.createElement("span");
    percentText.className = "progress-text";
    percentText.textContent = project.percent + "%";
    progressRow.append(bar, percentText);
    card.appendChild(progressRow);

    // 진행률 설명 줄: 자동이면 "끝낸 단계 / 전체", 직접 입력이면 슬라이더
    const detail = document.createElement("div");
    detail.className = "progress-detail";
    if (project.progressMode === "manual") {
        const slider = document.createElement("input");
        slider.type = "range";
        slider.min = 0;
        slider.max = 100;
        slider.step = 5;
        slider.value = project.manualPercent;
        // input: 끄는 동안 막대와 글자를 바로 바꾼다
        slider.addEventListener("input", function () {
            fill.style.width = slider.value + "%";
            percentText.textContent = slider.value + "%";
        });
        // change: 놓았을 때 한 번 저장한다
        slider.addEventListener("change", async function () {
            try {
                await sendRequest("/api/projects/" + project.id, "PATCH", { manualPercent: Number(slider.value) });
                project.manualPercent = Number(slider.value);
                project.percent = Number(slider.value);
            } catch (error) {
                showToast("진행률을 저장하지 못했습니다: " + error.message);
                await loadProjects();  // 저장에 실패했으면 서버에 있는 값으로 되돌린다
            }
        });
        detail.append("직접 입력 ", slider);
    } else {
        detail.textContent = "단계 " + project.doneCount + " / " + project.total + " 완료";
    }
    card.appendChild(detail);

    card.appendChild(makeProjectMemo(project));

    // 단계 순서를 직접 정해 둔 카드에는 "마감일 순으로" 버튼이 있는 줄을 보여 준다. 누르면 직접 정한 순서를 모두 지워서
    // 단계들이 다시 마감일이 빠른 순으로 보인다 (서버의 DELETE /steps/order). 순서를 정하지 않은 카드에는 나오지 않는다.
    function hasManualOrder(steps) {
        const open = steps.filter(function (step) {
            return step.done !== 1;
        });
        return open.length >= 2 && open.some(function (step) {
            return step.step_order !== null;
        });
    }
    if (hasManualOrder(project.tasks) || project.tasks.some(function (step) {
        return hasManualOrder(step.children);
    })) {
        const orderRow = document.createElement("div");
        orderRow.className = "steps-order-row";
        const orderText = document.createElement("span");
        orderText.textContent = "단계를 직접 정한 순서로 보고 있습니다";
        const orderReset = document.createElement("button");
        orderReset.textContent = "마감일 순으로";
        orderReset.title = "직접 정한 단계 순서를 지우고, 마감일이 빠른 순으로 되돌립니다";
        orderReset.addEventListener("click", async function () {
            try {
                await sendRequest("/api/projects/" + project.id + "/steps/order", "DELETE");
            } catch (error) {
                showToast("순서를 되돌리지 못했습니다: " + error.message);
            }
            await loadProjects();
        });
        orderRow.append(orderText, orderReset);
        card.appendChild(orderRow);
    }

    // 단계 목록: 이 프로젝트에 연결된 단계들과, 각 단계 아래의 하위 단계들. 오늘 탭에서 연결한 할 일도 여기에 같이 나온다.
    // project.tasks는 위쪽 단계들의 리스트이고, 각 단계의 children에 하위 단계들이 들어 있다
    const today = toDateText(new Date());
    const stepList = document.createElement("ul");
    stepList.className = "today-list";

    // 단계 하나(또는 하위 단계 하나)의 줄 옵션. 오늘 하기 / 마감일 버튼은 단계와 하위 단계가 똑같이 쓴다
    function stepOptions(step, extra) {
        return Object.assign({
            reload: loadProjects,
            // 오늘 할 일이 아닌 단계에는 "오늘 하기" 버튼을 둔다. 누르면 날짜가 오늘이 되어 오늘 탭에 나타난다
            moveLabel: step.date === today ? null : "오늘 하기",
            moveDate: today,
            showDate: true,
            showProject: false,  // 카드 안이라서 프로젝트 이름표는 필요 없다
            editDeadline: true,
        }, extra);
    }

    project.tasks.forEach(function (step) {
        const children = step.children;
        const hasChildren = children.length > 0;
        const subAddOpen = openSubAdd.has(step.id);

        // "+ 하위" 버튼: 이 단계 아래에 하위 단계를 적는 입력 칸을 열고 닫는다
        const subToggle = document.createElement("button");
        subToggle.textContent = "+ 하위";
        subToggle.title = "이 단계 아래에 하위 단계 추가";
        subToggle.addEventListener("click", function () {
            if (subAddOpen) {
                openSubAdd.delete(step.id);
            } else {
                openSubAdd.add(step.id);
                subToFocus = step.id;
            }
            renderProjects();  // 서버에 다시 묻지 않고, 이미 받아둔 목록으로 화면만 다시 그린다
        });

        stepList.appendChild(makeTaskRow(step, stepOptions(step, {
            dragFrom: step.done === 1 ? null : "step",  // 끝내지 않은 단계는 끌어서 순서를 바꿀 수 있다
            // 하위 단계가 있는 단계는 제목 역할이다. 체크와 오늘 하기는 그 아래 하위 단계들이 한다
            derived: hasChildren,
            moveLabel: hasChildren || step.date === today ? null : "오늘 하기",
            showDate: !hasChildren,
            countText: hasChildren
                ? children.filter(function (child) { return child.done === 1; }).length + "/" + children.length
                : null,
            extraButtons: [subToggle],
        })));

        if (hasChildren || subAddOpen) {
            // 하위 단계 묶음: 오른쪽으로 들여써서 상위 단계 아래에 놓는다
            const wrapper = document.createElement("li");
            wrapper.className = "sub-wrapper";
            const subList = document.createElement("ul");
            subList.className = "today-list";
            children.forEach(function (child) {
                subList.appendChild(makeTaskRow(child, stepOptions(child, { dragFrom: child.done === 1 ? null : "step" })));
            });
            wrapper.appendChild(subList);

            if (subAddOpen) {
                const sub = makeAddRow("하위 단계 추가하고 Enter", async function (content) {
                    // parentId를 보내면 서버가 같은 프로젝트의 하위 단계로 만든다
                    await sendRequest("/api/tasks", "POST", { content: content, parentId: step.id });
                    subToFocus = step.id;
                    await loadProjects();
                });
                wrapper.appendChild(sub.row);
                if (subToFocus === step.id) {
                    subToFocus = null;
                    setTimeout(function () {
                        sub.input.focus();
                    }, 0);
                }
            }
            stepList.appendChild(wrapper);
        }
    });
    card.appendChild(stepList);

    // 단계 추가 줄: 날짜 없는 할 일로 만들어진다. date는 보내지 않고, projectId로 이 프로젝트에 연결한다
    const stepAdd = makeAddRow("단계 추가하고 Enter", async function (content) {
        await sendRequest("/api/tasks", "POST", { content: content, projectId: project.id });
        projectToFocus = project.id;
        await loadProjects();
    });
    card.appendChild(stepAdd.row);
    if (projectToFocus === project.id) {
        projectToFocus = null;
        // 카드가 화면에 붙은 뒤에야 커서를 둘 수 있어서 한 박자 늦춘다
        setTimeout(function () {
            stepAdd.input.focus();
        }, 0);
    }

    return card;
}

// 입력 칸 + 추가 버튼이 있는 줄을 만든다. 글자를 쓰고 Enter(또는 버튼)를 누르면 onAdd(글자)를 실행한다.
// 단계 추가와 하위 단계 추가가 같이 쓴다. { row: 줄 전체, input: 입력 칸 }을 돌려준다
function makeAddRow(placeholder, onAdd) {
    const row = document.createElement("div");
    row.className = "task-add";
    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = placeholder;
    const button = document.createElement("button");
    button.textContent = "추가";
    row.append(input, button);

    async function submit() {
        const content = input.value.trim();
        if (!content) {
            return;
        }
        try {
            await onAdd(content);
        } catch (error) {
            showToast("단계를 추가하지 못했습니다: " + error.message);
        }
    }
    button.addEventListener("click", submit);
    input.addEventListener("keydown", function (e) {
        // 한글 조합 중의 Enter는 무시한다 (오늘 탭 입력칸과 같은 이유)
        if (e.key === "Enter" && !e.isComposing) {
            submit();
        }
    });
    return { row: row, input: input };
}

// ----- 프로젝트 카드 배치: 열 수와 "빈틈 없이 쌓기" -----
// 카드는 높이가 제각각이라, 격자(행과 열)로 놓으면 키가 큰 카드 옆에 빈 자리가 크게 남는다. 그래서 열(세로줄)마다 카드를 위에서부터
// 차곡차곡 쌓는다(벽돌 쌓기 모양). 새 카드는 그 순간 가장 짧은 열에 놓는다.
// 카드를 고칠 때마다 화면을 다시 그리는데, 그때마다 카드가 다른 열로 튀면 어지러우므로 카드가 있던 열은 기억해서 그대로 둔다
// (열 수나 창 폭이 바뀌면 처음부터 다시 쌓는다). 한 열 안에서는 항상 원래 순서(마감일 순)를 지킨다.

let projectGrids = [];                    // 지금 화면에 있는 카드 묶음들 [{ grid, cards }]. renderProjects가 채운다
const projectColumnMemory = new Map();    // 프로젝트 번호 → 마지막으로 놓인 열 번호
let lastProjectColumnCount = 0;

// 지금 몇 열로 놓을지. 창이 900px보다 좁으면 설정과 상관없이 1열이다
function projectColumnCount() {
    if (window.innerWidth < 900) {
        return 1;
    }
    const total = [2, 3, 4].includes(settings.projectColumns) ? settings.projectColumns : 2;
    return total / projectFolderColumns();  // 폴더를 2열로 놓으면 폴더 안의 카드 열은 그만큼 줄어든다 (4열 ÷ 2 = 2열)
}

// 폴더를 몇 열로 놓을지. 2열은 카드 열 수가 4일 때만, 폴더가 있고 창이 충분히 넓을 때만 적용된다
function projectFolderColumns() {
    if (window.innerWidth < 900 || foldersCache.length === 0) {
        return 1;
    }
    return settings.projectFolderColumns === 2 && settings.projectColumns === 4 ? 2 : 1;
}

// 폴더 열 수에 맞춰 목록 상자에 표시(CSS 클래스)를 붙이거나 뗀다. 실제 두 줄 배치는 CSS가 한다
function applyProjectListColumns() {
    projectListElement.classList.toggle("two-folder-columns", projectFolderColumns() === 2);
}

// 프로젝트 카드들을 한 줄에 몇 개씩 늘어놓을 상자를 만든다. 실제로 열에 나눠 놓는 일은 layoutProjectGrids가 한다
function makeProjectGrid(projects) {
    const grid = document.createElement("div");
    grid.className = "project-grid";
    const cards = projects.map(makeProjectCard);
    projectGrids.push({ grid: grid, cards: cards });
    return grid;
}

// 화면에 있는 모든 카드 묶음을 열에 나눠 쌓는다. 화면에 붙은 뒤에 불러야 높이를 잴 수 있다
function layoutProjectGrids() {
    const count = projectColumnCount();
    if (count !== lastProjectColumnCount) {
        projectColumnMemory.clear();  // 열 수가 바뀌었으니 처음부터 다시 쌓는다
        lastProjectColumnCount = count;
    }
    projectGrids.forEach(function (entry) {
        const grid = entry.grid;
        grid.replaceChildren();
        const columns = [];
        for (let i = 0; i < count; i++) {
            const column = document.createElement("div");
            column.className = "project-column";
            grid.appendChild(column);
            columns.push(column);
        }

        // 탭이 숨겨져 있으면(오늘 탭에서 목록을 새로 받는 경우 등) 높이를 잴 수 없다. 그때는 번갈아 놓기만 하고 기억하지 않는다.
        // 프로젝트 탭을 열면 목록을 다시 받아서 그때 제대로 쌓는다
        if (grid.clientWidth === 0) {
            entry.cards.forEach(function (card, index) {
                columns[index % count].appendChild(card);
            });
            return;
        }

        const columnOf = new Map();  // 카드 → 열 번호
        // 1단계: 기억해 둔 자리가 있는 카드는 그 열에 둔다
        const fresh = [];
        entry.cards.forEach(function (card) {
            const remembered = projectColumnMemory.get(card.dataset.projectId);
            if (remembered !== undefined && remembered < count) {
                columns[remembered].appendChild(card);
                columnOf.set(card, remembered);
            } else {
                fresh.push(card);
            }
        });
        // 2단계: 새 카드는 그 순간 가장 짧은 열에 둔다 (높이는 실제로 놓아 보고 잰다)
        fresh.forEach(function (card) {
            let shortest = 0;
            columns.forEach(function (column, index) {
                if (column.offsetHeight < columns[shortest].offsetHeight) {
                    shortest = index;
                }
            });
            columns[shortest].appendChild(card);
            columnOf.set(card, shortest);
        });
        // 3단계: 각 열 안에서 원래 순서(마감일 순)로 다시 줄 세우고, 자리를 기억해 둔다
        entry.cards.forEach(function (card) {
            columns[columnOf.get(card)].appendChild(card);  // 이미 붙어 있는 요소를 다시 붙이면 맨 아래로 옮겨진다
            projectColumnMemory.set(card.dataset.projectId, columnOf.get(card));
        });
    });
}

// 창 크기가 바뀌면 다시 쌓는다 (폭이 바뀌면 카드 높이가 달라지고, 900px 경계를 넘으면 열 수가 바뀐다). 프로젝트 탭을 보고 있을 때만
let projectResizeTimer = null;
window.addEventListener("resize", function () {
    clearTimeout(projectResizeTimer);
    projectResizeTimer = setTimeout(function () {
        if (document.getElementById("projects").classList.contains("active")) {
            applyProjectListColumns();  // 900px 경계를 넘으면 폴더 열 수도 달라진다
            layoutProjectGrids();
        }
    }, 150);
});

// 폴더 하나의 구역을 만든다: 머리글(접기/펴기, 이름, 요약, 버튼들)과, 펼쳐져 있으면 그 안의 프로젝트 카드들
function makeFolderSection(folder, projects) {
    const section = document.createElement("section");
    section.className = "folder-section" + (folder.collapsed ? " collapsed" : "");
    section.dataset.folderId = folder.id;

    const head = document.createElement("div");
    head.className = "folder-head";
    head.tabIndex = 0;
    head.setAttribute("role", "button");
    head.setAttribute("aria-expanded", String(!folder.collapsed));

    const arrow = document.createElement("span");
    arrow.className = "folder-arrow";
    arrow.textContent = folder.collapsed ? "▸" : "▾";

    const name = document.createElement("span");
    name.className = "folder-name";
    name.textContent = folder.name;

    // 요약: "프로젝트 5개 · 평균 62% · 임박 2". 접어 두어도 이 한 줄로 상황을 알 수 있다
    const summary = document.createElement("span");
    summary.className = "folder-summary";
    if (projects.length === 0) {
        summary.textContent = "비어 있음";
    } else {
        const average = Math.round(projects.reduce(function (sum, project) {
            return sum + project.percent;
        }, 0) / projects.length);
        summary.textContent = "프로젝트 " + projects.length + "개 · 평균 " + average + "%";
        // 마감이 7일 이내이거나 지났는데 아직 안 끝난 프로젝트의 수
        const urgentCount = projects.filter(function (project) {
            return project.deadline && project.percent < 100 && describeDeadline(project.deadline).urgent;
        }).length;
        if (urgentCount > 0) {
            const urgent = document.createElement("span");
            urgent.className = "folder-urgent";
            urgent.textContent = "임박 " + urgentCount;
            summary.append(" · ", urgent);
        }
    }

    const addButton = document.createElement("button");
    addButton.textContent = "+ 프로젝트";
    addButton.title = "이 폴더에 새 프로젝트 만들기";
    addButton.addEventListener("click", function (e) {
        e.stopPropagation();  // 머리글 전체를 누르면 접히는데, 버튼을 누른 것은 접기가 아니다
        openProjectDialog(null, { folderId: folder.id });
    });
    const editButton = document.createElement("button");
    editButton.textContent = "수정";
    editButton.title = "폴더 이름 바꾸기, 삭제";
    editButton.addEventListener("click", function (e) {
        e.stopPropagation();
        openFolderDialog(folder);
    });
    head.append(arrow, name, summary, addButton, editButton);

    function toggle() {
        toggleFolder(folder);
    }
    head.addEventListener("click", toggle);
    head.addEventListener("keydown", function (e) {
        // 머리글 안의 버튼에서 누른 Enter/Space는 그 버튼의 일이다
        if ((e.key === "Enter" || e.key === " ") && e.target === head) {
            e.preventDefault();
            toggle();
        }
    });
    section.appendChild(head);

    if (!folder.collapsed) {
        if (projects.length > 0) {
            const body = makeProjectGrid(projects);
            body.classList.add("folder-body");
            section.appendChild(body);
        } else {
            const empty = document.createElement("p");
            empty.className = "folder-empty";
            empty.textContent = "이 폴더에는 프로젝트가 없습니다. '+ 프로젝트'로 만들거나, 다른 프로젝트 카드의 맨 윗줄을 끌어다 놓아 주세요.";
            section.appendChild(empty);
        }
    }
    return section;
}

// 폴더를 접거나 편다. 화면에는 먼저 반영하고, 저장에 실패하면 알린다
function toggleFolder(folder) {
    folder.collapsed = !folder.collapsed;
    renderProjects();
    sendRequest("/api/folders/" + folder.id, "PATCH", { collapsed: folder.collapsed }).catch(function (error) {
        showToast("폴더 상태를 저장하지 못했습니다: " + error.message);
    });
}

// ----- 프로젝트를 폴더로 끌어다 놓기 -----
// 우선순위 탭의 끌기와 같은 방식(포인터 이벤트, 새 라이브러리 없음).
// 카드 맨 윗줄을 잡고 끌면 이름표(ghost)가 마우스를 따라다니고, 놓을 수 있는 폴더 구역이 점선으로 강조된다.
// 폴더 구역 어디에나(머리글, 접힌 폴더, 카드들 사이 빈 곳) 놓을 수 있고, "폴더 없음" 구역에 놓으면 폴더에서 뺀다

const PROJECT_DRAG_THRESHOLD = 4;  // 이만큼(px) 움직여야 끌기로 본다. 그보다 적으면 그냥 누른 것
let projectDrag = null;            // 끄는 중에만 값이 있다: { project, card, head, startX, startY, ghost, hover, tempZone }

function beginProjectDrag(e, head, card, project) {
    if (e.pointerType === "mouse" && e.button !== 0) {
        return;
    }
    if (e.target.closest("button")) {
        return;  // 머리줄의 "수정" 버튼을 누른 것은 끌기가 아니다
    }
    projectDrag = {
        project: project, card: card, head: head, startX: e.clientX, startY: e.clientY,
        ghost: null, hover: null, tempZone: null,
    };
    // 마우스가 머리줄 밖으로 나가도 계속 이 줄이 이벤트를 받게 한다
    head.setPointerCapture(e.pointerId);
    head.addEventListener("pointermove", moveProjectDrag);
    head.addEventListener("pointerup", endProjectDrag);
    head.addEventListener("pointercancel", cancelProjectDrag);
    document.addEventListener("keydown", cancelProjectDragOnEscape);
}

// 구역의 폴더 번호. "폴더 없음" 구역은 null
function folderIdOfSection(section) {
    return section.classList.contains("loose") ? null : Number(section.dataset.folderId);
}

// 마우스 아래에 있는 폴더 구역을 찾는다. (ghost는 pointer-events: none이라 아래가 보인다)
function projectDropTarget(x, y) {
    const element = document.elementFromPoint(x, y);
    const section = element ? element.closest(".folder-section") : null;
    // "끝난 프로젝트" 구역은 폴더가 아니라서 놓을 곳이 아니다 (보관은 수정 창의 [보관] 버튼으로 한다)
    if (section && section.classList.contains("archived-section")) {
        return null;
    }
    return section && projectListElement.contains(section) ? section : null;
}

function startProjectDragVisuals(drag) {
    drag.ghost = document.createElement("div");
    drag.ghost.className = "project-ghost";
    drag.ghost.style.borderLeftColor = drag.project.color;
    drag.ghost.textContent = drag.project.name;
    document.body.appendChild(drag.ghost);
    drag.card.classList.add("drag-source");
    document.body.classList.add("project-dragging");
    // 이 프로젝트가 폴더 안에 있고 "폴더 없음" 구역이 아직 없으면, 폴더에서 뺄 수 있게 끄는 동안만 그 구역을 맨 아래에 만든다
    if (drag.project.folderId !== null && !projectListElement.querySelector(".folder-section.loose")) {
        const zone = document.createElement("section");
        zone.className = "folder-section loose temp-zone";
        const zoneHead = document.createElement("div");
        zoneHead.className = "folder-head static";
        const zoneName = document.createElement("span");
        zoneName.className = "folder-name";
        zoneName.textContent = "폴더 없음";
        const zoneHint = document.createElement("span");
        zoneHint.className = "folder-summary";
        zoneHint.textContent = "여기에 놓으면 폴더에서 뺍니다";
        zoneHead.append(zoneName, zoneHint);
        zone.appendChild(zoneHead);
        // "끝난 프로젝트" 구역이 있으면 그 위에 끼워 넣는다 (insertBefore의 두 번째 값이 null이면 맨 끝에 붙인다)
        projectListElement.insertBefore(zone, projectListElement.querySelector(".archived-section"));
        drag.tempZone = zone;
    }
}

function moveProjectDrag(e) {
    const drag = projectDrag;
    if (!drag) {
        return;
    }
    if (!drag.ghost) {
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < PROJECT_DRAG_THRESHOLD) {
            return;
        }
        startProjectDragVisuals(drag);
    }
    drag.ghost.style.left = (e.clientX + 14) + "px";
    drag.ghost.style.top = (e.clientY + 14) + "px";

    // 놓을 수 있는 구역을 강조한다. 지금 들어 있는 폴더는 옮길 필요가 없으니 강조하지 않는다
    let target = projectDropTarget(e.clientX, e.clientY);
    if (target && folderIdOfSection(target) === drag.project.folderId) {
        target = null;
    }
    if (target !== drag.hover) {
        if (drag.hover) {
            drag.hover.classList.remove("drop-hover");
        }
        if (target) {
            target.classList.add("drop-hover");
        }
        drag.hover = target;
    }

    // 화면 위나 아래 끝 근처로 가면 페이지를 스크롤한다 (폴더가 많으면 목표 폴더가 화면 밖일 수 있다)
    if (e.clientY < 50) {
        window.scrollBy(0, -14);
    } else if (e.clientY > window.innerHeight - 50) {
        window.scrollBy(0, 14);
    }
}

// 끌기를 마무리한다. drop이 true이고 놓을 수 있는 구역 위였다면 그 폴더로 옮긴다
function finishProjectDrag(drop) {
    const drag = projectDrag;
    if (!drag) {
        return;
    }
    projectDrag = null;
    drag.head.removeEventListener("pointermove", moveProjectDrag);
    drag.head.removeEventListener("pointerup", endProjectDrag);
    drag.head.removeEventListener("pointercancel", cancelProjectDrag);
    document.removeEventListener("keydown", cancelProjectDragOnEscape);
    document.body.classList.remove("project-dragging");
    drag.card.classList.remove("drag-source");
    if (drag.ghost) {
        drag.ghost.remove();
    }
    if (drag.tempZone) {
        drag.tempZone.remove();
    }
    const target = drag.hover;
    if (target) {
        target.classList.remove("drop-hover");
    }
    if (drop && target) {
        moveProjectToFolder(drag.project, folderIdOfSection(target));
    }
}

function endProjectDrag() {
    finishProjectDrag(true);
}

function cancelProjectDrag() {
    finishProjectDrag(false);
}

function cancelProjectDragOnEscape(e) {
    if (e.key === "Escape") {
        finishProjectDrag(false);
    }
}

// 프로젝트를 다른 폴더(또는 폴더 없음)로 옮긴다. 화면에 먼저 반영하고, 저장에 실패하면 되돌린다
async function moveProjectToFolder(project, folderId) {
    const previous = project.folderId;
    project.folderId = folderId;
    renderProjects({ animate: true, repackFolderIds: [previous, folderId] });  // 빠진 폴더의 빈틈이 메워지고 들어간 폴더에 자리가 생기도록 두 폴더를 다시 쌓는다
    const folder = foldersCache.find(function (item) {
        return item.id === folderId;
    });
    try {
        await sendRequest("/api/projects/" + project.id, "PATCH", { folderId: folderId });
        // 접힌 폴더로 옮기면 카드가 사라져 보이므로, 잘 갔다는 것을 알려 준다
        showToast("'" + project.name + "'을(를) " + (folder ? "'" + folder.name + "' 폴더로" : "폴더 밖으로") + " 옮겼습니다");
    } catch (error) {
        project.folderId = previous;
        renderProjects({ animate: true, repackFolderIds: [previous, folderId] });
        showToast("프로젝트를 옮기지 못했습니다: " + error.message);
    }
}

// 카드들의 지금 위치를 기억해 둔다 (프로젝트 번호 → 문서 전체 기준 위치). 다시 쌓은 뒤 "어디서 어디로 갔는지" 알아내려는 것이다
function snapshotProjectCards() {
    const positions = new Map();
    document.querySelectorAll("#project-list .project-card").forEach(function (card) {
        const rect = card.getBoundingClientRect();
        if (rect.width > 0) {
            positions.set(card.dataset.projectId, { left: rect.left + window.scrollX, top: rect.top + window.scrollY });
        }
    });
    return positions;
}

// 카드들이 옛 위치에서 새 위치로 스르륵 미끄러지게 한다. 요즘 많이 쓰는 FLIP 기법이다:
// First(옛 위치를 재고) → Last(새 위치로 실제로 옮기고) → Invert(카드를 옛 위치로 잠깐 되돌려 놓고, transform으로 그만큼 밀어 둠) → Play(transform을 풀면 transition이 새 위치까지 움직여 줌).
// 카드는 이미 새 위치에 있으므로 중간에 멈추거나 실패해도 화면이 어긋나지 않는다
function slideProjectCards(before) {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        return;  // 움직임을 줄여 달라고 설정한 사람에게는 애니메이션 없이 바로 보여 준다
    }
    const moving = [];
    document.querySelectorAll("#project-list .project-card").forEach(function (card) {
        const old = before.get(card.dataset.projectId);
        if (!old) {
            return;
        }
        const rect = card.getBoundingClientRect();
        const dx = old.left - (rect.left + window.scrollX);
        const dy = old.top - (rect.top + window.scrollY);
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) {
            return;
        }
        card.style.transition = "none";
        card.style.transform = "translate(" + dx + "px, " + dy + "px)";
        card.style.position = "relative";  // 움직이는 동안 이웃 카드 위로 지나가도록
        card.style.zIndex = "5";
        moving.push(card);
    });
    if (moving.length === 0) {
        return;
    }
    void document.body.offsetWidth;  // 옛 위치에 놓인 상태를 브라우저가 한 번 확정하게 한다 (이걸 읽지 않으면 움직임 없이 바로 새 위치로 간다)
    moving.forEach(function (card) {
        card.style.transition = "transform 320ms cubic-bezier(0.2, 0.7, 0.2, 1)";
        card.style.transform = "";
        function cleanup() {
            card.style.transition = "";
            card.style.position = "";
            card.style.zIndex = "";
            card.removeEventListener("transitionend", cleanup);
        }
        card.addEventListener("transitionend", cleanup);
        setTimeout(cleanup, 600);  // transitionend가 안 오는 경우(탭 전환 등)에도 스타일을 정리한다
    });
}

let releaseProjectListHeightTimer = null;  // renderProjects가 붙잡아 둔 목록 높이를 풀어 줄 타이머

// ----- 프로젝트 메모를 쓰거나 저장하는 동안 다시 그리기 미루기 -----
// 쓰는 중에 카드를 다시 그리면 입력 칸이 사라지고, 그 순간 포커스를 잃어서(blur) 반쯤 쓴 글이 저장되고 이어 친 글자는 버려진다.
// 저장 중에 다시 그리면 새 카드가 옛 메모를 보이고, 그 상태에서 고치면 옛 글에서 시작해 새 메모를 덮는다.
// 그래서 메모가 바쁜 동안은 미뤄 두고(projectDeferred), 끝나면 꼭 한 번 그린다.
function projectMemoBusy() {
    return [...projectListElement.querySelectorAll(".project-memo-box")].some(function (box) {
        return box.isBusy();
    });
}

// 미룬 다시 그리기를 지금 한다. 아직 때가 아니면 그대로 두고, 때가 되면 아래 이벤트들이 다시 부른다
function drawDeferredProjects() {
    if (!projectDeferred || projectMemoBusy()) {
        return;
    }
    // 목록 안을 누르고 있는 중이면 기다린다. 눌린 버튼을 다시 그려서 없애면 손을 떼도 클릭이 되지 않는다 (:active = 지금 눌려 있는 요소)
    if (projectListElement.querySelector(":active")) {
        return;
    }
    // 메모를 닫고 목록 안의 다른 입력 칸(단계 추가 등)으로 옮겨 쓰는 중이면 기다린다. 다시 그리면 그 칸이 지워진다.
    // 체크박스와 슬라이더는 빼고 본다. 글자를 쓰는 칸이 아닌데 누르면 포커스가 남아서, 다른 곳을 누를 때까지 화면이 안 바뀌었다 (docs/review-2026-11.md의 N32)
    const focused = document.activeElement;
    if (projectListElement.contains(focused) && focused.matches('textarea, input:not([type="checkbox"], [type="range"])')) {
        return;
    }
    const reload = projectDeferred === "reload";
    projectDeferred = null;
    if (reload) {
        loadProjects().catch(function (error) {
            showToast("프로젝트를 불러오지 못했습니다: " + error.message);
        });
    } else {
        renderProjects();
    }
}

// 한 박자 뒤에 부른다. 포커스가 다음 칸으로 옮겨 간 뒤, 그리고 손을 뗀 다음의 클릭 처리가 끝난 뒤에 봐야 하기 때문이다
function drawDeferredProjectsSoon() {
    if (projectDeferred) {
        setTimeout(drawDeferredProjects, 0);
    }
}
// true: 끌기 코드가 이벤트 전달을 막아도 먼저 듣는다
document.addEventListener("pointerup", drawDeferredProjectsSoon, true);
document.addEventListener("pointercancel", drawDeferredProjectsSoon, true);
projectListElement.addEventListener("focusout", drawDeferredProjectsSoon);

// 폴더와 프로젝트 카드들을 모두 다시 그린다.
// options.repackFolderIds: 카드가 빠지거나 들어온 폴더들의 번호(폴더 없음은 null). 이 폴더들의 카드는 "있던 열"을 잊고 처음부터 다시 쌓아서 빈틈을 메운다.
//   (평소에는 카드가 다른 열로 튀지 않게 열을 기억해 두는데, 카드가 빠졌을 때는 오히려 빈칸이 남기 때문이다)
// options.animate: true이면 카드들이 옛 위치에서 새 위치로 미끄러진다 (메모 때문에 미뤄진 그리기에서는 생략한다)
function renderProjects(options) {
    if (options && options.repackFolderIds) {
        projectsCache.forEach(function (project) {
            if (options.repackFolderIds.includes(project.folderId)) {
                projectColumnMemory.delete(String(project.id));
            }
        });
    }
    if (projectMemoBusy()) {
        projectDeferred = projectDeferred || "render";
        return;
    }
    // 서버에서 새로 받아야 하는 "reload"는 지우지 않는다. 지금 그리는 내용은 받아 둔 목록이기 때문이다
    if (projectDeferred === "render") {
        projectDeferred = null;
    }
    const before = options && options.animate ? snapshotProjectCards() : null;
    // 목록을 비우고 다시 채우는 사이에 페이지 높이가 줄어서 브라우저가 스크롤을 맨 위로 되돌려 버린다.
    // 그래서 다시 그리기 전의 스크롤 위치를 기억해 두었다가, 다 그린 뒤에 돌려놓는다 (단계 체크, 단계 순서 바꾸기 등 모든 새로고침이 같다).
    // 또 새로 그린 카드는 마우스를 다시 움직이기 전까지 "마우스가 올라간 상태"가 아니라서(카드에 마우스를 올려야 보이는 [+ 메모] 버튼이 잠깐 사라져)
    // 페이지가 조금 짧아지고 스크롤이 따라 줄어든다. 그것도 막으려고, 잠시 동안 목록의 높이를 이전 높이 이상으로 붙잡아 둔다.
    const scrollY = window.scrollY;
    projectListElement.style.minHeight = projectListElement.offsetHeight + "px";
    renderProjectsNow();
    if (window.scrollY !== scrollY) {
        window.scrollTo(0, scrollY);
    }
    clearTimeout(releaseProjectListHeightTimer);
    releaseProjectListHeightTimer = setTimeout(function () {
        projectListElement.style.minHeight = "";
    }, 500);
    if (before) {
        slideProjectCards(before);
    }
}

// (renderProjects가 부르는 실제 그리기) 폴더가 하나도 없으면 예전처럼 카드만 늘어놓고, 폴더가 있으면 폴더 구역들 뒤에 "폴더 없음" 구역을 둔다
function renderProjectsNow() {
    applyProjectListColumns();
    projectListElement.innerHTML = "";
    projectGrids = [];
    if (projectsCache.length === 0 && foldersCache.length === 0) {
        const empty = document.createElement("p");
        empty.className = "today-empty";
        empty.textContent = "아직 프로젝트가 없습니다. 위의 '+ 새 프로젝트'로 만들어 보세요.";
        projectListElement.appendChild(empty);
        return;
    }

    // 보관한(끝난) 프로젝트는 폴더에 넣지 않고 맨 아래 "끝난 프로젝트" 구역에만 모은다. 폴더 요약(개수, 평균 %)에서도 빠진다
    const active = projectsCache.filter(function (project) {
        return !project.archived;
    });
    const archived = projectsCache.filter(function (project) {
        return project.archived;
    });
    const loose = active.filter(function (project) {
        return project.folderId === null;
    });
    if (foldersCache.length === 0) {
        if (loose.length > 0) {
            projectListElement.appendChild(makeProjectGrid(loose));
        }
        if (archived.length > 0) {
            projectListElement.appendChild(makeArchivedSection(archived));
        }
        layoutProjectGrids();
        return;
    }

    foldersCache.forEach(function (folder) {
        const inside = active.filter(function (project) {
            return project.folderId === folder.id;
        });
        projectListElement.appendChild(makeFolderSection(folder, inside));
    });
    if (loose.length > 0) {
        const section = document.createElement("section");
        section.className = "folder-section loose";
        const head = document.createElement("div");
        head.className = "folder-head static";
        const name = document.createElement("span");
        name.className = "folder-name";
        name.textContent = "폴더 없음";
        const summary = document.createElement("span");
        summary.className = "folder-summary";
        summary.textContent = "프로젝트 " + loose.length + "개";
        head.append(name, summary);
        section.append(head, makeProjectGrid(loose));
        section.lastChild.classList.add("folder-body");
        projectListElement.appendChild(section);
    }
    if (archived.length > 0) {
        projectListElement.appendChild(makeArchivedSection(archived));
    }
    layoutProjectGrids();  // 모두 화면에 붙인 뒤에 열에 나눠 쌓는다
}

// 목록 맨 아래의 "끝난 프로젝트 N개" 구역. 폴더처럼 머리글을 누르면 접히고 펴진다(처음에는 접혀 있다).
// 폴더와 달리 접힘 상태를 저장하지 않는다. 가끔 지난 프로젝트를 찾아볼 때만 펴는 곳이라서다
function makeArchivedSection(projects) {
    const section = document.createElement("section");
    section.className = "folder-section archived-section" + (archivedSectionOpen ? "" : " collapsed");

    const head = document.createElement("div");
    head.className = "folder-head";
    head.tabIndex = 0;
    head.setAttribute("role", "button");
    head.setAttribute("aria-expanded", String(archivedSectionOpen));

    const arrow = document.createElement("span");
    arrow.className = "folder-arrow";
    arrow.textContent = archivedSectionOpen ? "▾" : "▸";
    const name = document.createElement("span");
    name.className = "folder-name";
    name.textContent = "끝난 프로젝트";
    const summary = document.createElement("span");
    summary.className = "folder-summary";
    summary.textContent = projects.length + "개 · 보관한 프로젝트";
    head.append(arrow, name, summary);

    function toggle() {
        archivedSectionOpen = !archivedSectionOpen;
        renderProjects();
    }
    head.addEventListener("click", toggle);
    head.addEventListener("keydown", function (e) {
        if ((e.key === "Enter" || e.key === " ") && e.target === head) {
            e.preventDefault();
            toggle();
        }
    });
    section.appendChild(head);

    if (archivedSectionOpen) {
        const body = makeProjectGrid(projects);
        body.classList.add("folder-body");
        section.appendChild(body);
    }
    return section;
}

// ----- 프로젝트 색 고르기 도우미 -----
// 1) 새 프로젝트의 기본 색: 같은 폴더에 앞 키워드(이름의 첫 띄어쓰기 앞까지)가 같은 프로젝트가 있으면 그 색으로 미리 맞춘다.
//    예: "영어 단어"와 "영어 듣기"가 빨간색이면 새로 "영어 문법"을 적을 때 빨간색이 된다. 색이 여럿이면 가장 많이 쓴 색(같으면 가장 최근 것).
//    없으면 팔레트에서 프로젝트 수에 따라 차례로 고른다. (서버의 default_project_color와 같은 규칙이다)
// 2) 쓰고 있는 색 동그라미: 다른 프로젝트들이 이미 쓰는 색을 색 칸 아래에 동그라미로 보여 주고, 누르면 그 색이 된다 (Google 문서의 "사용한 색"처럼).
// 사용자가 색을 직접 골랐으면(projectColorTouched) 이름을 고쳐도 색을 다시 바꾸지 않는다.
let projectColorTouched = false;

function firstWord(name) {
    const words = name.trim().split(/\s+/);
    return words[0].toLowerCase();
}

function suggestedProjectColor(name, folderId) {
    const word = firstWord(name);
    const colors = new Map();  // 색 → { count: 쓴 개수, newest: 그 색을 쓴 가장 큰 프로젝트 번호 }
    if (word) {
        projectsCache.forEach(function (project) {
            if (project.folderId === folderId && firstWord(project.name) === word) {
                const used = colors.get(project.color) || { count: 0, newest: 0 };
                used.count++;
                used.newest = Math.max(used.newest, project.id);
                colors.set(project.color, used);
            }
        });
    }
    let best = null;
    colors.forEach(function (used, color) {
        const bestUsed = best === null ? null : colors.get(best);
        if (best === null || used.count > bestUsed.count || (used.count === bestUsed.count && used.newest > bestUsed.newest)) {
            best = color;
        }
    });
    return best !== null ? best : PROJECT_COLORS[projectsCache.length % PROJECT_COLORS.length];
}

// 창의 폴더 칸에서 고른 폴더 번호 (폴더 없음은 null)
function dialogFolderId() {
    return projectFolderSelect.value ? Number(projectFolderSelect.value) : null;
}

// 새 프로젝트이고 색을 직접 고르지 않았다면, 지금 이름과 폴더에 맞는 기본 색으로 맞춘다
function refreshSuggestedColor() {
    if (!editingProject && !projectColorTouched) {
        projectColorInput.value = suggestedProjectColor(projectNameInput.value, dialogFolderId());
    }
    renderProjectSwatches();
}

// 지금 이미 쓰이고 있는 색들: 프로젝트와 D-day가 쓰는 색 (색 이름표 { color, name }의 목록).
// except: 지금 고치는 것 자신은 빼려는 것이다. { kind: "project" 또는 "dday", id }
function usedColorEntries(except) {
    const entries = [];
    projectsCache.forEach(function (project) {
        if (!(except.kind === "project" && except.id === project.id)) {
            entries.push({ color: project.color, name: project.name });
        }
    });
    ddaysCache.forEach(function (dday) {
        if (!(except.kind === "dday" && except.id === dday.id)) {
            entries.push({ color: dday.color, name: dday.name + " (D-day)" });
        }
    });
    return entries;
}

// 쓰고 있는 색을 많이 쓴 순서로 동그라미로 그린다 (프로젝트 창과 D-day 창이 같이 쓴다). 지금 고른 색의 동그라미에는 테두리가 생긴다.
// row: 줄 전체(동그라미가 하나도 없으면 숨긴다), box: 동그라미를 담는 상자, input: 색 칸, onPick: 동그라미를 눌러 색을 골랐을 때 부를 함수
function renderColorSwatches(row, box, input, entries, onPick) {
    const used = new Map();  // 색 → 그 색을 쓰는 이름들
    entries.forEach(function (entry) {
        const names = used.get(entry.color) || [];
        names.push(entry.name);
        used.set(entry.color, names);
    });
    const colors = Array.from(used.keys()).sort(function (a, b) {
        return used.get(b).length - used.get(a).length;  // 안정 정렬이라 같으면 처음 나온 순서를 지킨다
    });
    box.replaceChildren();
    row.hidden = colors.length === 0;
    colors.forEach(function (color) {
        const names = used.get(color);
        const button = document.createElement("button");
        button.type = "button";
        button.className = "color-swatch" + (color === input.value.toLowerCase() ? " selected" : "");
        button.style.backgroundColor = color;
        button.dataset.color = color;
        button.title = names.slice(0, 3).join(", ") + (names.length > 3 ? " 외 " + (names.length - 3) + "개" : "") + " (" + names.length + "개가 쓰는 색)";
        button.addEventListener("click", function () {
            input.value = color;
            onPick();
        });
        box.appendChild(button);
    });
}

function renderProjectSwatches() {
    renderColorSwatches(projectSwatchRow, projectSwatches, projectColorInput,
        usedColorEntries(editingProject ? { kind: "project", id: editingProject.id } : {}),
        function () {
            projectColorTouched = true;
            renderProjectSwatches();
        });
}

function renderDdaySwatches() {
    renderColorSwatches(ddaySwatchRow, ddaySwatches, ddayColorInput,
        usedColorEntries(editingDday ? { kind: "dday", id: editingDday.id } : {}),
        renderDdaySwatches);
}
ddayColorInput.addEventListener("input", renderDdaySwatches);

projectNameInput.addEventListener("input", refreshSuggestedColor);
projectFolderSelect.addEventListener("change", refreshSuggestedColor);
projectColorInput.addEventListener("input", function () {
    projectColorTouched = true;  // 직접 고른 색은 이름을 고쳐도 바꾸지 않는다
    renderProjectSwatches();
});

// 프로젝트 추가/수정 창을 연다. project가 없으면 새 프로젝트. options.folderId는 새 프로젝트를 미리 넣어 둘 폴더다
function openProjectDialog(project, options) {
    editingProject = project || null;
    projectDeleteArmed = false;
    projectDeleteButton.textContent = "삭제";
    projectDeleteButton.hidden = !editingProject;
    projectArchiveArmed = false;
    projectArchiveButton.hidden = !editingProject;
    projectArchiveButton.textContent = editingProject && editingProject.archived ? "보관 풀기" : "보관";
    projectArchiveButton.title = editingProject && editingProject.archived
        ? "다시 원래 자리(폴더)로 꺼냅니다"
        : "끝난 프로젝트로 치워 둡니다. 지우지 않아서 지난 날짜의 할 일에 프로젝트 이름과 색이 남습니다";
    projectDialogTitle.textContent = editingProject ? "프로젝트 수정" : "새 프로젝트";

    projectNameInput.value = editingProject ? editingProject.name : "";
    // 폴더 선택 칸: "폴더 없음" + 폴더들. 수정이면 지금 들어 있는 폴더, 새 프로젝트면 미리 정해진 폴더(없으면 폴더 없음)
    projectFolderSelect.innerHTML = "";
    projectFolderSelect.add(new Option("폴더 없음", ""));
    foldersCache.forEach(function (folder) {
        projectFolderSelect.add(new Option(folder.name, folder.id));
    });
    const folderId = editingProject ? editingProject.folderId : (options && options.folderId !== undefined ? options.folderId : null);
    projectFolderSelect.value = folderId === null || folderId === undefined ? "" : String(folderId);
    projectDeadlineInput.value = editingProject && editingProject.deadline ? editingProject.deadline : "";
    projectColorTouched = false;
    projectColorInput.value = editingProject ? editingProject.color : suggestedProjectColor("", dialogFolderId());
    renderProjectSwatches();
    // radio 칸 중 지금 방식에 해당하는 것을 체크한다. [value=...]는 value가 그 값인 요소를 찾는 선택자다
    const mode = editingProject ? editingProject.progressMode : "auto";
    document.querySelector('input[name="project-mode"][value="' + mode + '"]').checked = true;
    projectMemoInput.value = editingProject ? editingProject.memo : "";
    projectError.textContent = "";

    projectDialog.showModal();
    projectNameInput.focus();
}

// 프로젝트 창의 저장 버튼: 새 프로젝트면 POST, 수정이면 PATCH
async function saveProject() {
    const name = projectNameInput.value.trim();
    if (!name) {
        projectError.textContent = "이름을 입력하세요.";
        return;
    }

    const mode = document.querySelector('input[name="project-mode"]:checked').value;
    const body = {
        name: name,
        deadline: projectDeadlineInput.value,  // 비어 있으면 서버가 "마감일 없음"으로 저장한다
        color: projectColorInput.value,
        progressMode: mode,
        folderId: projectFolderSelect.value ? Number(projectFolderSelect.value) : null,
        memo: projectMemoInput.value,
    };
    // 자동 → 직접으로 바꾸면 슬라이더가 0%에서 시작하지 않고, 지금 보이던 진행률에서 시작하게 한다
    if (editingProject && mode === "manual" && editingProject.progressMode !== "manual") {
        body.manualPercent = editingProject.percent;
    }

    try {
        projectError.textContent = "저장하는 중...";
        if (editingProject) {
            await sendRequest("/api/projects/" + editingProject.id, "PATCH", body);
        } else {
            await sendRequest("/api/projects", "POST", body);
        }
        projectDialog.close();
        // 폴더를 바꿨으면 빠진 폴더와 들어간 폴더를 다시 쌓고 미끄러지게 한다
        const folderChanged = editingProject && editingProject.folderId !== body.folderId;
        await loadProjects(folderChanged ? { animate: true, repackFolderIds: [editingProject.folderId, body.folderId] } : undefined);
    } catch (error) {
        projectError.textContent = error.message;
    }
}

// 프로젝트 삭제: 일정, 할 일 삭제와 같이 두 번 눌러야 지워진다
async function deleteProject() {
    if (!projectDeleteArmed) {
        projectDeleteArmed = true;
        projectDeleteButton.textContent = "정말 삭제? (날짜 없는 단계도 함께 지워짐)";
        return;
    }
    try {
        const folderId = editingProject.folderId;
        await sendRequest("/api/projects/" + editingProject.id, "DELETE");
        projectDialog.close();
        await loadProjects({ animate: true, repackFolderIds: [folderId] });  // 지운 카드의 빈칸을 아래 카드들이 올라와 메운다
    } catch (error) {
        projectError.textContent = error.message;
    }
}

// 프로젝트 보관 / 보관 풀기. 보관하면 카드가 목록 맨 아래 "끝난 프로젝트" 구역으로 옮겨진다(지우는 것이 아니다).
// 안 끝낸 단계가 남아 있으면 삭제처럼 두 번 눌러야 보관된다. 보관하면 그 단계들은 우선순위 탭에도 나오지 않기 때문이다.
// 창에서 고치던 다른 값(이름 등)은 저장하지 않는다 (삭제 버튼과 같다)
async function archiveProject() {
    const project = editingProject;
    const archiving = !project.archived;  // 지금 보관 안 된 것이면 보관하기, 보관된 것이면 풀기
    const unfinished = project.total - project.doneCount;
    if (archiving && unfinished > 0 && !projectArchiveArmed) {
        projectArchiveArmed = true;
        projectArchiveButton.textContent = "안 끝낸 단계 " + unfinished + "개 · 그래도 보관?";
        return;
    }
    try {
        await sendRequest("/api/projects/" + project.id, "PATCH", { archived: archiving });
        projectDialog.close();
        showToast(archiving
            ? "'" + project.name + "'을(를) 끝난 프로젝트로 보관했습니다 (목록 맨 아래)"
            : "'" + project.name + "'을(를) 보관에서 꺼냈습니다");
        // 카드가 빠지거나 들어온 폴더의 카드들을 다시 쌓아서 빈칸을 메운다
        await loadProjects({ animate: true, repackFolderIds: [project.folderId] });
    } catch (error) {
        projectError.textContent = error.message;
    }
}

projectAddButton.addEventListener("click", function () {
    openProjectDialog(null);
});

// ----- 폴더 만들기 / 이름 바꾸기 / 지우기 -----

// 수정 중인 폴더. null이면 "새 폴더" 모드다
let editingFolder = null;
let folderDeleteArmed = false;

function openFolderDialog(folder) {
    editingFolder = folder || null;
    folderDeleteArmed = false;
    folderDeleteButton.textContent = "삭제";
    folderDeleteButton.hidden = !editingFolder;
    folderDialogTitle.textContent = editingFolder ? "폴더 수정" : "새 폴더";
    folderNameInput.value = editingFolder ? editingFolder.name : "";
    folderError.textContent = "";
    folderDialog.showModal();
    folderNameInput.focus();
    folderNameInput.select();
}

async function saveFolder() {
    const name = folderNameInput.value.trim();
    if (!name) {
        folderError.textContent = "폴더 이름을 입력하세요.";
        return;
    }
    try {
        folderError.textContent = "저장하는 중...";
        if (editingFolder) {
            await sendRequest("/api/folders/" + editingFolder.id, "PATCH", { name: name });
        } else {
            await sendRequest("/api/folders", "POST", { name: name });
        }
        folderDialog.close();
        await loadProjects();
    } catch (error) {
        folderError.textContent = error.message;
    }
}

// 폴더 삭제: 두 번 눌러야 지워진다. 안의 프로젝트는 지워지지 않고 "폴더 없음"으로 나온다
async function deleteFolder() {
    if (!folderDeleteArmed) {
        folderDeleteArmed = true;
        folderDeleteButton.textContent = "정말 삭제? (프로젝트는 '폴더 없음'으로 남음)";
        return;
    }
    try {
        await sendRequest("/api/folders/" + editingFolder.id, "DELETE");
        folderDialog.close();
        await loadProjects();
    } catch (error) {
        folderError.textContent = error.message;
    }
}

document.getElementById("folder-add-button").addEventListener("click", function () {
    openFolderDialog(null);
});
document.getElementById("folder-save").addEventListener("click", saveFolder);
document.getElementById("folder-cancel").addEventListener("click", function () {
    folderDialog.close();
});
folderDeleteButton.addEventListener("click", deleteFolder);
folderNameInput.addEventListener("keydown", function (e) {
    // 한글 조합 중의 Enter는 무시한다 (다른 입력 칸과 같은 이유)
    if (e.key === "Enter" && !e.isComposing) {
        saveFolder();
    }
});
document.getElementById("project-save").addEventListener("click", saveProject);
document.getElementById("project-cancel").addEventListener("click", function () {
    projectDialog.close();
});
projectDeleteButton.addEventListener("click", deleteProject);
projectArchiveButton.addEventListener("click", archiveProject);
document.getElementById("project-deadline-clear").addEventListener("click", function () {
    projectDeadlineInput.value = "";
});
projectNameInput.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.isComposing) {
        saveProject();
    }
});

// ---------- 우선순위 탭 (Eisenhower Matrix) ----------
// 안 끝낸 할 일을 7×7 칸에 올려서 "얼마나 중요하고 얼마나 급한지"를 한눈에 본다.
// 가로가 긴급도, 세로가 중요도이고 둘 다 -3~3의 정수다. 가운데 줄(0)이 두 축이고, 그 줄이 네 구역(사분면)을 나눈다.
// 칸에 점을 찍는 대신 칸 안에 할 일 이름표(chip)를 담는다. 한 칸에 여러 개가 들어가면 그 칸의 키가 늘어나서 글자가 겹치지 않는다.
// 평가는 "끌어다 놓기"로 한다: 오른쪽 목록 → 칸(평가), 칸 → 다른 칸(고치기), 칸 → 오른쪽 목록(평가 취소).
// 할 일을 한 번 클릭하면 작은 메뉴가 떠서 "완료"하거나 "매트릭스에서 빼기"(평가 취소)를 할 수 있다.

const matrixElement = document.getElementById("matrix");
const unrankedPanel = document.getElementById("priority-unranked");
const unrankedList = document.getElementById("priority-unranked-list");
const unrankedCount = document.getElementById("priority-unranked-count");

const PRIORITY_RANGE = 3;          // 평가 범위는 -3 ~ 3 (서버의 PRIORITY_LIMIT과 같아야 한다)
const PRIORITY_DRAG_THRESHOLD = 4; // 이 거리(px)보다 적게 움직이면 끌기가 아니라 클릭으로 본다

let priorityTasks = [];  // 서버에서 받은 안 끝낸 할 일 전부 (평가한 것과 안 한 것이 섞여 있다)
const matrixCells = {};  // "긴급도,중요도" → 그 칸의 요소. 예: matrixCells["3,-2"]

// 7×7 칸을 한 번만 만든다. 위에서 아래로 중요도 3 → -3, 왼쪽에서 오른쪽으로 긴급도 -3 → 3
function buildMatrix() {
    for (let importance = PRIORITY_RANGE; importance >= -PRIORITY_RANGE; importance--) {
        // 줄 왼쪽의 중요도 숫자
        const rowLabel = document.createElement("div");
        rowLabel.className = "matrix-label" + (importance === 0 ? " zero" : "");
        rowLabel.textContent = importance;
        matrixElement.appendChild(rowLabel);

        for (let urgency = -PRIORITY_RANGE; urgency <= PRIORITY_RANGE; urgency++) {
            const cell = document.createElement("div");
            cell.className = "matrix-cell";
            cell.dataset.urgency = urgency;
            cell.dataset.importance = importance;
            if (urgency === 0 || importance === 0) {
                cell.classList.add("axis");  // 가운데 줄(축)
            } else if (importance > 0) {
                cell.classList.add(urgency > 0 ? "q-now" : "q-plan");
            } else {
                cell.classList.add(urgency > 0 ? "q-quick" : "q-drop");
            }
            matrixCells[urgency + "," + importance] = cell;
            matrixElement.appendChild(cell);
        }
    }
    // 칸들 아래의 긴급도 숫자 줄 (왼쪽 첫 칸은 줄 숫자 칸과 맞추려고 비워 둔다)
    const colLabels = document.getElementById("matrix-col-labels");
    colLabels.appendChild(document.createElement("div"));
    for (let urgency = -PRIORITY_RANGE; urgency <= PRIORITY_RANGE; urgency++) {
        const colLabel = document.createElement("div");
        colLabel.className = "matrix-label" + (urgency === 0 ? " zero" : "");
        colLabel.textContent = urgency;
        colLabels.appendChild(colLabel);
    }
}

// 할 일 하나의 이름표를 만든다. variant가 "chip"이면 칸 안의 작은 것, "row"이면 오른쪽 목록의 한 줄이다
function makePriorityItem(task, variant) {
    const item = document.createElement("div");
    item.className = "priority-item " + variant;
    item.dataset.taskId = task.id;

    // 프로젝트 색 동그라미 (프로젝트가 없으면 속이 빈 회색 고리)
    const dot = document.createElement("span");
    dot.className = "priority-dot";
    if (task.project_color) {
        dot.style.backgroundColor = task.project_color;
    } else {
        dot.classList.add("none");
    }

    const name = document.createElement("span");
    name.className = "priority-name";
    name.textContent = task.content;
    item.append(dot, name);

    // 마감일이 있으면 긴급도를 정할 때 참고할 수 있게 보여준다. 3일 이내(지난 것 포함)는 빨갛게.
    // 목록 줄에는 D-숫자를 붙이고, 칸 안의 이름표는 자리가 좁으니 빨간 테두리로만 알리고 자세한 것은 툴팁에 둔다
    let deadlineText = "";
    if (task.deadline) {
        const days = daysUntil(task.deadline);
        const soon = days <= 3;
        if (variant === "row") {
            const deadline = document.createElement("span");
            deadline.className = "priority-deadline" + (soon ? " soon" : "");
            deadline.textContent = ddayLabel(days);
            item.appendChild(deadline);
        } else if (soon) {
            item.classList.add("soon");
        }
        deadlineText = "\n마감 " + task.deadline + " (" + ddayLabel(days) + ")";
    }

    // 하위 단계를 가진 단계는 하위 단계들을 묶어서 하나로 보여준다. 얼마나 끝났는지 "하위 2/5 완료"로 알린다
    const progress = task.child_total > 0 ? "하위 " + task.child_done + "/" + task.child_total + " 완료" : "";

    if (variant === "row" && (task.project_name || progress)) {
        // 목록 줄에는 어느 프로젝트의 단계인지와 하위 단계 진행도를 작게 보여준다
        const sub = document.createElement("span");
        sub.className = "priority-sub";
        sub.textContent = [task.project_name, progress].filter(Boolean).join(" · ");
        item.appendChild(sub);
    }

    // 마우스를 올리면 전체 이름과 현재 평가가 보인다 (칸 안에서는 이름이 줄여져 보이므로)
    const rating = task.importance === null ? "" : "\n중요 " + task.importance + " · 긴급 " + task.urgency;
    item.title = task.content + (task.project_name ? "\n" + task.project_name : "") + (progress ? "\n" + progress : "") + deadlineText + rating;

    item.addEventListener("pointerdown", function (e) {
        beginPriorityDrag(e, item, task);
    });
    return item;
}

// 칸과 오른쪽 목록을 현재 priorityTasks에 맞춰 다시 채운다
function renderPriority() {
    Object.values(matrixCells).forEach(function (cell) {
        cell.replaceChildren();
    });
    unrankedList.replaceChildren();

    const unranked = [];
    priorityTasks.forEach(function (task) {
        if (task.importance === null || task.urgency === null) {
            unranked.push(task);
        } else {
            matrixCells[task.urgency + "," + task.importance].appendChild(makePriorityItem(task, "chip"));
        }
    });

    // 마감일이 가까운 것이 위로. 마감일이 없는 것은 뒤로, 같으면 만든 순서
    unranked.sort(function (a, b) {
        if (a.deadline && b.deadline && a.deadline !== b.deadline) {
            return a.deadline < b.deadline ? -1 : 1;
        }
        if (Boolean(a.deadline) !== Boolean(b.deadline)) {
            return a.deadline ? -1 : 1;
        }
        return a.id - b.id;
    });
    unranked.forEach(function (task) {
        unrankedList.appendChild(makePriorityItem(task, "row"));
    });
    unrankedCount.textContent = unranked.length > 0 ? unranked.length + "개" : "";

    if (unranked.length === 0) {
        const empty = document.createElement("p");
        empty.className = "priority-empty";
        empty.textContent = priorityTasks.length === 0
            ? "끝내지 않은 할 일이 없어요."
            : "모든 할 일을 평가했어요.";
        unrankedList.appendChild(empty);
    }
}

async function loadPriority() {
    const response = await fetch("/api/priority-tasks");
    if (!response.ok) {
        throw new Error(await errorMessageFrom(response));
    }
    priorityTasks = await response.json();
    renderPriority();
}

// 평가를 바꾼다 (importance, urgency가 둘 다 null이면 평가 취소). 화면에는 먼저 반영하고, 저장에 실패하면 서버 값으로 되돌린다
async function setPriority(task, importance, urgency) {
    task.importance = importance;
    task.urgency = urgency;
    renderPriority();
    try {
        await sendRequest("/api/tasks/" + task.id, "PATCH", { importance: importance, urgency: urgency });
    } catch (error) {
        showToast("평가를 저장하지 못했습니다: " + error.message);
        loadPriority().catch(function () {});
    }
}

// ----- 끌어다 놓기 -----
// 포인터 이벤트로 직접 만든다(타이머 위젯을 옮길 때와 같은 방식, 새 라이브러리 없음).
// 끄는 동안 원래 이름표는 흐리게 남고, 마우스를 따라다니는 복사본(ghost)을 보여준다

let priorityDrag = null;  // 끄는 중에만 값이 있다: { task, item, startX, startY, grabX, grabY, ghost, hover }

function beginPriorityDrag(e, item, task) {
    if (e.pointerType === "mouse" && e.button !== 0) {
        return;
    }
    const rect = item.getBoundingClientRect();
    priorityDrag = {
        task: task, item: item, startX: e.clientX, startY: e.clientY,
        grabX: e.clientX - rect.left, grabY: e.clientY - rect.top, ghost: null, hover: null,
    };
    // 마우스가 이름표 밖으로 나가도 계속 이 이름표가 이벤트를 받게 한다
    item.setPointerCapture(e.pointerId);
    item.addEventListener("pointermove", movePriorityDrag);
    item.addEventListener("pointerup", endPriorityDrag);
    item.addEventListener("pointercancel", cancelPriorityDrag);
}

// 마우스 아래에 있는 놓을 자리를 찾는다: 칸, 오른쪽 목록, 아니면 null. (ghost는 pointer-events: none이라 아래가 보인다)
function priorityDropTarget(x, y) {
    const element = document.elementFromPoint(x, y);
    if (!element) {
        return null;
    }
    const cell = element.closest(".matrix-cell");
    if (cell) {
        return cell;
    }
    return element.closest("#priority-unranked");
}

function movePriorityDrag(e) {
    const drag = priorityDrag;
    if (!drag) {
        return;
    }
    if (!drag.ghost) {
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < PRIORITY_DRAG_THRESHOLD) {
            return;
        }
        drag.ghost = drag.item.cloneNode(true);
        drag.ghost.classList.add("priority-ghost");
        drag.ghost.style.width = drag.item.offsetWidth + "px";
        document.body.appendChild(drag.ghost);
        drag.item.classList.add("drag-source");
        document.body.classList.add("priority-dragging");
    }
    drag.ghost.style.left = (e.clientX - drag.grabX) + "px";
    drag.ghost.style.top = (e.clientY - drag.grabY) + "px";

    // 놓을 수 있는 자리를 강조한다
    const target = priorityDropTarget(e.clientX, e.clientY);
    if (target !== drag.hover) {
        if (drag.hover) {
            drag.hover.classList.remove("drop-hover");
        }
        if (target) {
            target.classList.add("drop-hover");
        }
        drag.hover = target;
    }

    // 화면 위나 아래 끝 근처로 가면 페이지를 스크롤한다 (키가 큰 칸 때문에 아래쪽 줄이 화면 밖일 수 있다)
    if (e.clientY < 50) {
        window.scrollBy(0, -14);
    } else if (e.clientY > window.innerHeight - 50) {
        window.scrollBy(0, 14);
    }
}

// 끌기를 마무리한다. 놓은 자리가 있으면 그 자리로 평가를 바꾼다
function finishPriorityDrag(e, drop) {
    const drag = priorityDrag;
    if (!drag) {
        return;
    }
    priorityDrag = null;
    drag.item.removeEventListener("pointermove", movePriorityDrag);
    drag.item.removeEventListener("pointerup", endPriorityDrag);
    drag.item.removeEventListener("pointercancel", cancelPriorityDrag);
    document.body.classList.remove("priority-dragging");
    drag.item.classList.remove("drag-source");
    if (drag.hover) {
        drag.hover.classList.remove("drop-hover");
    }
    if (!drag.ghost) {
        // 거의 안 움직였다 = 그냥 클릭 → 메뉴를 띄운다. 단, 이미 이 할 일의 메뉴가 떠 있다가 이번 누름으로 닫혔다면 다시 열지 않는다(한 번 더 클릭하면 닫히는 느낌)
        if (drop && priorityMenuClosedFor !== drag.task.id) {
            openPriorityMenu(drag.item, drag.task);
        }
        return;
    }
    drag.ghost.remove();
    if (!drop) {
        return;
    }

    const target = priorityDropTarget(e.clientX, e.clientY);
    const task = drag.task;
    if (target && target.classList.contains("matrix-cell")) {
        const urgency = Number(target.dataset.urgency);
        const importance = Number(target.dataset.importance);
        if (task.urgency !== urgency || task.importance !== importance) {
            setPriority(task, importance, urgency);
        }
    } else if (target === unrankedPanel && task.importance !== null) {
        setPriority(task, null, null);
    }
}

function endPriorityDrag(e) {
    finishPriorityDrag(e, true);
}

function cancelPriorityDrag(e) {
    finishPriorityDrag(e, false);
}

// ----- 클릭 메뉴 -----
// 할 일을 한 번 클릭하면 그 옆에 뜨는 작은 메뉴. "완료"는 어느 쪽(칸/목록)에서든, "매트릭스에서 빼기"는 칸 안의 것에만 있다.
// 빼기는 할 일을 지우는 것이 아니라 평가만 취소해서 오른쪽 목록으로 돌려보낸다.

let priorityMenu = null;            // 떠 있는 메뉴 요소 (없으면 null)
let priorityMenuTaskId = null;      // 떠 있는 메뉴가 어느 할 일의 것인지
let priorityMenuClosedFor = null;   // 방금 누름으로 닫힌 메뉴의 할 일 번호. 같은 할 일을 다시 클릭했을 때 되열리는 것을 막는 데 쓴다

function closePriorityMenu() {
    if (priorityMenu) {
        priorityMenu.remove();
        priorityMenu = null;
        priorityMenuTaskId = null;
    }
}

function openPriorityMenu(item, task) {
    closePriorityMenu();
    const menu = document.createElement("div");
    menu.className = "priority-menu";

    const title = document.createElement("div");
    title.className = "priority-menu-title";
    title.textContent = task.content;
    menu.appendChild(title);

    // 하위 단계가 남아 있는 단계를 완료하면 그 하위 단계들도 함께 끝낸 것이 되므로 미리 알려준다
    const openChildren = task.child_total - task.child_done;
    const doneButton = document.createElement("button");
    doneButton.textContent = "✓ 완료" + (openChildren > 0 ? " (남은 하위 " + openChildren + "개 포함)" : "");
    doneButton.addEventListener("click", function () {
        closePriorityMenu();
        completePriorityTask(task);
    });
    menu.appendChild(doneButton);

    if (task.importance !== null) {
        const removeButton = document.createElement("button");
        removeButton.textContent = "↩ 매트릭스에서 빼기";
        removeButton.addEventListener("click", function () {
            closePriorityMenu();
            setPriority(task, null, null);
        });
        menu.appendChild(removeButton);
    }

    document.body.appendChild(menu);
    priorityMenu = menu;
    priorityMenuTaskId = task.id;

    // 이름표 바로 아래에 띄우되, 화면 밖으로 나가면 위로/안쪽으로 옮긴다
    const rect = item.getBoundingClientRect();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    let left = Math.min(rect.left, window.innerWidth - width - 8);
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - 8) {
        top = Math.max(8, rect.top - height - 6);
    }
    menu.style.left = Math.max(8, left) + "px";
    menu.style.top = top + "px";
}

// 할 일을 끝낸다: 화면에서 먼저 치우고 서버에 저장한다. 실패하면 서버 값으로 되돌린다
async function completePriorityTask(task) {
    priorityTasks = priorityTasks.filter(function (t) {
        return t !== task;
    });
    renderPriority();
    try {
        await sendRequest("/api/tasks/" + task.id, "PATCH", { done: true });
        showToast("완료했어요: " + task.content + (task.child_total - task.child_done > 0 ? " (남은 하위 단계 " + (task.child_total - task.child_done) + "개 포함)" : ""));
    } catch (error) {
        showToast("완료하지 못했습니다: " + error.message);
        loadPriority().catch(function () {});
    }
}

// 메뉴 밖을 누르면 닫는다. capture(true)로 다른 곳의 이벤트보다 먼저 받아서, 메뉴가 열려 있었는지 기억해 둔다
document.addEventListener("pointerdown", function (e) {
    priorityMenuClosedFor = null;
    if (priorityMenu && !priorityMenu.contains(e.target)) {
        priorityMenuClosedFor = priorityMenuTaskId;
        closePriorityMenu();
    }
}, true);

document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") {
        closePriorityMenu();
    }
});

// 스크롤하거나 창 크기가 바뀌면 메뉴 위치가 어긋나니 닫는다
window.addEventListener("scroll", closePriorityMenu);
window.addEventListener("resize", closePriorityMenu);

buildMatrix();

// ---------- 노트 탭 (Obsidian vault) ----------
// 설정 탭에 적은 Obsidian vault 폴더의 .md 노트를 StudyFlow 안에서 보고 고친다. 고친 내용은 vault의 파일에 바로 저장되어 Obsidian에서도 보인다.
// 노트는 사용자의 원본 데이터라서 서버(notes_store.py)가 경로 검사, 안전한 저장, 충돌 감지, 백업을 맡고, 이 코드는 화면과 "언제 저장하나"를 맡는다.
//  - 읽기 모드: 마크다운을 서식대로 보여준다 (marked가 HTML로 바꾸고, DOMPurify가 위험한 부분을 걸러낸다)
//  - 편집 모드: 글자를 그대로 고친다. 입력을 멈추고 1초 뒤(또는 Ctrl+S, 다른 노트/탭으로 이동할 때) 자동 저장한다
//  - Obsidian에서 같은 노트가 바뀌면 4초 안에 알아채고, 내가 고치는 중이 아니면 새 내용을 불러온다. 고치는 중이면 어느 쪽을 쓸지 물어본다

const notesLayout = document.getElementById("notes-layout");
const notesUnconfigured = document.getElementById("notes-unconfigured");
const notesUnconfiguredText = document.getElementById("notes-unconfigured-text");
const notesTree = document.getElementById("notes-tree");
const notesCount = document.getElementById("notes-count");
const notesSearch = document.getElementById("notes-search");
const notesEmpty = document.getElementById("notes-empty");
const notesEditor = document.getElementById("notes-editor");
const notesTitle = document.getElementById("notes-title");
const notesStatus = document.getElementById("notes-status");
const notesRead = document.getElementById("notes-read");
const notesText = document.getElementById("notes-text");
const notesModeRead = document.getElementById("notes-mode-read");
const notesModeEdit = document.getElementById("notes-mode-edit");
const notesConflict = document.getElementById("notes-conflict");
const notesConflictText = document.getElementById("notes-conflict-text");
const noteDialog = document.getElementById("note-dialog");
const noteNameInput = document.getElementById("note-name");
const noteErrorElement = document.getElementById("note-error");
const vaultPathInput = document.getElementById("vault-path-input");
const vaultPathStatus = document.getElementById("vault-path-status");

const NOTE_SAVE_DELAY_MS = 1000;   // 입력을 멈추고 이만큼 지나면 자동 저장
const NOTE_POLL_INTERVAL_MS = 4000; // 열어 둔 노트가 밖에서 바뀌었는지 확인하는 간격

let notesList = [];               // 서버가 알려준 노트 목록 [{path, mtime}]
let notesQuery = "";              // 검색칸에 적힌 글자
const openFolders = new Set();    // 펼쳐 둔 폴더들의 경로

// 지금 열어 둔 노트의 상태. 글자 자체는 편집 칸(notesText)이 갖고 있고, 읽기 모드는 거기서 읽어서 그린다
const note = {
    path: null,        // vault 안의 상대 경로 "폴더/이름.md" (안 열었으면 null)
    mtime: null,       // 노트를 읽거나 저장했을 때 서버가 알려준 수정 시각. 저장할 때 서버가 "그 사이에 안 바뀌었나?" 확인하는 데 쓴다
    diskMtime: null,   // 충돌이 났을 때 지금 파일의 수정 시각
    mode: "read",      // "read" 또는 "edit"
    dirty: false,      // 아직 저장 안 한 수정이 있는지
    saving: false,     // 저장 요청이 진행 중인지
    saveAgain: false,  // 저장 중에 또 고쳐서, 끝나면 한 번 더 저장해야 하는지
    conflict: false,   // 밖에서 바뀌어서 저장을 멈춘 상태인지
    saveTimer: null,
};

// 서버에 요청을 보내고 JSON 답을 돌려준다. 실패하면 이유를 담은 Error를 던지고, error.status에 응답 번호를 달아 둔다
async function notesRequest(url, options) {
    const response = await fetch(url, options);
    if (!response.ok) {
        const error = new Error(await errorMessageFrom(response));
        error.status = response.status;
        throw error;
    }
    return response.json();
}

function noteUrl(base, path) {
    return base + "?path=" + encodeURIComponent(path);
}

function isNotesTabActive() {
    return document.getElementById("notes").classList.contains("active");
}

function setNoteStatus(text, isError) {
    notesStatus.textContent = text;
    notesStatus.classList.toggle("error", Boolean(isError));
}

// ----- 노트 목록 (왼쪽) -----

// "폴더/하위/이름.md" → "이름"
function noteDisplayName(path) {
    return path.split("/").pop().replace(/\.md$/i, "");
}

// 서버에서 노트 목록을 받아 온다. vault를 안 정했거나 폴더를 못 찾으면 안내를 보여주고 { configured:false } 모양을 돌려준다
async function loadNotesList() {
    const data = await notesRequest("/api/notes");
    const usable = data.configured && !data.error;
    notesLayout.hidden = !usable;
    notesUnconfigured.hidden = usable;
    if (!usable) {
        notesUnconfiguredText.textContent = data.error
            ? data.error
            : "Obsidian vault 폴더가 아직 정해지지 않았습니다. 설정 탭에서 폴더 경로를 적어 주세요.";
        notesList = [];
        return data;
    }
    notesList = data.notes;
    notesCount.textContent = "노트 " + notesList.length + "개" + (data.truncated ? " (일부만 표시)" : "");
    renderNotesTree();
    return data;
}

// 목록을 "폴더 › 하위 폴더 › 노트" 모양의 나무로 묶는다
function buildNoteTree(list) {
    const root = { folders: new Map(), files: [] };
    list.forEach(function (item) {
        const parts = item.path.split("/");
        let node = root;
        for (let i = 0; i < parts.length - 1; i++) {
            if (!node.folders.has(parts[i])) {
                node.folders.set(parts[i], { folders: new Map(), files: [] });
            }
            node = node.folders.get(parts[i]);
        }
        node.files.push({ name: parts[parts.length - 1], path: item.path });
    });
    return root;
}

function makeNoteItem(path, label, folderLabel) {
    const button = document.createElement("button");
    button.className = "note-item" + (path === note.path ? " active" : "");
    button.title = path;
    button.textContent = label;
    if (folderLabel) {
        const folder = document.createElement("span");
        folder.className = "note-item-folder";
        folder.textContent = folderLabel;
        button.appendChild(folder);
    }
    button.addEventListener("click", function () {
        openNote(path);
    });
    return button;
}

// 이름 비교 규칙: 한국어 정렬 순서이고, 숫자는 크기 순서로 비교한다 ("노트 2"가 "노트 10"보다 앞)
const noteNameCollator = new Intl.Collator("ko", { numeric: true });
const compareKorean = function (a, b) {
    return noteNameCollator.compare(a, b);
};

function renderNoteFolder(node, container, prefix) {
    // 폴더가 먼저, 그다음 노트. 각각 이름순
    Array.from(node.folders.keys()).sort(compareKorean).forEach(function (name) {
        const path = prefix + name;
        const details = document.createElement("details");  // 접었다 펴는 줄을 만드는 기본 HTML 태그
        details.className = "note-folder";
        details.open = openFolders.has(path);
        const summary = document.createElement("summary");
        summary.textContent = name;
        const children = document.createElement("div");
        children.className = "note-folder-children";
        details.append(summary, children);
        details.addEventListener("toggle", function () {
            if (details.open) {
                openFolders.add(path);
            } else {
                openFolders.delete(path);
            }
        });
        renderNoteFolder(node.folders.get(name), children, path + "/");
        container.appendChild(details);
    });
    node.files.sort(function (a, b) {
        return compareKorean(a.name, b.name);
    }).forEach(function (file) {
        container.appendChild(makeNoteItem(file.path, noteDisplayName(file.path)));
    });
}

function renderNotesTree() {
    notesTree.replaceChildren();
    const query = notesQuery.trim().toLowerCase();
    if (query) {
        // 검색 중에는 폴더 구조 대신 맞는 노트만 평평하게 보여준다 (폴더 이름은 노트 이름 옆에 작게)
        const found = notesList.filter(function (item) {
            return item.path.toLowerCase().includes(query);
        });
        found.forEach(function (item) {
            const folder = item.path.includes("/") ? item.path.slice(0, item.path.lastIndexOf("/")) : "";
            notesTree.appendChild(makeNoteItem(item.path, noteDisplayName(item.path), folder));
        });
        if (found.length === 0) {
            notesTree.appendChild(makeNotesHint("찾는 노트가 없어요."));
        }
        return;
    }
    if (notesList.length === 0) {
        notesTree.appendChild(makeNotesHint("노트가 없어요. ＋ 버튼으로 만들어 보세요."));
        return;
    }
    renderNoteFolder(buildNoteTree(notesList), notesTree, "");
}

function makeNotesHint(text) {
    const p = document.createElement("p");
    p.className = "notes-hint";
    p.textContent = text;
    return p;
}

notesSearch.addEventListener("input", function () {
    notesQuery = notesSearch.value;
    renderNotesTree();
});

document.getElementById("notes-refresh").addEventListener("click", function () {
    loadNotesList().catch(function (error) {
        showToast("노트 목록을 불러오지 못했습니다: " + error.message);
    });
});

document.getElementById("notes-open-settings").addEventListener("click", function () {
    document.querySelector("[data-tab=settings]").click();
});

// ----- 노트 열기 / 읽기 / 편집 -----

function showReadOrEdit() {
    notesModeRead.classList.toggle("active", note.mode === "read");
    notesModeEdit.classList.toggle("active", note.mode === "edit");
    notesRead.hidden = note.mode !== "read";
    notesText.hidden = note.mode !== "edit";
    if (note.mode === "read") {
        renderNoteMarkdown();
    } else {
        notesText.focus({ preventScroll: true });
    }
}

async function setNoteMode(mode) {
    note.mode = mode;
    showReadOrEdit();
}

notesModeRead.addEventListener("click", function () {
    setNoteMode("read");
});
notesModeEdit.addEventListener("click", function () {
    setNoteMode("edit");
});

function showNoteTitle(path) {
    notesTitle.replaceChildren();
    if (path.includes("/")) {
        const folder = document.createElement("span");
        folder.className = "notes-title-folder";
        folder.textContent = path.slice(0, path.lastIndexOf("/")).split("/").join(" › ") + " › ";
        notesTitle.appendChild(folder);
    }
    notesTitle.append(noteDisplayName(path));
    notesTitle.title = path;
}

function hideConflict() {
    note.conflict = false;
    notesConflict.hidden = true;
}

// 서버에서 노트 내용을 받아 편집 칸과 상태에 넣는다 (아직 저장 안 한 수정은 버려진다)
async function loadNoteFromDisk(path) {
    const data = await notesRequest(noteUrl("/api/notes/content", path));
    note.path = path;
    note.mtime = data.mtime;
    notesText.value = data.content;
    note.dirty = false;
    hideConflict();
    return data;
}

// 노트를 연다. options.edit가 true면 바로 편집 모드로 (새 노트용). 열기 전에 지금 노트의 수정을 먼저 저장한다
async function openNote(path, options) {
    options = options || {};
    await flushNote();
    try {
        await loadNoteFromDisk(path);
    } catch (error) {
        showToast("노트를 열지 못했습니다: " + error.message);
        if (error.status === 404) {
            loadNotesList().catch(function () {});  // 지워졌거나 이름이 바뀐 노트가 목록에 남아 있을 수 있다
        }
        return;
    }
    notesEmpty.hidden = true;
    notesEditor.hidden = false;
    showNoteTitle(path);
    setNoteStatus("");
    note.mode = options.edit ? "edit" : "read";
    showReadOrEdit();
    notesRead.scrollTop = 0;

    // 열어 둔 노트가 들어 있는 폴더들을 펼치고 목록에서 강조한다
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
        openFolders.add(parts.slice(0, i).join("/"));
    }
    renderNotesTree();

    // 다음에 노트 탭을 열 때 이 노트가 열려 있도록 기억한다
    await settingsReady;
    if (settings.lastNote !== path) {
        settings.lastNote = path;
        saveSettings();
    }
}

// ----- 마크다운을 읽기 모드로 보여주기 -----

// 노트 맨 위의 속성 영역(--- 로 둘러싸인 부분)을 본문과 나눈다
function splitFrontmatter(text) {
    const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
    return match ? { front: match[1], body: text.slice(match[0].length) } : { front: null, body: text };
}

// 노트 이름(또는 "폴더/이름")으로 노트를 찾는다. Obsidian의 [[링크]]가 가리키는 노트를 찾는 데 쓴다
function findNoteByName(name) {
    const wanted = name.trim().toLowerCase();
    const found = notesList.find(function (item) {
        const path = item.path.toLowerCase();
        return path === wanted + ".md" || path === wanted || noteDisplayName(path) === wanted;
    });
    return found ? found.path : null;
}

// 읽기 화면에서 [[노트 이름]] 또는 [[노트 이름|보일 글자]]를 링크로 바꾼다. 코드 안이나 이미 링크인 곳은 건드리지 않는다
function linkWikilinks(root) {
    const pattern = /\[\[([^\[\]\n|#]+)(?:#[^\[\]\n|]*)?(?:\|([^\[\]\n]+))?\]\]/g;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const targets = [];
    while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.parentElement.closest("code, pre, a") && pattern.test(node.nodeValue)) {
            targets.push(node);
        }
        pattern.lastIndex = 0;
    }
    targets.forEach(function (node) {
        const fragment = document.createDocumentFragment();
        const text = node.nodeValue;
        let last = 0;
        text.replace(pattern, function (whole, target, alias, offset) {
            fragment.append(text.slice(last, offset));
            const link = document.createElement("a");
            link.className = "wikilink";
            link.textContent = (alias || target).trim();
            const path = findNoteByName(target);
            if (path) {
                link.dataset.path = path;
                link.href = "#";
            } else {
                link.classList.add("missing");
                link.title = "이 이름의 노트를 찾을 수 없어요";
            }
            fragment.append(link);
            last = offset + whole.length;
            return whole;
        });
        fragment.append(text.slice(last));
        node.replaceWith(fragment);
    });
}

// Obsidian의 형광펜 문법 ==글자== 를 <mark>글자</mark>로 바꾸는 규칙을 marked에 더한다 (표준 마크다운에는 없는 문법이다).
// 안쪽의 굵게/기울임/링크도 그대로 처리된다. 여는 == 바로 뒤는 공백이나 =가 아니어야 해서 "a == b == c" 같은 비교식이나 "===세 개==="는
// 형광펜으로 오해하지 않는다. 닫는 == 앞의 공백은 봐준다("==글자 ==" 처럼 실수로 띄어 쓴 경우가 실제 노트에 있었다). 닫는 ==가 없으면 그냥 글자다.
// 코드(`...`, ``` 블록) 안에서는 marked가 이 규칙까지 오지 않는다
if (typeof marked !== "undefined") {
    marked.use({
        extensions: [{
            name: "highlight",
            level: "inline",
            start: function (src) {
                return src.indexOf("==");
            },
            tokenizer: function (src) {
                const match = /^==(?![=\s])([^\n]*?[^=])==(?!=)/.exec(src);
                if (match) {
                    const inner = match[1].trimEnd();  // 닫는 == 앞의 공백은 형광펜에 넣지 않는다
                    return { type: "highlight", raw: match[0], text: inner, tokens: this.lexer.inlineTokens(inner) };
                }
            },
            renderer: function (token) {
                return "<mark>" + this.parser.parseInline(token.tokens) + "</mark>";
            },
        }],
    });
}

function renderNoteMarkdown() {
    notesRead.replaceChildren();
    const parts = splitFrontmatter(notesText.value);

    if (parts.front !== null) {
        const details = document.createElement("details");
        details.className = "note-properties";
        const summary = document.createElement("summary");
        summary.textContent = "속성";
        const pre = document.createElement("pre");
        pre.textContent = parts.front;
        details.append(summary, pre);
        notesRead.appendChild(details);
    }

    const body = document.createElement("div");
    if (typeof marked === "undefined" || typeof DOMPurify === "undefined") {
        // 라이브러리를 못 불러왔을 때는 서식 없이 글자 그대로 보여준다
        body.className = "note-plain";
        body.textContent = parts.body;
    } else {
        // breaks: true → 줄바꿈 한 번도 줄바꿈으로 (Obsidian의 기본 모양과 같다). sanitize: 스크립트 같은 위험한 부분을 지운다
        body.innerHTML = DOMPurify.sanitize(marked.parse(parts.body, { gfm: true, breaks: true }));
        linkWikilinks(body);
    }
    notesRead.appendChild(body);
}

// 읽기 화면의 링크: [[노트 링크]]는 그 노트를 열고, 웹 주소는 컴퓨터의 기본 브라우저로 연다.
// 이 창 안에서 이동해 버리면 StudyFlow 화면이 사라지므로 모든 링크의 기본 동작을 막는다
notesRead.addEventListener("click", function (e) {
    const link = e.target.closest("a");
    if (!link) {
        return;
    }
    e.preventDefault();
    if (link.dataset.path) {
        openNote(link.dataset.path);
        return;
    }
    const href = link.getAttribute("href") || "";
    if (/^https?:\/\//i.test(href)) {
        notesRequest("/api/open-external", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: href }),
        }).catch(function (error) {
            showToast("링크를 열지 못했습니다: " + error.message);
        });
    }
});

// ----- 저장 -----

// 노트를 저장한다. keepalive가 true면 창이 닫히는 중에도 요청이 끝까지 가도록 한다
async function saveNote(keepalive) {
    clearTimeout(note.saveTimer);
    if (!note.path || !note.dirty || note.conflict) {
        return;
    }
    if (note.saving) {
        note.saveAgain = true;  // 지금 저장이 끝나면 그 사이의 수정을 한 번 더 저장한다
        return;
    }
    note.saving = true;
    setNoteStatus("저장 중…");
    const path = note.path;
    const content = notesText.value;
    try {
        const response = await fetch("/api/notes/content", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: path, content: content, baseMtime: note.mtime }),
            keepalive: Boolean(keepalive),
        });
        if (response.status === 409) {
            // 읽은 뒤에 파일이 다른 곳에서 바뀌었다. 덮어쓰지 않고 사용자에게 묻는다
            const body = await response.json();
            showConflict(body.mtime);
            return;
        }
        if (!response.ok) {
            throw new Error(await errorMessageFrom(response));
        }
        const data = await response.json();
        if (note.path === path) {
            note.mtime = data.mtime;
            if (notesText.value === content) {
                note.dirty = false;
                setNoteStatus("저장됨");
            } else {
                note.saveAgain = true;  // 저장하는 사이에 더 고쳤다
            }
        }
    } catch (error) {
        setNoteStatus("저장 실패", true);
        showToast("노트를 저장하지 못했습니다: " + error.message);
        note.saveTimer = setTimeout(saveNote, 5000);  // 5초 뒤 다시 시도한다
    } finally {
        note.saving = false;
        if (note.saveAgain) {
            note.saveAgain = false;
            saveNote();
        }
    }
}

// 아직 저장 안 한 수정이 있으면 저장하고, 진행 중인 저장이 끝날 때까지 기다린다. 노트나 탭을 옮기기 전에 부른다
async function flushNote() {
    clearTimeout(note.saveTimer);
    if (note.dirty && !note.conflict) {
        await saveNote();
    }
    while (note.saving) {
        await new Promise(function (resolve) {
            setTimeout(resolve, 50);
        });
    }
}

notesText.addEventListener("input", function () {
    note.dirty = true;
    if (!note.conflict) {
        setNoteStatus("수정 중…");
        clearTimeout(note.saveTimer);
        note.saveTimer = setTimeout(saveNote, NOTE_SAVE_DELAY_MS);
    }
});

// Ctrl+S: 기다리지 않고 바로 저장
notesText.addEventListener("keydown", function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        flushNote();
    }
});

// 창이 가려지거나 닫히기 직전에 저장 안 된 수정이 있으면 서둘러 저장한다.
// 반대로 최소화했던 창이 다시 보이면, 그 사이에 Obsidian에서 바뀐 것이 있는지 4초를 기다리지 않고 바로 확인한다
// (창이 가려져 있는 동안은 pollNote가 일부러 확인을 건너뛴다)
document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
        if (note.dirty) {
            saveNote(true);
        }
    } else {
        pollNote();
    }
});
window.addEventListener("pagehide", function () {
    if (note.dirty) {
        saveNote(true);
    }
});

// ----- Obsidian에서 바뀐 것 알아채기 / 충돌 -----

function showConflict(diskMtime) {
    note.conflict = true;
    note.diskMtime = diskMtime;
    clearTimeout(note.saveTimer);
    notesConflictText.textContent = note.dirty
        ? "이 노트가 Obsidian(또는 다른 곳)에서도 바뀌었어요. 내가 고친 내용과 합칠 수 없어서 저장을 멈췄어요."
        : "이 노트가 Obsidian(또는 다른 곳)에서 바뀌었어요.";
    notesConflict.hidden = false;
    setNoteStatus("저장 안 됨", true);
}

document.getElementById("notes-conflict-overwrite").addEventListener("click", function () {
    // 지금 파일의 수정 시각을 기준으로 삼아서, 내 내용으로 덮어쓴다 (덮어쓰기 직전의 파일은 notes_backup에 복사돼 있다)
    note.mtime = note.diskMtime;
    hideConflict();
    saveNote();
});

document.getElementById("notes-conflict-reload").addEventListener("click", async function () {
    try {
        await loadNoteFromDisk(note.path);
        setNoteStatus("바뀐 내용을 불러왔어요");
        showReadOrEdit();
    } catch (error) {
        showToast("노트를 불러오지 못했습니다: " + error.message);
    }
});

// 열어 둔 노트가 밖에서 바뀌었는지 몇 초마다 확인한다 (수정 시각만 묻는 가벼운 요청이다)
async function pollNote() {
    if (!isNotesTabActive() || !note.path || note.saving || note.conflict || document.hidden) {
        return;
    }
    const path = note.path;
    try {
        const response = await fetch(noteUrl("/api/notes/stat", path));
        if (path !== note.path || note.saving) {
            return;  // 확인하는 사이에 다른 노트로 옮겼거나 저장이 시작됐다
        }
        if (response.status === 404) {
            setNoteStatus("파일을 찾을 수 없어요 (Obsidian에서 지우거나 이름을 바꿨을 수 있어요)", true);
            return;
        }
        if (!response.ok) {
            return;
        }
        const data = await response.json();
        if (data.mtime === note.mtime) {
            return;
        }
        if (note.dirty) {
            showConflict(data.mtime);
        } else {
            await loadNoteFromDisk(path);
            showReadOrEdit();
            setNoteStatus("Obsidian에서 바뀐 내용을 불러왔어요");
        }
    } catch (error) {
        // 서버(내 컴퓨터)에 잠깐 못 닿은 것이므로 다음 번에 다시 확인한다
    }
}
setInterval(pollNote, NOTE_POLL_INTERVAL_MS);

// ----- 새 노트 -----

document.getElementById("notes-new").addEventListener("click", function () {
    // 지금 열어 둔 노트의 폴더를 미리 적어 둔다 ("학업/" 같은 모양)
    const folder = note.path && note.path.includes("/") ? note.path.slice(0, note.path.lastIndexOf("/") + 1) : "";
    noteNameInput.value = folder;
    noteErrorElement.textContent = "";
    noteDialog.showModal();
    noteNameInput.focus();
});

document.getElementById("note-cancel").addEventListener("click", function () {
    noteDialog.close();
});

async function createNote() {
    try {
        const created = await notesRequest("/api/notes", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: noteNameInput.value }),
        });
        noteDialog.close();
        notesSearch.value = "";
        notesQuery = "";
        await loadNotesList();
        await openNote(created.path, { edit: true });
    } catch (error) {
        noteErrorElement.textContent = error.message;
    }
}

document.getElementById("note-create").addEventListener("click", createNote);
noteNameInput.addEventListener("keydown", function (e) {
    if (e.key === "Enter") {
        createNote();
    }
});

// ----- 탭을 열 때 -----

// 노트 탭을 열 때마다 목록을 새로 받고, 열어 둔 노트가 없으면 지난번에 보던 노트를 연다
async function openNotesTab() {
    try {
        await settingsReady;  // vault 경로와 지난번 노트가 설정에 들어 있으므로 설정을 먼저 불러온 상태여야 한다
        const data = await loadNotesList();
        if (!data.configured || data.error) {
            return;
        }
        if (!note.path && settings.lastNote && notesList.some(function (item) {
            return item.path === settings.lastNote;
        })) {
            await openNote(settings.lastNote);
        }
    } catch (error) {
        showToast("노트 목록을 불러오지 못했습니다: " + error.message);
    }
}

// ----- 설정 탭의 vault 경로 칸 -----

function showVaultStatus(text, isError) {
    vaultPathStatus.textContent = text;
    vaultPathStatus.classList.toggle("error", Boolean(isError));
}

vaultPathInput.addEventListener("change", async function () {
    await flushNote();  // 폴더를 바꾸기 전에 열어 둔 노트의 수정을 원래 폴더에 저장한다
    settings.vaultPath = vaultPathInput.value.trim();
    settings.lastNote = "";
    await saveSettings();

    // 다른 vault로 바뀌었으니 열어 둔 노트를 닫는다
    note.path = null;
    note.dirty = false;
    hideConflict();
    notesEditor.hidden = true;
    notesEmpty.hidden = false;
    openFolders.clear();

    try {
        const data = await loadNotesList();
        if (!data.configured) {
            showVaultStatus("폴더 경로를 지웠어요. 노트 탭을 쓰려면 경로를 적어 주세요.");
        } else if (data.error) {
            showVaultStatus(data.error, true);
        } else {
            showVaultStatus("✓ 노트 " + data.notes.length + "개를 찾았어요.");
        }
    } catch (error) {
        showVaultStatus("확인하지 못했어요: " + error.message, true);
    }
});

// ---------- 설정 탭 ----------

// 현재 설정값. 서버에서 불러오기 전에도 코드가 안전하도록 최소한의 모양을 미리 만들어 둔다
let settings = { defaultCalendarId: "" };
// 서버에서 설정을 제대로 불러왔는가. 못 불러온 채 저장하면 위의 거의 빈 값이 진짜 설정(vault 경로 등)을 덮을 수 있어서 저장하지 않는다
let settingsLoaded = false;
// 일정을 쓸 수 있는 캘린더 목록 ({id, primary, color}). loadCalendarList가 채운다 (color는 새 일정을 먼저 그릴 때 쓴다)
const editableCalendars = [];

const sliderListElement = document.getElementById("slider-list");
const defaultCalendarSelect = document.getElementById("default-calendar-select");
const wrapAllDayCheckbox = document.getElementById("wrap-all-day-checkbox");
const pomodoroSliderListElement = document.getElementById("pomodoro-slider-list");
const todaySliderListElement = document.getElementById("today-slider-list");
const pomodoroSoundCheckbox = document.getElementById("pomodoro-sound-checkbox");
const overdueReviewCheckbox = document.getElementById("overdue-review-checkbox");  // 아침 정리 창 켜기 (아래 "아침 정리 창" 구역)

// 설정 이름 → 그 값을 담는 CSS 변수 이름. 슬라이더 값이 바뀌면 이 CSS 변수를 바꾼다
const SETTING_CSS_VARS = {
    fontSize: "--cal-font-size",
    monthCellHeight: "--month-cell-height",
    timeSlotHeight: "--time-slot-height",
    cellMaxWidth: "--cell-max-width",
    eventGap: "--event-gap",
    sidebarWidth: "--sidebar-width",
    letterSpacing: "--letter-spacing",
    timelineWidth: "--timeline-width",  // 오늘 탭 시간표 칸의 너비
    todayRightWidth: "--today-right-width",  // 오늘 탭 오른쪽 칸(작은 달력, 할 일 목록)의 너비
    dayMemoHeight: "--day-memo-height",  // 오늘 탭 하루 메모 입력 칸의 높이
};

// 오늘 탭의 두 칸은 합계에 한계가 있다. 서로의 짝과 한계(서버가 알려 준다)를 적어 둔다
const TODAY_WIDTH_PARTNER = { timelineWidth: "todayRightWidth", todayRightWidth: "timelineWidth" };
let todayWidthsMax = Infinity;

// 슬라이더가 가리킨 값을 합계 한계 안으로 줄인다. 짝이 없는 슬라이더는 그대로 돌려준다
function limitSliderValue(key, value) {
    const partner = TODAY_WIDTH_PARTNER[key];
    return partner ? Math.min(value, todayWidthsMax - settings[partner]) : value;
}

// 설정 이름 → 단위("px", "em" 등). 서버가 알려준 슬라이더 정의에서 loadSettings가 채운다
const settingUnits = {};
// 설정 이름 → 서버가 알려준 슬라이더 정의(범위 min~max 등). 오늘 탭에서 칸을 끌 때 범위를 지키는 데 쓴다
const sliderDefinitions = {};

// 시간표 블록을 마지막으로 그릴 때 쓴 글자 크기 설정 (applySettings가 바뀐 것을 알아채는 데 쓴다)
let timelineFontSetting = null;

// 설정값을 CSS 변수에 넣어서 화면에 반영한다
function applySettings() {
    for (const key in SETTING_CSS_VARS) {
        if (settings[key] !== undefined) {
            // documentElement = <html>. :root에 정의한 CSS 변수는 여기서 바꾼다
            document.documentElement.style.setProperty(SETTING_CSS_VARS[key], settings[key] + (settingUnits[key] || "px"));
        }
    }
    // 일정 제목 줄바꿈(종일·시간 있는 일정 모두. 설정 이름 wrapAllDay는 종일 일정만 하던 때의 것): 값이 없으면(false가 아니면) 켜진 상태가 기본이다
    calendarElement.classList.toggle("wrap-all-day", settings.wrapAllDay !== false);
    // 월간 캘린더의 줄 수(6 또는 7). 바뀌었고 지금 월간 보기를 보고 있다면 같은 달을 새 줄 수로 다시 그린다
    const monthRows = settings.monthRows === 7 ? 7 : 6;
    if (monthRows !== monthRowsSetting) {
        monthRowsSetting = monthRows;
        if (calendar.view.type === MONTH_VIEW) {
            gotoShownMonth(0);
        }
    }
    // 글자 크기가 바뀌면 시간표 블록에 두 줄이 들어가는 높이도 바뀐다(fitBlockText). 시간표를 다시 그려 시간 글자 위치를 새로 정한다
    if (settings.fontSize !== timelineFontSetting) {
        timelineFontSetting = settings.fontSize;
        if (timeline.date) {
            renderTimeline();
        }
    }
    // 칸 크기가 바뀌었으니 FullCalendar가 레이아웃을 다시 계산하게 한다
    calendar.updateSize();
    // Pomodoro 시간 설정이 바뀌었을 수 있으니 타이머 위젯도 맞춘다 (아래 "Pomodoro 타이머" 구역)
    pomodoroSettingsChanged();
}

// 설정을 서버에 보내 settings.json에 저장한다
async function saveSettings() {
    if (!settingsLoaded) {
        showToast("설정을 불러오지 못한 상태라 저장하지 않았습니다. StudyFlow를 껐다 켜 주세요.", 6000);
        return;
    }
    try {
        await sendRequest("/api/settings", "PUT", settings);
    } catch (error) {
        showToast("설정을 저장하지 못했습니다: " + error.message);
    }
}

// 슬라이더 한 줄(이름 + 슬라이더 + 현재 값)을 만들어 container에 붙인다. def는 서버가 알려준 슬라이더 정의다
function buildSlider(def, container) {
    settingUnits[def.key] = def.unit;
    sliderDefinitions[def.key] = def;

    const row = document.createElement("label");
    row.className = "settings-row";

    const name = document.createElement("span");
    name.className = "settings-label";
    name.textContent = def.label;

    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = def.min;
    slider.max = def.max;
    slider.step = def.step;
    slider.value = settings[def.key];
    slider.dataset.key = def.key;       // 나중에 "기본값으로"에서 이 슬라이더를 찾기 위한 표시
    slider.dataset.default = def.default;
    slider.dataset.unit = def.unit;

    const valueText = document.createElement("span");
    valueText.className = "settings-value";
    valueText.textContent = settings[def.key] + def.unit;

    row.append(name, slider, valueText);
    container.appendChild(row);

    // input 이벤트: 슬라이더를 끄는 동안 계속 발생 → 화면에 즉시 반영
    slider.addEventListener("input", function () {
        // 한계를 넘으면 손잡이를 한계 자리로 되돌린다. max 속성을 바꾸면 눈금이 다시 계산되어 손잡이가 튀므로 max는 그대로 둔다
        slider.value = limitSliderValue(def.key, Number(slider.value));
        settings[def.key] = Number(slider.value);
        valueText.textContent = slider.value + def.unit;
        applySettings();
    });
    // change 이벤트: 마우스를 놓았을 때 한 번 발생 → 이때 저장 (끄는 동안 저장 요청이 쏟아지지 않게)
    slider.addEventListener("change", saveSettings);
}

// 서버에서 설정을 받아와서 슬라이더를 만들고 화면에 반영한다
async function loadSettings() {
    try {
        const response = await fetch("/api/settings");
        if (!response.ok) {
            throw new Error(await errorMessageFrom(response));
        }
        const data = await response.json();
        settings = data.values;
        settingsLoaded = true;  // 서버의 진짜 설정을 받았으니 이제부터 저장해도 된다
        todayWidthsMax = data.todayWidthsMax;
        wrapAllDayCheckbox.checked = settings.wrapAllDay !== false;

        // 저장되어 있던 "숨기기로 한 캘린더"를 숨김 목록(Set)에 옮겨 담는다
        hiddenCalendarIds.clear();
        (settings.hiddenCalendarIds || []).forEach(function (id) {
            hiddenCalendarIds.add(id);
        });

        pomodoroSoundCheckbox.checked = settings.pomodoroSound !== false;
        overdueReviewCheckbox.checked = settings.overdueReviewEnabled !== false;
        document.querySelector('input[name="month-rows"][value="' + (settings.monthRows === 7 ? 7 : 6) + '"]').checked = true;
        document.querySelector('input[name="project-columns"][value="' + ([2, 3, 4].includes(settings.projectColumns) ? settings.projectColumns : 2) + '"]').checked = true;
        document.querySelector('input[name="project-folder-columns"][value="' + (settings.projectFolderColumns === 2 ? 2 : 1) + '"]').checked = true;
        updateFolderColumnControls();
        vaultPathInput.value = settings.vaultPath || "";
        timelineCenterInput.value = settings.timelineCenterTime || TIMELINE_CENTER_DEFAULT;
        timelineCenterInput.classList.remove("invalid");
        planDefaultMinutesSelect.value = String(settings.planDefaultMinutes || TL_DEFAULT_LENGTH);
        showEventDefaultControls();
        renderSlotGroupEditor();

        // 혹시 이미 있던 슬라이더를 비우고, 화면 크기 슬라이더와 Pomodoro 슬라이더를 각자의 칸에 만든다
        sliderListElement.innerHTML = "";
        pomodoroSliderListElement.innerHTML = "";
        todaySliderListElement.innerHTML = "";
        data.sliders.forEach(function (def) {
            buildSlider(def, sliderListElement);
        });
        (data.todaySliders || []).forEach(function (def) {
            buildSlider(def, todaySliderListElement);
        });
        (data.pomodoroSliders || []).forEach(function (def) {
            buildSlider(def, pomodoroSliderListElement);
        });
        // 설정 파일이 깨져서 서버가 옆에 옮겨 두고 기본값으로 시작했다면 그 안내를 보여 준다
        if (data.warning) {
            showToast(data.warning, 10000);
        }
    } catch (error) {
        // 실패해도 기본 모양으로 계속 쓸 수 있다. 다만 settingsLoaded가 false라서 설정은 저장하지 않는다
        console.error("설정을 불러오지 못했습니다:", error);
        showToast("설정을 불러오지 못해 기본값으로 표시합니다. " + error.message, 8000);
    }
    applySettings();
}

// "기본값으로" 버튼: 그 칸의 슬라이더들을 기본값으로 되돌리고 저장한다 (기본 캘린더는 그대로 둔다)
function resetSliders(listElement) {
    listElement.querySelectorAll("input[type=range]").forEach(function (slider) {
        slider.value = slider.dataset.default;
        settings[slider.dataset.key] = Number(slider.dataset.default);
        // 슬라이더 오른쪽의 값 글자도 기본값으로 바꾼다 (nextElementSibling = 바로 다음 요소)
        slider.nextElementSibling.textContent = slider.dataset.default + slider.dataset.unit;
    });
    applySettings();
    saveSettings();
}
document.getElementById("settings-reset").addEventListener("click", function () {
    resetSliders(sliderListElement);
});
document.getElementById("today-settings-reset").addEventListener("click", function () {
    // 같은 칸의 "시간표 첫 위치"와 "시간표에 넣을 때 기본 길이"도 기본값으로 돌린다 (저장은 resetSliders가 한 번에 한다)
    settings.timelineCenterTime = TIMELINE_CENTER_DEFAULT;
    timelineCenterInput.value = TIMELINE_CENTER_DEFAULT;
    timelineCenterInput.classList.remove("invalid");
    settings.planDefaultMinutes = TL_DEFAULT_LENGTH;
    planDefaultMinutesSelect.value = String(TL_DEFAULT_LENGTH);
    resetSliders(todaySliderListElement);
});

// ----- 칸 크기 끌기 (오늘 탭, 캘린더 탭) -----
// 오늘 탭에서 칸 사이의 빈 곳을 좌우로 끌면 칸 너비가, 메모 위의 선을 위아래로 끌면 메모 칸 높이가 바뀐다. 캘린더 탭에서는 "내 캘린더" 목록과 달력 사이를 끌면 목록 너비가 바뀐다.
// 설정 탭의 슬라이더와 같은 설정값(timelineWidth, todayRightWidth, dayMemoHeight, sidebarWidth)을 바꾸는 또 하나의 방법이다.
// 끄는 동안은 화면에만 바로 반영하고, 마우스를 놓을 때 한 번 저장한다 (슬라이더의 input/change와 같은 방식).
//
// Pointer Events: pointerdown(누름) → pointermove(움직임) → pointerup(뗌). 마우스·터치패드·펜을 한 가지 방법으로 다루는 브라우저 이벤트다.
// setPointerCapture: 끄는 동안 포인터가 손잡이 밖(다른 칸 위)으로 나가도 움직임을 계속 이 손잡이가 받게 한다. 그래서 빨리 끌어도 놓치지 않는다.

// 설정 탭의 슬라이더와 옆의 값 글자를 지금 설정값에 맞춘다 (오늘 탭에서 끌어서 바꾼 값이 설정 탭에도 보이게)
function syncSliderDisplay(key) {
    const slider = document.querySelector('input[type=range][data-key="' + key + '"]');
    if (slider) {
        slider.value = settings[key];
        slider.nextElementSibling.textContent = settings[key] + slider.dataset.unit;
    }
}

// handle(손잡이)을 끌어서 설정 key의 값(px)을 바꾸게 한다.
//  axis: "x"(좌우로 끌기) 또는 "y"(위아래로 끌기)
//  direction: 1이면 오른쪽(아래)으로 끌 때 커지고, -1이면 왼쪽(위)으로 끌 때 커진다
//  measure(): 지금 화면에 실제로 보이는 크기(px). 끄기를 시작할 때와, 값을 바꾼 뒤 CSS가 줄였는지 볼 때 쓴다
//  onChange(): (없어도 된다) 값이 바뀔 때마다 부른다. 캘린더 탭은 달력에 "칸 너비가 바뀌었으니 다시 맞춰라"를 알려야 한다
function setupResizeHandle(handle, key, axis, direction, measure, onChange) {
    let start = null;  // 끄기 시작할 때의 { pos: 포인터 위치, size: 크기, changed: 값을 바꿨는지 }. null이면 끄는 중이 아니다

    handle.addEventListener("pointerdown", function (event) {
        // 왼쪽 버튼만, 그리고 설정을 불러온 뒤에만 (못 불러왔으면 범위도 모르고 저장도 안 된다)
        if (event.button !== 0 || !settingsLoaded || !sliderDefinitions[key]) {
            return;
        }
        event.preventDefault();  // 끄는 동안 글자가 선택되지 않게
        handle.setPointerCapture(event.pointerId);
        start = { pos: axis === "x" ? event.clientX : event.clientY, size: measure(), changed: false };
        handle.classList.add("dragging");
        document.body.classList.add(axis === "x" ? "resizing-x" : "resizing-y");
    });

    handle.addEventListener("pointermove", function (event) {
        if (!start) {
            return;
        }
        const def = sliderDefinitions[key];
        const pos = axis === "x" ? event.clientX : event.clientY;
        // 시작 크기 + 움직인 거리. 범위(min~max) 안으로 맞추고, 오늘 탭 두 칸의 합계 한계도 지킨다(limitSliderValue)
        let value = Math.round(start.size + (pos - start.pos) * direction);
        value = Math.max(def.min, Math.min(def.max, value));
        value = Math.max(def.min, limitSliderValue(key, value));
        if (value === settings[key]) {
            return;
        }
        settings[key] = value;
        document.documentElement.style.setProperty(SETTING_CSS_VARS[key], value + "px");
        // 창이 작아서 CSS가 그만큼 키워 주지 못했으면(예: 메모를 너무 높게) 실제로 보이는 크기를 값으로 쓴다.
        // 그래야 놓은 뒤 반대로 끌 때 손잡이가 바로 따라온다 (보이지 않는 여분이 저장되지 않는다)
        const shown = Math.round(measure());
        if (shown < value) {
            settings[key] = Math.max(def.min, shown);
            document.documentElement.style.setProperty(SETTING_CSS_VARS[key], settings[key] + "px");
        }
        start.changed = true;
        syncSliderDisplay(key);
        if (onChange) {
            onChange();
        }
    });

    // 끄기를 끝낸다: 손을 뗐거나(pointerup), 브라우저가 끄기를 취소했거나(pointercancel), 붙잡기가 풀렸을 때(lostpointercapture)
    function finish() {
        if (!start) {
            return;
        }
        const changed = start.changed;
        start = null;
        handle.classList.remove("dragging");
        document.body.classList.remove("resizing-x", "resizing-y");
        if (changed) {
            saveSettings();
        }
    }
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
    handle.addEventListener("lostpointercapture", finish);
}

// getBoundingClientRect() = 화면에 실제로 그려진 상자의 위치와 크기
setupResizeHandle(document.getElementById("timeline-resize-handle"), "timelineWidth", "x", 1, function () {
    return document.getElementById("timeline-column").getBoundingClientRect().width;
});
setupResizeHandle(document.getElementById("inbox-resize-handle"), "todayRightWidth", "x", -1, function () {
    return document.getElementById("inbox-column").getBoundingClientRect().width;
});
setupResizeHandle(document.getElementById("day-memo-resize-handle"), "dayMemoHeight", "y", -1, function () {
    return dayMemoInput.getBoundingClientRect().height;
});
// 캘린더 탭: "내 캘린더" 목록과 달력 사이를 끌면 목록 너비(sidebarWidth, 설정 탭의 "내 캘린더 목록 너비"와 같은 값)가 바뀐다.
// 달력(FullCalendar)은 자기 칸의 너비가 바뀐 것을 스스로 모르므로 updateSize로 다시 맞추게 한다 (슬라이더도 applySettings에서 같은 일을 한다)
setupResizeHandle(document.getElementById("calendar-list-resize-handle"), "sidebarWidth", "x", 1, function () {
    return document.getElementById("calendar-list").getBoundingClientRect().width;
}, function () {
    calendar.updateSize();
});

// 일정 추가 창에서 미리 선택해둘 캘린더를 정한다.
// 설정 탭에서 지정한 캘린더가 있으면 그걸 쓰고, 없으면 내 기본 캘린더(primary), 그것도 없으면 쓸 수 있는 첫 캘린더
function updateDefaultCalendar() {
    const chosen = editableCalendars.find(function (cal) {
        return cal.id === settings.defaultCalendarId;
    });
    const primary = editableCalendars.find(function (cal) {
        return cal.primary;
    });
    const fallback = chosen || primary || editableCalendars[0];
    defaultCalendarId = fallback ? fallback.id : null;

    // 설정 탭의 선택 칸도 현재 설정에 맞춘다. 지정한 게 없으면 맨 위 "자동" 항목
    defaultCalendarSelect.value = chosen ? chosen.id : "";
}

// 설정 탭에서 일정 제목 줄바꿈 스위치를 눌렀을 때: 바로 반영하고 저장한다
wrapAllDayCheckbox.addEventListener("change", function () {
    settings.wrapAllDay = wrapAllDayCheckbox.checked;
    applySettings();
    saveSettings();
});

// 설정 탭에서 프로젝트 카드 열 수(2/3/4열)를 골랐을 때: 카드를 처음부터 다시 쌓고, 저장한다
// 월간 캘린더 줄 수: 고르면 바로 캘린더에 반영하고 저장한다
document.querySelectorAll('input[name="month-rows"]').forEach(function (radio) {
    radio.addEventListener("change", function () {
        if (radio.checked) {
            settings.monthRows = Number(radio.value);
            applySettings();
            saveSettings();
        }
    });
});

document.querySelectorAll('input[name="project-columns"]').forEach(function (radio) {
    radio.addEventListener("change", function () {
        if (radio.checked) {
            settings.projectColumns = Number(radio.value);
            updateFolderColumnControls();
            projectColumnMemory.clear();
            renderProjects();
            saveSettings();
        }
    });
});

// 카드 열 수가 4가 아니면 "폴더 2열"은 쓸 수 없으니 선택 칸을 흐리게 막고 이유를 알려 준다 (고른 값 자체는 그대로 저장해 둔다)
function updateFolderColumnControls() {
    const allowed = settings.projectColumns === 4;
    document.querySelector('input[name="project-folder-columns"][value="2"]').disabled = !allowed;
    document.getElementById("project-folder-columns-hint").classList.toggle("muted-off", !allowed);  // 막혔을 때 안내를 또렷하게
}

// 설정 탭에서 폴더 열 수(1/2열)를 골랐을 때
document.querySelectorAll('input[name="project-folder-columns"]').forEach(function (radio) {
    radio.addEventListener("change", function () {
        if (radio.checked) {
            settings.projectFolderColumns = Number(radio.value);
            projectColumnMemory.clear();
            renderProjects();
            saveSettings();
        }
    });
});

// 설정 탭에서 타이머 소리 스위치를 눌렀을 때: 저장만 하면 된다 (소리를 낼 때마다 설정을 읽는다)
pomodoroSoundCheckbox.addEventListener("change", function () {
    settings.pomodoroSound = pomodoroSoundCheckbox.checked;
    saveSettings();
});

// 설정 탭에서 기본 캘린더를 바꿨을 때
defaultCalendarSelect.addEventListener("change", function () {
    settings.defaultCalendarId = defaultCalendarSelect.value;
    updateDefaultCalendar();
    saveSettings();
});

// ----- 설정 탭의 시각 칸들 (시간표 첫 위치, 일정 기본 시작) -----

const timelineCenterInput = document.getElementById("timeline-center-time");
const eventDefaultAllDayCheckbox = document.getElementById("event-default-allday");
const eventDefaultStartInput = document.getElementById("event-default-start");
const eventDefaultStartHint = document.getElementById("event-default-start-hint");
const eventDefaultMinutesSelect = document.getElementById("event-default-minutes");
const planDefaultMinutesSelect = document.getElementById("plan-default-minutes");  // 오늘 탭 칸의 "시간표에 넣을 때 기본 길이"

// 시각 칸 하나를 연결한다. 칸을 떠나거나 Enter를 누르면 "16:45" 모양으로 정리하고, 읽을 수 있으면 onValid(정리된 값)를 부른다.
// 읽을 수 없으면 칸을 빨갛게 하고 저장하지 않는다 (일정 창의 시간 칸과 같은 규칙: normalizeTimeInput)
function setupSettingTimeInput(input, onValid) {
    input.addEventListener("change", function () {
        const parsed = normalizeTimeInput(input);
        if (parsed) {
            onValid(parsed);
        }
    });
    input.addEventListener("keydown", function (e) {
        if (e.key === "Enter" && !e.isComposing) {
            input.blur();  // 칸을 떠나면 브라우저가 change를 알려 준다
        }
    });
}

setupSettingTimeInput(timelineCenterInput, function (value) {
    settings.timelineCenterTime = value;
    saveSettings();
});

// 일정 기본 시작/길이 칸을 지금 설정대로 채운다.
// 종일과 시각은 따로 저장된다. 종일을 체크해도 시각 칸은 그대로 쓸 수 있고, 옆에 "종일을 끄면 이 시각" 안내가 보인다
function showEventDefaultControls() {
    const allDay = settings.eventDefaultAllDay === true;
    eventDefaultAllDayCheckbox.checked = allDay;
    eventDefaultStartHint.hidden = !allDay;
    eventDefaultStartInput.classList.remove("invalid");
    eventDefaultStartInput.value = parseTimeText(settings.eventDefaultStart || "") || EVENT_DEFAULT_START;
    eventDefaultMinutesSelect.value = String(settings.eventDefaultMinutes || EVENT_DEFAULT_MINUTES);
}

setupSettingTimeInput(eventDefaultStartInput, function (value) {
    settings.eventDefaultStart = value;
    saveSettings();
});

eventDefaultAllDayCheckbox.addEventListener("change", function () {
    // 종일만 켜고 끈다. 시각은 건드리지 않는다
    settings.eventDefaultAllDay = eventDefaultAllDayCheckbox.checked;
    eventDefaultStartHint.hidden = !eventDefaultAllDayCheckbox.checked;
    saveSettings();
});

eventDefaultMinutesSelect.addEventListener("change", function () {
    settings.eventDefaultMinutes = Number(eventDefaultMinutesSelect.value);
    saveSettings();
});

// ---------- 설정 탭: 나만의 시간표(교시) 고치기 ----------
// 시간표 하나 = 이름 칸 + 교시 줄들(이름, 시작, 끝, 빼기 버튼) + [+ 교시 추가]. 칸을 고치면 바로 저장한다.
// 글자를 고칠 때는 칸들을 다시 만들지 않는다(쓰던 칸의 커서가 사라지지 않게). 줄을 더하거나 뺄 때만 다시 만든다.
// 아직 덜 쓴 줄(이름이 비었거나 시각이 틀림)도 화면에는 남지만, 서버는 다 맞는 줄만 파일에 저장하고 일정 창도 그런 줄만 쓴다
const slotGroupListElement = document.getElementById("slot-group-list");
const slotGroupAddButton = document.getElementById("slot-group-add");

// "14:30" ↔ 분(870)
function timeTextToMinutes(text) {
    const [hour, minute] = text.split(":").map(Number);
    return hour * 60 + minute;
}
function minutesToTimeText(minutes) {
    const clamped = Math.max(0, Math.min(23 * 60 + 59, minutes));
    return pad(Math.floor(clamped / 60)) + ":" + pad(clamped % 60);
}

// 새 교시의 기본값: 앞 교시가 있으면 "2교시"처럼 번호를 하나 올리고, 앞 교시가 끝나고 10분 뒤에 같은 길이로 시작한다
function nextSlotFor(slots) {
    const last = slots[slots.length - 1];
    if (!last || !parseTimeText(last.start || "") || !parseTimeText(last.end || "") || last.end <= last.start) {
        return { label: (slots.length + 1) + "교시", start: "09:00", end: "09:50" };
    }
    // 정규식 /^(\d+)(.*)$/: 글자 맨 앞의 숫자(1)와 나머지("교시")를 나눈다. 숫자로 시작하지 않으면 번호만 붙인다
    const match = /^(\d+)(.*)$/.exec(last.label || "");
    const label = match ? (Number(match[1]) + 1) + match[2] : (slots.length + 1) + "교시";
    const length = timeTextToMinutes(last.end) - timeTextToMinutes(last.start);
    const start = timeTextToMinutes(last.end) + 10;
    return { label: label, start: minutesToTimeText(start), end: minutesToTimeText(start + length) };
}

// 설정의 시간표 목록을 화면에 다시 만든다
function renderSlotGroupEditor() {
    if (!Array.isArray(settings.timeSlotGroups)) {
        settings.timeSlotGroups = [];
    }
    slotGroupListElement.innerHTML = "";
    settings.timeSlotGroups.forEach(function (group, groupIndex) {
        const card = document.createElement("div");
        card.className = "slot-group-card";

        // 맨 윗줄: 시간표 이름 + [시간표 지우기]
        const head = document.createElement("div");
        head.className = "settings-row";
        const nameInput = document.createElement("input");
        nameInput.type = "text";
        nameInput.className = "slot-group-name-input";
        nameInput.maxLength = 30;
        nameInput.placeholder = "시간표 이름 (예: 학교)";
        nameInput.value = group.name || "";
        nameInput.addEventListener("change", function () {
            group.name = nameInput.value.trim();
            saveSettings();
        });
        const removeGroup = document.createElement("button");
        removeGroup.type = "button";
        removeGroup.className = "danger";
        removeGroup.textContent = "시간표 지우기";
        // 실수로 지우지 않게 두 번 눌러야 지운다 (일정 창의 삭제 버튼과 같은 방식)
        removeGroup.addEventListener("click", function () {
            if (removeGroup.dataset.armed !== "yes") {
                removeGroup.dataset.armed = "yes";
                removeGroup.textContent = "정말 지울까요?";
                return;
            }
            settings.timeSlotGroups.splice(groupIndex, 1);
            saveSettings();
            renderSlotGroupEditor();
        });
        head.appendChild(nameInput);
        head.appendChild(removeGroup);
        card.appendChild(head);

        // 교시 줄들
        group.slots = Array.isArray(group.slots) ? group.slots : [];
        group.slots.forEach(function (slot, slotIndex) {
            const row = document.createElement("div");
            row.className = "settings-row slot-edit-row";

            const labelInput = document.createElement("input");
            labelInput.type = "text";
            labelInput.className = "slot-label-input";
            labelInput.maxLength = 30;
            labelInput.placeholder = "이름 (예: 1교시)";
            labelInput.value = slot.label || "";
            labelInput.addEventListener("change", function () {
                slot.label = labelInput.value.trim();
                labelInput.classList.toggle("invalid", !slot.label);
                saveSettings();
            });

            // 시각 칸: 1645, 4:45pm처럼 써도 칸을 떠나면 "16:45"로 정리된다 (setupSettingTimeInput)
            function makeTimeInput(key) {
                const input = document.createElement("input");
                input.type = "text";
                input.className = "settings-time";
                input.maxLength = 20;
                input.autocomplete = "off";
                input.value = slot[key] || "";
                setupSettingTimeInput(input, function (value) {
                    slot[key] = value;
                    saveSettings();
                });
                return input;
            }
            const startInput = makeTimeInput("start");
            const wave = document.createElement("span");
            wave.className = "settings-unit";
            wave.textContent = "~";
            const endInput = makeTimeInput("end");

            const removeSlot = document.createElement("button");
            removeSlot.type = "button";
            removeSlot.className = "slot-remove";
            removeSlot.textContent = "×";
            removeSlot.title = "이 교시 빼기";
            removeSlot.setAttribute("aria-label", "이 교시 빼기");
            removeSlot.addEventListener("click", function () {
                group.slots.splice(slotIndex, 1);
                saveSettings();
                renderSlotGroupEditor();
            });

            row.append(labelInput, startInput, wave, endInput, removeSlot);
            card.appendChild(row);
        });

        const addSlot = document.createElement("button");
        addSlot.type = "button";
        addSlot.textContent = "+ 교시 추가";
        addSlot.addEventListener("click", function () {
            group.slots.push(nextSlotFor(group.slots));
            saveSettings();
            renderSlotGroupEditor();
            // 방금 더한 줄의 이름 칸에 커서를 둔다
            const labels = slotGroupListElement.querySelectorAll(".slot-group-card")[groupIndex].querySelectorAll(".slot-label-input");
            labels[labels.length - 1].focus();
        });
        card.appendChild(addSlot);
        slotGroupListElement.appendChild(card);
    });
    slotGroupAddButton.disabled = settings.timeSlotGroups.length >= 10;  // 서버(settings_store)의 한계와 같다
}

slotGroupAddButton.addEventListener("click", function () {
    // 첫 시간표는 "학교"로, 그다음은 빈 이름으로 시작한다. 교시 하나를 미리 넣어 두어 모양을 바로 볼 수 있게 한다
    if (!Array.isArray(settings.timeSlotGroups)) {
        settings.timeSlotGroups = [];
    }
    const name = settings.timeSlotGroups.length === 0 ? "학교" : "";
    settings.timeSlotGroups.push({ name: name, slots: [nextSlotFor([])] });
    saveSettings();
    renderSlotGroupEditor();
});

// 시간표에 넣을 때 기본 길이: 고르면 바로 저장한다. 다음에 할 일을 끌어다 놓을 때부터 쓰인다(taskPlanLength가 그때마다 읽는다)
planDefaultMinutesSelect.addEventListener("change", function () {
    settings.planDefaultMinutes = Number(planDefaultMinutesSelect.value);
    saveSettings();
});

// 지금 화면에 있는 일정 중 이 캘린더의 일정을 새 색으로 바꿔 그린다
function applyCalendarColor(calendarId, color) {
    const editable = editableCalendars.find(function (cal) {
        return cal.id === calendarId;
    });
    if (editable) {
        editable.color = color;  // 이 캘린더에 새 일정을 먼저 그릴 때도 새 색을 쓴다
    }
    calendar.batchRendering(function () {
        calendar.getEvents().forEach(function (event) {
            if (event.extendedProps.calendarId === calendarId) {
                event.setProp("backgroundColor", color);  // 칸 색 (종일 일정)
                event.setProp("borderColor", color);      // 테두리와 점 색 (시간 있는 일정의 동그라미)
            }
        });
    });
}

// 왼쪽 캘린더 목록(체크박스)을 만든다. 처음 한 번과, 캘린더를 만들거나 뺀 뒤에 다시 부른다 (그때마다 목록과 선택 칸을 비우고 새로 채운다)
async function loadCalendarList() {
    // index.html에서 만들어둔 빈 칸(<aside id="calendar-list">)
    const listElement = document.getElementById("calendar-list");

    listElement.querySelectorAll("label, .calendar-list-error, .calendar-connect-hint").forEach(function (element) {
        element.remove();
    });
    eventCalendarSelect.innerHTML = "";
    while (defaultCalendarSelect.options.length > 1) {
        defaultCalendarSelect.remove(1);  // 맨 위 "자동" 항목만 남긴다
    }
    editableCalendars.length = 0;

    // 목록을 못 불러왔을 때 칸에 보여줄 문장. 서버가 이유를 알려주면 그걸로 바꾼다
    // (예: credentials.json이 없으면 "인터넷을 확인하세요"가 아니라 그 파일을 넣으라는 안내가 와야 한다)
    let failureText = "캘린더 목록을 불러오지 못했습니다.";
    try {
        // Flask의 /api/calendars에 캘린더 목록을 요청한다
        const response = await fetch("/api/calendars");
        if (!response.ok) {
            failureText = await errorMessageFrom(response);
            throw new Error("서버 오류: " + response.status);
        }
        const calendars = await response.json();

        // 캘린더가 하나도 없다 = Google을 연결하지 않았다 (연결한 계정에는 기본 캘린더가 늘 있다). 연결하는 곳을 알려 준다
        if (calendars.length === 0) {
            listElement.appendChild(makeCalendarConnectHint());
            return;
        }

        // 저장된 기본 캘린더 설정을 쓰려면 설정을 먼저 불러온 상태여야 한다
        await settingsReady;

        // 캘린더마다 "체크박스 + 색 점 + 이름" 한 줄을 만든다
        calendars.forEach(function (cal) {
            // document.createElement: 자바스크립트로 HTML 요소를 새로 만든다
            const label = document.createElement("label");

            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            // 기본은 모두 선택. 지난번에 숨기기로 저장해둔 캘린더만 체크를 꺼둔다
            checkbox.checked = !hiddenCalendarIds.has(cal.id);

            // 캘린더 색을 보여주는 동그라미. 누르면 색 선택 창이 열리고, 고른 색은 Google Calendar에도 저장된다.
            // <input type="color">는 브라우저가 기본으로 주는 색 선택 도구다
            const dot = document.createElement("input");
            dot.type = "color";
            dot.className = "color-dot";
            dot.value = cal.color;
            dot.title = "클릭해서 캘린더 색 바꾸기";

            // 실패하면 이전 색으로 되돌리려고, 지금 색을 기억해둔다
            let currentColor = cal.color;

            // change 이벤트: 색 선택 창에서 색을 정하고 닫았을 때 발생한다
            dot.addEventListener("change", async function () {
                const newColor = dot.value;
                const oldColor = currentColor;

                // Google의 응답을 기다리지 않고 화면에는 먼저 반영한다
                applyCalendarColor(cal.id, newColor);
                currentColor = newColor;

                try {
                    await sendRequest("/api/calendar-color", "PATCH", { calendarId: cal.id, color: newColor });
                } catch (error) {
                    // Google이 거절하면 원래 색으로 되돌리고 이유를 알려준다
                    applyCalendarColor(cal.id, oldColor);
                    dot.value = oldColor;
                    currentColor = oldColor;
                    showToast(error.message);
                }
            });

            // 일정을 쓸 수 있는 캘린더만 일정 입력 창과 설정 탭의 캘린더 선택 칸에 넣는다
            if (cal.canEdit) {
                eventCalendarSelect.add(new Option(cal.name, cal.id));
                defaultCalendarSelect.add(new Option(cal.name, cal.id));
                editableCalendars.push({ id: cal.id, primary: cal.primary, color: cal.color });
            }

            // 이름은 span에 넣어서 남는 폭을 차지하게 한다 (오른쪽 끝에 지우기 버튼이 올 자리)
            const nameText = document.createElement("span");
            nameText.className = "calendar-name";
            nameText.textContent = cal.name;

            // label 안에 체크박스, 색 점, 이름 글자를 차례로 넣는다
            label.append(checkbox, dot, nameText);

            // 내 기본 캘린더는 지울 수 없다. 나머지는 줄 오른쪽에 ✕ 버튼이 있다:
            //  - StudyFlow에서 만든(내 소유의) 캘린더는 "삭제" = Google에서 완전히 지운다
            //  - 그 밖의 캘린더(공휴일, 공유받은 것, Google에서 직접 만든 것)는 "목록에서 빼기" = 내 목록에서만 뺀다
            if (!cal.primary) {
                const created = !!cal.owner && (settings.createdCalendarIds || []).includes(cal.id);
                const removeButton = document.createElement("button");
                removeButton.type = "button";
                removeButton.className = "calendar-remove";
                removeButton.textContent = "✕";
                removeButton.title = created ? "이 캘린더 삭제" : "내 목록에서 빼기";
                removeButton.addEventListener("click", function (e) {
                    // 버튼은 label 안에 있어서, 막지 않으면 이 줄의 체크박스가 눌린다
                    e.preventDefault();
                    e.stopPropagation();
                    openCalendarRemoveDialog(cal, created);
                });
                label.appendChild(removeButton);
            }
            // 만든 한 줄을 목록 칸에 붙인다
            listElement.appendChild(label);

            // 체크 상태가 바뀔 때마다 실행할 일을 등록한다
            checkbox.addEventListener("change", function () {
                // 숨길 목록에 넣거나 뺀다 (달을 넘겼을 때를 위해 기억해둔다)
                if (checkbox.checked) {
                    hiddenCalendarIds.delete(cal.id);
                } else {
                    hiddenCalendarIds.add(cal.id);
                }
                // 다음 실행에도 유지되도록 설정 파일에 저장한다 (Set을 리스트로 바꿔서 보낸다)
                settings.hiddenCalendarIds = Array.from(hiddenCalendarIds);
                saveSettings();

                // 지금 화면에 있는 일정 중 이 캘린더의 것만 숨기거나 다시 보이게 한다.
                // batchRendering: 여러 일정을 바꾸는 동안 화면을 한 번만 다시 그리게 한다
                calendar.batchRendering(function () {
                    calendar.getEvents().forEach(function (event) {
                        if (event.extendedProps.calendarId === cal.id) {
                            event.setProp("display", checkbox.checked ? "auto" : "none");
                        }
                    });
                });
            });
        });

        // 일정이 설정보다 먼저 도착해서 이미 화면에 그려졌을 수도 있으니,
        // 숨기기로 한 캘린더의 일정을 한 번 더 숨긴다
        calendar.batchRendering(function () {
            calendar.getEvents().forEach(function (event) {
                if (hiddenCalendarIds.has(event.extendedProps.calendarId)) {
                    event.setProp("display", "none");
                }
            });
        });

        // 선택 칸을 모두 채웠으니, 새 일정에 미리 선택할 기본 캘린더를 정한다
        updateDefaultCalendar();
    } catch (error) {
        console.error("캘린더 목록을 불러오지 못했습니다:", error);
        const message = document.createElement("p");
        message.className = "calendar-list-error";
        message.textContent = failureText;
        listElement.appendChild(message);
    }
}

// ----- 캘린더 만들기 / 지우기 -----
// "내 캘린더" 제목 옆의 + 로 Google에 새 캘린더를 만들고, 줄 끝의 ✕로 지운다. 폰과 웹의 Google Calendar에도 똑같이 반영된다.
// 지우기는 두 가지다. StudyFlow에서 만든 캘린더는 "삭제"(일정까지 완전히 지움, 되돌릴 수 없음), 그 밖의 캘린더는 "목록에서 빼기"(캘린더와 일정은 그대로).
// 이 구분은 Google의 권한 범위(calendar.app.created = 이 앱이 만든 캘린더만)와 같아서, 실수로 다른 캘린더를 지울 수 없다.
// 어떤 캘린더를 StudyFlow가 만들었는지는 만들 때 서버가 id를 설정(createdCalendarIds)에 적어 둬서 안다.

const calendarAddButton = document.getElementById("calendar-add-button");
const calendarAddDialog = document.getElementById("calendar-add-dialog");
const calendarNameInput = document.getElementById("calendar-name");
const calendarColorInput = document.getElementById("calendar-color");
const calendarAddError = document.getElementById("calendar-add-error");
const calendarAddSave = document.getElementById("calendar-add-save");
const calendarRemoveDialog = document.getElementById("calendar-remove-dialog");
const calendarRemoveTitle = document.getElementById("calendar-remove-title");
const calendarRemoveMessage = document.getElementById("calendar-remove-message");
const calendarRemoveError = document.getElementById("calendar-remove-error");
const calendarRemoveConfirm = document.getElementById("calendar-remove-confirm");
let removingCalendar = null;  // 지우기 창이 열려 있는 동안만 값이 있다: { calendar: 목록의 캘린더, permanent: 완전히 지우는가 }

// 캘린더 목록을 새로 받아 다시 그리고, 일정도 다시 불러온다
async function refreshAfterCalendarChange() {
    await loadCalendarList();
    reloadVisibleEvents();
}

calendarAddButton.addEventListener("click", function () {
    calendarNameInput.value = "";
    calendarAddError.textContent = "";
    calendarAddSave.disabled = false;
    calendarAddDialog.showModal();
    calendarNameInput.focus();
});
document.getElementById("calendar-add-cancel").addEventListener("click", function () {
    calendarAddDialog.close();
});

async function createCalendar() {
    const name = calendarNameInput.value.trim();
    if (!name) {
        calendarAddError.textContent = "캘린더 이름을 입력하세요.";
        return;
    }
    calendarAddError.textContent = "만드는 중...";
    calendarAddSave.disabled = true;  // 두 번 눌러 같은 캘린더가 둘 생기지 않게 한다
    try {
        const response = await fetch("/api/calendars", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: name, color: calendarColorInput.value }),
        });
        if (!response.ok) {
            throw new Error(await errorMessageFrom(response));
        }
        const created = await response.json();
        // 이 캘린더는 StudyFlow가 만들었다고 기억해 둔다 (그래서 "삭제"를 보여 줄 수 있다).
        // settings.json에는 서버가 만들 때 이미 적었다. 여기서는 화면의 사본에만 더한다 (다음 설정 저장이 이 id를 빼먹지 않게)
        settings.createdCalendarIds = (settings.createdCalendarIds || []).concat(created.id);
        calendarAddDialog.close();
        showToast("'" + name + "' 캘린더를 만들었습니다");
        await refreshAfterCalendarChange();
    } catch (error) {
        calendarAddError.textContent = error.message;
    } finally {
        calendarAddSave.disabled = false;
    }
}
calendarAddSave.addEventListener("click", createCalendar);
calendarNameInput.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.isComposing) {  // 한글 조합 중의 Enter는 글자를 확정하는 키라서 무시한다
        e.preventDefault();
        createCalendar();
    }
});

// 지우기 확인 창을 연다. permanent가 true면 완전히 지우기, false면 목록에서 빼기
function openCalendarRemoveDialog(cal, permanent) {
    removingCalendar = { calendar: cal, permanent: permanent };
    calendarRemoveError.textContent = "";
    calendarRemoveConfirm.disabled = false;
    if (permanent) {
        calendarRemoveTitle.textContent = "캘린더 삭제";
        calendarRemoveMessage.textContent = "'" + cal.name + "' 캘린더를 삭제할까요?\n이 캘린더의 일정이 모두 지워지고, 폰과 웹의 Google Calendar에서도 사라집니다. 되돌릴 수 없습니다.";
        calendarRemoveConfirm.textContent = "삭제";
        calendarRemoveConfirm.className = "danger";
    } else {
        calendarRemoveTitle.textContent = "목록에서 빼기";
        calendarRemoveMessage.textContent = "'" + cal.name + "' 캘린더를 내 목록에서 뺄까요?\n캘린더와 그 안의 일정은 지워지지 않습니다. Google Calendar에서 다시 추가할 수 있습니다.";
        calendarRemoveConfirm.textContent = "목록에서 빼기";
        calendarRemoveConfirm.className = "";
    }
    calendarRemoveDialog.showModal();
}
document.getElementById("calendar-remove-cancel").addEventListener("click", function () {
    calendarRemoveDialog.close();
});

calendarRemoveConfirm.addEventListener("click", async function () {
    if (!removingCalendar) {
        return;
    }
    const cal = removingCalendar.calendar;
    const mode = removingCalendar.permanent ? "delete" : "unsubscribe";
    calendarRemoveError.textContent = "처리하는 중...";
    calendarRemoveConfirm.disabled = true;
    try {
        await sendRequest("/api/calendars?calendarId=" + encodeURIComponent(cal.id) + "&mode=" + mode, "DELETE");
        // 이 캘린더를 가리키던 설정(만든 캘린더 기록, 숨김 목록, 기본 캘린더)을 정리한다
        settings.createdCalendarIds = (settings.createdCalendarIds || []).filter(function (id) {
            return id !== cal.id;
        });
        hiddenCalendarIds.delete(cal.id);
        settings.hiddenCalendarIds = Array.from(hiddenCalendarIds);
        if (settings.defaultCalendarId === cal.id) {
            settings.defaultCalendarId = "";
        }
        saveSettings();
        calendarRemoveDialog.close();
        showToast("'" + cal.name + "' 캘린더를 " + (mode === "delete" ? "삭제했습니다" : "목록에서 뺐습니다"));
        await refreshAfterCalendarChange();
    } catch (error) {
        calendarRemoveError.textContent = error.message;
    } finally {
        calendarRemoveConfirm.disabled = false;
    }
});

// 위 함수들을 실행한다 (함수는 만들기만 하면 실행되지 않고, 이렇게 불러야 실행된다)
// 설정과 캘린더 목록을 동시에 불러온다. loadCalendarList는 settingsReady(설정 불러오기가 끝났다는 약속)를 기다린다
const settingsReady = loadSettings();
loadCalendarList();

// ---------- 아침 정리 창 (밀린 할 일 정리) ----------
// 끝낸 일을 체크하지 못해서 밀린 할 일로 남는 경우가 많다. 그래서 그날 앱을 처음 열 때(켜 둔 채 자정을 넘긴 경우도) 밀린 할 일이 있으면
// 작은 창을 띄워 하나씩 정리하게 한다. 줄마다:
//  [끝냈음]  하려던 날짜에 끝낸 것으로 적는다(서버가 그 할 일의 날짜로 정한다). 그래서 오늘 목록이 아니라 원래 날짜의 목록에 "끝냄"으로 나온다
//  [오늘로]  날짜를 오늘로 옮긴다. 정말 오늘 끝낸 일이면 옮긴 뒤 오늘 탭에서 체크한다
//  [건너뛰기]  아무것도 바꾸지 않고 이 창에서만 뺀다 (오늘 탭의 밀린 할 일에는 그대로 있다). 못 한 줄을 빼고 [전부 끝냈음]을 누를 때 쓴다
// 창을 닫으면 그날 날짜를 설정(overdueReviewDate)에 적어서, 그날은 다시 저절로 뜨지 않는다. 오늘 탭 "밀린 할 일" 옆 [정리]로는 언제든 연다.

const reviewDialog = document.getElementById("review-dialog");
const reviewList = document.getElementById("review-list");
const reviewCount = document.getElementById("review-count");
const reviewFinishAllButton = document.getElementById("review-finish-all");
const REVIEW_WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

// 이 실행에서 "오늘 창을 띄울지" 이미 판단한 날짜. 1분마다 확인할 때 같은 날에는 서버에 다시 묻지 않으려고 기억한다
let reviewCheckedDate = null;
// 지금 열린 정리 창의 상태: { date: 연 날의 오늘, changed: 할 일을 바꿨는지(닫을 때 화면을 새로 그릴지), finishAllArmed: [전부 끝냈음]을 한 번 눌렀는지 }
let review = null;

// 지금 창을 저절로 띄우면 방해가 되는 상태인지: 다른 창이 열려 있음, 글자를 쓰는 중, 끄는 중, 작은 창·메뉴가 떠 있음.
// 이럴 때는 띄우지 않고 1분 뒤에 다시 본다
function isUserBusyForReview() {
    const active = document.activeElement;
    // 닫힌 창 안의 입력 칸은 빼고 본다. 창을 닫은 직후에는 브라우저가 포커스를 그 칸에 잠깐 남겨 두기 때문이다
    const typing = active && (["INPUT", "SELECT", "TEXTAREA"].includes(active.tagName) || active.isContentEditable) &&
        !active.closest("dialog:not([open])");
    return Boolean(document.querySelector("dialog[open]") || typing || timelineDrag || taskDrag || projectDrag ||
        priorityDrag || timelinePopover || priorityMenu);
}

// 하루 한 번 저절로 띄울지 판단한다. 앱을 켤 때, 1분마다, 창을 다시 볼 때(노트북을 열었을 때 등) 부른다
async function checkOverdueReview() {
    const today = toDateText(new Date());
    if (reviewCheckedDate === today) {
        return;
    }
    await settingsReady;
    // 설정을 못 불러왔으면 띄우지 않는다. 닫을 때 날짜를 저장할 수 없어서 켤 때마다 뜨게 되기 때문이다
    if (!settingsLoaded || settings.overdueReviewEnabled === false || settings.overdueReviewDate === today) {
        reviewCheckedDate = today;
        return;
    }
    if (isUserBusyForReview()) {
        return;  // reviewCheckedDate를 적지 않았으니 1분 뒤에 다시 본다
    }
    reviewCheckedDate = today;
    openOverdueReview(true);
}

// 정리 창을 연다. auto: 저절로 연 것인지(true) [정리] 버튼으로 연 것인지(false)
async function openOverdueReview(auto) {
    if (reviewDialog.open) {
        return;
    }
    const today = toDateText(new Date());
    let overdue;
    try {
        const response = await fetch("/api/tasks?date=" + today);
        if (!response.ok) {
            throw new Error(await errorMessageFrom(response));
        }
        overdue = (await response.json()).overdue;
    } catch (error) {
        if (auto) {
            reviewCheckedDate = null;  // 서버가 잠깐 바빴을 수 있으니 1분 뒤에 다시 해 본다
            console.error("밀린 할 일을 불러오지 못했습니다:", error);
        } else {
            showToast("밀린 할 일을 불러오지 못했습니다: " + error.message);
        }
        return;
    }
    // 불러오는 사이에 사용자가 다른 창을 열었거나 글을 쓰기 시작했으면, 저절로 띄우는 것은 다음 확인으로 미룬다
    if (reviewDialog.open || (auto && isUserBusyForReview())) {
        if (auto) {
            reviewCheckedDate = null;
        }
        return;
    }
    if (overdue.length === 0) {
        if (!auto) {
            showToast("밀린 할 일이 없습니다.");
        }
        return;  // 저절로 연 경우는 조용히 넘어간다. 날짜는 적지 않는다(창을 띄우지 않았으므로)
    }

    review = { date: today, changed: false, finishAllArmed: false };
    reviewList.innerHTML = "";
    overdue.forEach(function (task) {
        reviewList.appendChild(makeReviewRow(task));
    });
    updateReviewCount();
    reviewDialog.showModal();
    // showModal은 창 안의 첫 버튼에 포커스를 준다. 그게 [전부 끝냈음]이면 Enter 한 번에 눌릴 수 있으니 [닫기]로 옮긴다
    document.getElementById("review-close").focus();
}

// "2026-11-08" → "11/8 (토)"
function reviewDateLabel(dateText) {
    const date = dateFromText(dateText);
    return (date.getMonth() + 1) + "/" + date.getDate() + " (" + REVIEW_WEEKDAYS[date.getDay()] + ")";
}

// 정리 창의 한 줄: 할 일 이름(+ 프로젝트 이름표), 하려던 날짜, [끝냈음] [오늘로] [건너뛰기]
function makeReviewRow(task) {
    const row = document.createElement("li");
    row.className = "review-row";
    row.dataset.taskId = task.id;

    const main = document.createElement("span");
    main.className = "review-main";
    const name = document.createElement("span");
    name.className = "review-name";
    name.textContent = task.content;  // textContent: 할 일 이름에 < > 같은 글자가 있어도 HTML로 해석하지 않고 글자 그대로 보인다
    main.appendChild(name);
    if (task.project_name) {
        main.appendChild(makeProjectChip(task.project_name, task.project_color, task.parent_content));
    }
    row.appendChild(main);

    const date = document.createElement("span");
    date.className = "review-date";
    date.textContent = reviewDateLabel(task.date);
    row.appendChild(date);

    [["끝냈음", "done"], ["오늘로", "today"], ["건너뛰기", "later"]].forEach(function (pair) {
        const button = document.createElement("button");
        button.textContent = pair[0];
        button.dataset.action = pair[1];
        button.addEventListener("click", function () {
            reviewRowAction(row, task, pair[1]);
        });
        row.appendChild(button);
    });
    return row;
}

// 하려던 날짜에 끝낸 것으로 적는다. 돌려주는 값: 건너뛴 번호들(그 사이 다른 곳에서 지웠거나 체크한 할 일)
async function finishOnPlannedDate(ids) {
    const response = await fetch("/api/tasks/finish-on-planned-date", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: ids }),
    });
    if (!response.ok) {
        throw new Error(await errorMessageFrom(response));
    }
    return (await response.json()).skipped;
}

// 줄의 버튼을 눌렀을 때
async function reviewRowAction(row, task, action) {
    disarmReviewFinishAll();
    if (action === "later") {
        removeReviewRow(row);
        return;
    }
    // 보내는 동안 그 줄의 버튼을 막는다 (두 번 눌러 요청이 둘 가지 않게)
    const buttons = row.querySelectorAll("button");
    buttons.forEach(function (button) {
        button.disabled = true;
    });
    try {
        if (action === "done") {
            const skipped = await finishOnPlannedDate([task.id]);
            if (skipped.length > 0) {
                showToast("'" + task.content + "'은(는) 이미 끝냈거나 지워져서 건너뛰었습니다.");
            }
        } else {
            await sendRequest("/api/tasks/" + task.id, "PATCH", { date: review.date });
        }
    } catch (error) {
        showToast("할 일을 바꾸지 못했습니다: " + error.message);
        buttons.forEach(function (button) {
            button.disabled = false;
        });
        return;
    }
    review.changed = true;
    removeReviewRow(row);
}

// 줄을 창에서 뺀다. 남은 줄이 없으면 창을 닫는다
function removeReviewRow(row) {
    row.remove();
    if (reviewList.children.length === 0) {
        reviewDialog.close();
    } else {
        updateReviewCount();
    }
}

function updateReviewCount() {
    reviewCount.textContent = reviewList.children.length + "개";
}

function disarmReviewFinishAll() {
    if (review) {
        review.finishAllArmed = false;
    }
    reviewFinishAllButton.classList.remove("armed");
    reviewFinishAllButton.textContent = "전부 끝냈음";
}

// [전부 끝냈음]: 실수로 누르면 하나씩 체크를 풀어야 하므로, 한 번 더 눌러야 실행한다(삭제 버튼과 같은 방식)
reviewFinishAllButton.addEventListener("click", async function () {
    if (!review) {
        return;
    }
    const rows = Array.from(reviewList.children);
    if (!review.finishAllArmed) {
        review.finishAllArmed = true;
        reviewFinishAllButton.classList.add("armed");
        reviewFinishAllButton.textContent = "정말 " + rows.length + "개 모두? (한 번 더)";
        return;
    }
    disarmReviewFinishAll();
    reviewFinishAllButton.disabled = true;
    try {
        const ids = rows.map(function (row) {
            return Number(row.dataset.taskId);
        });
        const skipped = await finishOnPlannedDate(ids);
        if (skipped.length > 0) {
            showToast(skipped.length + "개는 이미 끝냈거나 지워져서 건너뛰었습니다.");
        }
        review.changed = true;
        reviewDialog.close();
    } catch (error) {
        showToast("할 일을 바꾸지 못했습니다: " + error.message);
    } finally {
        reviewFinishAllButton.disabled = false;
    }
});

document.getElementById("review-close").addEventListener("click", function () {
    reviewDialog.close();
});

// 창이 닫히면([닫기], Esc, 마지막 줄 처리): 그날은 다시 저절로 띄우지 않게 날짜를 적고, 바꾼 것이 있으면 화면을 새로 그린다
reviewDialog.addEventListener("close", function () {
    if (!review) {
        return;
    }
    const closed = review;
    review = null;
    disarmReviewFinishAll();
    reviewList.innerHTML = "";
    if (settingsLoaded && settings.overdueReviewDate !== closed.date) {
        settings.overdueReviewDate = closed.date;
        saveSettings();
    }
    if (closed.changed) {
        refreshAfterOverdueReview();
    }
});

// 정리 창에서 할 일을 바꾼 뒤, 지금 보이는 탭을 서버 내용으로 다시 그린다 (오늘 탭: 밀린 할 일과 오늘 목록, 캘린더: 날짜별 할 일 요약 등)
function refreshAfterOverdueReview() {
    const activeTab = document.querySelector(".tab-content.active").id;
    if (activeTab === "today") {
        reloadTodayAndInbox().catch(function (error) {
            showToast("할 일을 다시 불러오지 못했습니다: " + error.message);
        });
    } else if (activeTab === "projects") {
        loadProjects().catch(function (error) {
            console.error("프로젝트를 다시 불러오지 못했습니다:", error);
        });
    } else if (activeTab === "priority") {
        loadPriority().catch(function (error) {
            console.error("우선순위를 다시 불러오지 못했습니다:", error);
        });
    }
    // 캘린더 탭의 날짜별 할 일 요약은 다른 탭에 있어도 새로 받아 둔다 (가볍고, 탭을 열 때도 다시 받는다)
    refreshCalendarTasks();
}

// 오늘 탭 "밀린 할 일" 옆 [정리]
document.getElementById("overdue-review-open").addEventListener("click", function () {
    openOverdueReview(false);
});

// 설정 탭의 "그날 처음 열 때 밀린 할 일 정리 창 띄우기"
overdueReviewCheckbox.addEventListener("change", function () {
    settings.overdueReviewEnabled = overdueReviewCheckbox.checked;
    saveSettings();
});

// 앱을 켤 때 한 번, 그 뒤로는 1분마다(켜 둔 채 자정을 넘긴 경우), 창을 다시 볼 때 확인한다
checkOverdueReview();
setInterval(checkOverdueReview, 60000);
document.addEventListener("visibilitychange", function () {
    if (!document.hidden) {
        checkOverdueReview();
    }
});

// ---------- 자동 동기화 ----------
// 서버는 1분마다 Google에 "바뀐 게 있나?" 묻는다(syncToken). 화면은 그 결과를 15초마다 서버(내 컴퓨터)에서 확인해서,
// 폰 등에서 일정이 바뀌었다고 하면 일정을 다시 불러온다. 그래서 바뀐 일정이 길어도 1~2분 안에 보인다.

const syncStatusElement = document.getElementById("sync-status");
const syncTextElement = document.getElementById("sync-text");
const syncRefreshButton = document.getElementById("sync-refresh");

// 서버가 마지막으로 알려준 변경 번호. 이 번호가 달라지면 다른 곳에서 일정이 바뀐 것이다. null이면 아직 한 번도 못 받았다
let lastSeenVersion = null;
// 서버가 마지막으로 알려준 "Claude(MCP)가 바꾼 횟수". 달라지면 할 일을 다시 불러온다. null이면 아직 한 번도 못 받았다
let lastSeenLocalVersion = null;
// Claude가 바꿨는데 그때 내가 무언가 쓰는 중이라 다시 불러오기를 미뤄 둔 상태인지
let localReloadPending = false;
// 새로고침 요청이 진행 중인지
let refreshing = false;
// 서버가 마지막으로 알려준 로그인 상태. null이면 문제 없음, "waiting"은 브라우저 로그인을 기다리는 중, "needed"는 다시 로그인해야 함
let lastLoginState = null;

// 동기화 상태 글자를 만든다. 예: "14:32 동기화", "오프라인 · 마지막 동기화 14:32"
function describeSync(status) {
    // 로그인 문제가 있으면 연결 상태보다 먼저 알린다 (예전에는 "오프라인"만 보여서 로그인이 필요한 줄 몰랐다)
    if (status.login === "waiting") {
        return "브라우저에서 Google 로그인을 끝내세요";
    }
    if (status.login === "needed") {
        return "Google 로그인 필요 · 새로고침을 누르세요";
    }
    if (status.login === "disconnected") {
        return "Google 연결 안 됨";
    }
    let when = "아직 동기화 안 됨";
    if (status.lastSync) {
        const date = new Date(status.lastSync * 1000);  // 서버는 초 단위, 자바스크립트는 밀리초 단위
        // 오늘이 아니면 날짜도 같이 보여줘서, 오래된 정보를 최신으로 착각하지 않게 한다
        const dayText = toDateText(date) === toDateText(new Date()) ? "" : (date.getMonth() + 1) + "/" + date.getDate() + " ";
        when = dayText + toTimeText(date) + " 동기화";
    }
    return status.online ? when : "오프라인 · 마지막 " + when;
}

// 동기화 상태를 화면에 보인다. 방금 로그인이 끝났으면(로그인 필요/기다리는 중이었다가 풀림) true를 돌려준다
function showSyncStatus(status) {
    syncTextElement.textContent = describeSync(status);
    // 로그인이 필요하거나 (로그인 문제 없이) 연결이 끊겼으면 빨간색(offline), 로그인을 기다리는 중이면 주황색(login-waiting)
    syncStatusElement.classList.toggle("offline", status.login === "needed" || (!status.online && !status.login));
    syncStatusElement.classList.toggle("login-waiting", status.login === "waiting");
    // Google 없이 쓰는 중: 회색 동그라미. 글자를 누르면 설정 탭의 연결 칸으로 간다. 새로고침은 할 것이 없어서 숨긴다
    syncStatusElement.classList.toggle("disconnected", status.login === "disconnected");
    syncRefreshButton.hidden = status.login === "disconnected";
    syncTextElement.title = status.login === "disconnected" ? "누르면 설정 탭에서 Google을 연결할 수 있습니다" : "";
    const loggedInNow = lastLoginState !== null && !status.login;
    lastLoginState = status.login || null;
    return loggedInNow;
}

// 로그인이 막 끝났을 때: 로그인 전에 비어 있거나 지난번 것이던 캘린더 목록과 일정을 새로 받는다
function reloadAfterLogin() {
    loadCalendarList();
    reloadVisibleEvents();
}

// 지금 화면에 보이는 일정을 Google(서버)에서 다시 받아 온다. 캘린더 탭은 항상, 오늘 탭은 열려 있을 때만 새로고침한다
function reloadVisibleEvents() {
    calendar.refetchEvents();
    // 오늘 탭에서 시간표의 블록을 끌거나 메모를 쓰는 중이면 시간표를 다시 그리지 않는다 (쓰던 글자와 끌던 블록이 사라진다). 다음 동기화 때 맞춰진다
    if (document.getElementById("today").classList.contains("active") && !isTimelineBusy()) {
        loadTimeline().catch(function (error) {
            console.error("시간표를 불러오지 못했습니다:", error);
        });
    }
}

// ---------- 설정 탭: Google Calendar 연결 ----------
// Google 없이도 StudyFlow를 모두 쓸 수 있다. 연결은 여기의 [연결하기]로만 하고, 켤 때 로그인 창이 저절로 뜨지 않는다.
// 연결 순서: (1) 앱 신분증 credentials.json이 없으면 [고르기]로 파일을 고른다 → (2) [연결하기] → 브라우저에서 허용 → 연결됨.
// 서버가 알려 주는 상태(state): "disconnected" 연결 안 함, "waiting" 브라우저 로그인 기다리는 중, "needed" 다시 로그인 필요, "connected" 연결됨

const googleStatusText = document.getElementById("google-status-text");
const googleClientSetup = document.getElementById("google-client-setup");
const googleClientPick = document.getElementById("google-client-pick");
const googleClientInput = document.getElementById("google-client-input");
const googleConnectButton = document.getElementById("google-connect");
const googleDisconnectButton = document.getElementById("google-disconnect");
const googleNote = document.getElementById("google-note");
// 데이터 액세스에 붙여 넣을 권한(범위) 3개. 서버의 google_calendar.SCOPES와 같아야 한다
const GOOGLE_SCOPES = [
    "https://www.googleapis.com/auth/calendar.events",
    "https://www.googleapis.com/auth/calendar.calendarlist",
    "https://www.googleapis.com/auth/calendar.app.created",
];
let googleState = null;        // 마지막으로 받은 상태
let googleWaitTimer = null;    // 로그인을 기다리는 동안 2초마다 상태를 묻는 타이머

function renderGoogleStatus(status) {
    const previous = googleState;
    googleState = status.state;
    const texts = {
        disconnected: "연결 안 됨 · Google 없이 쓰는 중",
        waiting: "브라우저에서 Google 로그인을 끝내 주세요 (3분 안에)",
        needed: "다시 로그인이 필요합니다",
        connected: "연결됨" + (status.account ? " · " + status.account : ""),
    };
    googleStatusText.textContent = texts[status.state] || status.state;
    googleStatusText.className = "google-status " + status.state;

    const hasClient = status.clientSource !== null;
    // 신분증 준비 안내는 "아직 연결 안 했고 신분증도 없을 때"만 보인다
    googleClientSetup.hidden = hasClient || status.state === "connected";
    // [고르기]는 연결하기 전에만. 신분증이 이미 있으면 "다른 파일 고르기"가 된다(잘못 고른 경우)
    googleClientPick.hidden = status.state === "connected" || status.state === "waiting" || status.clientSource === "bundled";
    googleClientPick.textContent = hasClient ? "다른 credentials.json 고르기…" : "credentials.json 고르기…";
    googleClientPick.classList.toggle("primary", !hasClient);
    googleConnectButton.hidden = !(status.state === "disconnected" || status.state === "needed");
    googleConnectButton.disabled = !hasClient;
    googleConnectButton.textContent = status.state === "needed" ? "다시 로그인" : "연결하기";
    googleDisconnectButton.hidden = !(status.state === "connected" || status.state === "needed");

    let note = "";
    if (status.state === "needed" || (status.state === "disconnected" && status.message)) {
        note = status.message;  // 다시 로그인해야 하는 이유, 또는 방금 연결하려다 실패한 이유
    } else if (status.state === "waiting") {
        note = "브라우저 창이 안 보이면 작업 표시줄을 확인하세요. \"확인되지 않은 앱\"이 뜨면 본인이 만든 앱이므로 [고급] → [StudyFlow(으)로 이동]을 누르면 됩니다.";
    } else if (status.state === "connected") {
        note = "캘린더 탭에 Google 일정이 보이고, StudyFlow에서 바꾼 일정은 폰과 웹의 Google Calendar에도 반영됩니다. " +
            "연결을 끊어도 Google에 있는 일정은 그대로이고, 이 컴퓨터에 기억해 둔 일정만 지워집니다.";
    } else if (hasClient) {
        note = (status.clientSource === "bundled" ? "앱 신분증이 StudyFlow 안에 들어 있습니다. " : "앱 신분증이 준비되었습니다. ") +
            "[연결하기]를 누르면 브라우저에서 Google 로그인 창이 열립니다.";
    }
    googleNote.textContent = note;

    // 로그인을 기다리는 동안은 자주(2초마다) 물어서, 끝나자마자 화면을 바꾼다
    if (status.state === "waiting" && googleWaitTimer === null) {
        googleWaitTimer = setInterval(loadGoogleStatus, 2000);
    } else if (status.state !== "waiting" && googleWaitTimer !== null) {
        clearInterval(googleWaitTimer);
        googleWaitTimer = null;
    }
    // 방금 연결됐다: 캘린더 목록과 일정을 새로 받는다 (동기화 표시의 15초 확인을 기다리지 않는다)
    if (previous !== null && previous !== "connected" && status.state === "connected") {
        showToast("Google Calendar에 연결했습니다.");
        reloadAfterLogin();
        pollSyncStatus();
    }
}

async function loadGoogleStatus() {
    try {
        const response = await fetch("/api/google/status");
        if (!response.ok) {
            throw new Error(await errorMessageFrom(response));
        }
        renderGoogleStatus(await response.json());
    } catch (error) {
        googleStatusText.textContent = "연결 상태를 확인하지 못했습니다: " + error.message;
    }
}

// [고르기]: 숨겨 둔 파일 선택 칸을 대신 눌러서 윈도우의 파일 선택 창을 연다
googleClientPick.addEventListener("click", function () {
    googleClientInput.value = "";  // 같은 파일을 다시 골라도 change가 일어나게 비운다
    googleClientInput.click();
});

// 파일을 고르면: 내용을 글자로 읽어서 서버에 보낸다. 서버가 모양(데스크톱 앱 유형인지 등)을 확인하고 데이터 폴더에 저장한다
googleClientInput.addEventListener("change", async function () {
    const file = googleClientInput.files[0];
    if (!file) {
        return;
    }
    try {
        // file.text(): 고른 파일의 내용을 글자로 읽는다 (파일은 내 컴퓨터 안에서만 오간다)
        const content = await file.text();
        const status = await sendRequest("/api/google/client-file", "POST", { content: content });
        renderGoogleStatus(status);
        showToast("앱 신분증을 저장했습니다. 이제 [연결하기]를 누르세요.");
    } catch (error) {
        showToast(error.message, 8000);
    }
});

googleConnectButton.addEventListener("click", async function () {
    googleConnectButton.disabled = true;
    try {
        renderGoogleStatus(await sendRequest("/api/google/connect", "POST", {}));
    } catch (error) {
        showToast(error.message, 8000);
        loadGoogleStatus();
    }
});

// [연결 끊기]: 확인 창을 먼저 띄운다 (<dialog>의 showModal: 뒤 화면을 누를 수 없게 막고 가운데에 띄운다)
const googleDisconnectDialog = document.getElementById("google-disconnect-dialog");
googleDisconnectButton.addEventListener("click", function () {
    googleDisconnectDialog.showModal();
});
document.getElementById("google-disconnect-cancel").addEventListener("click", function () {
    googleDisconnectDialog.close();
});

document.getElementById("google-disconnect-confirm").addEventListener("click", async function () {
    googleDisconnectDialog.close();
    try {
        const status = await sendRequest("/api/google/disconnect", "POST", {});
        renderGoogleStatus(status);
        showToast(status.revoked ? "Google 연결을 끊었습니다." :
            "이 컴퓨터의 연결은 끊었습니다. (인터넷 문제로 Google에 알리지는 못했습니다. Google 계정 설정의 '타사 앱'에서도 지울 수 있습니다)", 8000);
        loadCalendarList();
        calendar.refetchEvents();
        pollSyncStatus();
    } catch (error) {
        showToast(error.message, 8000);
    }
});

// [열기]: Console의 해당 화면을 컴퓨터의 기본 브라우저로 연다 (이 창 안에서 열면 StudyFlow 화면이 사라진다)
document.querySelectorAll("[data-google-link]").forEach(function (button) {
    button.addEventListener("click", function () {
        sendRequest("/api/open-external", "POST", { url: button.dataset.googleLink }).catch(function (error) {
            showToast("브라우저를 열지 못했습니다: " + error.message);
        });
    });
});

// [범위 복사]: 붙여 넣을 범위 3개를 한 줄씩 클립보드에 복사한다
document.getElementById("google-copy-scopes").addEventListener("click", async function () {
    try {
        await navigator.clipboard.writeText(GOOGLE_SCOPES.join("\n"));
        showToast("범위 3개를 복사했습니다. Console의 직접 입력 칸에 붙여 넣으세요(Ctrl+V).");
    } catch (error) {
        showToast("복사하지 못했습니다. 범위: " + GOOGLE_SCOPES.join(" , "), 10000);
    }
});

// 캘린더 탭의 "내 캘린더" 칸에 넣는 안내: Google을 연결하지 않았을 때
function makeCalendarConnectHint() {
    const box = document.createElement("div");
    box.className = "calendar-connect-hint";
    box.textContent = "Google Calendar가 연결되지 않았습니다. 지금은 할 일만 보입니다.";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "설정에서 연결하기";
    button.addEventListener("click", openGoogleSettings);
    box.appendChild(document.createElement("br"));
    box.appendChild(button);
    return box;
}

function openGoogleSettings() {
    document.querySelector("[data-tab=settings]").click();
    document.getElementById("google-section").scrollIntoView({ block: "start" });
}

// 위쪽 "Google 연결 안 됨" 글자를 누르면 설정 탭의 연결 칸으로 간다
syncTextElement.addEventListener("click", function () {
    if (syncStatusElement.classList.contains("disconnected")) {
        openGoogleSettings();
    }
});

// Claude(옵시디언의 MCP)가 할 일을 바꿨을 때: 지금 보이는 탭의 할 일을 다시 불러온다.
// 내가 오늘 탭에서 글을 쓰거나 블록을 끄는 중이면 다시 그리면 쓰던 것이 사라지므로, 다음 확인(15초 뒤)으로 미룬다
function reloadAfterMcpChange() {
    const todayPanel = document.getElementById("today");
    const active = document.activeElement;
    const typingInToday = active && todayPanel.contains(active) &&
        (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable);
    if (todayPanel.classList.contains("active") && (typingInToday || isTimelineBusy())) {
        return;  // localReloadPending은 true로 남아서 다음에 다시 시도한다
    }
    localReloadPending = false;
    if (todayPanel.classList.contains("active")) {
        reloadTodayAndInbox().catch(function (error) {
            console.error("오늘 탭을 다시 불러오지 못했습니다:", error);
        });
    }
    if (document.getElementById("projects").classList.contains("active")) {
        loadProjects().catch(function (error) {
            console.error("프로젝트를 다시 불러오지 못했습니다:", error);
        });
    }
    // 달력의 날짜별 할 일은 받아 둔 기간이 있으면 늘 맞춘다 (가벼운 요청이다)
    if (calendarTaskRange) {
        loadCalendarTasks(calendarTaskRange.start, calendarTaskRange.end);
    }
}

// 서버에 동기화 상태를 물어본다
async function pollSyncStatus() {
    try {
        const response = await fetch("/api/sync-status");
        if (!response.ok) {
            return;
        }
        const status = await response.json();
        if (showSyncStatus(status)) {
            reloadAfterLogin();
        } else if (lastSeenVersion !== null && status.version !== lastSeenVersion) {
            // 번호가 달라졌다 = 서버가 다른 곳에서 일정이 바뀐 것을 발견했다
            reloadVisibleEvents();
        }
        lastSeenVersion = status.version;
        if (lastSeenLocalVersion !== null && status.localVersion !== lastSeenLocalVersion) {
            localReloadPending = true;
        }
        lastSeenLocalVersion = status.localVersion;
        if (localReloadPending) {
            reloadAfterMcpChange();
        }
    } catch (error) {
        // 서버(내 컴퓨터)에 잠깐 못 닿은 것이므로 조용히 넘어가고 다음 번에 다시 물어본다
    }
}

setInterval(pollSyncStatus, 15000);
pollSyncStatus();
// 최소화했던 창을 다시 열었을 때 곧바로 확인한다
document.addEventListener("visibilitychange", function () {
    if (!document.hidden) {
        pollSyncStatus();
    }
});

// 새로고침 버튼: Google에서 일정을 처음부터 다시 받아온다
syncRefreshButton.addEventListener("click", async function () {
    if (refreshing) {
        return;
    }
    refreshing = true;
    syncRefreshButton.disabled = true;
    syncTextElement.textContent = "새로고침 중...";
    try {
        const response = await fetch("/api/refresh", { method: "POST" });
        if (!response.ok) {
            throw new Error(await errorMessageFrom(response));
        }
        const status = await response.json();
        const loggedInNow = showSyncStatus(status);
        lastSeenVersion = status.version;  // 이 새로고침이 일으킨 변화로 한 번 더 불러오지 않게 번호를 맞춰둔다
        if (status.login) {
            // 로그인 창을 닫았거나 취소했다. 인터넷 탓이 아니라 로그인이 필요하다고 알린다
            showToast(status.loginMessage || "브라우저에서 Google 로그인을 끝내세요.");
        } else if (loggedInNow) {
            reloadAfterLogin();
        } else if (status.online) {
            reloadVisibleEvents();
        } else {
            showToast("인터넷에 연결할 수 없어 새로 불러오지 못했습니다. 마지막으로 받은 일정을 보여줍니다.");
        }
    } catch (error) {
        showToast("새로고침하지 못했습니다: " + error.message);
        pollSyncStatus();
    } finally {
        refreshing = false;
        syncRefreshButton.disabled = false;
    }
});

// ---------- Pomodoro 타이머 ----------
// 집중(기본 25분)과 휴식(짧게 5분, 집중 4번마다 길게 15분)을 번갈아 하는 타이머. 상단 바에 있어서 탭을 옮겨도 계속 돈다.
// 시간은 "1초마다 1씩 줄이기"가 아니라 "끝나는 시각(endTime)"을 기준으로 매번 남은 시간을 계산한다.
// 그래서 창이 최소화되거나 컴퓨터가 잠깐 느려져도 시간이 어긋나지 않는다. 상태는 메모리에만 있어서 프로그램을 끄면 초기화된다.

const pomodoroElement = document.getElementById("pomodoro");
const pomodoroPhaseElement = document.getElementById("pomodoro-phase");
const pomodoroTimeElement = document.getElementById("pomodoro-time");
const pomodoroToggleButton = document.getElementById("pomodoro-toggle");
const pomodoroSkipButton = document.getElementById("pomodoro-skip");
const pomodoroResetButton = document.getElementById("pomodoro-reset");

// 단계 이름 → 화면에 보일 이름, 시간(분)을 담은 설정 이름과 설정을 못 불러왔을 때 쓸 기본값
const POMODORO_PHASES = {
    focus: { label: "집중", settingKey: "pomodoroFocus", fallbackMinutes: 25 },
    short: { label: "짧은 휴식", settingKey: "pomodoroShortBreak", fallbackMinutes: 5 },
    long: { label: "긴 휴식", settingKey: "pomodoroLongBreak", fallbackMinutes: 15 },
};

const pomodoro = {
    phase: "focus",     // 지금 단계: "focus"(집중), "short"(짧은 휴식), "long"(긴 휴식)
    running: false,     // 시간이 흐르고 있는지
    started: false,     // 이 단계를 한 번이라도 시작했는지. 아직이면 설정에서 시간을 바꿀 때 표시도 같이 바뀐다
    endTime: 0,         // 흐르는 중일 때: 끝나는 시각 (Date.now()와 같은 밀리초 단위)
    remainingMs: 0,     // 멈춰 있을 때: 남은 시간 (밀리초)
    completedFocus: 0,  // 끝까지 채운 집중 횟수. 긴 휴식 시점을 정하는 데 쓴다
};

// 단계의 길이(밀리초)를 설정에서 읽는다
function pomodoroDurationMs(phase) {
    const info = POMODORO_PHASES[phase];
    const minutes = typeof settings[info.settingKey] === "number" ? settings[info.settingKey] : info.fallbackMinutes;
    return minutes * 60 * 1000;
}

// 지금 단계의 남은 시간 (밀리초)
function pomodoroRemainingMs() {
    return pomodoro.running ? Math.max(0, pomodoro.endTime - Date.now()) : pomodoro.remainingMs;
}

// 남은 시간을 "24:59" 모양으로 (한 시간이 넘으면 "1:05:00")
function formatPomodoroTime(ms) {
    const totalSeconds = Math.ceil(ms / 1000);  // 올림: 마지막 1초 동안 "0:01"이 보이고 끝나는 순간 "0:00"이 된다
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const pad = function (n) {
        return String(n).padStart(2, "0");
    };
    return hours > 0 ? hours + ":" + pad(minutes) + ":" + pad(seconds) : pad(minutes) + ":" + pad(seconds);
}

// 위젯의 글자, 버튼, 진행 막대를 현재 상태에 맞춰 다시 그린다
function renderPomodoro() {
    const remaining = pomodoroRemainingMs();
    const duration = pomodoroDurationMs(pomodoro.phase);
    const info = POMODORO_PHASES[pomodoro.phase];

    pomodoroPhaseElement.textContent = info.label;
    pomodoroTimeElement.textContent = formatPomodoroTime(remaining);
    pomodoroToggleButton.textContent = pomodoro.running ? "⏸" : "▶";
    pomodoroToggleButton.title = pomodoro.running ? "일시정지" : (pomodoro.started ? "계속" : "시작");

    // 배경이 왼쪽부터 차오르는 정도 (0~100%)
    const elapsedPercent = duration > 0 ? Math.min(100, Math.max(0, (1 - remaining / duration) * 100)) : 0;
    pomodoroElement.style.setProperty("--pomodoro-progress", elapsedPercent.toFixed(2) + "%");
    pomodoroElement.classList.toggle("focus", pomodoro.phase === "focus");
    pomodoroElement.classList.toggle("break", pomodoro.phase !== "focus");
    pomodoroElement.classList.toggle("running", pomodoro.running);

    const every = typeof settings.pomodoroLongEvery === "number" ? settings.pomodoroLongEvery : 4;
    const untilLong = every - (pomodoro.completedFocus % every);
    pomodoroElement.title = "끝까지 채운 집중 " + pomodoro.completedFocus + "번 · 긴 휴식까지 " + untilLong + "번\n끌어서 옮길 수 있어요 (두 번 클릭하면 원래 자리로)";
    pomodoroResetButton.title = "처음부터 다시 (집중 " + Math.round(pomodoroDurationMs("focus") / 60000) + "분부터)";
}

// 설정이 바뀌었을 때 (applySettings가 부른다). 아직 시작 안 한 단계는 새 시간으로 바꾸고, 진행 중인 단계는 그대로 둔다
function pomodoroSettingsChanged() {
    if (!pomodoro.started) {
        pomodoro.remainingMs = pomodoroDurationMs(pomodoro.phase);
    }
    renderPomodoro();
    applyPomodoroPosition();
}

// ----- 시계: 0.25초마다 pomodoroTick을 부른다 -----
// 창이 최소화되면 브라우저는 일반 setInterval을 크게 늦춘다(최대 1분에 한 번). 공부하는 동안 창을 뒤로 보내 두는 일이 많으니,
// 그런 제한을 덜 받는 Web Worker(화면과 따로 도는 작은 일꾼)에게 시계를 맡긴다. 만들 수 없으면 setInterval로 대신한다
let pomodoroWorker = null;
let pomodoroFallbackTimer = null;

function startPomodoroClock() {
    stopPomodoroClock();
    try {
        if (!pomodoroWorker) {
            const code = "let timer = null; onmessage = function (e) { clearInterval(timer); " +
                "if (e.data === 'start') { timer = setInterval(function () { postMessage(0); }, 250); } };";
            pomodoroWorker = new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
            pomodoroWorker.onmessage = pomodoroTick;
        }
        pomodoroWorker.postMessage("start");
    } catch (error) {
        pomodoroFallbackTimer = setInterval(pomodoroTick, 250);
    }
}

function stopPomodoroClock() {
    if (pomodoroWorker) {
        pomodoroWorker.postMessage("stop");
    }
    clearInterval(pomodoroFallbackTimer);
    pomodoroFallbackTimer = null;
}

function pomodoroTick() {
    if (!pomodoro.running) {
        return;
    }
    if (pomodoroRemainingMs() <= 0) {
        finishPomodoroPhase();
    } else {
        renderPomodoro();
    }
}

// ----- 소리 -----
// 브라우저는 사용자가 아무것도 안 눌렀는데 갑자기 나는 소리를 막는다. 그래서 시작 버튼을 누를 때 소리 장치를 미리 깨워 둔다
let pomodoroAudio = null;

function unlockPomodoroAudio() {
    try {
        if (!pomodoroAudio) {
            pomodoroAudio = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (pomodoroAudio.state === "suspended") {
            pomodoroAudio.resume();
        }
    } catch (error) {
        pomodoroAudio = null;  // 소리를 못 내도 타이머는 계속 쓸 수 있다
    }
}

// 맑은 종소리 같은 소리를 낸다. 음 높이(Hz)를 차례로 하나씩: 집중이 끝나면 올라가는 소리, 휴식이 끝나면 내려오는 소리
function playPomodoroChime(frequencies) {
    if (settings.pomodoroSound === false) {
        return;
    }
    unlockPomodoroAudio();
    if (!pomodoroAudio) {
        return;
    }
    const start = pomodoroAudio.currentTime;
    frequencies.forEach(function (frequency, index) {
        const oscillator = pomodoroAudio.createOscillator();  // 정해진 높이의 소리를 만드는 장치
        const volume = pomodoroAudio.createGain();            // 소리 크기를 조절하는 장치
        const noteStart = start + index * 0.22;
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        // 크기를 0에서 순식간에 올렸다가 서서히 줄여서 "딩" 하는 소리로 만든다
        volume.gain.setValueAtTime(0.0001, noteStart);
        volume.gain.exponentialRampToValueAtTime(0.25, noteStart + 0.02);
        volume.gain.exponentialRampToValueAtTime(0.0001, noteStart + 0.9);
        oscillator.connect(volume);
        volume.connect(pomodoroAudio.destination);
        oscillator.start(noteStart);
        oscillator.stop(noteStart + 1);
    });
}

// ----- 단계 전환 -----

// 새 단계로 바꾼다. 시간은 아직 흐르지 않는 상태(시작 전)로 준비해 둔다
function setPomodoroPhase(phase) {
    pomodoro.phase = phase;
    pomodoro.running = false;
    pomodoro.started = false;
    pomodoro.remainingMs = pomodoroDurationMs(phase);
    stopPomodoroClock();
    renderPomodoro();
}

function startPomodoro() {
    unlockPomodoroAudio();
    pomodoro.endTime = Date.now() + pomodoro.remainingMs;
    pomodoro.running = true;
    pomodoro.started = true;
    pomodoroElement.classList.remove("done");
    startPomodoroClock();
    renderPomodoro();
}

function pausePomodoro() {
    pomodoro.remainingMs = pomodoroRemainingMs();
    pomodoro.running = false;
    stopPomodoroClock();
    renderPomodoro();
}

// 단계를 끝까지 채웠을 때: 소리와 알림을 내고 다음 단계를 (멈춘 채로) 준비한다
function finishPomodoroPhase() {
    const finished = pomodoro.phase;
    let next = "focus";
    let message = "휴식이 끝났어요. 다시 집중해 볼까요?";
    if (finished === "focus") {
        pomodoro.completedFocus += 1;
        const every = typeof settings.pomodoroLongEvery === "number" ? settings.pomodoroLongEvery : 4;
        next = pomodoro.completedFocus % every === 0 ? "long" : "short";
        message = "집중 " + pomodoro.completedFocus + "번 완료! " + POMODORO_PHASES[next].label + " " +
            Math.round(pomodoroDurationMs(next) / 60000) + "분을 쉬세요.";
    }
    setPomodoroPhase(next);
    playPomodoroChime(finished === "focus" ? [660, 880, 1320] : [1320, 990, 660]);
    showToast(message, 8000);
    // 위젯이 잠깐 두근거려서 눈에 띄게 한다. 사용자가 시작 버튼을 누르면 멈춘다
    pomodoroElement.classList.add("done");
}

// 건너뛰기: 지금 단계를 접고 다음 단계로 간다. 집중을 건너뛴 것은 "끝까지 채운 횟수"에 세지 않는다.
// 시간이 흐르는 중에 건너뛰었다면 다음 단계도 바로 시작한다
function skipPomodoro() {
    const wasRunning = pomodoro.running;
    // 집중을 건너뛰면 짧은 휴식으로, 휴식을 건너뛰면 집중으로 간다
    const next = pomodoro.phase === "focus" ? "short" : "focus";
    setPomodoroPhase(next);
    if (wasRunning) {
        startPomodoro();
    }
}

// 처음부터 다시: 집중 단계 맨 처음으로 돌아가고 횟수도 0으로. 진행 중인 것을 실수로 날리지 않게 시작한 뒤에는 한 번 더 눌러야 한다
let pomodoroResetTimer = null;

function cancelPomodoroResetConfirm() {
    clearTimeout(pomodoroResetTimer);
    pomodoroResetTimer = null;
    pomodoroResetButton.textContent = "↺";
}

pomodoroToggleButton.addEventListener("click", function () {
    cancelPomodoroResetConfirm();
    if (pomodoro.running) {
        pausePomodoro();
    } else {
        startPomodoro();
    }
});

pomodoroSkipButton.addEventListener("click", function () {
    cancelPomodoroResetConfirm();
    skipPomodoro();
});

pomodoroResetButton.addEventListener("click", function () {
    const hasProgress = pomodoro.started || pomodoro.completedFocus > 0 || pomodoro.phase !== "focus";
    if (hasProgress && !pomodoroResetTimer) {
        pomodoroResetButton.textContent = "정말?";
        pomodoroResetTimer = setTimeout(cancelPomodoroResetConfirm, 3000);
        return;
    }
    cancelPomodoroResetConfirm();
    pomodoro.completedFocus = 0;
    setPomodoroPhase("focus");
    pomodoroElement.classList.remove("done");
});

// 최소화했던 창을 다시 열면 곧바로 남은 시간을 맞춘다 (그 사이에 끝났다면 끝 처리도 바로 한다)
document.addEventListener("visibilitychange", function () {
    if (!document.hidden) {
        pomodoroTick();
    }
});

// ----- 끌어서 옮기기 -----
// 위젯을 마우스로 끌면 상단 바에서 떨어져 나와(position: fixed) 화면 어디에나 놓을 수 있다. 놓은 자리는 settings.json에 저장된다.
// 포인터 이벤트(pointerdown/move/up)는 마우스, 터치, 펜을 한꺼번에 다루는 이벤트다.
// 끄는 동안 하는 일은 위젯 하나의 left/top 값 두 개를 바꾸는 것뿐이라 컴퓨터에 주는 부담은 거의 없다.

const POMODORO_DRAG_THRESHOLD = 4;  // 이 거리(px) 이상 움직여야 "끌기"로 본다. 클릭하다 살짝 흔들린 것은 무시
let pomodoroDrag = null;            // 끌고 있는 중에만 값이 있다: { startX, startY, offsetX, offsetY, moved }

// 위젯이 화면 밖으로 나가지 않게 좌표를 화면 안으로 맞춘다
function clampPomodoroPosition(x, y) {
    const maxX = Math.max(0, window.innerWidth - pomodoroElement.offsetWidth);
    const maxY = Math.max(0, window.innerHeight - pomodoroElement.offsetHeight);
    return { x: Math.min(Math.max(0, x), maxX), y: Math.min(Math.max(0, y), maxY) };
}

function placePomodoro(x, y) {
    const position = clampPomodoroPosition(x, y);
    pomodoroElement.classList.add("floating");
    pomodoroElement.style.left = position.x + "px";
    pomodoroElement.style.top = position.y + "px";
}

// 저장된 위치(settings.pomodoroPosition)를 화면에 반영한다. 없으면 원래 자리(상단 바 가운데)로 돌려놓는다
function applyPomodoroPosition() {
    if (pomodoroDrag && pomodoroDrag.moved) {
        return;  // 끄는 중에는 건드리지 않는다
    }
    const position = settings.pomodoroPosition;
    if (position && typeof position.x === "number" && typeof position.y === "number") {
        placePomodoro(position.x, position.y);
    } else {
        pomodoroElement.classList.remove("floating");
        pomodoroElement.style.left = "";
        pomodoroElement.style.top = "";
    }
}

pomodoroElement.addEventListener("pointerdown", function (e) {
    // 버튼을 누른 것은 끌기가 아니다. 마우스는 왼쪽 버튼만
    if (e.target.closest("button") || (e.pointerType === "mouse" && e.button !== 0)) {
        return;
    }
    const rect = pomodoroElement.getBoundingClientRect();
    pomodoroDrag = { startX: e.clientX, startY: e.clientY, offsetX: e.clientX - rect.left, offsetY: e.clientY - rect.top, moved: false };
    // 마우스가 위젯 밖으로 빠르게 나가도 계속 이 위젯이 이벤트를 받게 한다
    pomodoroElement.setPointerCapture(e.pointerId);
});

pomodoroElement.addEventListener("pointermove", function (e) {
    if (!pomodoroDrag) {
        return;
    }
    if (!pomodoroDrag.moved && Math.hypot(e.clientX - pomodoroDrag.startX, e.clientY - pomodoroDrag.startY) < POMODORO_DRAG_THRESHOLD) {
        return;
    }
    pomodoroDrag.moved = true;
    pomodoroElement.classList.add("dragging");
    placePomodoro(e.clientX - pomodoroDrag.offsetX, e.clientY - pomodoroDrag.offsetY);
});

function endPomodoroDrag() {
    if (!pomodoroDrag) {
        return;
    }
    const moved = pomodoroDrag.moved;
    pomodoroDrag = null;
    pomodoroElement.classList.remove("dragging");
    if (moved) {
        // 놓은 자리를 저장한다 (놓은 뒤에 한 번만 저장해서 끄는 동안 저장 요청이 쏟아지지 않는다)
        const rect = pomodoroElement.getBoundingClientRect();
        settings.pomodoroPosition = { x: Math.round(rect.left), y: Math.round(rect.top) };
        saveSettings();
    }
}

pomodoroElement.addEventListener("pointerup", endPomodoroDrag);
pomodoroElement.addEventListener("pointercancel", endPomodoroDrag);

// 원래 자리로: 위젯의 빈 곳을 두 번 클릭하거나, 설정 탭의 버튼을 누른다
function resetPomodoroPosition() {
    settings.pomodoroPosition = null;
    applyPomodoroPosition();
    saveSettings();
}

pomodoroElement.addEventListener("dblclick", function (e) {
    if (!e.target.closest("button")) {
        resetPomodoroPosition();
    }
});

document.getElementById("pomodoro-position-reset").addEventListener("click", resetPomodoroPosition);

// 창 크기를 줄였을 때 위젯이 화면 밖에 갇히지 않게 다시 맞춘다
window.addEventListener("resize", applyPomodoroPosition);

pomodoro.remainingMs = pomodoroDurationMs("focus");  // 설정을 불러오기 전에는 기본 25분으로 시작
renderPomodoro();
