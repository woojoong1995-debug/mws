# =====================================================
# json_store.py - JSON 파일 동시 저장 보호
# - 프로세스·스레드가 같이 써도 읽기-수정-쓰기가 한 덩어리로 실행됨
# - 저장은 임시 파일에 쓴 뒤 이름 교체(os.replace)로 끝나, 중간에 끊겨도
#   기존 파일은 이전 완성본으로 남음
# - 파일이 없거나 비어 있거나 JSON이 깨진 상태에서는 빈 데이터로 덮어쓰지 않음
# - 여러 파일을 한 번에 잠글 때는 경로 이름 순서로 잠가 서로 기다리지 않게 함
# =====================================================

import copy
import json
import os
import tempfile
import threading
import time

_THREAD_LOCKS = {}
_THREAD_LOCKS_GUARD = threading.Lock()


class JsonStoreError(Exception):
    """파일을 안전하게 읽거나 쓰지 못했을 때. 이 경우 원본을 덮어쓰지 않는다."""


class StoreAbort(Exception):
    """검사를 통과하지 못해 저장을 생략하고 응답을 그대로 돌려줄 때."""

    def __init__(self, response):
        self.response = response


class Doc:
    """잠금 안에서 다루는 JSON 문서 하나."""

    def __init__(self, data):
        self.data = data
        self.skip = False


def _thread_lock(path):
    with _THREAD_LOCKS_GUARD:
        lock = _THREAD_LOCKS.get(path)
        if lock is None:
            lock = threading.Lock()
            _THREAD_LOCKS[path] = lock
        return lock


class _FileLock:
    """같은 디렉터리의 옆 파일(.lock)에 OS 잠금을 건다."""

    def __init__(self, path):
        self.lock_path = path + '.lock'
        self.fp = None
        self.locked = False

    def acquire(self):
        self.fp = open(self.lock_path, 'a+b')
        try:
            if os.name == 'nt':
                import msvcrt
                if os.path.getsize(self.lock_path) < 1:
                    self.fp.write(b'\0')
                    self.fp.flush()
                self.fp.seek(0)
                deadline = time.time() + 30
                while True:
                    try:
                        msvcrt.locking(self.fp.fileno(), msvcrt.LK_NBLCK, 1)
                        self.locked = True
                        return
                    except OSError:
                        if time.time() > deadline:
                            raise JsonStoreError('데이터 파일 잠금 대기 시간이 초과됐습니다')
                        time.sleep(0.05)
            else:
                import fcntl
                fcntl.flock(self.fp.fileno(), fcntl.LOCK_EX)
                self.locked = True
        except Exception:
            self.fp.close()
            self.fp = None
            raise

    def release(self):
        if self.fp is None:
            return
        try:
            if self.locked:
                if os.name == 'nt':
                    import msvcrt
                    self.fp.seek(0)
                    msvcrt.locking(self.fp.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(self.fp.fileno(), fcntl.LOCK_UN)
        finally:
            self.locked = False
            self.fp.close()
            self.fp = None


def read_json(path, default):
    """파일을 읽는다. 없으면 default 복사본, 깨져 있으면 예외."""
    if not os.path.exists(path):
        return copy.deepcopy(default)
    try:
        with open(path, 'r', encoding='utf-8') as handle:
            text = handle.read()
    except OSError as exc:
        raise JsonStoreError(f'파일을 읽지 못했습니다: {os.path.basename(path)}') from exc
    if not text.strip():
        raise JsonStoreError(f'데이터 파일이 비어 있습니다: {os.path.basename(path)}')
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise JsonStoreError(f'데이터 파일이 손상되었습니다: {os.path.basename(path)}') from exc
    if isinstance(default, list) and not isinstance(data, list):
        raise JsonStoreError(f'데이터 파일 형식이 리스트가 아닙니다: {os.path.basename(path)}')
    return data


def atomic_write(path, obj):
    """임시 파일에 모두 쓴 다음 원래 이름으로 바꾼다."""
    directory = os.path.dirname(path) or '.'
    fd, tmp = tempfile.mkstemp(dir=directory, prefix='.tmp-', suffix='.json')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as handle:
            json.dump(obj, handle, ensure_ascii=False, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        last_err = None
        for _ in range(20):
            try:
                os.replace(tmp, path)
                return
            except PermissionError as exc:
                last_err = exc
                time.sleep(0.05)
        raise JsonStoreError(f'저장 파일 교체에 실패했습니다: {os.path.basename(path)}') from last_err
    except Exception:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass
        raise


def run_edit(specs, mutate):
    """specs의 파일을 경로 순으로 잠근 뒤 mutate(docs)를 실행하고, 성공 시 저장한다.

    specs: (경로, 파일이 없을 때의 기본값) 목록.
    mutate 안에서 StoreAbort를 던지면 어떤 파일도 쓰지 않고 그 응답을 반환한다.
    Doc.skip이 True인 문서는 저장하지 않는다.
    """
    ordered = []
    seen = set()
    for path, default in sorted(specs, key=lambda item: os.path.abspath(item[0])):
        absolute = os.path.abspath(path)
        if absolute in seen:
            continue
        seen.add(absolute)
        ordered.append((absolute, path, default))

    thread_locks = []
    file_locks = []
    try:
        for absolute, path, default in ordered:
            thread_lock = _thread_lock(absolute)
            thread_lock.acquire()
            thread_locks.append(thread_lock)
            file_lock = _FileLock(absolute)
            try:
                file_lock.acquire()
            except Exception:
                file_locks.append(file_lock)
                raise
            file_locks.append(file_lock)

        docs = {}
        for absolute, path, default in ordered:
            docs[path] = Doc(read_json(absolute, default))

        try:
            result = mutate(docs)
        except StoreAbort as aborted:
            return aborted.response

        for absolute, path, default in ordered:
            doc = docs[path]
            if not doc.skip:
                atomic_write(absolute, doc.data)
        return result
    finally:
        for file_lock in reversed(file_locks):
            file_lock.release()
        for thread_lock in reversed(thread_locks):
            thread_lock.release()
