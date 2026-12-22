# =====================================================
# auth.py - 인증(회원가입 / 로그인 / 로그아웃 / 세션 / 비밀번호 변경) API
# - 직원 계정 가입 신청 및 승인 대기 처리
# - 비밀번호 해시 검증 및 Flask 세션 기반 로그인 유지
# - 현재 로그인 사용자 정보 조회 및 본인 비밀번호 변경
# =====================================================

import time

from flask import Blueprint, jsonify, request, session
from json_store import StoreAbort, run_edit
from user_db import USERS_FILE, hash_password, load_users

# 인증 관련 라우트를 묶는 Blueprint 생성
auth_bp = Blueprint('auth', __name__)


# ─────────────────────────────────────────────────────
# 회원가입 신청 API
# - 필수 입력값(이름, 아이디, 비밀번호, 팀) 검증
# - 아이디 중복 체크 후 'pending'(승인 대기) 상태로 저장
# ─────────────────────────────────────────────────────
@auth_bp.route('/api/auth/register', methods=['POST'])
def register():
    body = request.get_json(silent=True)
    if not body:
        return jsonify({'success': False, 'message': '데이터가 없습니다'}), 400

    name = (body.get('name') or '').strip()
    username = (body.get('username') or '').strip()
    password = (body.get('password') or '').strip()
    team = (body.get('team') or '').strip()

    if not name:
        return jsonify({'success': False, 'message': '이름을 입력하세요'}), 400
    if not username:
        return jsonify({'success': False, 'message': '아이디를 입력하세요'}), 400
    if not password or len(password) < 4:
        return jsonify({'success': False, 'message': '비밀번호는 4자 이상이어야 합니다'}), 400
    if team not in ('material', 'production'):
        return jsonify({'success': False, 'message': '팀을 선택 해주세요'}), 400

    load_users()

    def work(docs):
        users = docs[USERS_FILE].data
        if any(u.get('username') == username for u in users):
            raise StoreAbort((jsonify({'success': False, 'message': '이미 사용 중인 아이디입니다'}), 400))

        new_id = int(time.time() * 1000)
        existing = {u.get('id') for u in users}
        while new_id in existing:
            new_id += 1
        users.append({
            'id': new_id,
            'name': name,
            'username': username,
            'password': hash_password(password),
            'role': 'user',
            'team': team,
            'status': 'pending',
            'created': time.strftime('%Y-%m-%d'),
        })
        return jsonify({'success': True, 'message': '회원가입 신청 완료! 운영자 승인 후 로그인 가능합니다'}), 201

    return run_edit([(USERS_FILE, [])], work)


# ─────────────────────────────────────────────────────
# 로그인 API
# - 아이디/비밀번호 해시 일치 여부 확인
# - 승인 대기('pending') 또는 비활성('inactive') 계정 차단
# - 세션에 사용자 정보 저장 후 영구 세션(permanent) 활성화
# ─────────────────────────────────────────────────────
@auth_bp.route('/api/auth/login', methods=['POST'])
def login():
    body = request.get_json(silent=True)
    if not body:
        return jsonify({'success': False, 'message': '데이터가 없습니다'}), 400

    username = (body.get('username') or '').strip()
    password = (body.get('password') or '').strip()

    users = load_users()

    user = next((u for u in users if u.get('username') == username), None)
    if not user:
        return jsonify({'success': False, 'message': '아이디 또는 비밀번호가 틀렸습니다'}), 401
    if user.get('password') != hash_password(password):
        return jsonify({'success': False, 'message': '아이디 또는 비밀번호가 틀렸습니다'}), 401

    if user.get('status') == 'pending':
        return jsonify({'success': False, 'message': '운영자 승인 대기 중입니다'}), 403
    if user.get('status') == 'inactive':
        return jsonify({'success': False, 'message': '비활성화된 계정입니다. 운영자에게 문의하세요'}), 403

    session['user_id'] = user['id']
    session['username'] = user['username']
    session['name'] = user['name']
    session['role'] = user.get('role', 'user')
    session['team'] = user.get('team', 'material')
    session.permanent = True

    return jsonify({
        'success': True,
        'user': {
            'id': user['id'],
            'name': user['name'],
            'username': user['username'],
            'role': user.get('role', 'user'),
            'team': user.get('team', 'material'),
        }
    })


# ─────────────────────────────────────────────────────
# 로그아웃 API
# - 현재 세션 데이터를 모두 비워 로그아웃 처리
# ─────────────────────────────────────────────────────
@auth_bp.route('/api/auth/logout', methods=['POST'])
def logout():
    session.clear()
    return jsonify({'success': True, 'message': '로그아웃 완료'})


# ─────────────────────────────────────────────────────
# 현재 로그인 정보 조회 API
# - 앱 진입/새로고침 시 세션 유효 여부 및 사용자 권한/팀 반환
# ─────────────────────────────────────────────────────
@auth_bp.route('/api/auth/me', methods=['GET'])
def get_me():
    if 'user_id' not in session:
        return jsonify({'success': False, 'message': '로그인이 필요합니다'}), 401

    return jsonify({
        'success': True,
        'user': {
            'id': session.get('user_id'),
            'name': session.get('name'),
            'username': session.get('username'),
            'role': session.get('role', 'user'),
            'team': session.get('team', 'material'),
        }
    })


# ─────────────────────────────────────────────────────
# 비밀번호 변경 API
# - 로그인된 본인 계정에 한해 현재 비밀번호 확인 후 새 비밀번호로 갱신
# ─────────────────────────────────────────────────────
@auth_bp.route('/api/auth/change-password', methods=['POST'])
def change_password():
    if 'user_id' not in session:
        return jsonify({'success': False, 'message': '로그인이 필요합니다'}), 401

    body = request.get_json(silent=True)
    if not body:
        return jsonify({'success': False, 'message': '데이터가 없습니다'}), 400

    current = (body.get('current') or '').strip()
    new_pw = (body.get('new_password') or '').strip()

    if not current or not new_pw:
        return jsonify({'success': False, 'message': '모든 항목을 입력하세요'}), 400
    if len(new_pw) < 4:
        return jsonify({'success': False, 'message': '새 비밀번호는 4자 이상이어야 합니다'}), 400

    def work(docs):
        for user in docs[USERS_FILE].data:
            if user.get('id') == session['user_id']:
                if user.get('password') != hash_password(current):
                    raise StoreAbort((jsonify({'success': False, 'message': '현재 비밀번호가 틀렸습니다'}), 401))
                user['password'] = hash_password(new_pw)
                return jsonify({'success': True, 'message': '비밀번호가 변경되었습니다'})
        raise StoreAbort((jsonify({'success': False, 'message': '사용자 정보를 찾을 수 없습니다'}), 404))

    return run_edit([(USERS_FILE, [])], work)