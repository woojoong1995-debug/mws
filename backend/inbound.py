# =====================================================
# inbound.py - 입고 등록 API
# - 입고 요청 데이터(품목명, 창고, 위치 등) 유효성 검증
# - 카테고리 미지정 시 품번/품목명 기준 자동 분류(detect_category)
# - 원단(fabric) 입고 시 규격(가로×세로×길이÷1,000,000) 기반
#   1롤 무게(unit_weight) 및 총 무게(weight) 자동 계산
# - data.json 레코드 저장(add_record) 및 카탈로그 갱신(upsert_catalog)
# =====================================================

from flask import Blueprint, jsonify, request, session
from catalog import CATALOG_FILE, apply_catalog
from database import DB_FILE, assign_id, detect_category
from json_store import run_edit

# 입고 관련 라우트를 묶는 Blueprint 생성
inbound_bp = Blueprint('inbound', __name__)


# ─────────────────────────────────────────────────────
# 입고 등록 API (POST /api/inbound)
# - 필수 입력값 검증 후 입고('in') 레코드 생성
# - 원단 규격이 있으면 1롤당 무게 및 롤 단위 총 무게 계산
# - 재고 데이터 저장 및 품목 카탈로그 동기화
# ─────────────────────────────────────────────────────
@inbound_bp.route('/api/inbound', methods=['POST'])
def add_inbound():
    body = request.get_json(silent=True)

    # 1. 필수 입력 항목 검증
    if not body:
        return jsonify({'success': False, 'message': '데이터가 없습니다'}), 400
    if not body.get('name'):
        return jsonify({'success': False, 'message': '품목명을 입력하세요'}), 400
    if not body.get('wh'):
        return jsonify({'success': False, 'message': '창고를 선택하세요'}), 400
    if not body.get('loc'):
        return jsonify({'success': False, 'message': '위치를 입력하세요'}), 400

    # 2. 카테고리가 비어 있으면 품번(1순위)/품목명(2순위)으로 자동 판별
    if not body.get('cat'):
        body['cat'] = detect_category(body.get('name', ''), body.get('code', ''))

    # 3. 담당자 기본값 보정
    if not body.get('person'):
        body['person'] = ''

    # 4. 원단(fabric) 규격 기반 1롤당 무게 및 총 무게 계산
    # - 계산식: 1롤 무게(kg) = (가로 * 세로 * 길이) / 1,000,000
    # - 롤('roll') 단위 입고 시 롤 수 * 1롤 무게로 총 무게 산출
    if body.get('item_type') == 'fabric':
        fu = body.get('fabric_unit') or 'roll'
        body['fabric_unit'] = fu
        sw = float(body.get('spec_w') or 0)
        sl = float(body.get('spec_l') or 0)
        sm = float(body.get('spec_m') or 0)
        if sw > 0 and sl > 0 and sm > 0:
            uw = round((sw * sl * sm) / 1000000.0, 6)
            body['unit_weight'] = uw
            if fu == 'roll' and float(body.get('rolls') or 0) > 0:
                body['weight'] = round(float(body['rolls']) * uw, 3)

    # 5. 생성자/구분/소진 상태 메타데이터 설정 및 저장
    body['created_by'] = session.get('username', '')
    body['kind'] = 'in'
    body['depleted'] = False

    def work(docs):
        record = assign_id(docs[DB_FILE].data, body)
        if not apply_catalog(docs[CATALOG_FILE].data, body):
            docs[CATALOG_FILE].skip = True
        return jsonify({'success': True, 'data': record}), 201

    return run_edit([(DB_FILE, []), (CATALOG_FILE, [])], work)