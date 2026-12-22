# =====================================================
# users.py - 운영자(admin) 직원 계정 및 등급 관리 API
# - 전체 직원 목록 조회(비밀번호 제외)
# - 회원가입 승인(approve) / 거절(reject)
# - 계정 비활성화/강제 탈퇴(deactivate) / 계정 복구(activate)
# - 직원 완전 삭제(DELETE) 및 등급 변경(manager / user)
# =====================================================

from flask import Blueprint, jsonify, request, session
from json_store import StoreAbort, run_edit
from user_db import USERS_FILE, load_users

# 직원 관리 라우트를 묶는 Blueprint 생성
users_bp = Blueprint('users', __name__)


# ─────────────────────────────────────────────────────
# 운영자(admin) 권한 검증 헬퍼 함수
# - 로그인 세션 여부 확인 후 role이 'admin'이 아니면 401/403 반환
# ─────────────────────────────────────────────────────
def require_admin():
    if 'user_id' not in session:
        return jsonify({'success': False, 'message': '로그인이 필요합니다'}), 401
    if session.get('role') != 'admin':
        return jsonify({'success': False, 'message': '운영자만 접근할 수 있습니다'}), 403
    return None


# ─────────────────────────────────────────────────────
# 전체 직원 목록 조회 API (운영자 전용)
# - 보안을 위해 비밀번호 필드는 제외하고 반환
# - 계정 상태: pending(승인대기), active(활성), inactive(강제탈퇴/비활성)
# ─────────────────────────────────────────────────────
@users_bp.route('/api/users', methods=['GET'])
def get_users():
    err = require_admin()
    if err:
        return err

    users = load_users()

    safe_users = []
    for u in users:
        safe_users.append({
            'id': u.get('id'),
            'name': u.get('name'),
            'username': u.get('username'),
            'role': u.get('role', 'user'),
            'team': u.get('team', 'material'),
            'status': u.get('status', 'active'),
            'created': u.get('created', ''),
        })

    return jsonify({'success': True, 'data': safe_users})


# ─────────────────────────────────────────────────────
# 회원가입 승인 API (운영자 전용)
# - 'pending' 상태인 계정만 'active'로 전환해 로그인 허용
# ─────────────────────────────────────────────────────
@users_bp.route('/api/users/<int:user_id>/approve', methods=['POST'])
def approve_user(user_id):
    err = require_admin()
    if err:
        return err

    def work(docs):
        for user in docs[USERS_FILE].data:
            if user.get('id') == user_id:
                if user.get('status') != 'pending':
                    raise StoreAbort((jsonify({'success': False, 'message': '승인 대기 중인 계정이 아닙니다'}), 400))
                user['status'] = 'active'
                return jsonify({'success': True, 'message': f"{user['name']} 계정이 승인됐습니다"})
        raise StoreAbort((jsonify({'success': False, 'message': '사용자를 찾을 수 없습니다'}), 404))

    return run_edit([(USERS_FILE, [])], work)


# ─────────────────────────────────────────────────────
# 회원가입 거절 API (운영자 전용)
# - 가입 신청/대상 계정을 사용자 목록에서 제거
# ─────────────────────────────────────────────────────
@users_bp.route('/api/users/<int:user_id>/reject', methods=['POST'])
def reject_user(user_id):
    err = require_admin()
    if err:
        return err

    def work(docs):
        doc = docs[USERS_FILE]
        target = next((u for u in doc.data if u.get('id') == user_id), None)
        if not target:
            raise StoreAbort((jsonify({'success': False, 'message': '사용자를 찾을 수 없습니다'}), 404))
        doc.data = [u for u in doc.data if u.get('id') != user_id]
        return jsonify({'success': True, 'message': f"{target['name']} 가입이 거절됐습니다"})

    return run_edit([(USERS_FILE, [])], work)


# ─────────────────────────────────────────────────────
# 계정 비활성화 / 강제 탈퇴 API (운영자 전용)
# - 퇴사자 등의 로그인을 차단하기 위해 'inactive' 상태로 변경
# - 자기 자신의 계정은 비활성화할 수 없도록 방지
# ─────────────────────────────────────────────────────
@users_bp.route('/api/users/<int:user_id>/deactivate', methods=['POST'])
def deactivate_user(user_id):
    err = require_admin()
    if err:
        return err

    if session.get('user_id') == user_id:
        return jsonify({'success': False, 'message': '자신의 계정은 탈퇴시킬 수 없습니다'}), 400

    def work(docs):
        for user in docs[USERS_FILE].data:
            if user.get('id') == user_id:
                user['status'] = 'inactive'
                return jsonify({'success': True, 'message': f"{user['name']} 계정이 비활성화됐습니다"})
        raise StoreAbort((jsonify({'success': False, 'message': '사용자를 찾을 수 없습니다'}), 404))

    return run_edit([(USERS_FILE, [])], work)


# ─────────────────────────────────────────────────────
# 계정 복구 API (운영자 전용)
# - 비활성('inactive') 계정을 다시 'active' 상태로 복구
# ─────────────────────────────────────────────────────
@users_bp.route('/api/users/<int:user_id>/activate', methods=['POST'])
def activate_user(user_id):
    err = require_admin()
    if err:
        return err

    def work(docs):
        for user in docs[USERS_FILE].data:
            if user.get('id') == user_id:
                user['status'] = 'active'
                return jsonify({'success': True, 'message': f"{user['name']} 계정이 복구됐습니다"})
        raise StoreAbort((jsonify({'success': False, 'message': '사용자를 찾을 수 없습니다'}), 404))

    return run_edit([(USERS_FILE, [])], work)


# ─────────────────────────────────────────────────────
# 직원 계정 완전 삭제 API (운영자 전용)
# - users.json에서 해당 사용자 데이터를 영구 삭제
# - 자기 자신의 계정은 삭제할 수 없도록 방지
# ─────────────────────────────────────────────────────
@users_bp.route('/api/users/<int:user_id>', methods=['DELETE'])
def delete_user(user_id):
    err = require_admin()
    if err:
        return err

    if session.get('user_id') == user_id:
        return jsonify({'success': False, 'message': '자신의 계정은 삭제할 수 없습니다'}), 400

    def work(docs):
        doc = docs[USERS_FILE]
        target = next((u for u in doc.data if u.get('id') == user_id), None)
        if not target:
            raise StoreAbort((jsonify({'success': False, 'message': '사용자를 찾을 수 없습니다'}), 404))
        doc.data = [u for u in doc.data if u.get('id') != user_id]
        return jsonify({'success': True, 'message': f"{target['name']} 계정이 삭제됐습니다"})

    return run_edit([(USERS_FILE, [])], work)


# ─────────────────────────────────────────────────────
# 사용자 등급 변경 API (운영자 전용)
# - 'manager'(관리자) 또는 'user'(일반)로만 변경 가능
# - 자기 자신 및 기존 'admin'(총괄) 계정의 등급 변경은 차단
# ─────────────────────────────────────────────────────
@users_bp.route('/api/users/<int:user_id>/set-role', methods=['POST'])
def set_role(user_id):
    err = require_admin()
    if err:
        return err

    body = request.get_json(silent=True) or {}
    new_role = body.get('role', '')
    if new_role not in ('manager', 'user'):
        return jsonify({'success': False, 'message': "role은 manager 또는 user만 가능합니다"}), 400

    if session.get('user_id') == user_id:
        return jsonify({'success': False, 'message': '자신의 등급은 변경할 수 없습니다'}), 400

    def work(docs):
        for user in docs[USERS_FILE].data:
            if user.get('id') == user_id:
                if user.get('role') == 'admin':
                    raise StoreAbort((jsonify({'success': False, 'message': '총괄 계정의 등급은 변경할 수 없습니다'}), 400))
                user['role'] = new_role
                label = '관리자' if new_role == 'manager' else '일반'
                return jsonify({'success': True, 'message': f"{user['name']} 등급이 {label}(으)로 변경됐습니다"})
        raise StoreAbort((jsonify({'success': False, 'message': '사용자를 찾을 수 없습니다'}), 404))

    return run_edit([(USERS_FILE, [])], work)