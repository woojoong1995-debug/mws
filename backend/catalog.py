# =====================================================
# catalog.py - 품목 카탈로그 저장소 및 관리 API
# - catalog.json 읽기, 그리고 json_store를 통한 잠금·원자적 저장(재고 소진 후에도 품목 기준 영구 보존)
# - 입고/환입 시 품번별 품목명, 카테고리, 유형, 단위, 원단 규격(spec) 및
#   1롤 표준 무게(unit_weight = 가로 * 세로 * 길이 / 1,000,000) 갱신
# - 품번/품목명 검색 API 및 운영자/관리자(admin, manager) 전용 CRUD API
# =====================================================

import os
from flask import Blueprint, jsonify, request, session

from json_store import StoreAbort, read_json, run_edit

# 품목 카탈로그 관련 라우트를 묶는 Blueprint 생성
catalog_bp = Blueprint('catalog', __name__)

# 품목 기준 정보가 저장되는 JSON 파일 경로 (backend/catalog.json)
CATALOG_FILE = os.path.join(os.path.dirname(__file__), 'catalog.json')


# ─────────────────────────────────────────────────────
# 카탈로그 목록 불러오기
# - catalog.json이 없으면 빈 리스트([]) 반환
# - 파일이 비었거나 손상됐으면 예외 (빈 목록으로 덮어쓰지 않음)
# ─────────────────────────────────────────────────────
def load_catalog():
    return read_json(CATALOG_FILE, [])


# ─────────────────────────────────────────────────────
# 입고/환입 레코드 기준 카탈로그 등록 및 갱신 (이미 잠긴 목록에 사용)
# - 품번(code)이 비어 있으면 False (저장할 변경 없음)
# - 기존 품번이 있으면 품목명/카테고리/유형/단위/규격을 업데이트하되,
#   기존 규격이 이미 있고 update_default_spec이 False면 기존 규격 유지
# - 환입('hwanjip')에서 'kg'만 입력된 경우 기존 'roll' 단위 설정 보호
# - 새 품번이면 계산된 1롤 무게(unit_weight)와 함께 추가
# ─────────────────────────────────────────────────────
def apply_catalog(catalog, record):
    code = (record.get('code') or '').strip()
    if not code:
        return False

    name = (record.get('name') or '').strip()
    cat = (record.get('cat') or '').strip()
    item_type = record.get('item_type') or 'normal'
    fabric_unit = record.get('fabric_unit') or ('roll' if item_type == 'fabric' else '')
    spec_w = float(record.get('spec_w') or 0)
    spec_l = float(record.get('spec_l') or 0)
    spec_m = float(record.get('spec_m') or 0)
    unit_weight = float(record.get('unit_weight') or 0)
    update_spec = bool(record.get('update_default_spec', False))

    for item in catalog:
        if (item.get('code') or '').strip() == code:
            if name:
                item['name'] = name
            if cat:
                item['cat'] = cat
            item['item_type'] = item_type

            # 환입 시 임시 단위('kg')로 들어온 경우 기존 'roll' 단위를 덮어쓰지 않음
            if fabric_unit and not (
                record.get('kind') == 'hwanjip' and fabric_unit == 'kg' and item.get('fabric_unit') == 'roll'
            ):
                item['fabric_unit'] = fabric_unit

            # 규격(w, l, m)이 모두 있으면 1롤 표준 무게를 자동 계산해 반영
            has_existing_spec = bool(item.get('spec_w') and item.get('spec_l') and item.get('spec_m'))
            if spec_w and spec_l and spec_m and (not has_existing_spec or update_spec):
                item['spec_w'] = spec_w
                item['spec_l'] = spec_l
                item['spec_m'] = spec_m
                item['unit_weight'] = round((spec_w * spec_l * spec_m) / 1000000.0, 6)
            elif unit_weight and not item.get('unit_weight'):
                item['unit_weight'] = unit_weight
            return True

    calc_uw = round((spec_w * spec_l * spec_m) / 1000000.0, 6) if (spec_w and spec_l and spec_m) else unit_weight
    catalog.append({
        'code': code,
        'name': name,
        'cat': cat,
        'item_type': item_type,
        'fabric_unit': 'roll' if (record.get('kind') == 'hwanjip' and fabric_unit == 'kg') else fabric_unit,
        'spec_w': spec_w,
        'spec_l': spec_l,
        'spec_m': spec_m,
        'unit_weight': calc_uw,
    })
    return True


def upsert_catalog(record):
    """카탈로그만 잠그고 품번 하나를 반영한다."""
    def work(docs):
        if not apply_catalog(docs[CATALOG_FILE].data, record):
            docs[CATALOG_FILE].skip = True

    run_edit([(CATALOG_FILE, [])], work)


# ─────────────────────────────────────────────────────
# 품목 카탈로그 검색 API (로그인 사용자 공용)
# - 쿼리 파라미터 'q'로 품번 또는 품목명 부분 일치 검색
# - 품번(code) 오름차순 정렬 후 반환
# ─────────────────────────────────────────────────────
@catalog_bp.route('/api/catalog', methods=['GET'])
def search_catalog():
    q = (request.args.get('q') or '').strip().lower()
    catalog = load_catalog()
    if q:
        catalog = [
            c for c in catalog
            if q in (c.get('code') or '').lower()
            or q in (c.get('name') or '').lower()
        ]
    catalog.sort(key=lambda x: (x.get('code') or ''))
    return jsonify({'success': True, 'data': catalog})


# ─────────────────────────────────────────────────────
# 운영자(admin) 또는 관리자(manager) 권한 확인 헬퍼
# - 미로그인 시 401, 일반 사용자('user') 등 권한 부족 시 403 반환
# ─────────────────────────────────────────────────────
def _require_admin_or_manager():
    if 'user_id' not in session:
        return jsonify({'success': False, 'message': '로그인이 필요합니다'}), 401
    if session.get('role') not in ('admin', 'manager'):
        return jsonify({'success': False, 'message': '관리자 이상만 접근할 수 있습니다'}), 403
    return None


# ─────────────────────────────────────────────────────
# 전체 품목 카탈로그 조회 API (관리자/운영자 전용)
# - 품목관리 화면용 전체 목록을 품번 순으로 반환
# ─────────────────────────────────────────────────────
@catalog_bp.route('/api/catalog/all', methods=['GET'])
def list_catalog_all():
    err = _require_admin_or_manager()
    if err:
        return err
    catalog = load_catalog()
    catalog.sort(key=lambda x: (x.get('code') or ''))
    return jsonify({'success': True, 'data': catalog})


# ─────────────────────────────────────────────────────
# 품목 카탈로그 수정 API (관리자/운영자 전용)
# - 품번 변경 시 기존 품번과 중복 여부 검사
# - 품목명, 카테고리, 유형, 원단 단위, 규격 및 1롤 무게 갱신
# ─────────────────────────────────────────────────────
@catalog_bp.route('/api/catalog/<path:code>', methods=['PUT'])
def update_catalog(code):
    err = _require_admin_or_manager()
    if err:
        return err

    body = request.get_json(silent=True) or {}

    def work(docs):
        catalog = docs[CATALOG_FILE].data
        target = next((c for c in catalog if (c.get('code') or '') == code), None)
        if not target:
            raise StoreAbort((jsonify({'success': False, 'message': '해당 품번을 찾을 수 없습니다'}), 404))

        new_code = (body.get('code') or '').strip()
        if new_code and new_code != code:
            if any((c.get('code') or '') == new_code for c in catalog):
                raise StoreAbort((jsonify({'success': False, 'message': '이미 있는 품번입니다'}), 400))
            target['code'] = new_code

        if 'name' in body:
            target['name'] = (body.get('name') or '').strip()
        if 'cat' in body:
            target['cat'] = (body.get('cat') or '').strip()
        if 'item_type' in body:
            target['item_type'] = body.get('item_type') or 'normal'
        if 'fabric_unit' in body:
            target['fabric_unit'] = body.get('fabric_unit') or 'roll'
        if 'spec_w' in body:
            target['spec_w'] = float(body.get('spec_w') or 0)
        if 'spec_l' in body:
            target['spec_l'] = float(body.get('spec_l') or 0)
        if 'spec_m' in body:
            target['spec_m'] = float(body.get('spec_m') or 0)

        if target.get('spec_w') and target.get('spec_l') and target.get('spec_m'):
            target['unit_weight'] = round((target['spec_w'] * target['spec_l'] * target['spec_m']) / 1000000.0, 6)
        elif 'unit_weight' in body:
            target['unit_weight'] = float(body.get('unit_weight') or 0)

        return jsonify({'success': True, 'data': target})

    return run_edit([(CATALOG_FILE, [])], work)


# ─────────────────────────────────────────────────────
# 품목 카탈로그 삭제 API (관리자/운영자 전용)
# - 해당 품번 항목을 catalog.json에서 제거
# ─────────────────────────────────────────────────────
@catalog_bp.route('/api/catalog/<path:code>', methods=['DELETE'])
def delete_catalog(code):
    err = _require_admin_or_manager()
    if err:
        return err

    def work(docs):
        doc = docs[CATALOG_FILE]
        new_catalog = [c for c in doc.data if (c.get('code') or '') != code]
        if len(new_catalog) == len(doc.data):
            raise StoreAbort((jsonify({'success': False, 'message': '해당 품번을 찾을 수 없습니다'}), 404))
        doc.data = new_catalog
        return jsonify({'success': True, 'message': '삭제됐습니다'})

    return run_edit([(CATALOG_FILE, [])], work)