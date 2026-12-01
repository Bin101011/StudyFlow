# 날짜를 다루는 파이썬 기본 도구
import datetime

# 환경 변수(프로그램을 켤 때 전달된 값)를 읽는 도구
import os

# 파이썬 데이터를 JSON 글자로 파일에 적는 도구 (MCP 연결 파일용)
import json

# 글자가 정해진 모양인지 검사하는 도구(정규식). 색이 "#rrggbb" 모양인지 확인하는 데 쓴다
import re

# 여러 요청이 동시에 오더라도 한 번에 하나씩만 처리하도록 줄 세우는 도구(Lock)
import threading

# 시간을 재는 도구. 캘린더 목록을 기억해둔 지 얼마나 됐는지 계산하는 데 쓴다
import time

# 오류가 난 자리(어느 파일 몇 번째 줄)를 글자로 만드는 도구. 예상 못 한 오류를 로그에 남길 때 쓴다
import traceback

# 웹 주소를 분해해서 http/https인지 확인하는 도구, 그리고 주소를 컴퓨터의 기본 브라우저로 여는 도구 (노트 안의 링크용)
import urllib.parse
import webbrowser

# 여러 일을 동시에 시키는 도구. 캘린더 8개를 한꺼번에 조회하는 데 쓴다.
# Future: "나중에 결과가 들어올 자리". 작업자에게 일을 맡기면 이걸 돌려받고, .result()로 결과를 기다린다
# queue: 작업자들이 할 일을 하나씩 꺼내 가는 줄
import queue
from concurrent.futures import Future

# Google API가 돌려주는 오류(404 등)를 잡기 위해 가져온다
from googleapiclient.errors import HttpError

# Flask 라이브러리에서 필요한 도구들을 가져온다
# jsonify: 파이썬 데이터(리스트, 딕셔너리)를 JSON 글자로 바꿔 돌려주는 도구
# request: 화면이 보낸 요청의 내용(주소 뒤의 값 등)을 꺼내는 도구
from flask import Flask, jsonify, render_template, request

# google_calendar.py에서 만들어둔 함수들을 가져온다
import google_calendar

# 일정을 달 단위로 기억해두고, Google에서 바뀐 게 있는지 확인하는 도구 (event_cache.py)
import event_cache

# 화면 설정값을 settings.json에 읽고 쓰는 함수들
import settings_store
# Obsidian vault의 노트(.md 파일)를 읽고 쓰는 함수들
import notes_store

# 할 일을 studyflow.db에 읽고 쓰는 함수들
import database

# 데이터 폴더와 MCP 연결 파일(connection.json)의 위치
import app_paths

# Flask 앱(서버) 하나를 만든다. __name__은 "이 파일이 어디 있는지" 알려주는 값이다
app = Flask(__name__)

# 오늘의 DB 백업을 남겨 둔다. 표 구조를 바꿀 수 있는 init_db보다 먼저 해야, 구조 변경이 잘못돼도 변경 전 모습이 남는다
database.backup_db()

# 할 일 테이블이 없으면 만든다. 서버가 켜질 때 한 번 실행된다
database.init_db()

# 파일(HTML, JS, CSS)을 고쳤는데 창에는 예전 모습이 남아 있는 일이 없도록 한다.
# no-cache: "저장해둔 파일을 그냥 쓰지 말고, 쓰기 전에 서버에 바뀌었는지 물어봐라"는 뜻이다.
# (안 바뀌었으면 서버가 304로 짧게 답해서 느려지지 않는다)
app.config["TEMPLATES_AUTO_RELOAD"] = True  # HTML 템플릿도 고치면 서버를 껐다 켜지 않아도 다시 읽는다


@app.after_request
def disable_browser_cache(response):
    response.headers["Cache-Control"] = "no-cache"
    return response


# ---------- MCP 연결: 옵시디언(Claudian)의 Claude가 StudyFlow의 할 일과 일정을 보고 바꾸게 하기 ----------
# MCP 서버(mcp_server.py)는 따로 켜지는 작은 프로그램이라서, 켜져 있는 StudyFlow가 어디(주소)에 있는지 알아야 한다.
# StudyFlow 창(pywebview)은 켤 때마다 빈 번호(포트)를 골라 서버를 열기 때문에, 첫 요청이 왔을 때 그 주소를 파일에 적어 둔다.
# main.py가 켤 때만 적는다(WRITE_CONNECTION_FILE). 테스트 서버가 진짜 StudyFlow의 주소를 덮어쓰지 않게 하려는 것이다
app.config.setdefault("WRITE_CONNECTION_FILE", False)
_connection_written = False
_connection_lock = threading.Lock()


def write_connection_file(url):
    """켜져 있는 StudyFlow의 주소를 connection.json에 적는다. 임시 파일에 먼저 쓰고 바꿔치기해서, 반쯤 쓰인 파일을 읽는 일이 없게 한다."""
    path = app_paths.connection_file()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    temp_path = path + ".tmp"
    with open(temp_path, "w", encoding="utf-8") as file:
        json.dump({"url": url, "pid": os.getpid(), "startedAt": datetime.datetime.now().isoformat(timespec="seconds")}, file)
    os.replace(temp_path, path)


@app.before_request
def remember_own_address():
    global _connection_written
    if _connection_written or not app.config["WRITE_CONNECTION_FILE"]:
        return
    with _connection_lock:
        if _connection_written:
            return
        _connection_written = True
        try:
            # request.host_url: 이 요청이 들어온 주소의 앞부분. 예: "http://127.0.0.1:52817/"
            write_connection_file(request.host_url)
        except OSError as error:
            # 적지 못해도 StudyFlow 자체는 멀쩡히 써야 하므로 기록만 남긴다 (Claude 연결만 안 된다)
            print(f"[MCP 연결 파일 쓰기 실패] {error}")


# Claude(MCP 서버)가 할 일이나 계획을 바꾸면 번호(localVersion)를 올린다. 화면은 15초마다 동기화 상태를 물어볼 때 이 번호도 받아서,
# 달라졌으면 오늘 탭과 달력의 할 일을 다시 불러온다. MCP 서버는 요청마다 "X-StudyFlow-Client: mcp" 표시를 붙여 보낸다
_local_change = {"version": 0}
_local_change_lock = threading.Lock()


@app.after_request
def notice_change_from_mcp(response):
    if (request.headers.get("X-StudyFlow-Client") == "mcp" and request.method != "GET"
            and response.status_code < 400):
        with _local_change_lock:
            _local_change["version"] += 1
    return response


# [임시 기록 N36] 닫고 바로 켜면 달력이 안 나오는 문제의 원인을 찾으려고 넣었다. 원인을 찾으면 이 구간과 index.html, main.py의 같은 표시를 지운다.
# 화면 파일 요청이 서버에 왔는지, 어떻게 끝났는지 적는다 (요청이 아예 안 왔는지 구별하려는 것이다)
def n36_log(text):
    print(f"[임시 기록 N36] {time.strftime('%m-%d %H:%M:%S')}.{int(time.time() * 1000) % 1000:03d} {text}")


@app.before_request
def n36_request_began():
    if request.path == "/" or request.path.startswith("/static/"):
        n36_log(f"요청 옴 {request.path}")


@app.after_request
def n36_request_ended(response):
    if request.path == "/" or request.path.startswith("/static/"):
        n36_log(f"응답 {response.status_code} {request.path}")
    return response


@app.route("/api/__client-log", methods=["POST"])
def api_client_log():
    n36_log(f"화면: {str(request.get_json(silent=True))[:3000]}")
    return "", 204


# 로그인 정보(creds)를 준비하는 동안 다른 요청이 끼어들지 못하게 하는 열쇠.
# 동시에 여러 요청이 token.json을 읽고 쓰면 파일이 꼬일 수 있어서 필요하다
_creds_lock = threading.Lock()

# 캘린더 목록을 기억해두는 곳(캐시). 목록은 거의 안 바뀌므로 매번 Google에 묻지 않는다
_calendar_cache = {"data": None, "time": 0}
_calendar_lock = threading.Lock()
CALENDAR_CACHE_SECONDS = 600  # 10분이 지나면 목록을 다시 가져온다

# 일정을 기억해두는 상자. 이미 본 달은 Google에 다시 묻지 않고, 바뀐 게 있을 때만 새로 받는다
event_store = event_cache.EventCache()

# 1분마다 Google에 "바뀐 게 있나?" 묻는다. 폰에서 바꾼 일정이 길어도 1~2분 안에 보이게 하는 주기다
SYNC_INTERVAL_SECONDS = 60

# "#" 다음에 16진수(0-9, a-f) 6글자. 예: #9fc6e7
COLOR_PATTERN = re.compile(r"^#[0-9a-fA-F]{6}$")

class WorkerPool:
    """작업자(스레드) 여러 명을 미리 만들어 두고 일을 나눠 맡기는 묶음. 파이썬의 ThreadPoolExecutor처럼 submit과 map을 쓴다.

    ThreadPoolExecutor를 쓰지 않는 이유(docs/review-2026-11.md의 N25): 그 작업자들은 프로그램이 끝날 때 하던 일을 마칠 때까지
    프로그램을 붙잡아 둔다. Google 확인이 재시도 중이면 창을 닫은 뒤에도 3~4초 더 살아 있어서, 닫고 바로 다시 켜면 그만큼 늦게 떴다.
    이 작업자들은 데몬(daemon) 스레드라서 창을 닫으면 하던 일을 버리고 같이 끝난다.
    버려도 되는 이유: 맡기는 일은 Google에서 읽어 오기이거나, 화면 요청이 결과를 기다리는 일이다. 화면 요청 스레드는 끝까지 기다려
    주므로(데몬이 아님), 그 요청이 기다리는 Google 쓰기는 끝까지 처리된다. 일정 기억 파일 저장은 임시 파일 뒤 바꿔치기라 끊겨도 원래 파일이 남는다."""

    def __init__(self, workers, name):
        self._jobs = queue.SimpleQueue()
        for number in range(workers):
            threading.Thread(target=self._work, name=f"{name}-{number + 1}", daemon=True).start()

    def _work(self):
        while True:
            future, function, args = self._jobs.get()
            if not future.set_running_or_notify_cancel():  # 맡긴 쪽이 그사이 취소했으면 건너뛴다
                continue
            try:
                result = function(*args)
            except BaseException as error:
                future.set_exception(error)  # 오류는 맡긴 쪽의 .result()에서 다시 난다. 작업자는 계속 일한다
            else:
                future.set_result(result)

    def submit(self, function, *args):
        """일을 맡기고 Future(나중에 결과가 들어올 자리)를 돌려받는다."""
        future = Future()
        self._jobs.put((future, function, args))
        return future

    def map(self, function, items):
        """items 하나하나에 function을 동시에 실행하고, 결과를 넣은 순서대로 하나씩 돌려준다."""
        futures = [self.submit(function, item) for item in items]
        return (future.result() for future in futures)


# 일정을 가져오는 작업자(스레드) 8명을 미리 만들어 계속 살려둔다.
# 요청 때마다 새로 만들면 그때마다 Google 연결도 새로 만들어야 해서 느리다
_pool = WorkerPool(8, "일정 작업자")

# 화면이 기다리지 않는 뒤쪽 일(바뀐 게 있는지 확인, 앞뒤 달 미리 받기)을 하는 작업자 2명.
# 위의 8명과 따로 두어서, 뒤쪽 일 때문에 사용자가 누른 동작이 늦어지지 않게 한다
_background_pool = WorkerPool(2, "뒤쪽 작업자")

# 스레드마다 따로 보관하는 저장 공간. 각 작업자가 자기 Google 연결을 여기에 담아둔다
_thread_data = threading.local()


def get_creds():
    """로그인 정보를 돌려준다. 한 번에 한 요청만 들어오도록 열쇠를 쓴다."""
    # with lock: 열쇠를 잡고 이 블록을 실행하고, 끝나면 자동으로 열쇠를 돌려준다
    with _creds_lock:
        return google_calendar.get_credentials()


def google_failure_message(error, internet_message):
    """Google 요청이 실패했을 때 화면에 보여줄 이유를 고른다.
    credentials.json 문제는 그 안내를 그대로 보여주고, 그 밖의 오류는 대부분 인터넷 문제이므로 internet_message를 쓴다.
    (처음 설치한 사람에게 "인터넷 연결을 확인하세요"만 보이면, 파일이 없는 것을 인터넷 탓으로 오해한다)"""
    if isinstance(error, google_calendar.CredentialsProblem):
        return str(error)
    return internet_message


def get_calendar_list():
    """캘린더 목록을 돌려준다. 최근에 가져온 게 있으면 Google에 묻지 않고 그걸 쓴다.
    인터넷이 끊겨서 못 가져오면, 파일에 저장해둔 지난번 목록을 대신 쓴다."""
    with _calendar_lock:
        age = time.time() - _calendar_cache["time"]  # 마지막으로 가져온 지 몇 초 지났는지
        if _calendar_cache["data"] is None or age > CALENDAR_CACHE_SECONDS:
            try:
                service = google_calendar.build_service(get_creds())
                calendars = google_calendar.get_calendars(service)
            except google_calendar.NotConnected:
                # Google을 연결하지 않았다. 지난번 목록(다른 계정일 수도 있다)을 대신 쓰지 않는다
                raise
            except Exception as error:
                # 대신 쓸 지난번 목록이 있으면 그걸 쓰고, 1분 뒤에 다시 시도한다. 아무것도 없으면 오류를 그대로 올린다
                saved = _calendar_cache["data"] or event_store.saved_calendars()
                if saved is None:
                    raise
                print(f"[캘린더 목록] 새로 받지 못해 지난번 목록을 씁니다: {error}")
                if not isinstance(error, HttpError):
                    event_store.mark_offline()
                _calendar_cache["data"] = saved
                _calendar_cache["time"] = time.time() - CALENDAR_CACHE_SECONDS + 60
                return saved
            _calendar_cache["data"] = calendars
            _calendar_cache["time"] = time.time()
            event_store.save_calendars(calendars)  # 인터넷이 끊겼을 때를 위해 파일에도 남겨둔다
            event_store.mark_online()
        return _calendar_cache["data"]


def forget_calendar_list():
    """기억해 둔 캘린더 목록을 오래된 것으로 만든다. 캘린더를 만들거나 뺀 뒤, 다음 요청 때 Google에서 새로 받게 한다."""
    with _calendar_lock:
        _calendar_cache["time"] = 0


def get_thread_service():
    """지금 실행 중인 스레드 전용 Google 연결을 돌려준다. 없으면 한 번 만들고, 이후엔 재사용한다.
    그사이 브라우저로 다시 로그인했으면(login_generation이 바뀜) 옛 로그인 정보로 만든 연결은 버리고 새로 만든다."""
    service = getattr(_thread_data, "service", None)
    if service is None or _thread_data.generation != google_calendar.login_generation:
        # 로그인 정보는 연결을 새로 만들 때만 꺼낸다. (일정이 이미 기억되어 있으면 로그인 정보 없이도 보여줄 수 있다)
        service = google_calendar.build_service(get_creds())
        _thread_data.service = service
        # get_creds 안에서 로그인을 새로 했을 수 있으므로, 번호는 그 뒤에 읽는다
        _thread_data.generation = google_calendar.login_generation
    return service


def can_edit(calendar):
    """이 캘린더에 일정을 쓸 수 있는지 알려준다. accessRole이 owner(소유자)나 writer(편집자)면 쓸 수 있다."""
    return calendar.get("accessRole") in ("owner", "writer")


def fetch_calendar_events(calendar, start, end):
    """캘린더 하나의 일정을 가져와서 FullCalendar 형식의 리스트로 돌려준다."""
    try:
        # 기억해둔 일정이 있으면 그걸 쓰고, 없을 때만 Google에 묻는다 (event_cache.py).
        # get_thread_service를 함수 그대로 넘기는 이유: Google 연결(service)은 여러 스레드가 함께 쓰면 SSL 오류가 나서,
        # 실제로 Google에 묻는 순간에 "그 스레드 전용 연결"을 꺼내 쓰게 하려는 것이다
        events = event_store.events_in_range(calendar["id"], start, end, get_thread_service)
    except HttpError as error:
        # 캘린더 하나가 오류(예: 404)를 내도 전체가 실패하지 않게, 그 캘린더만 건너뛴다
        print(f"[건너뜀] '{calendar['summary']}' 캘린더의 일정을 못 가져왔습니다: {error.resp.status}")
        return []

    color = calendar.get("backgroundColor", "#3788d8")  # 일정 색 = 캘린더 색
    editable = can_edit(calendar)
    # 기억해둔 일정에는 id, 제목, 시작, 끝만 있다. 캘린더에 따라 정해지는 값들을 보낼 때 붙인다
    return [{
        **event,
        "color": color,
        "calendarId": calendar["id"],  # 나중에 체크박스로 캘린더별 숨기기에 쓴다
        "editable": editable,  # False면 FullCalendar가 드래그를 막아준다
        "canEdit": editable,  # 클릭했을 때 수정 창을 열어도 되는지 app.js가 확인하는 용도
    } for event in events]


def prefetch_one(calendar_id, months):
    """일정을 미리 받아서 기억해둔다. 뒤에서 하는 일이라 실패해도 화면에는 알리지 않는다."""
    try:
        event_store.load_months(calendar_id, months, get_thread_service)
    except Exception as error:
        # 인터넷 문제, Google의 거절, 로그인 문제는 조용히 넘어간다 (화면이 그 달을 열 때 다시 받고, 그때 이유를 보여준다).
        # 그 밖의 오류는 프로그램 문제일 수 있어서 원인을 알 수 있게 로그에 한 번 남긴다
        if not (google_calendar.is_offline_error(error) or isinstance(error, (HttpError, google_calendar.CredentialsProblem))):
            report_unexpected("일정 미리 받기", error)


def prefetch_neighbors(calendars, months):
    """보고 있는 기간의 바로 앞 달과 뒤 달을 뒤에서 미리 받아둔다. 다음에 달을 넘길 때 바로 보이게 하려는 것이다."""
    if not months or not event_store.online:
        return
    targets = [event_cache.previous_month(*months[0]), event_cache.next_month(*months[-1])]
    for calendar in calendars:
        for target in targets:
            if not event_store.has_fresh(calendar["id"], target):
                _background_pool.submit(prefetch_one, calendar["id"], [target])


def warm_up():
    """프로그램을 켤 때 미리 로그인, 캘린더 목록, 작업자 8명의 Google 연결을 준비해둔다.
    이걸 안 하면 처음 달력을 열 때 이 준비 때문에 약 3초가 걸린다."""
    try:
        calendars = get_calendar_list()
        if not calendars:
            return

        today = datetime.date.today()
        tomorrow = today + datetime.timedelta(days=1)
        # Barrier: 작업자 8명이 모두 모일 때까지 서로 기다리게 하는 장치.
        # 이게 없으면 빠른 작업자 한 명이 일을 몰아서 해버려서, 나머지 작업자의 연결은 준비되지 않는다
        barrier = threading.Barrier(8)

        def prepare(i):
            barrier.wait()  # 8명이 모두 도착할 때까지 기다린다
            # 연결은 실제로 요청을 한 번 보내봐야 완성된다. 오늘 하루치 일정을 가볍게 조회한다
            service = get_thread_service()
            calendar = calendars[i % len(calendars)]
            google_calendar.get_events(service, calendar["id"], today, tomorrow)

        # list(...): map은 결과를 꺼내야 실제로 끝까지 실행되므로 리스트로 만들어 기다린다
        list(_pool.map(prepare, range(8)))
    except google_calendar.NotConnected:
        pass  # Google을 연결하지 않고 쓰는 중이다. 준비할 것이 없다
    except Exception as error:
        # 준비에 실패해도 프로그램은 계속 돈다. 그냥 첫 로딩이 느려질 뿐이다
        print(f"[준비 실패] 미리 연결하지 못했습니다: {error}")


# ---------- 자동 동기화 ----------

# 같은 오류 메시지를 1분마다 반복해서 찍지 않으려고, 이미 알린 (캘린더, 오류 번호)를 기억해둔다
_reported_errors = set()


def report_unexpected(where, error):
    """예상하지 못한 오류(프로그램 문제일 수 있다)를 오류가 난 자리(traceback)와 함께 로그(studyflow.log)에 남긴다.
    같은 곳의 같은 오류는 한 번만 남겨서, 1분마다 같은 내용이 쌓이지 않게 한다. except 블록 안에서 불러야 자리가 찍힌다."""
    marker = (where, type(error).__name__, str(error))
    if marker in _reported_errors:
        return
    _reported_errors.add(marker)
    print(f"[예상 밖 오류] {where}: {type(error).__name__}: {error}\n{traceback.format_exc()}")


def check_one(calendar):
    """캘린더 하나에 "마지막으로 확인한 뒤 바뀐 게 있나?" 묻고 결과를 글자로 돌려준다.
    "changed"(바뀜), "same"(그대로), "skipped"(바뀐 것을 확인할 수 없는 캘린더라 묻지 않음),
    "offline"(인터넷 문제), "error"(Google이 거절, 로그인 필요, 그 밖의 오류)"""
    try:
        changed = event_store.check_calendar(calendar["id"], get_thread_service)
        if changed is None:
            return "skipped"
        return "changed" if changed else "same"
    except HttpError as error:
        marker = (calendar["id"], error.resp.status)
        if marker not in _reported_errors:
            _reported_errors.add(marker)
            print(f"[동기화 건너뜀] '{calendar['summary']}' 캘린더를 확인하지 못했습니다: {error.resp.status}")
        return "error"
    except google_calendar.CredentialsProblem:
        # 다시 로그인해야 한다. 화면 위쪽의 동기화 표시가 로그인 안내를 보여준다 (/api/sync-status의 login)
        return "error"
    except Exception as error:
        if google_calendar.is_offline_error(error):
            # 인터넷 문제다. 상태 표시는 아래 run_sync_cycle에서 한 번에 처리한다
            return "offline"
        # 그 밖의 오류는 프로그램 문제일 수 있다. 예전에는 로그 없이 "오프라인"으로만 보여서 원인을 알 수 없었다
        report_unexpected(f"동기화 확인 '{calendar['summary']}'", error)
        return "error"


def run_sync_cycle():
    """모든 캘린더를 한 번 확인한다. 다른 곳(폰 등)에서 바뀐 게 있으면 화면이 알아차리도록 알린다.
    어떤 오류가 나도 예외를 던지지 않는다. (반복 작업이 중간에 멈추면 안 되므로)"""
    try:
        calendars = get_calendar_list()
        # 작업자 2명이 캘린더들을 나눠서 확인한다
        outcomes = list(_background_pool.map(check_one, calendars))
    except google_calendar.NotConnected:
        return  # Google을 연결하지 않았다. 확인할 것이 없고, "오프라인"으로 표시하지도 않는다
    except Exception as error:
        print(f"[동기화 실패] {error}")
        event_store.mark_offline()
        return

    if "changed" in outcomes:
        event_store.bump_version()
    if "changed" in outcomes or "same" in outcomes:
        event_store.mark_synced()
    elif "offline" in outcomes:
        event_store.mark_offline()
    event_store.save(force=True)


def prefetch_around_today():
    """이번 달과 앞뒤 달의 일정을 미리 받아둔다. 프로그램을 켠 직후 달을 넘겨도 바로 보이게 하려는 것이다."""
    today = datetime.date.today()
    this_month = (today.year, today.month)
    months = [event_cache.previous_month(*this_month), this_month, event_cache.next_month(*this_month)]
    try:
        for calendar in get_calendar_list():
            _background_pool.submit(prefetch_one, calendar["id"], months)
    except google_calendar.NotConnected:
        pass
    except Exception as error:
        print(f"[미리 받기 실패] {error}")


def sync_loop():
    """1분마다 run_sync_cycle을 되풀이한다. 프로그램이 켜져 있는 동안 계속 돈다."""
    first = True
    while True:
        try:
            run_sync_cycle()
            # 프로그램을 켜 둔 채 날짜가 바뀌면 그날의 백업도 만든다. 오늘 것이 이미 있으면 파일이 있는지만 보고 바로 돌아온다
            database.backup_db()
            if first:
                first = False
                prefetch_around_today()
        except Exception as error:
            # 위의 일 중 하나에서 예상 못 한 오류가 나도 이 반복은 멈추면 안 된다.
            # 멈추면 자동 동기화와 하루 한 번 DB 백업이 아무 표시 없이 끊긴다. 로그에 남기고 1분 뒤 다시 한다
            report_unexpected("자동 동기화", error)
        time.sleep(SYNC_INTERVAL_SECONDS)


def start_background_tasks():
    """프로그램을 켤 때 뒤에서 할 일 두 가지를 시작한다. 창이 뜨는 것을 막지 않는다.
    daemon=True: 창을 닫으면 이 작업이 남아 있어도 프로그램이 같이 끝나게 한다"""
    threading.Thread(target=warm_up, daemon=True).start()
    threading.Thread(target=sync_loop, daemon=True).start()


# 누군가 주소 "/"(맨 첫 페이지)로 접속하면 바로 아래 함수를 실행해라
@app.route("/")
def index():
    # templates 폴더의 index.html을 읽어서 돌려준다. 그 내용이 브라우저 화면에 표시된다
    return render_template("index.html")


# 주소 "/api/calendars"로 요청이 오면 캘린더 목록을 JSON으로 돌려준다
@app.route("/api/calendars")
def api_calendars():
    try:
        calendars = get_calendar_list()
    except google_calendar.NotConnected:
        return jsonify([])  # Google 없이 쓰는 중. 캘린더가 없는 것으로 보여준다 (화면이 "연결하기" 안내를 띄운다)
    except Exception as error:
        print(f"[캘린더 목록 실패] {error}")
        return jsonify({"error": google_failure_message(error, "캘린더 목록을 불러오지 못했습니다. 인터넷 연결을 확인하세요.")}), 502

    # Google이 주는 정보는 너무 많으므로, 화면에 필요한 것만 골라서 새 리스트로 만든다
    result = []
    for calendar in calendars:
        result.append({
            "id": calendar["id"],  # 캘린더 고유 번호
            "name": calendar["summary"],  # 캘린더 이름
            "color": calendar.get("backgroundColor", "#3788d8"),  # Google에서 정한 색. 없으면 기본 파랑
            "canEdit": can_edit(calendar),  # 일정을 추가/수정할 수 있는 캘린더인가 (공휴일 캘린더 등은 False)
            "primary": calendar.get("primary", False),  # 내 기본 캘린더인가
            "owner": calendar.get("accessRole") == "owner",  # 내가 소유한 캘린더인가 (소유한 것만 완전히 지울 수 있다)
        })
    return jsonify(result)


# 캘린더 만들기 (POST): {"name": "스터디", "color": "#4a7cff"(없어도 됨)}. Google에 새 보조 캘린더를 만든다 (내 폰과 웹에도 똑같이 생긴다)
MAX_CALENDAR_NAME = 100


@app.route("/api/calendars", methods=["POST"])
def api_create_calendar():
    data = request.get_json(silent=True) or {}
    name = str(data.get("name", "")).strip()
    if not name:
        return jsonify({"error": "캘린더 이름을 입력하세요."}), 400
    if len(name) > MAX_CALENDAR_NAME:
        return jsonify({"error": f"캘린더 이름은 {MAX_CALENDAR_NAME}글자 이하여야 합니다."}), 400
    color = data.get("color")
    if color is not None and (not isinstance(color, str) or not COLOR_PATTERN.match(color)):
        return jsonify({"error": "색은 #rrggbb 형식이어야 합니다."}), 400

    # 새 캘린더의 시간대는 내 기본 캘린더와 같게 한다. 목록을 못 가져와도 만들기는 계속한다(Google이 정한다)
    time_zone = None
    try:
        for existing in get_calendar_list():
            if existing.get("primary"):
                time_zone = existing.get("timeZone")
    except Exception:
        pass

    created = []
    error_response = run_google_write("캘린더를 만들지 못했습니다.", lambda service: created.append(
        google_calendar.create_calendar(service, name, time_zone)
    ))
    if error_response:
        return error_response

    calendar_id = created[0]["id"]
    # "StudyFlow가 만든 캘린더" 표시를 서버가 바로 적는다. 화면에 맡기면 그 저장이 실패하거나 앱이 꺼졌을 때
    # 이 캘린더를 StudyFlow에서 "삭제"할 수 없게 된다. 적지 못해도 캘린더는 만들어졌으니 오류로 돌려주지 않는다
    try:
        settings_store.add_created_calendar(calendar_id)
    except (settings_store.SettingsUnreadable, OSError) as error:
        print(f"[만든 캘린더 기록 실패] {calendar_id}: {error}")
    forget_calendar_list()  # 목록이 바뀌었으니 다음에 Google에서 새로 받는다
    if color:
        # 색은 덤이다. 실패해도 캘린더는 만들어졌으므로 오류로 돌려주지 않는다 (Google이 정한 색으로 남는다)
        run_google_write("캘린더 색을 바꾸지 못했습니다.", lambda service: google_calendar.set_calendar_color(service, calendar_id, color.lower()))
        forget_calendar_list()
    return jsonify({"id": calendar_id, "name": name}), 201


# 캘린더 지우기 (DELETE): ?calendarId=...&mode=delete 또는 mode=unsubscribe
#   delete: Google에서 캘린더를 완전히 지운다(일정도 모두). StudyFlow가 만든 캘린더만 가능하다
#   unsubscribe: 내 캘린더 목록에서만 뺀다. 캘린더와 일정은 그대로 남는다
# 캘린더 id에는 @, # 같은 글자가 있어서 주소 경로가 아니라 ?뒤의 값으로 받는다 (일정 지우기와 같다)
@app.route("/api/calendars", methods=["DELETE"])
def api_delete_calendar():
    calendar_id = request.args.get("calendarId", "")
    mode = request.args.get("mode", "")
    if not calendar_id:
        return jsonify({"error": "'calendarId' 값이 없습니다."}), 400
    if mode not in ("delete", "unsubscribe"):
        return jsonify({"error": "'mode'는 delete 또는 unsubscribe여야 합니다."}), 400

    try:
        target = next((c for c in get_calendar_list() if c["id"] == calendar_id), None)
    except Exception as error:
        print(f"[캘린더 목록 실패] {error}")
        return jsonify({"error": google_failure_message(error, "캘린더 목록을 불러오지 못했습니다. 인터넷 연결을 확인하세요.")}), 502
    if target is None:
        return jsonify({"error": "그 캘린더를 찾을 수 없습니다."}), 404
    if target.get("primary"):
        return jsonify({"error": "내 기본 캘린더는 지울 수 없습니다."}), 400
    if mode == "delete" and target.get("accessRole") != "owner":
        return jsonify({"error": "내가 소유한 캘린더만 지울 수 있습니다. 다른 캘린더는 목록에서 뺄 수 있습니다."}), 400

    if mode == "delete":
        error_response = run_google_write(
            "캘린더를 지우지 못했습니다. StudyFlow가 만든 캘린더만 지울 수 있습니다.",
            lambda service: google_calendar.delete_calendar(service, calendar_id),
        )
    else:
        error_response = run_google_write(
            "캘린더를 목록에서 빼지 못했습니다.",
            lambda service: google_calendar.unsubscribe_calendar(service, calendar_id),
        )
    if error_response:
        return error_response

    # 기억해 둔 목록에서도 바로 뺀다. 안 그러면 최대 10분 동안 지운 캘린더의 일정을 계속 불러오려 한다
    with _calendar_lock:
        if _calendar_cache["data"] is not None:
            _calendar_cache["data"] = [c for c in _calendar_cache["data"] if c["id"] != calendar_id]
            event_store.save_calendars(_calendar_cache["data"])
    return jsonify({"ok": True})


# 주소 "/api/events"로 요청이 오면 일정들을 JSON으로 돌려준다
# FullCalendar는 보이는 기간을 주소 뒤에 붙여서 보낸다. 예: /api/events?start=2026-10-01&end=2026-11-01
@app.route("/api/events")
def api_events():
    # request.args: 주소의 "?" 뒤에 붙은 값들. 거기서 start, end를 꺼낸다
    # FullCalendar는 "2026-10-01T00:00:00+09:00" 같은 긴 글자를 보내므로,
    # 앞 10글자("2026-10-01")만 잘라서 날짜(date)로 바꾼다
    start = datetime.date.fromisoformat(request.args["start"][:10])
    end = datetime.date.fromisoformat(request.args["end"][:10])

    try:
        # 캘린더 목록은 요청 하나당 한 번만 준비한다
        calendars = get_calendar_list()

        # 모든 캘린더를 작업자들에게 나눠줘서 동시에 조회한다.
        # 하나씩 기다리면 (0.3초 × 8개) 걸리던 것이 가장 느린 하나만큼(약 0.3초)으로 줄어든다
        # _pool.map: 캘린더마다 fetch_calendar_events를 실행하고, 결과를 캘린더 순서대로 모아준다
        # (기억해둔 일정이 있으면 Google에 묻지 않으므로 훨씬 빠르다)
        per_calendar = list(_pool.map(
            lambda calendar: fetch_calendar_events(calendar, start, end),
            calendars,
        ))
    except google_calendar.NotConnected:
        return jsonify([])  # Google 없이 쓰는 중. 일정이 없는 달력(할 일만 보이는 달력)이 된다
    except Exception as error:
        # 인터넷이 끊겼고 기억해둔 일정도 없는 경우 등. 화면이 이유를 보여줄 수 있게 알려준다
        print(f"[일정 불러오기 실패] {error}")
        return jsonify({"error": google_failure_message(error, "Google Calendar에서 일정을 불러오지 못했습니다. 인터넷 연결을 확인하세요.")}), 502

    # [[A의 일정들], [B의 일정들], ...] 형태를 [A의 일정, ..., B의 일정, ...]로 한 줄로 펼친다
    result = [event for events in per_calendar for event in events]

    # 응답을 돌려준 뒤 쓸 수 있도록, 앞뒤 달은 뒤에서 미리 받아둔다
    prefetch_neighbors(calendars, event_cache.months_between(start, end))
    return jsonify(result)


# 동기화 상태: 화면이 15초마다 물어본다. version이 달라졌으면 다른 곳에서 일정이 바뀐 것이니 화면이 일정을 다시 불러온다.
# lastSync는 마지막으로 동기화에 성공한 시각(초 단위 숫자), online이 False면 지금 Google에 연결할 수 없는 상태다.
# login이 "waiting"이면 브라우저 로그인 창을 기다리는 중, "needed"면 다시 로그인해야 한다(이유는 loginMessage)
def sync_status():
    status = event_store.status()
    status["login"], status["loginMessage"] = google_calendar.login_status()
    # Google과 상관없는 번호: Claude(MCP)가 할 일을 바꿀 때마다 올라간다 (위의 notice_change_from_mcp)
    with _local_change_lock:
        status["localVersion"] = _local_change["version"]
    return status


@app.route("/api/sync-status")
def api_sync_status():
    return jsonify(sync_status())


# 새로고침 버튼: 기억해둔 일정을 모두 "오래된 일정"으로 만들어서, 화면이 일정을 Google에서 새로 받게 한다.
# 인터넷이 끊겨 있으면 기억해둔 일정을 그대로 두고 상태만 알려준다 (지우면 보여줄 것이 사라지기 때문)
@app.route("/api/refresh", methods=["POST"])
def api_refresh():
    google_calendar.allow_login_again()  # 지난번 로그인 창을 끝내지 않았다면, 이번에는 로그인 창을 다시 연다
    _calendar_cache["time"] = 0  # 캘린더 목록(색, 새로 생긴 캘린더)도 다시 받게 한다
    run_sync_cycle()  # 지금 연결이 되는지, 바뀐 게 있는지 확인한다
    if event_store.online:
        try:
            event_store.invalidate_all([calendar["id"] for calendar in get_calendar_list()])
        except Exception as error:
            print(f"[새로고침 실패] {error}")
    return jsonify(sync_status())


# ---------- Google 계정 연결 (설정 탭의 "Google Calendar" 칸) ----------
# Google 없이도 StudyFlow를 모두 쓸 수 있다. 연결은 사용자가 [연결하기]를 누를 때만 하고, 켤 때 로그인 창을 저절로 열지 않는다.
# 연결에 필요한 것 두 가지:
#   1) 앱 신분증(credentials.json): Google Cloud Console에서 한 번 만든다. 화면에서 파일을 고르면 데이터 폴더에 저장한다.
#      exe를 만들 때 프로젝트 폴더에 있으면 exe 안에 묶여서(StudyFlow.spec) 고를 필요가 없다
#   2) 로그인(token.json): [연결하기]를 누르면 브라우저가 열리고, 허용하면 저장된다
CLIENT_FILE_MAX_BYTES = 20000  # credentials.json은 1KB 정도다. 엉뚱한 큰 파일을 고른 경우를 막는다


def google_status():
    """설정 탭에 보여줄 Google 연결 상태.
    state: "disconnected"(연결 안 함), "waiting"(브라우저 로그인을 기다리는 중), "needed"(다시 로그인해야 함), "connected"(연결됨)
    clientSource: 앱 신분증이 어디 있는지 ("file" 내가 고른 파일 / "bundled" exe에 묶인 것 / None 없음)
    account: 연결된 계정(기본 캘린더의 id가 곧 Gmail 주소다). 아직 캘린더 목록을 못 받았으면 None"""
    state, message = google_calendar.login_status()
    account = None
    with _calendar_lock:
        for calendar in _calendar_cache["data"] or event_store.saved_calendars() or []:
            if calendar.get("primary"):
                account = calendar["id"]
    if state == "disconnected" and _connect_error["message"]:
        message = _connect_error["message"]  # 연결하려다 로그인 전에 실패했다 (예: 깨진 credentials.json)
    return {
        "state": state or "connected",
        "message": message,
        "clientSource": google_calendar.client_source(),
        "account": account if google_calendar.is_connected() else None,
    }


@app.route("/api/google/status")
def api_google_status():
    return jsonify(google_status())


# 앱 신분증 파일 저장: 화면이 고른 파일의 내용을 글자로 보낸다 {"content": "..."}
@app.route("/api/google/client-file", methods=["POST"])
def api_google_client_file():
    data = request.get_json(silent=True)
    content = data.get("content") if isinstance(data, dict) else None
    if not isinstance(content, str) or not content.strip():
        return jsonify({"error": "파일 내용이 비어 있습니다."}), 400
    if len(content.encode("utf-8")) > CLIENT_FILE_MAX_BYTES:
        return jsonify({"error": "credentials.json이 아닌 것 같습니다 (파일이 너무 큽니다)."}), 400
    try:
        google_calendar.save_client_file(content)
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except OSError as error:
        return jsonify({"error": f"파일을 저장하지 못했습니다: {error}"}), 500
    return jsonify(google_status())


# 마지막 [연결하기]가 로그인 전에 실패한 이유 (예: 깨진 credentials.json). 설정 탭에 보여 준다. 다시 누르면 지운다
_connect_error = {"message": ""}


def connect_in_background():
    """[연결하기]를 누른 뒤 뒤에서 하는 일: 브라우저 로그인 → 캘린더 목록 받기 → 작업자들의 연결 준비.
    로그인은 사용자가 브라우저에서 끝낼 때까지(최대 3분) 기다리므로 화면 요청 안에서 하지 않는다.
    화면은 2초마다 상태를 물어서 로그인이 끝난 것을 보고 캘린더와 일정을 다시 불러온다"""
    try:
        get_creds()  # 브라우저 로그인. 실패하면 이유를 남긴다 (warm_up은 오류를 삼키므로 로그인만 먼저 따로 한다)
    except google_calendar.CredentialsProblem as error:
        _connect_error["message"] = str(error)
        return
    except Exception as error:
        _connect_error["message"] = f"로그인하지 못했습니다: {error}"
        report_unexpected("Google 연결", error)
        return
    try:
        warm_up()
        prefetch_around_today()
    except Exception as error:
        report_unexpected("Google 연결", error)


@app.route("/api/google/connect", methods=["POST"])
def api_google_connect():
    status = google_status()
    if status["state"] == "waiting":
        return jsonify({"error": "이미 브라우저에서 로그인을 기다리는 중입니다. 열린 브라우저 창을 확인하세요."}), 409
    if status["clientSource"] is None:
        return jsonify({"error": google_calendar.CREDENTIALS_MISSING_MESSAGE}), 400
    google_calendar.request_login()
    _connect_error["message"] = ""
    with _calendar_lock:
        _calendar_cache["time"] = 0  # 새로 로그인한 계정의 캘린더 목록을 받게 한다
    threading.Thread(target=connect_in_background, daemon=True).start()
    # 뒤에서 로그인 창을 막 여는 중이라 아직 "기다리는 중"으로 바뀌기 전일 수 있다. 화면이 곧바로 자주 묻기 시작하도록 "waiting"으로 알린다
    return jsonify({**google_status(), "state": "waiting", "message": ""})


# 연결 끊기: Google에 로그인 취소를 알리고 token.json을 지운다. 기억해 둔 일정(events_cache.json)도 지운다.
# 할 일, 프로젝트, 시간표, 노트는 내 컴퓨터에 있으므로 그대로다. Google에 있는 일정도 그대로다(지우는 것이 아니라 연결만 끊는다)
@app.route("/api/google/disconnect", methods=["POST"])
def api_google_disconnect():
    if google_status()["state"] == "waiting":
        return jsonify({"error": "로그인을 기다리는 중에는 끊을 수 없습니다. 브라우저 창을 닫고 잠시 뒤 다시 시도하세요."}), 409
    with _creds_lock:  # 로그인 정보를 쓰는 중인 요청이 끝난 뒤에 지운다
        revoked = google_calendar.disconnect()
    _connect_error["message"] = ""
    with _calendar_lock:
        _calendar_cache["data"] = None
        _calendar_cache["time"] = 0
    event_store.forget_everything()
    return jsonify({**google_status(), "revoked": revoked})


def missing_key(data, keys):
    """data에 없는 키가 있으면 '요청이 잘못됐다'는 뜻의 400 응답을 만들어 돌려준다. 다 있으면 None."""
    for key in keys:
        if key not in data:
            return jsonify({"error": f"'{key}' 값이 없습니다."}), 400
    return None


def run_google_write(failure_message, operation):
    """Google에 쓰는 일(일정 쓰기, 캘린더 만들기/지우기/색 변경)을 작업자 스레드에서 실행한다.
    성공하면 None, 실패하면 화면에 보여줄 오류 응답을 돌려준다.
    failure_message: 실패했을 때 화면에 보여줄 문장 (예: "일정을 추가하지 못했습니다.")
    operation: service를 받아서 Google 요청을 보내는 함수
    일정을 쓸 때는 이 함수 대신 아래 write_event를 쓴다 (일정 기억까지 맞춰 준다)"""

    def job():
        # 작업자 스레드 안에서 실행되므로, 그 스레드 전용 Google 연결을 쓴다
        return operation(get_thread_service())

    try:
        # _pool.submit(...).result(): 작업자 한 명에게 일을 시키고 끝날 때까지 기다린다
        _pool.submit(job).result()
    except HttpError as error:
        # Google이 거절했을 때(권한 없음, 잘못된 값 등). 화면이 오류를 보여줄 수 있게 이유를 담아 보낸다
        print(f"[Google 쓰기 실패] {failure_message} {error}")
        message = f"Google에 {failure_message}"
        if error.resp.status == 403:
            # 403: 권한이 없다는 뜻. 읽기 전용 캘린더이거나, 로그인할 때 받은 권한이 모자란 경우다
            message += " (권한이 부족합니다. 프로그램을 껐다 켜서 Google 로그인을 다시 해보세요.)"
        return jsonify({"error": message}), 502
    except Exception as error:
        # HttpError가 아닌 오류는 대부분 인터넷 문제다 (연결 끊김, 시간 초과 등)
        print(f"[Google 쓰기 실패] {failure_message} {error}")
        return jsonify({"error": f"Google에 {failure_message} ({google_failure_message(error, '인터넷 연결을 확인하세요.')})"}), 502
    # Google 쓰기가 성공했으니 인터넷이 된다. 다음 1분 확인을 기다리지 않고 바로 온라인으로 표시한다.
    # 안 그러면 인터넷이 막 돌아온 순간 서버가 Google에 묻지 않고 옛 기억을 돌려줘서, 방금 만든 일정이 화면에서 사라진다 (docs/review-2026-11.md의 N35)
    event_store.mark_online()
    return None


def write_event(failure_message, calendar_ids, event_id, operation, remember):
    """일정 하나를 Google에 쓰고(추가/수정/옮기기/삭제), 그 결과를 일정 기억에 바로 반영한다.
    성공하면 None, 실패하면 화면에 보여줄 오류 응답을 돌려준다.
    calendar_ids: 이 쓰기로 바뀌는 캘린더들(옮기기는 둘), event_id: 쓰는 일정의 번호
    operation: service를 받아서 Google 요청을 보내고, Google이 돌려준 결과를 돌려주는 함수
    remember: 그 결과를 받아서 일정 기억에 반영하는 함수 (event_store.remember_written / remember_deleted)

    예전에는 쓴 캘린더의 기억을 통째로 "오래된 일정"으로 만들어서, 다음에 그 캘린더를 Google에서 다시 받느라 약 1초가 더 걸렸다
    (docs/review-2026-11.md의 N26). 끌어서 옮긴 뒤 붙여넣기처럼 쓰기가 이어지면 매번 그랬다."""
    # 보내기 전에 "이 번호는 StudyFlow가 쓰는 일정"이라고 적어 둔다. 그래야 그사이 돈 변경 확인이 이 일정을 다른 곳의 변화로 오해하지 않는다
    for calendar_id in calendar_ids:
        event_store.expect_own_write(calendar_id, event_id)
    result = []  # Google이 돌려준 결과가 여기 담긴다
    error_response = run_google_write(failure_message, lambda service: result.append(operation(service)))
    if error_response:
        for calendar_id in calendar_ids:
            event_store.forget_own_write(calendar_id, event_id)
        return error_response
    for calendar_id in calendar_ids:
        event_store.own_write_done(calendar_id, event_id)

    # 화면이 곧바로 다시 불러오므로, 응답을 보내기 전에 기억을 맞춰 둔다.
    # 맞추지 못하면(예상 밖의 모양) 예전처럼 그 캘린더들을 오래된 것으로 만들어서 Google에서 새로 받게 한다
    try:
        remember(result[0])
    except Exception as error:
        report_unexpected("쓴 일정을 기억에 반영하기", error)
        event_store.invalidate_all(calendar_ids)
    for calendar_id in calendar_ids:
        # 이 변화를 "다른 곳에서 바뀐 것"으로 오해하지 않도록, 뒤에서 책갈피(syncToken)를 앞으로 옮겨둔다
        _background_pool.submit(event_store.absorb_own_write, calendar_id, get_thread_service)
    return None


# 일정 메모(Google Calendar의 "설명" 칸)의 최대 글자 수. Google의 한도(8192자)보다 조금 작게 잡았다
EVENT_DESCRIPTION_MAX = 8000

# Google이 받는 일정 번호 모양: 영문 소문자 a~v와 숫자(base32hex), 5~1024글자
EVENT_ID_PATTERN = re.compile(r"^[a-v0-9]{5,1024}$")


def read_description(data):
    """요청에서 일정 메모(description)를 꺼낸다. (메모, 오류 응답)을 돌려준다.
    메모를 안 보냈으면 (None, None)이다. None은 "메모는 건드리지 않는다"는 뜻이고, 빈 글자("")는 "메모를 지운다"는 뜻이다."""
    description = data.get("description")
    if description is None:
        return None, None
    if not isinstance(description, str):
        return None, (jsonify({"error": "'description'은 글자여야 합니다."}), 400)
    if len(description) > EVENT_DESCRIPTION_MAX:
        return None, (jsonify({"error": f"메모는 {EVENT_DESCRIPTION_MAX}자까지 쓸 수 있습니다."}), 400)
    return description, None


# 같은 주소 "/api/events"라도 POST 요청이 오면 "일정 새로 만들기"로 처리한다.
# GET은 가져오기, POST는 만들기. 메서드가 다르면 같은 주소로도 서로 다른 함수가 실행된다
@app.route("/api/events", methods=["POST"])
def api_create_event():
    # request.get_json(): 화면이 body에 담아 보낸 JSON 글자를 파이썬 딕셔너리로 바꿔 꺼낸다
    data = request.get_json()
    error_response = missing_key(data, ("calendarId", "title", "allDay", "start", "end"))
    if error_response:
        return error_response
    description, error_response = read_description(data)
    if error_response:
        return error_response

    calendar_id = data["calendarId"]
    # 일정 번호. 화면이 저장을 기다리지 않고 일정을 먼저 그릴 때는 화면이 번호를 정해 보낸다(같은 번호로 이어받으려고).
    # 안 보내면 여기서 정한다. 보내기 전에 번호를 알아야 "StudyFlow가 쓰는 일정"으로 적어 둘 수 있다 (write_event)
    event_id = data.get("id") or google_calendar.new_event_id()
    if not isinstance(event_id, str) or not EVENT_ID_PATTERN.match(event_id):
        return jsonify({"error": "'id'는 영문 소문자(a~v)와 숫자 5~1024글자여야 합니다."}), 400
    error_response = write_event("일정을 추가하지 못했습니다.", [calendar_id], event_id, lambda service: google_calendar.create_event(
        service, calendar_id, data["title"], data["allDay"], data["start"], data["end"], description, event_id
    ), lambda created: event_store.remember_written(calendar_id, created))
    if error_response:
        return error_response

    # 201: "새로 만들어졌다"는 뜻의 성공 번호
    return jsonify({"ok": True}), 201


# 주소에 일정 번호가 붙은 "/api/events/<event_id>"는 일정 하나를 가리킨다.
# <event_id> 자리에 온 글자가 함수의 event_id 값으로 들어온다.
# PATCH: 일정의 일부(제목, 시간, 메모)만 고친다. 안 보낸 것은 그대로 둔다 (드래그할 때는 시간만, 메모를 고칠 때는 메모만 온다).
# 시간은 allDay, start, end 세 개가 함께 와야 한다
@app.route("/api/events/<event_id>", methods=["PATCH"])
def api_update_event(event_id):
    data = request.get_json()
    error_response = missing_key(data, ("calendarId",))
    if error_response:
        return error_response
    has_time = any(key in data for key in ("allDay", "start", "end"))
    if has_time:
        error_response = missing_key(data, ("allDay", "start", "end"))
        if error_response:
            return error_response
    description, error_response = read_description(data)
    if error_response:
        return error_response
    if not has_time and description is None and data.get("title") is None:
        return jsonify({"error": "고칠 내용이 없습니다."}), 400

    # destinationCalendarId가 있고 지금 캘린더와 다르면, 내용을 고친 뒤 일정을 그 캘린더로 옮긴다
    destination = data.get("destinationCalendarId")
    if destination == data["calendarId"]:
        destination = None
    if destination is not None:
        try:
            target = next((c for c in get_calendar_list() if c["id"] == destination), None)
        except Exception as error:
            print(f"[캘린더 목록 실패] {error}")
            return jsonify({"error": google_failure_message(error, "캘린더 목록을 불러오지 못했습니다. 인터넷 연결을 확인하세요.")}), 502
        # 옮겨 갈 캘린더가 없거나 일정을 쓸 수 없는 캘린더(공휴일 등)이면, 아무것도 고치기 전에 거절한다
        if target is None or not can_edit(target):
            return jsonify({"error": "그 캘린더로는 일정을 옮길 수 없습니다."}), 400

    calendar_id = data["calendarId"]
    error_response = write_event("일정을 수정하지 못했습니다.", [calendar_id], event_id, lambda service: google_calendar.update_event(
        service, calendar_id, event_id, data.get("allDay"), data.get("start"), data.get("end"),
        title=data.get("title"), description=description,
    ), lambda updated: event_store.remember_written(calendar_id, updated))
    if error_response:
        return error_response

    if destination is not None:
        def remember_moved(moved):
            # 원래 캘린더에서는 빠지고, 옮긴 캘린더에 생긴다 (일정 번호는 그대로)
            event_store.remember_deleted(calendar_id, event_id)
            event_store.remember_written(destination, moved)

        error_response = write_event(
            "일정 내용은 저장했지만 캘린더를 옮기지 못했습니다. (반복 일정의 일부처럼 다른 캘린더로 옮길 수 없는 일정도 있습니다.)",
            [calendar_id, destination], event_id,
            lambda service: google_calendar.move_event(service, calendar_id, event_id, destination),
            remember_moved,
        )
        if error_response:
            return error_response

    return jsonify({"ok": True})


# DELETE: 일정을 지운다. 어느 캘린더의 일정인지는 주소 뒤(?calendarId=...)로 받는다
@app.route("/api/events/<event_id>", methods=["DELETE"])
def api_delete_event(event_id):
    calendar_id = request.args.get("calendarId")
    if not calendar_id:
        return jsonify({"error": "'calendarId' 값이 없습니다."}), 400

    error_response = write_event("일정을 삭제하지 못했습니다.", [calendar_id], event_id, lambda service: google_calendar.delete_event(
        service, calendar_id, event_id
    ), lambda _: event_store.remember_deleted(calendar_id, event_id))
    if error_response:
        return error_response

    return jsonify({"ok": True})


# 캘린더 색 바꾸기: Google의 "내 캘린더 목록"에서 이 캘린더의 색을 바꾼다 (폰, 웹에도 똑같이 반영된다)
# 캘린더 id에는 @, # 같은 글자가 들어 있어서 주소에 넣지 않고 body로 받는다
@app.route("/api/calendar-color", methods=["PATCH"])
def api_calendar_color():
    data = request.get_json()
    error_response = missing_key(data, ("calendarId", "color"))
    if error_response:
        return error_response

    # 색은 "#rrggbb" 모양(예: #9fc6e7)이어야 한다
    color = data["color"]
    if not isinstance(color, str) or not COLOR_PATTERN.match(color):
        return jsonify({"error": "색은 #rrggbb 형식이어야 합니다."}), 400
    color = color.lower()

    error_response = run_google_write("캘린더 색을 바꾸지 못했습니다.", lambda service: google_calendar.set_calendar_color(
        service, data["calendarId"], color
    ))
    if error_response:
        return error_response

    # 기억해둔 캘린더 목록(캐시)의 색도 새 색으로 바꿔서, 이후에 불러오는 일정도 새 색으로 그려지게 한다
    with _calendar_lock:
        for calendar in _calendar_cache["data"] or []:
            if calendar["id"] == data["calendarId"]:
                calendar["backgroundColor"] = color
                calendar["foregroundColor"] = google_calendar.text_color_for(color)

    return jsonify({"ok": True})


# 설정 읽기: 저장된 값(values)과 슬라이더 정의(sliders)를 함께 돌려준다.
# 화면은 sliders를 보고 슬라이더를 만들고, values로 현재 위치를 맞춘다
@app.route("/api/settings")
def api_get_settings():
    # settings.json을 읽지 못하면 기본값 대신 오류를 준다. 503은 "지금은 잠시 처리할 수 없음"이라는 뜻의 HTTP 상태 번호다.
    # 화면은 이걸 보고 설정 저장을 멈춘다 (기본값으로 저장하면 진짜 설정을 덮어쓰기 때문이다)
    try:
        values = settings_store.load_settings()
    except settings_store.SettingsUnreadable as error:
        return jsonify({"error": str(error)}), 503
    body = {
        "values": values,
        "sliders": settings_store.SLIDER_DEFINITIONS,
        "pomodoroSliders": settings_store.POMODORO_SLIDER_DEFINITIONS,
        "todaySliders": settings_store.TODAY_SLIDER_DEFINITIONS,
        "todayWidthsMax": settings_store.TODAY_WIDTHS_MAX,
    }
    notice = settings_store.pop_broken_notice()
    if notice:
        body["warning"] = notice  # 깨진 설정 파일을 옮겨 두었다는 안내 (화면이 알림으로 보여 준다)
    return jsonify(body)


# 설정 저장: 화면이 보낸 값을 정리(범위 밖 값 보정)해서 지금 저장된 설정에 합쳐 저장하고, 저장된 설정 전체를 돌려준다.
# 보내지 않은 설정은 그대로 남는다. PUT은 "이 자리의 내용을 이걸로 바꿔라"라는 뜻의 HTTP 메서드다
@app.route("/api/settings", methods=["PUT"])
def api_save_settings():
    # silent=True: JSON이 아니면 오류를 내는 대신 None을 준다 → 아래에서 400으로 거절한다
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "설정은 {이름: 값} 모양의 JSON이어야 합니다."}), 400
    try:
        saved = settings_store.save_settings(data)
    except settings_store.SettingsUnreadable as error:
        return jsonify({"error": str(error)}), 503
    return jsonify(saved)


# ---------- 노트 (Obsidian vault) ----------

def vault_path():
    """설정 탭에 적힌 Obsidian vault 폴더 경로 (안 정했으면 빈 글자)"""
    try:
        return settings_store.load_settings()[settings_store.VAULT_PATH_KEY]
    except settings_store.SettingsUnreadable:
        return ""  # 설정 파일을 잠깐 못 읽으면 예전처럼 "vault를 안 정함"으로 둔다 (노트 파일은 건드리지 않는다)


def note_error_response(error):
    """NoteError를 화면이 이해하는 응답으로 바꾼다. 충돌이면 지금 파일의 수정 시각(mtime)도 함께 알려준다."""
    body = {"error": str(error)}
    if isinstance(error, notes_store.NoteConflict):
        body["conflict"] = True
        body["mtime"] = error.mtime
    return jsonify(body), error.status


# 노트 목록. vault를 아직 안 정했거나 폴더를 못 찾는 것은 "오류 상태"가 아니라 화면이 안내를 보여줄 정상 응답(200)으로 준다
@app.route("/api/notes")
def api_list_notes():
    path = vault_path()
    if not path:
        return jsonify({"configured": False, "notes": []})
    try:
        notes, truncated = notes_store.list_notes(path)
    except notes_store.NoteError as error:
        return jsonify({"configured": True, "error": str(error), "notes": []})
    return jsonify({"configured": True, "vault": path, "notes": notes, "truncated": truncated})


# 노트 한 개 읽기: ?path=폴더/이름.md
@app.route("/api/notes/content")
def api_read_note():
    try:
        return jsonify(notes_store.read_note(vault_path(), request.args.get("path", "")))
    except notes_store.NoteError as error:
        return note_error_response(error)


# 노트 수정 시각만 확인 (Obsidian에서 바뀌었는지 보려고 화면이 몇 초마다 부른다)
@app.route("/api/notes/stat")
def api_stat_note():
    try:
        return jsonify({"mtime": notes_store.stat_note(vault_path(), request.args.get("path", ""))})
    except notes_store.NoteError as error:
        return note_error_response(error)


# 노트 저장. baseMtime은 화면이 노트를 읽었을 때 받은 수정 시각이다 (그 사이에 파일이 바뀌었으면 409로 거절한다)
@app.route("/api/notes/content", methods=["PUT"])
def api_save_note():
    data = request.get_json(silent=True) or {}
    error_response = missing_key(data, ("path", "content", "baseMtime"))
    if error_response:
        return error_response
    try:
        mtime = notes_store.save_note(vault_path(), data["path"], data["content"], data["baseMtime"])
    except notes_store.NoteError as error:
        return note_error_response(error)
    return jsonify({"mtime": mtime})


# 새 노트 만들기 (POST)
@app.route("/api/notes", methods=["POST"])
def api_create_note():
    data = request.get_json(silent=True) or {}
    error_response = missing_key(data, ("path",))
    if error_response:
        return error_response
    try:
        created = notes_store.create_note(vault_path(), data["path"])
    except notes_store.NoteError as error:
        return note_error_response(error)
    return jsonify(created), 201


# 노트 안의 웹 주소(링크)를 눌렀을 때 이 창 대신 컴퓨터의 기본 브라우저로 연다.
# 이 창 안에서 이동해 버리면 StudyFlow 화면이 사라지기 때문이다. http/https 주소만 연다
@app.route("/api/open-external", methods=["POST"])
def api_open_external():
    data = request.get_json(silent=True) or {}
    url = data.get("url")
    if not isinstance(url, str) or urllib.parse.urlparse(url).scheme not in ("http", "https"):
        return jsonify({"error": "웹 주소(http, https)만 열 수 있습니다."}), 400
    webbrowser.open(url)
    return jsonify({"ok": True})


def valid_date(text):
    """'2026-10-19' 모양의 진짜 날짜인지 확인한다. 맞으면 True."""
    try:
        datetime.date.fromisoformat(text)
        return isinstance(text, str) and len(text) == 10
    except (TypeError, ValueError):
        return False


# 하루 메모(오늘 탭): 날짜마다 하나씩 적는 자유 메모. 일정에 붙이는 메모와 달리 Google에는 보내지 않고 내 컴퓨터에만 저장한다
DAY_MEMO_MAX = 20000
# 형식(2026-11-20): "text"는 글자 그대로, "html"은 굵게·기울임·취소선이 들어간 서식 메모(화면이 <b>, <i>, <strike>, <br> 같은 태그로 보낸다).
# html은 태그만큼 길어지므로 한계를 넉넉히 둔다. 글자 수 한계(20000자)는 화면이 지킨다
DAY_MEMO_FORMATS = ("text", "html")
DAY_MEMO_HTML_MAX = 100000


def html_has_text(content):
    """html 메모에 태그를 빼고 보이는 글자가 있는지. <br>만 남은 메모(다 지운 칸)를 빈 메모로 보기 위해 쓴다.
    &nbsp;(띄어쓰기 기호)도 빈칸으로 본다"""
    text = re.sub(r"<[^>]*>", "", content)
    text = re.sub(r"&nbsp;|&#160;", " ", text)
    return text.strip() != ""


@app.route("/api/day-memo")
def api_get_day_memo():
    date = request.args.get("date", "")
    if not valid_date(date):
        return jsonify({"error": "'date'는 2026-10-19 같은 날짜여야 합니다."}), 400
    content, memo_format = database.get_day_memo(date)
    return jsonify({"date": date, "content": content, "format": memo_format})


# PUT: 그날의 메모를 통째로 바꾼다. 내용이 비어 있으면 메모를 지운다 (화면이 입력을 멈출 때마다 전체 내용을 보낸다).
# format을 안 보내면 "text"다 (서식 기능 전의 요청과 같다)
@app.route("/api/day-memo", methods=["PUT"])
def api_save_day_memo():
    data = request.get_json()
    error_response = missing_key(data, ("date", "content"))
    if error_response:
        return error_response
    if not valid_date(data["date"]):
        return jsonify({"error": "'date'는 2026-10-19 같은 날짜여야 합니다."}), 400
    if not isinstance(data["content"], str):
        return jsonify({"error": "'content'는 글자여야 합니다."}), 400
    memo_format = data.get("format", "text")
    if memo_format not in DAY_MEMO_FORMATS:
        return jsonify({"error": "'format'은 \"text\" 또는 \"html\"이어야 합니다."}), 400
    limit = DAY_MEMO_HTML_MAX if memo_format == "html" else DAY_MEMO_MAX
    if len(data["content"]) > limit:
        return jsonify({"error": f"메모는 {DAY_MEMO_MAX}자까지 쓸 수 있습니다."}), 400
    content = data["content"]
    if memo_format == "html" and not html_has_text(content):
        content = ""  # 보이는 글자가 없으면 지운다 (database.set_day_memo가 빈 내용을 지운다)
    database.set_day_memo(data["date"], content, memo_format)
    return jsonify({"ok": True})


# 시간표의 "내 계획" 블록(오늘 탭): 몇 시부터 몇 시까지 무엇을 하겠다고 적어 두는 블록. Google에는 보내지 않고 내 컴퓨터에만 저장한다.
# 시각은 그날 0시부터 몇 분째인지(0~1440)로 주고받는다. 화면은 15분 단위로 맞추지만 서버는 5분 단위까지 받는다
TIME_BLOCK_MIN_LENGTH = 5     # 블록의 최소 길이(분)
TIME_BLOCK_TITLE_MAX = 200


def is_minute(value):
    """0~1440 사이의 정수인지 (True/False는 숫자로 치지 않는다)."""
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 1440


def time_block_json(block):
    """DB의 블록 한 줄을 화면에 보낼 모양으로 바꾼다. 할 일과 연결되어 있으면 taskId와 완료 여부가 들어 있다."""
    return {
        "id": block["id"],
        "date": block["date"],
        "start": block["start_min"],
        "end": block["end_min"],
        "title": block["title"],
        "taskId": block["task_id"],
        "taskDone": block["task_done"] == 1 if block["task_id"] is not None else False,
    }


def check_block_range(start, end):
    """시작/끝이 올바른지 확인한다. 문제가 있으면 400 응답을, 괜찮으면 None을 돌려준다."""
    if not is_minute(start) or not is_minute(end):
        return jsonify({"error": "시작과 끝은 0~1440 사이의 정수(분)여야 합니다."}), 400
    if end - start < TIME_BLOCK_MIN_LENGTH:
        return jsonify({"error": f"블록은 {TIME_BLOCK_MIN_LENGTH}분 이상이어야 합니다."}), 400
    return None


def check_block_title(title):
    """블록 제목이 올바른지 확인한다. 문제가 있으면 400 응답을, 괜찮으면 None을 돌려준다."""
    if not isinstance(title, str) or not title.strip():
        return jsonify({"error": "블록에 적을 글을 입력하세요."}), 400
    if len(title.strip()) > TIME_BLOCK_TITLE_MAX:
        return jsonify({"error": f"글은 {TIME_BLOCK_TITLE_MAX}자까지 쓸 수 있습니다."}), 400
    return None


@app.route("/api/time-blocks")
def api_get_time_blocks():
    date = request.args.get("date", "")
    if not valid_date(date):
        return jsonify({"error": "'date'는 2026-10-19 같은 날짜여야 합니다."}), 400
    return jsonify([time_block_json(block) for block in database.list_time_blocks(date)])


# 새 블록. taskId를 주면 그 할 일과 연결한다(제목은 할 일 이름이 되고, 보낸 title은 무시한다). 안 주면 title이 필요하다
@app.route("/api/time-blocks", methods=["POST"])
def api_create_time_block():
    data = request.get_json()
    error_response = missing_key(data, ("date", "start", "end"))
    if error_response:
        return error_response
    if not valid_date(data["date"]):
        return jsonify({"error": "'date'는 2026-10-19 같은 날짜여야 합니다."}), 400
    error_response = check_block_range(data["start"], data["end"])
    if error_response:
        return error_response

    task_id = data.get("taskId")
    if task_id is not None:
        task = database.get_task(task_id) if isinstance(task_id, int) and not isinstance(task_id, bool) else None
        if task is None:
            return jsonify({"error": "연결할 할 일을 찾을 수 없습니다."}), 404
        title = task["content"]
    else:
        title = data.get("title")
        error_response = check_block_title(title)
        if error_response:
            return error_response
        title = title.strip()

    block = database.add_time_block(data["date"], data["start"], data["end"], title, task_id)
    return jsonify(time_block_json(block)), 201


# 블록의 시간이나 제목을 고친다 (보낸 것만). 시작과 끝은 하나만 보내도 되고, 합쳐서 올바른지 확인한다
@app.route("/api/time-blocks/<int:block_id>", methods=["PATCH"])
def api_update_time_block(block_id):
    data = request.get_json()
    block = database.get_time_block(block_id)
    if block is None:
        return jsonify({"error": "블록을 찾을 수 없습니다."}), 404

    changes = {}
    if "start" in data or "end" in data:
        start = data.get("start", block["start_min"])
        end = data.get("end", block["end_min"])
        error_response = check_block_range(start, end)
        if error_response:
            return error_response
        changes["start_min"] = start
        changes["end_min"] = end
    if "title" in data:
        error_response = check_block_title(data["title"])
        if error_response:
            return error_response
        changes["title"] = data["title"].strip()
    if not changes:
        return jsonify({"error": "고칠 내용이 없습니다."}), 400

    database.update_time_block(block_id, changes)
    return jsonify(time_block_json(database.get_time_block(block_id)))


# [할 일로 만들기]: 할 일과 연결되지 않은 계획으로 그날의 할 일을 만들고 연결한다(번호 없이). 보낼 값은 없다(블록의 날짜와 제목을 쓴다).
# 만든 뒤의 블록과 새 할 일 번호를 돌려준다. 409: "지금 상태와 맞지 않아 할 수 없다"(이미 할 일과 연결된 계획)
@app.route("/api/time-blocks/<int:block_id>/make-task", methods=["POST"])
def api_make_task_from_time_block(block_id):
    result, task_id = database.make_task_from_time_block(block_id)
    if result == "missing":
        return jsonify({"error": "블록을 찾을 수 없습니다."}), 404
    if result == "linked":
        return jsonify({"error": "이미 할 일과 연결된 계획입니다."}), 409
    return jsonify({"block": time_block_json(database.get_time_block(block_id)), "taskId": task_id}), 201


@app.route("/api/time-blocks/<int:block_id>", methods=["DELETE"])
def api_delete_time_block(block_id):
    if not database.delete_time_block(block_id):
        return jsonify({"error": "블록을 찾을 수 없습니다."}), 404
    return jsonify({"ok": True})


# 할 일 목록: 그 날짜의 할 일(tasks)과, 그 날짜 이전에 잡혀 있는데 끝내지 못한 할 일(overdue)을 함께 돌려준다.
# 날짜는 화면이 이 컴퓨터의 "오늘"을 계산해서 ?date=2026-10-19 로 보낸다
@app.route("/api/tasks")
def api_get_tasks():
    date = request.args.get("date", "")
    if not valid_date(date):
        return jsonify({"error": "'date'는 2026-10-19 같은 날짜여야 합니다."}), 400
    return jsonify({
        "tasks": database.list_tasks(date),
        "overdue": database.list_overdue_tasks(date),
    })


# 할 일 목록(수집함): 날짜도 프로젝트도 없는 안 끝낸 할 일들. 오늘 탭 오른쪽 패널이 보여주고, 거기서 날짜를 정해 준다
@app.route("/api/inbox")
def api_get_inbox():
    return jsonify(database.list_inbox_tasks())


# 우선순위 탭(12단계)에 보여줄, 아직 안 끝낸 모든 할 일. importance/urgency가 null이면 "평가 안 함"이다
@app.route("/api/priority-tasks")
def api_get_priority_tasks():
    return jsonify(database.list_open_tasks())


# 중요도와 긴급도의 범위. 우선순위 탭의 7×7 칸이 -3~3이다
PRIORITY_MIN, PRIORITY_MAX = -database.PRIORITY_LIMIT, database.PRIORITY_LIMIT


def parse_priority(data):
    """화면이 보낸 importance, urgency를 검사한다. 둘은 항상 함께 와야 하고, 둘 다 -3~3의 정수이거나(평가함)
    둘 다 null이다(평가 취소). 맞으면 ({"importance": .., "urgency": ..}, None), 틀리면 (None, 오류 응답)."""
    if "importance" not in data or "urgency" not in data:
        return None, (jsonify({"error": "중요도와 긴급도를 함께 보내야 합니다."}), 400)
    values = (data["importance"], data["urgency"])
    if all(v is None for v in values):
        return {"importance": None, "urgency": None}, None
    # bool은 파이썬에서 정수의 한 종류라서 따로 거른다
    if not all(isinstance(v, int) and not isinstance(v, bool) and PRIORITY_MIN <= v <= PRIORITY_MAX for v in values):
        return None, (jsonify({"error": f"중요도와 긴급도는 {PRIORITY_MIN}~{PRIORITY_MAX} 사이의 정수이거나 둘 다 비어 있어야 합니다."}), 400)
    return {"importance": values[0], "urgency": values[1]}, None


# 캘린더 탭에 날짜별로 보여줄 할 일: ?start=2026-10-01&end=2026-11-12 (start 이상, end 미만).
# 돌려주는 모양은 {"2026-10-27": [할 일, 할 일, ...], ...}이고 할 일이 없는 날짜는 빠진다.
# 한 번에 너무 긴 기간을 요구하지 못하게 막는다(월간 보기가 42일이라 넉넉하게 100일)
MAX_TASK_DAYS_RANGE = 100


@app.route("/api/task-days")
def api_task_days():
    start = request.args.get("start", "")
    end = request.args.get("end", "")
    if not valid_date(start) or not valid_date(end):
        return jsonify({"error": "'start'와 'end'는 2026-10-19 같은 날짜여야 합니다."}), 400
    span = (datetime.date.fromisoformat(end) - datetime.date.fromisoformat(start)).days
    if span <= 0 or span > MAX_TASK_DAYS_RANGE:
        return jsonify({"error": f"기간은 1일 이상 {MAX_TASK_DAYS_RANGE}일 이하여야 합니다."}), 400

    days = {}
    for task in database.list_tasks_between(start, end):
        days.setdefault(task["date"], []).append(task)
    return jsonify(days)


TASK_MEMO_MAX = 2000  # 할 일 메모의 최대 글자 수 (프로젝트 메모 5000자보다 짧게: 할 일 줄 아래에 보이는 짧은 메모라서)
# 할 일의 걸리는 시간(분)으로 받는 범위. 가장 짧은 값은 시간표 계획의 최소 길이(TIME_BLOCK_MIN_LENGTH)와 같게 해서,
# 길이를 정한 할 일을 시간표로 끌어다 놓으면 언제나 그 길이 그대로 계획을 만들 수 있다. 가장 긴 값은 12시간이다
TASK_DURATION_MIN = 5
TASK_DURATION_MAX = 12 * 60


# 오늘 탭의 할 일 순서 정하기 (PUT): 그 날짜의 할 일들을 ids에 적힌 순서대로 1, 2, 3…번으로 정한다.
# 화면은 "끝내지 않은 할 일 전부"를 새 순서대로 보낸다. 숫자 번호(id)의 리스트라서 한 번에 많아도 500개까지만 받는다
MAX_REORDER_TASKS = 500


def is_id_list(ids):
    """순서 바꾸기에 보내는 번호 목록이 올바른지: 목록이고, 너무 길지 않고, 정수(bool 제외)만, 중복 없이"""
    return (isinstance(ids, list) and len(ids) <= MAX_REORDER_TASKS
            and not any(isinstance(i, bool) or not isinstance(i, int) for i in ids) and len(set(ids)) == len(ids))


@app.route("/api/tasks/order", methods=["PUT"])
def api_reorder_tasks():
    data = request.get_json()
    error_response = missing_key(data, ("date", "ids"))
    if error_response:
        return error_response
    if not valid_date(data["date"]):
        return jsonify({"error": "'date'는 2026-10-19 같은 날짜여야 합니다."}), 400
    ids = data["ids"]
    if not is_id_list(ids):
        return jsonify({"error": "'ids'는 겹치지 않는 할 일 번호의 목록이어야 합니다."}), 400
    database.reorder_tasks(data["date"], ids)
    return jsonify({"ok": True})


# 아침 정리 창의 [끝냈음]/[전부 끝냈음]: 밀린 할 일을 "하려던 날짜에 끝낸 것"으로 기록한다. 보낼 값: {"ids": [3, 5]}
# 끝낸 날짜는 화면이 보내지 않는다. 서버가 그 할 일의 날짜로 정한다(database.finish_tasks_on_planned_date).
# 없거나 이미 끝냈거나 날짜가 없는 할 일은 건너뛰고 skipped로 알려준다. 그 사이 다른 곳에서 지웠거나 체크했을 수 있어서 오류로 막지 않는다
@app.route("/api/tasks/finish-on-planned-date", methods=["POST"])
def api_finish_tasks_on_planned_date():
    data = request.get_json(silent=True)
    ids = data.get("ids") if isinstance(data, dict) else None
    if not is_id_list(ids) or not ids:
        return jsonify({"error": "'ids'는 겹치지 않는 할 일 번호의 목록이어야 합니다."}), 400
    # 이 컴퓨터의 오늘. 화면도 같은 컴퓨터의 시계로 "밀린 할 일"을 정하므로 기준이 같다
    today = datetime.date.today().isoformat()
    finished, skipped = database.finish_tasks_on_planned_date(ids, today)
    return jsonify({"finished": finished, "skipped": skipped})


# 할 일 추가 (POST)
@app.route("/api/tasks", methods=["POST"])
def api_create_task():
    data = request.get_json()
    error_response = missing_key(data, ("content",))
    if error_response:
        return error_response

    content = str(data["content"]).strip()
    if not content:
        return jsonify({"error": "할 일 내용을 입력하세요."}), 400

    # date(날짜), projectId(연결할 프로젝트), parentId(상위 단계)는 없어도 된다
    date = data.get("date")
    project_id = data.get("projectId")
    parent_id = data.get("parentId")
    if date is not None and not valid_date(date):
        return jsonify({"error": "'date'는 2026-10-19 같은 날짜여야 합니다."}), 400

    if parent_id is not None:
        # 하위 단계로 만들 때: 상위 단계는 "프로젝트에 연결된 단계"여야 하고, 그 자신이 하위 단계이면 안 된다
        # (하위 단계의 하위 단계는 만들지 않는다. 한 겹까지만 지원한다)
        parent = database.get_task(parent_id) if isinstance(parent_id, int) else None
        if not parent or parent["project_id"] is None:
            return jsonify({"error": "그 상위 단계를 찾을 수 없습니다."}), 400
        if parent["parent_id"] is not None:
            return jsonify({"error": "하위 단계 아래에는 더 만들 수 없습니다."}), 400
        project_id = parent["project_id"]  # 하위 단계는 상위 단계와 같은 프로젝트에 속한다
    elif project_id is not None and (not isinstance(project_id, int) or not database.get_project(project_id)):
        return jsonify({"error": "그 프로젝트를 찾을 수 없습니다."}), 400

    # 날짜도 프로젝트도 없는 할 일은 "할 일 목록(수집함)"에 들어간다. 오늘 탭 오른쪽 패널에 보이고, 나중에 날짜를 정해 준다

    # 만들어진 할 일(번호 포함)을 돌려준다. 201: "새로 만들어졌다"
    return jsonify(database.add_task(content, date, project_id, parent_id)), 201


# 할 일 일부 수정 (PATCH): 체크 표시(done), 날짜 이동(date), 내용 고치기(content), 번호 빼기(no_rank) 등. 보낸 것만 바꾼다
@app.route("/api/tasks/<int:task_id>", methods=["PATCH"])
def api_update_task(task_id):
    data = request.get_json()
    changes = {}

    if "done" in data:
        changes["done"] = 1 if data["done"] else 0  # true/false를 SQLite에 저장하는 1/0으로 바꾼다
    if "date" in data:
        if data["date"] is None:
            # 날짜를 빼는 것. 프로젝트의 단계는 프로젝트 카드에 남고("오늘에서 빼기"),
            # 프로젝트가 없는 할 일은 "할 일 목록(수집함)"으로 돌아간다("나중으로 미루기")
            changes["date"] = None
        elif not valid_date(data["date"]):
            return jsonify({"error": "'date'는 2026-10-19 같은 날짜여야 합니다."}), 400
        else:
            changes["date"] = data["date"]
    if "deadline" in data:
        deadline = data["deadline"] or None  # 빈 값은 "마감일 없음"
        if deadline is not None and not valid_date(deadline):
            return jsonify({"error": "마감일은 2026-12-31 같은 날짜여야 합니다."}), 400
        changes["deadline"] = deadline
    if "content" in data:
        content = str(data["content"]).strip()
        if not content:
            return jsonify({"error": "할 일 내용을 입력하세요."}), 400
        changes["content"] = content
    if "importance" in data or "urgency" in data:
        priority, error_response = parse_priority(data)
        if error_response:
            return error_response
        changes.update(priority)
    if "memo" in data:
        memo = data["memo"]
        if not isinstance(memo, str):
            return jsonify({"error": "메모는 글자여야 합니다."}), 400
        if len(memo) > TASK_MEMO_MAX:
            return jsonify({"error": f"메모는 {TASK_MEMO_MAX}자까지 쓸 수 있습니다."}), 400
        changes["memo"] = memo.strip()  # 앞뒤 공백과 줄바꿈은 정리한다. 내용이 없으면 빈 글자("")가 되어 메모가 지워진다
    if "no_rank" in data:
        # 오늘 탭의 번호에서 빼기(true)/다시 넣기(false). done처럼 true/false를 1/0으로 바꿔 저장한다
        if not isinstance(data["no_rank"], bool):
            return jsonify({"error": "'no_rank'는 true 또는 false여야 합니다."}), 400
        changes["no_rank"] = 1 if data["no_rank"] else 0
    if "duration_min" in data:
        # 걸리는 시간(분). null이면 "안 정함"으로 지운다.
        # isinstance(..., bool)을 따로 막는 이유: 파이썬에서는 True/False도 정수(1/0)로 취급되어 int 검사를 통과하기 때문이다
        duration = data["duration_min"]
        if duration is not None and (isinstance(duration, bool) or not isinstance(duration, int)
                                     or not TASK_DURATION_MIN <= duration <= TASK_DURATION_MAX):
            return jsonify({"error": f"걸리는 시간은 {TASK_DURATION_MIN}분에서 {TASK_DURATION_MAX // 60}시간 사이로 정해 주세요."}), 400
        changes["duration_min"] = duration

    if not changes:
        return jsonify({"error": "바꿀 값이 없습니다."}), 400
    if not database.update_task(task_id, changes):
        return jsonify({"error": "그 할 일을 찾을 수 없습니다."}), 404
    return jsonify({"ok": True})


# 할 일 삭제 (DELETE)
@app.route("/api/tasks/<int:task_id>", methods=["DELETE"])
def api_delete_task(task_id):
    if not database.delete_task(task_id):
        return jsonify({"error": "그 할 일을 찾을 수 없습니다."}), 404
    return jsonify({"ok": True})


# ---------- 프로젝트 ----------

# 새 프로젝트에 색을 따로 고르지 않았을 때 차례대로 쓰는 색들
PROJECT_COLORS = ["#4a7cff", "#e8590c", "#2f9e44", "#ae3ec9", "#d6336c", "#1098ad", "#f08c00"]


def build_step_tree(tasks):
    """프로젝트의 할 일들(평평한 리스트)을 "단계 → 하위 단계" 모양으로 묶는다.
    위쪽 단계들만 리스트로 돌려주고, 각 단계의 children에 그 하위 단계들이 들어 있다.
    하위 단계가 있는 단계는 제목 역할이라서, 자기 체크 상태 대신 "하위 단계를 모두 끝냈는가"를 done으로 알려준다.
    (이 값은 계산한 것이고 DB에 저장하지 않는다. 하위 단계를 체크하면 상위 단계는 저절로 따라 바뀐다)"""
    children_of = {}
    top_steps = []
    for task in tasks:
        if task["parent_id"] is None:
            top_steps.append(task)
        else:
            children_of.setdefault(task["parent_id"], []).append(task)

    for step in top_steps:
        step["children"] = children_of.get(step["id"], [])
        if step["children"]:
            step["done"] = 1 if all(child["done"] for child in step["children"]) else 0
    # 상위 단계의 done이 계산으로 바뀌었을 수 있으므로, 정렬은 done을 다 정한 뒤에 한다
    top_steps.sort(key=step_sort_key)
    for step in top_steps:
        step["children"].sort(key=step_sort_key)
    return top_steps


def step_sort_key(step):
    """단계를 보여 줄 순서를 정하는 열쇠. 앞의 것이 같을 때만 다음 것으로 비교한다:
    1) 안 끝낸 것이 위, 끝낸 것이 아래  2) 사용자가 끌어서 정한 순서(step_order)가 있는 것이 먼저, 그 안에서는 정한 순서대로
    3) 나머지는 마감일이 빠른 순(마감일 없는 것은 뒤)  4) 그래도 같으면 만든 순서.
    하위 단계가 있는 단계는 자기 마감일이 없으면 안 끝낸 하위 단계 중 가장 빠른 마감일을 대신 쓴다(우선순위 탭과 같은 규칙).
    튜플끼리 비교하면 앞에서부터 차례로 비교된다. 글자(날짜)는 "2026-10-29" 꼴이라 글자 순서가 곧 날짜 순서다."""
    deadline = step.get("deadline")
    if deadline is None:
        open_deadlines = [child["deadline"] for child in step.get("children", []) if not child["done"] and child["deadline"]]
        deadline = min(open_deadlines) if open_deadlines else None
    order = step.get("step_order")
    return (step["done"], order is None, order or 0, deadline is None, deadline or "", step["id"])


def project_json(project, tasks):
    """DB에서 꺼낸 프로젝트 한 줄과 그 프로젝트의 단계들(build_step_tree가 묶은 것)을, 화면에 보낼 모양으로 바꾼다.
    진행률(percent)은 여기서 계산한다:
    - 직접(manual): 저장해둔 값을 그대로
    - 자동(auto): 끝낸 할 일 ÷ 전체 할 일. 할 일이 하나도 없으면 0%"""
    if project["progress_mode"] == "manual":
        percent = project["manual_percent"]
    elif project["total"] > 0:
        # 반올림한 퍼센트. (끝낸 수 × 100 ÷ 전체)를 정수로 반올림하는 식이다
        percent = (project["done_count"] * 200 + project["total"]) // (2 * project["total"])
    else:
        percent = 0

    return {
        "id": project["id"],
        "name": project["name"],
        "deadline": project["deadline"],
        "color": project["color"],
        "progressMode": project["progress_mode"],
        "manualPercent": project["manual_percent"],
        "folderId": project["folder_id"],
        "memo": project["memo"],
        "archived": bool(project["archived"]),
        "total": project["total"],
        "doneCount": project["done_count"],
        "percent": percent,
        "tasks": tasks,
    }


def first_word(name):
    """이름의 앞 키워드: 첫 번째 띄어쓰기 앞까지의 글자 (대소문자는 구분하지 않는다). 예: "영어 단어 외우기" → "영어"."""
    words = name.split()
    return words[0].lower() if words else ""


def default_project_color(name, folder_id):
    """새 프로젝트의 기본 색. 같은 폴더(폴더 없음끼리도 같은 폴더)에 앞 키워드가 같은 프로젝트가 있으면 그 색을 쓴다.
    색이 여럿이면 가장 많이 쓴 색, 같으면 가장 최근에 만든 프로젝트의 색이다. 없으면 팔레트에서 차례로 고른다.
    (화면의 새 프로젝트 창도 같은 규칙으로 미리 색을 맞춘다. 이 함수는 색을 안 보낸 요청을 위한 안전망이다)"""
    projects = database.list_projects()
    word = first_word(name)
    colors = {}  # 색 → [쓴 개수, 그 색을 쓴 가장 큰 프로젝트 번호]
    for project in projects:
        if project["folder_id"] == folder_id and first_word(project["name"]) == word:
            used = colors.setdefault(project["color"], [0, 0])
            used[0] += 1
            used[1] = max(used[1], project["id"])
    if colors:
        return max(colors, key=lambda color: colors[color])
    return PROJECT_COLORS[len(projects) % len(PROJECT_COLORS)]


PROJECT_MEMO_MAX = 5000  # 프로젝트 메모의 최대 글자 수


def parse_project_fields(data):
    """화면이 보낸 프로젝트 값을 검사해서, DB 칸 이름 → 값 딕셔너리로 바꿔 돌려준다. 보낸 값만 담는다.
    잘못된 값이 있으면 (None, 오류 응답)을 돌려준다."""
    fields = {}

    if "name" in data:
        name = str(data["name"]).strip()
        if not name:
            return None, (jsonify({"error": "프로젝트 이름을 입력하세요."}), 400)
        fields["name"] = name

    if "deadline" in data:
        deadline = data["deadline"] or None  # 빈 글자("")는 "마감일 없음"으로 본다
        if deadline is not None and not valid_date(deadline):
            return None, (jsonify({"error": "마감일은 2026-12-31 같은 날짜여야 합니다."}), 400)
        fields["deadline"] = deadline

    if "color" in data:
        color = data["color"]
        if not isinstance(color, str) or not COLOR_PATTERN.match(color):
            return None, (jsonify({"error": "색은 #rrggbb 형식이어야 합니다."}), 400)
        fields["color"] = color.lower()

    if "progressMode" in data:
        if data["progressMode"] not in ("auto", "manual"):
            return None, (jsonify({"error": "진행률 방식은 auto 또는 manual이어야 합니다."}), 400)
        fields["progress_mode"] = data["progressMode"]

    if "folderId" in data:
        folder_id = data["folderId"]
        # null이면 "폴더 없음". 숫자면 실제로 있는 폴더여야 한다 (bool은 파이썬에서 정수의 한 종류라서 따로 거른다)
        if folder_id is not None and (isinstance(folder_id, bool) or not isinstance(folder_id, int) or not database.get_folder(folder_id)):
            return None, (jsonify({"error": "그 폴더를 찾을 수 없습니다."}), 400)
        fields["folder_id"] = folder_id

    if "memo" in data:
        memo = data["memo"]
        if not isinstance(memo, str):
            return None, (jsonify({"error": "메모는 글자여야 합니다."}), 400)
        if len(memo) > PROJECT_MEMO_MAX:
            return None, (jsonify({"error": f"메모는 {PROJECT_MEMO_MAX}자까지 쓸 수 있습니다."}), 400)
        fields["memo"] = memo.strip()  # 앞뒤 공백과 줄바꿈은 정리한다. 내용이 없으면 빈 글자("")가 되어 메모가 지워진다

    if "archived" in data:
        # 보관(끝난 프로젝트로 치워 두기). 폴더의 collapsed와 같이 true/false만 받는다
        if not isinstance(data["archived"], bool):
            return None, (jsonify({"error": "'archived'는 true 또는 false여야 합니다."}), 400)
        fields["archived"] = 1 if data["archived"] else 0  # SQLite에는 true/false 대신 1/0으로 저장한다

    if "manualPercent" in data:
        try:
            # 0~100 밖의 값은 안쪽으로 맞춘다
            fields["manual_percent"] = max(0, min(100, int(data["manualPercent"])))
        except (TypeError, ValueError):
            return None, (jsonify({"error": "진행률은 숫자여야 합니다."}), 400)

    return fields, None


# 프로젝트 목록: 마감일이 가까운 순서. 각 프로젝트에 진행률과 연결된 할 일(단계)들이 함께 들어 있다
@app.route("/api/projects")
def api_get_projects():
    # 할 일을 프로젝트 번호별로 묶어둔다. 예: {1: [할 일, 할 일], 2: [할 일]}
    tasks_by_project = {}
    for task in database.list_project_tasks():
        tasks_by_project.setdefault(task["project_id"], []).append(task)

    return jsonify([
        project_json(project, build_step_tree(tasks_by_project.get(project["id"], [])))
        for project in database.list_projects()
    ])


# 프로젝트 추가 (POST)
@app.route("/api/projects", methods=["POST"])
def api_create_project():
    data = request.get_json()
    fields, error_response = parse_project_fields(data)
    if error_response:
        return error_response
    if "name" not in fields:
        return jsonify({"error": "'name' 값이 없습니다."}), 400

    # 안 보낸 값은 기본값을 쓴다. 색은 같은 폴더의 같은 키워드 프로젝트의 색, 없으면 팔레트에서 차례로 고른다
    color = fields.get("color") or default_project_color(fields["name"], fields.get("folder_id"))
    project = database.add_project(
        fields["name"],
        fields.get("deadline"),
        color,
        fields.get("progress_mode", "auto"),
        fields.get("manual_percent", 0),
        fields.get("folder_id"),
        fields.get("memo", ""),
    )
    return jsonify(project), 201


# 프로젝트 일부 수정 (PATCH): 이름, 마감일, 색, 진행률 방식, 직접 입력한 %, 폴더, 메모, 보관. 보낸 것만 바꾼다
@app.route("/api/projects/<int:project_id>", methods=["PATCH"])
def api_update_project(project_id):
    fields, error_response = parse_project_fields(request.get_json())
    if error_response:
        return error_response
    if not fields:
        return jsonify({"error": "바꿀 값이 없습니다."}), 400
    if not database.update_project(project_id, fields):
        return jsonify({"error": "그 프로젝트를 찾을 수 없습니다."}), 404
    return jsonify({"ok": True})


# 프로젝트 단계 순서 바꾸기 (PUT): 같은 묶음(맨 위 단계들, 또는 한 단계의 하위 단계들)의 순서를 ids의 순서로 정한다
@app.route("/api/projects/<int:project_id>/steps/order", methods=["PUT"])
def api_reorder_steps(project_id):
    data = request.get_json()
    error_response = missing_key(data, ("ids",))
    if error_response:
        return error_response
    if not database.get_project(project_id):
        return jsonify({"error": "그 프로젝트를 찾을 수 없습니다."}), 404
    if not is_id_list(data["ids"]):
        return jsonify({"error": "'ids'는 겹치지 않는 단계 번호의 목록이어야 합니다."}), 400
    parent_id = data.get("parentId")  # 없으면(null) 맨 위 단계들의 순서
    if parent_id is not None:
        parent = database.get_task(parent_id) if isinstance(parent_id, int) and not isinstance(parent_id, bool) else None
        if not parent or parent["project_id"] != project_id or parent["parent_id"] is not None:
            return jsonify({"error": "그 상위 단계를 찾을 수 없습니다."}), 400
    database.reorder_steps(project_id, parent_id, data["ids"])
    return jsonify({"ok": True})


# 단계 순서 되돌리기 (DELETE): 그 프로젝트의 직접 정한 단계 순서를 모두 지우고 마감일 순으로 되돌린다
@app.route("/api/projects/<int:project_id>/steps/order", methods=["DELETE"])
def api_clear_step_order(project_id):
    if not database.get_project(project_id):
        return jsonify({"error": "그 프로젝트를 찾을 수 없습니다."}), 404
    database.clear_step_order(project_id)
    return jsonify({"ok": True})


# 프로젝트 삭제 (DELETE): 날짜 없는 단계는 함께 지워지고, 날짜 있는 할 일은 연결만 끊긴다
@app.route("/api/projects/<int:project_id>", methods=["DELETE"])
def api_delete_project(project_id):
    if not database.delete_project(project_id):
        return jsonify({"error": "그 프로젝트를 찾을 수 없습니다."}), 404
    return jsonify({"ok": True})


# ---------- 프로젝트 폴더 ----------

MAX_FOLDER_NAME_LENGTH = 60


def parse_folder_fields(data):
    """화면이 보낸 폴더 값을 검사해서, DB 칸 이름 → 값 딕셔너리로 바꿔 돌려준다. 보낸 값만 담는다.
    잘못된 값이 있으면 (None, 오류 응답)을 돌려준다."""
    fields = {}
    if "name" in data:
        name = str(data["name"]).strip()
        if not name:
            return None, (jsonify({"error": "폴더 이름을 입력하세요."}), 400)
        if len(name) > MAX_FOLDER_NAME_LENGTH:
            return None, (jsonify({"error": f"폴더 이름은 {MAX_FOLDER_NAME_LENGTH}글자 이하여야 합니다."}), 400)
        fields["name"] = name
    if "collapsed" in data:
        if not isinstance(data["collapsed"], bool):
            return None, (jsonify({"error": "'collapsed'는 true 또는 false여야 합니다."}), 400)
        fields["collapsed"] = 1 if data["collapsed"] else 0  # SQLite에는 true/false 대신 1/0으로 저장한다
    return fields, None


def folder_json(folder):
    return {
        "id": folder["id"],
        "name": folder["name"],
        "collapsed": bool(folder["collapsed"]),
        "projectCount": folder.get("project_count", 0),
    }


# 폴더 목록 (만든 순서). 각 폴더에 든 프로젝트 수와 접힘 여부가 들어 있다
@app.route("/api/folders")
def api_get_folders():
    return jsonify([folder_json(folder) for folder in database.list_folders()])


# 폴더 만들기 (POST)
@app.route("/api/folders", methods=["POST"])
def api_create_folder():
    fields, error_response = parse_folder_fields(request.get_json(silent=True) or {})
    if error_response:
        return error_response
    if "name" not in fields:
        return jsonify({"error": "'name' 값이 없습니다."}), 400
    return jsonify(folder_json(database.add_folder(fields["name"]))), 201


# 폴더 이름 바꾸기, 접기/펴기 (PATCH). 보낸 것만 바꾼다
@app.route("/api/folders/<int:folder_id>", methods=["PATCH"])
def api_update_folder(folder_id):
    fields, error_response = parse_folder_fields(request.get_json(silent=True) or {})
    if error_response:
        return error_response
    if not fields:
        return jsonify({"error": "바꿀 값이 없습니다."}), 400
    if not database.update_folder(folder_id, fields):
        return jsonify({"error": "그 폴더를 찾을 수 없습니다."}), 404
    return jsonify({"ok": True})


# 폴더 지우기 (DELETE): 안의 프로젝트는 지워지지 않고 "폴더 없음"으로 나온다
@app.route("/api/folders/<int:folder_id>", methods=["DELETE"])
def api_delete_folder(folder_id):
    if not database.delete_folder(folder_id):
        return jsonify({"error": "그 폴더를 찾을 수 없습니다."}), 404
    return jsonify({"ok": True})


# ---------- D-day ----------

MAX_DDAY_NAME_LENGTH = 100


def parse_dday_fields(data):
    """화면이 보낸 D-day 값을 검사해서, DB 칸 이름 → 값 딕셔너리로 바꿔 돌려준다. 보낸 값만 담는다.
    잘못된 값이 있으면 (None, 오류 응답)을 돌려준다."""
    fields = {}

    if "name" in data:
        name = str(data["name"]).strip()
        if not name:
            return None, (jsonify({"error": "D-day 이름을 입력하세요."}), 400)
        if len(name) > MAX_DDAY_NAME_LENGTH:
            return None, (jsonify({"error": f"이름은 {MAX_DDAY_NAME_LENGTH}자 이내로 적어주세요."}), 400)
        fields["name"] = name

    if "date" in data:
        if not valid_date(data["date"]):
            return None, (jsonify({"error": "날짜는 2026-12-10 같은 모양이어야 합니다."}), 400)
        fields["date"] = data["date"]

    if "color" in data:
        color = data["color"]
        if not isinstance(color, str) or not COLOR_PATTERN.match(color):
            return None, (jsonify({"error": "색은 #rrggbb 형식이어야 합니다."}), 400)
        fields["color"] = color.lower()

    return fields, None


# D-day 목록: 날짜가 빠른 순서. 화면이 오늘 기준으로 "남은 날", "지난 날"로 나눠 보여준다
@app.route("/api/ddays")
def api_get_ddays():
    return jsonify(database.list_ddays())


# D-day 추가 (POST): 이름과 날짜는 꼭 있어야 한다. 색을 안 보내면 이미 있는 개수에 맞춰 팔레트에서 차례로 고른다
@app.route("/api/ddays", methods=["POST"])
def api_create_dday():
    data = request.get_json()
    error_response = missing_key(data, ("name", "date"))
    if error_response:
        return error_response
    fields, error_response = parse_dday_fields(data)
    if error_response:
        return error_response

    color = fields.get("color") or PROJECT_COLORS[len(database.list_ddays()) % len(PROJECT_COLORS)]
    return jsonify(database.add_dday(fields["name"], fields["date"], color)), 201


# D-day 일부 수정 (PATCH): 이름, 날짜, 색. 보낸 것만 바꾼다
@app.route("/api/ddays/<int:dday_id>", methods=["PATCH"])
def api_update_dday(dday_id):
    fields, error_response = parse_dday_fields(request.get_json())
    if error_response:
        return error_response
    if not fields:
        return jsonify({"error": "바꿀 값이 없습니다."}), 400
    if not database.update_dday(dday_id, fields):
        return jsonify({"error": "그 D-day를 찾을 수 없습니다."}), 404
    return jsonify({"ok": True})


# D-day 삭제 (DELETE)
@app.route("/api/ddays/<int:dday_id>", methods=["DELETE"])
def api_delete_dday(dday_id):
    if not database.delete_dday(dday_id):
        return jsonify({"error": "그 D-day를 찾을 수 없습니다."}), 404
    return jsonify({"ok": True})


# 이 파일을 직접 실행했을 때만 서버를 켠다
if __name__ == "__main__":
    # 브라우저에서 개발용으로 열 때도 자동 동기화가 돌게 한다. (창으로 실행하는 main.py도 같은 함수를 부른다)
    # debug=True일 때 서버가 두 번 켜지는데(자동 재시작용), 그중 실제로 일하는 쪽에서만 시작한다
    if os.environ.get("WERKZEUG_RUN_MAIN") == "true":
        start_background_tasks()
    # debug=True: 코드를 고치면 서버가 자동으로 다시 시작되고, 오류가 나면 자세히 보여준다
    app.run(debug=True)
