# =====================================================
# returns.py - 환입(반품/자투리 회수) 등록 API
# - 환입 요청 데이터(품번, 창고, 위치 등) 유효성 검증
# - 카테고리 미지정 시 품번(1순위)/품목명(2순위) 기준 자동 분류
# - 원단(fabric) 환입 시 단위('kg' 기본, SET/m/ea 등 지정 단위 유지) 보정
# - data.json 환입('hwanjip') 레코드 저장 및 카탈로그 갱신
# =====================================================

from flask import Blueprint, jsonify, request, session
from catalog import CATALOG_FILE, apply_catalog
from database import DB_FILE, assign_id, detect_category
from json_store import run_edit

# 환입 관련 라우트를 묶는 Blueprint 생성
returns_bp = Blueprint('returns', __name__)


# ─────────────────────────────────────────────────────
# 환입 등록 API (POST /api/return)
# - 필수 입력값 검증 후 환입('hwanjip') 레코드 생성
# - 원단 환입은 자투리 무게 기준 'kg'를 기본으로 하되,
#   SET / 길이(m) / 개수(ea) 등 별도 단위가 있으면 해당 단위 유지
# - 재고 데이터 저장 및 품목 카탈로그 동기화
# ─────────────────────────────────────────────────────
@returns_bp.route('/api/return', methods=['POST'])
def add_return():
    body = request.get_json(silent=True)

    # 1. 필수 입력 항목 검증
    if not body:
        return jsonify({'success': False, 'message': '데이터가 없습니다'}), 400
    if not body.get('code'):
        return jsonify({'success': False, 'message': '품번을 입력하세요'}), 400
    if not body.get('wh'):
        return jsonify({'success': False, 'message': '창고를 선택하세요'}), 400
    if not body.get('loc'):
        return jsonify({'success': False, 'message': '위치를 입력하세요'}), 400

    # 2. 카테고리가 비어 있으면 품번/품목명 기준으로 자동 판별
    if not body.get('cat'):
        body['cat'] = detect_category(body.get('name', ''), body.get('code', ''))

    # 3. 담당자 기본값 보정
    if not body.get('person'):
        body['person'] = ''

    # 4. 원단 환입 단위 설정 (롤 원단 자투리는 'kg' 기본, SET/m/개수 단위는 유지)
    if body.get('item_type') == 'fabric':
        fu = body.get('fabric_unit') or 'kg'
        body['fabric_unit'] = fu

    # 5. 생성자/구분/소진 상태 메타데이터 설정 및 저장
    body['created_by'] = session.get('username', '')
    body['kind'] = 'hwanjip'
    body['depleted'] = False

    def work(docs):
        record = assign_id(docs[DB_FILE].data, body)
        if not apply_catalog(docs[CATALOG_FILE].data, body):
            docs[CATALOG_FILE].skip = True
        return jsonify({'success': True, 'data': record}), 201

    return run_edit([(DB_FILE, []), (CATALOG_FILE, [])], work)