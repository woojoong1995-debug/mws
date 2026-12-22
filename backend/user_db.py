# =====================================================
# user_db.py - 회원(직원 계정) 데이터 저장소 유틸리티
# - users.json 읽기, 그리고 json_store를 통한 잠금·원자적 저장
# - 비밀번호 SHA256 해시 변환
# - 최초 실행 시 기본 운영자(admin) 계정 자동 생성
# - 기존 계정 호환(team 기본값 보완) 및 사용자 소속 팀 조회
# =====================================================

import hashlib
import os
import time

from json_store import read_json, run_edit

# 회원 계정 정보가 저장되는 JSON 파일 경로 (backend/users.json)
USERS_FILE = os.path.join(os.path.dirname(__file__), 'users.json')


def _default_admin():
    return {
        'id': int(time.time() * 1000),
        'name': '운영자',
        'username': 'admin',
        'password': hash_password('admin1234'),
        'role': 'admin',
        'team': 'material',
        'status': 'active',
        'created': time.strftime('%Y-%m-%d'),
    }


# ─────────────────────────────────────────────────────
# 비밀번호 해시화
# - 평문 비밀번호를 그대로 저장하지 않고 SHA256 16진수 문자열로 변환
# ─────────────────────────────────────────────────────
def hash_password(password):
    return hashlib.sha256(password.encode('utf-8')).hexdigest()


# ─────────────────────────────────────────────────────
# 회원 목록 불러오기
# - 파일이 없으면 잠금을 잡은 뒤 기본 운영자(admin) 계정을 한 번만 생성
# - 기존 회원 데이터에 'team' 필드가 누락된 경우 'material'로 자동 보완
# - 파일이 비었거나 손상됐으면 예외 (빈 목록으로 덮어쓰지 않음)
# ─────────────────────────────────────────────────────
def load_users():
    if not os.path.exists(USERS_FILE):
        def create_admin(docs):
            users = docs[USERS_FILE].data
            if users:
                docs[USERS_FILE].skip = True
                return users
            users.append(_default_admin())
            print("[알림] 기본 운영자 계정이 생성됐습니다.")
            print("       아이디: admin / 비밀번호: admin1234")
            print("       로그인 후 비밀번호를 변경하세요!")
            return users

        return run_edit([(USERS_FILE, [])], create_admin)

    users = read_json(USERS_FILE, [])
    if any('team' not in u for u in users):
        def fill_team(docs):
            current = docs[USERS_FILE].data
            changed = False
            for user in current:
                if 'team' not in user:
                    user['team'] = 'material'
                    changed = True
            if not changed:
                docs[USERS_FILE].skip = True
            return current

        return run_edit([(USERS_FILE, [])], fill_team)
    return users


# ─────────────────────────────────────────────────────
# 사용자 소속 팀 조회
# - 운영자(admin)는 팀 제한 없이 전체 접근 가능하므로 'admin' 반환
# - 일반/관리자 계정은 'team' 값 반환(없으면 'material')
# ─────────────────────────────────────────────────────
def get_user_team(user):
    if not user:
        return 'material'
    if user.get('role') == 'admin':
        return 'admin'
    return user.get('team', 'material')

