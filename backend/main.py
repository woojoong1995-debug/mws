# =====================================================
# main.py - 창고 재고 관리(MWS) 웹 서버 진입점
# - Flask 앱 및 SocketIO 실시간 통신 초기화
# - 각 기능별 Blueprint 라우터 등록
# - API 로그인 세션 검증 및 프론트엔드 정적 파일 서빙
# =====================================================

from datetime import timedelta
import os
import sys

from flask import Flask, jsonify, request, send_from_directory, session
from flask_cors import CORS
from flask_socketio import SocketIO

# backend 폴더를 모듈 검색 경로에 추가해 다른 라우터/유틸 파일을 불러올 수 있게 함
sys.path.insert(0, os.path.dirname(__file__))

# 기능별 라우터(Blueprint) 모듈 불러오기
from auth import auth_bp
from catalog import catalog_bp
from inbound import inbound_bp
from inventory import inventory_bp
from ocr import ocr_bp
from outbound import outbound_bp
from pending import pending_bp
from req import requests_bp
from returns import returns_bp
from users import users_bp

app = Flask(__name__)

# 프론트엔드 요청 시 쿠키/세션 인증 정보를 함께 주고받을 수 있도록 CORS 설정
CORS(app, supports_credentials=True)

# 실시간 화면 갱신 등을 위한 SocketIO 서버 객체 생성
socketio = SocketIO(app, cors_allowed_origins='*')

# 세션 암호화 키 및 로그인 유지 시간(4시간) 설정
app.secret_key = os.environ.get('SECRET_KEY', 'local-dev-key')
app.permanent_session_lifetime = timedelta(hours=4)

# 프론트엔드(HTML/CSS/JS/이미지) 파일이 위치한 폴더 경로
FRONTEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'frontend'))

# 앱에 등록할 기능별 Blueprint 목록
BLUEPRINTS = [
    auth_bp,       # 로그인/로그아웃/회원가입/세션 확인
    users_bp,      # 사용자/계정/권한 관리
    inbound_bp,    # 입고 등록
    outbound_bp,   # 불출 처리 및 불출 이력 조회
    returns_bp,    # 환입 등록
    inventory_bp,  # 재고 조회, 소진 정리, CSV 내보내기, 수정/삭제, 전산완료
    ocr_bp,        # 식별표 OCR 인식
    requests_bp,   # 생산팀 불출요청 및 확정
    catalog_bp,    # 품목 카탈로그 조회/수정/삭제
    pending_bp,    # 입고대기 관리
]
for bp in BLUEPRINTS:
    app.register_blueprint(bp)

# 로그인하지 않아도 접근 가능한 공개 페이지 및 인증 API 경로
PUBLIC_PATHS = {
    '/',
    '/a-logo.png',
    '/b-logo.png',
    '/api/auth/login',
    '/api/auth/register',
    '/api/auth/me',
}


# ─────────────────────────────────────────────────────
# 로그인 확인 미들웨어
# - 정적 리소스(CSS/JS/이미지)와 공개 API 외의 /api/* 요청은
#   세션에 user_id가 없으면 401 응답으로 차단
# ─────────────────────────────────────────────────────
@app.before_request
def check_auth():
    path = request.path
    if path in PUBLIC_PATHS:
        return None
    if path.startswith(('/static', '/css/', '/js/', '/api/lock')):
        return None
    if path.startswith('/api/') and 'user_id' not in session:
        return jsonify({'success': False, 'message': '로그인이 필요합니다'}), 401
    return None


# ─────────────────────────────────────────────────────
# 프론트엔드 정적 파일 라우트
# ─────────────────────────────────────────────────────
@app.route('/')
def index():
    """메인 웹앱(index.html) 반환"""
    return send_from_directory(FRONTEND_DIR, 'index.html')


@app.route('/a-logo.png')
def logo_light():
    """라이트 모드 로고 이미지 반환"""
    return send_from_directory(FRONTEND_DIR, 'a-logo.png')


@app.route('/b-logo.png')
def logo_dark():
    """다크 모드 로고 이미지 반환"""
    return send_from_directory(FRONTEND_DIR, 'b-logo.png')


@app.route('/css/<path:filename>')
def serve_css(filename):
    """frontend/css 폴더의 스타일시트 파일 반환"""
    return send_from_directory(os.path.join(FRONTEND_DIR, 'css'), filename)


@app.route('/js/<path:filename>')
def serve_js(filename):
    """frontend/js 폴더의 스크립트 파일 반환"""
    return send_from_directory(os.path.join(FRONTEND_DIR, 'js'), filename)


if __name__ == '__main__':
    port = int(os.environ.get('PORT', 5001))
    print("=" * 50)
    print("  C&Tech 창고 재고 관리 서버 시작!")
    print(f"  로컬:    http://localhost:{port}")
    print("=" * 50)
    socketio.run(app, debug=True, host='0.0.0.0', port=port)