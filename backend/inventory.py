# =====================================================
# inventory.py - 재고 조회, Lot 조회, 레코드 관리 및 재고 대조 API
# - 잔여 재고 여부 판별(_has_stock) 및 품번별 보유 Lot/카탈로그 조회(GET /api/lots)
# - 현재 재고 조회(GET /api/inventory) 및 소진 3일 경과 항목 정리(POST /api/cleanup)
# - 전산 대조용 CSV 다운로드(GET /api/export)
# - 단건 수정/삭제(PUT/DELETE /api/record/<id>), 전산완료 처리(POST /api/record/<id>/transfer),
#   운영자 전용 전체 초기화(POST /api/reset-data)
# - 본사 전산 CSV vs MWS 재고(실시간 DB 또는 MWS CSV) 품번 기준 대조(POST /api/reconcile)
# =====================================================

from datetime import date, timedelta
import csv
import io
import re
import time

from flask import Blueprint, Response, jsonify, request, session
from catalog import load_catalog
from database import export_to_csv, load_data, save_data

# 재고/대조 관련 라우트를 묶는 Blueprint 생성
inventory_bp = Blueprint('inventory', __name__)


# ─────────────────────────────────────────────────────
# 항목 잔여 재고 확인 헬퍼
# - 이미 소진(depleted=True)된 항목은 제외
# - 원단(fabric)은 단위(kg, m, set/ea, roll)에 맞는 잔량 필드 확인
# - 일반 품목은 qty > 0 여부 확인
# ─────────────────────────────────────────────────────
def _has_stock(item):
    if item.get('depleted'):
        return False
    if item.get('item_type') == 'fabric':
        fu = item.get('fabric_unit') or 'roll'
        if fu == 'kg':
            return (item.get('weight') or 0) > 0
        if fu == 'm':
            return (item.get('meters') or 0) > 0
        if fu in ('set', 'ea'):
            return (item.get('qty') or 0) > 0
        return (item.get('rolls') or 0) > 0 or (item.get('weight') or 0) > 0
    return (item.get('qty') or 0) > 0


# ─────────────────────────────────────────────────────
# 품번별 보유 Lot 목록 및 카탈로그 규격 조회 API (GET /api/lots)
# - 소진되지 않은 입고('in')/환입('hwanjip') 재고에서 해당 품번의 Lot 수집
# - 카탈로그(catalog.json)에서 일치하는 품번의 규격/단위 정보도 함께 반환
# ─────────────────────────────────────────────────────
@inventory_bp.route('/api/lots', methods=['GET'])
def get_lots_by_code():
    code = (request.args.get('code') or '').strip().upper()
    if not code:
        return jsonify({'success': True, 'lots': [], 'catalog': None})

    data = load_data()
    lots = []
    seen = set()

    for d in data:
        if d.get('kind') in ('in', 'hwanjip') and not d.get('depleted'):
            c = (d.get('code') or '').strip().upper()
            if c == code or c.endswith(code):
                lot = (d.get('lot') or '').strip()
                if lot and lot not in seen:
                    seen.add(lot)
                    lots.append({
                        'lot': lot,
                        'wh': d.get('wh', ''),
                        'loc': d.get('loc', ''),
                        'po': d.get('po', ''),
                    })

    lots.sort(key=lambda x: x['lot'])

    # 카탈로그에서 규격/단위 정보 조회(정확 일치 우선, 없으면 접미사 일치)
    catalog = load_catalog()
    cat_item = next((c for c in catalog if (c.get('code') or '').strip().upper() == code), None)
    if not cat_item:
        cat_item = next((c for c in catalog if (c.get('code') or '').strip().upper().endswith(code)), None)

    return jsonify({'success': True, 'lots': lots, 'catalog': cat_item})


# ─────────────────────────────────────────────────────
# 현재 재고 목록 및 입고/환입 요약 통계 조회 API (GET /api/inventory)
# - 소진되지 않은 입고('in')/환입('hwanjip') 항목 대상
# - 검색어(q: 품명/품번/위치/Lot), 카테고리(cat), 날짜(date) 필터링 지원
# - Lot/날짜 및 수량 기준 정렬 후 오늘/전체 입·환입 통계 함께 반환
# ─────────────────────────────────────────────────────
@inventory_bp.route('/api/inventory', methods=['GET'])
def get_inventory():
    q = request.args.get('q', '').lower().strip()
    cat = request.args.get('cat', '')
    date_param = request.args.get('date', '').strip()
    today = date.today().isoformat()
    data = load_data()

    items = [d for d in data if d.get('kind') in ('in', 'hwanjip') and not d.get('depleted')]

    if q:
        items = [
            i for i in items
            if q in (i.get('name') or '').lower()
            or q in (i.get('code') or '').lower()
            or q in (i.get('loc') or '').lower()
            or q in (i.get('lot') or '').lower()
        ]

    if cat:
        items = [i for i in items if (i.get('cat') or '기타') == cat]

    if date_param:
        items = [i for i in items if i.get('date') == date_param]

    def _qty_of(x):
        if x.get('item_type') == 'fabric':
            fu = x.get('fabric_unit') or 'roll'
            if fu == 'kg':
                return x.get('weight') or 0
            if fu == 'm':
                return x.get('meters') or 0
            if fu in ('set', 'ea'):
                return x.get('qty') or 0
            return x.get('rolls') or 0
        return x.get('qty') or 0

    items.sort(key=lambda x: (
        x.get('lot', '') or x.get('date', ''),
        _qty_of(x),
    ))

    all_in = [d for d in data if d.get('kind') == 'in']
    all_hj = [d for d in data if d.get('kind') == 'hwanjip']

    return jsonify({
        'success': True,
        'data': items,
        'total_in': len(all_in),
        'today_in': len([d for d in all_in if d.get('date') == today]),
        'total_hj': len([d for d in all_hj if not d.get('depleted')]),
        'today_hj': len([d for d in all_hj if d.get('date') == today]),
    })


# ─────────────────────────────────────────────────────
# 소진 재고 자동 정리 API (POST /api/cleanup)
# - 소진일(depleted_at, 없으면 date) 기준 3일이 지난 소진 재고 제거
# ─────────────────────────────────────────────────────
@inventory_bp.route('/api/cleanup', methods=['POST'])
def cleanup():
    today = date.today()
    cutoff = (today - timedelta(days=3)).isoformat()
    data = load_data()
    before = len(data)

    cleaned = [
        d for d in data
        if not (
            d.get('depleted')
            and d.get('kind') in ('in', 'hwanjip')
            and (d.get('depleted_at') or d.get('date') or '') < cutoff
        )
    ]

    removed = before - len(cleaned)
    if removed > 0:
        save_data(cleaned)

    return jsonify({'success': True, 'removed': removed})


# ─────────────────────────────────────────────────────
# 현재 재고 CSV 다운로드 API (GET /api/export)
# - database.export_to_csv()로 생성한 CSV를 첨부 파일로 응답
# ─────────────────────────────────────────────────────
@inventory_bp.route('/api/export', methods=['GET'])
def export_csv():
    csv_content = export_to_csv()
    if not csv_content:
        return jsonify({'success': False, 'message': '내보낼 데이터가 없습니다'}), 404

    filename = f"warehouse_{date.today().strftime('%Y-%m-%d')}.csv"
    return Response(
        csv_content,
        mimetype='text/csv; charset=utf-8',
        headers={'Content-Disposition': f"attachment; filename={filename}"},
    )


# ─────────────────────────────────────────────────────
# 단건 재고/이력 수정 API (PUT /api/record/<record_id>)
# - 총괄(admin)과 관리자(manager)는 전체 항목 수정 가능
# - 일반 사용자('user')는 본인이 등록(created_by)한 항목만 수정 가능
# ─────────────────────────────────────────────────────
@inventory_bp.route('/api/record/<int:record_id>', methods=['PUT'])
def update_record(record_id):
    body = request.get_json(silent=True)
    if not body:
        return jsonify({'success': False, 'message': '데이터가 없습니다'}), 400

    current_user = session.get('username', '')
    current_role = session.get('role', 'user')

    data = load_data()
    found_idx = None
    for i, item in enumerate(data):
        if item.get('id') == record_id:
            if current_role not in ('admin', 'manager') and item.get('created_by', '') != current_user:
                return jsonify({'success': False, 'message': '본인이 등록한 항목만 수정할 수 있습니다'}), 403
            data[i].update(body)
            data[i]['id'] = record_id
            found_idx = i
            break

    if found_idx is None:
        return jsonify({'success': False, 'message': '항목을 찾을 수 없습니다'}), 404

    save_data(data)
    return jsonify({'success': True, 'data': data[found_idx]})


# ─────────────────────────────────────────────────────
# 단건 재고/이력 삭제 API (DELETE /api/record/<record_id>)
# - 총괄(admin)과 관리자(manager)는 전체 항목 삭제 가능
# - 일반 사용자('user')는 본인이 등록한 항목만 삭제 가능
# ─────────────────────────────────────────────────────
@inventory_bp.route('/api/record/<int:record_id>', methods=['DELETE'])
def remove_record(record_id):
    current_user = session.get('username', '')
    current_role = session.get('role', 'user')

    data = load_data()
    target = next((d for d in data if d.get('id') == record_id), None)
    if not target:
        return jsonify({'success': False, 'message': '항목을 찾을 수 없습니다'}), 404

    if current_role not in ('admin', 'manager') and target.get('created_by', '') != current_user:
        return jsonify({'success': False, 'message': '본인이 등록한 항목만 삭제할 수 있습니다'}), 403

    new_data = [d for d in data if d.get('id') != record_id]
    save_data(new_data)
    return jsonify({'success': True, 'message': '삭제 완료'})


# ─────────────────────────────────────────────────────
# 전체 데이터 초기화 API (POST /api/reset-data)
# - 운영자(admin) 전용이며 현재 로그인 계정의 비밀번호 재확인 필수
# ─────────────────────────────────────────────────────
@inventory_bp.route('/api/reset-data', methods=['POST'])
def reset_data():
    if session.get('role') != 'admin':
        return jsonify({'success': False, 'message': '운영자만 가능합니다'}), 403
    body = request.get_json(silent=True) or {}
    password = (body.get('password') or '').strip()
    from user_db import hash_password, load_users

    users = load_users()
    me = next((u for u in users if u.get('id') == session['user_id']), None)
    if not me or me.get('password') != hash_password(password):
        return jsonify({'success': False, 'message': '비밀번호가 틀렸습니다'}), 401
    save_data([])
    return jsonify({'success': True, 'message': '전체 데이터가 초기화됐습니다'})


# ─────────────────────────────────────────────────────
# 전산 완료 처리 API (POST /api/record/<record_id>/transfer)
# - 로그인 사용자의 전산 반영 완료 여부(transfer_done) 및 일시/처리자 기록
# ─────────────────────────────────────────────────────
@inventory_bp.route('/api/record/<int:record_id>/transfer', methods=['POST'])
def transfer_record(record_id):
    if 'user_id' not in session:
        return jsonify({'success': False, 'message': '로그인이 필요합니다'}), 401

    data = load_data()
    item = next((d for d in data if d.get('id') == record_id), None)
    if not item:
        return jsonify({'success': False, 'message': '항목을 찾을 수 없습니다'}), 404

    item['transfer_done'] = True
    item['transfer_by'] = session.get('name', '')
    item['transfer_at'] = time.strftime('%Y-%m-%d')
    save_data(data)
    return jsonify({'success': True, 'message': '전산 완료 처리됐습니다'})


# =====================================================
# 재고 대조 유틸리티 및 API (본사 전산 CSV vs MWS 재고)
# =====================================================

# ─────────────────────────────────────────────────────
# CSV 바이트 인코딩 자동 디코딩
# - UTF-8 BOM / CP949 / EUC-KR / UTF-8 순으로 판별
# ─────────────────────────────────────────────────────
def _decode_csv_bytes(raw_bytes):
    for enc in ('utf-8-sig', 'cp949', 'euc-kr', 'utf-8'):
        try:
            return raw_bytes.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw_bytes.decode('utf-8', errors='replace')


# ─────────────────────────────────────────────────────
# 수량 문자열에서 숫자와 정규화된 단위 분리
# - 예: '460.01 kg' -> (460.01, 'kg'), '57,600.00 set' -> (57600.0, 'set')
# ─────────────────────────────────────────────────────
def _parse_qty_and_unit(val_str):
    s = (val_str or '').strip()
    if not s:
        return 0.0, ''
    m = re.match(r'^([+-]?[\d,]+(?:\.\d+)?)\s*(.*)$', s)
    if not m:
        return 0.0, ''
    num_str = m.group(1).replace(',', '')
    unit_raw = m.group(2).strip().lower()
    try:
        num = float(num_str)
    except ValueError:
        num = 0.0

    if unit_raw in ('kg', 'kgs'):
        unit = 'kg'
    elif unit_raw in ('set', 'sets'):
        unit = 'set'
    elif unit_raw in ('m', 'meter', 'meters'):
        unit = 'm'
    elif unit_raw in ('roll', 'rolls', '롤'):
        unit = 'roll'
    elif unit_raw in ('ea', '개', 'pcs', ''):
        unit = 'ea'
    else:
        unit = unit_raw
    return num, unit


# ─────────────────────────────────────────────────────
# 본사 전산 CSV 파싱
# - 대리님 양식(1행 A열 '제품', D열 '전산 수량') 및 기존 CSV 양식 모두 지원
# - 합계/총계 행 제외, 연속 행의 품번 계승 및 품번별 수량 합산
# ─────────────────────────────────────────────────────
def _parse_hq_csv(text):
    reader = csv.reader(io.StringIO(text))
    rows = list(reader)
    if not rows:
        return {}

    code_idx = 0
    qty_idx = None
    start_row = 0

    for r_i, row in enumerate(rows[:10]):
        cleaned = [(c or '').strip() for c in row]
        if any(k in cleaned for k in ('제품', '품번', '품목코드')) or any('수량' in c or '재고' in c for c in cleaned):
            for c_i, c_clean in enumerate(cleaned):
                if c_clean in ('제품', '품번', '품목코드'):
                    code_idx = c_i
                elif c_clean == '전산 수량':
                    qty_idx = c_i
                elif qty_idx is None and ('수량' in c_clean or '재고' in c_clean):
                    qty_idx = c_i
            start_row = r_i + 1
            break

    hq_map = {}
    last_code = ''

    for row in rows[start_row:]:
        if not row:
            continue

        raw_code = (row[code_idx] if len(row) > code_idx else '').strip().upper()
        if raw_code in ('합계', '총계', 'TOTAL', '소계'):
            continue

        if raw_code:
            last_code = raw_code
        code = last_code
        if not code:
            continue

        # 지정된 수량 열을 우선 확인하고, 비어 있으면 D열(3) / B열(1) 순으로 탐색
        candidate_indices = []
        if qty_idx is not None:
            candidate_indices.append(qty_idx)
        for fallback_idx in (3, 1):
            if fallback_idx not in candidate_indices:
                candidate_indices.append(fallback_idx)

        raw_qty = ''
        val, unit = 0.0, ''
        for idx in candidate_indices:
            if len(row) > idx:
                cell_val = (row[idx] or '').strip()
                if not cell_val:
                    continue
                parsed_val, parsed_unit = _parse_qty_and_unit(cell_val)
                if parsed_val != 0 or parsed_unit or re.search(r'\d', cell_val):
                    raw_qty = cell_val
                    val, unit = parsed_val, parsed_unit
                    break

        if not raw_qty:
            continue

        norm_u = unit or 'ea'
        if code not in hq_map:
            hq_map[code] = {'qty': 0.0, 'unit': norm_u}
        hq_map[code]['qty'] = round(hq_map[code]['qty'] + val, 3)
        if unit:
            hq_map[code]['unit'] = norm_u

    return hq_map


# ─────────────────────────────────────────────────────
# 업로드된 MWS CSV 파싱
# - (품번, LotNo, 품목명, 창고, 위치, 수량, 단위) 구조의 MWS CSV를 품번별로 집계
# ─────────────────────────────────────────────────────
def _parse_mws_csv(text):
    reader = csv.reader(io.StringIO(text))
    rows = list(reader)
    if not rows:
        return {}

    mws_map = {}
    start_row = 1 if rows and ('품번' in rows[0][0] or 'Lot' in ''.join(rows[0])) else 0

    for row in rows[start_row:]:
        if len(row) < 6:
            continue
        code = (row[0] or '').strip().upper()
        name = (row[2] or '').strip()
        val, parsed_unit = _parse_qty_and_unit(row[5])
        unit_col = (row[6] if len(row) > 6 else '').strip().lower()
        unit = 'roll' if unit_col == '롤' else ('ea' if unit_col == '개' else (unit_col or parsed_unit or 'ea'))

        if not code:
            continue
        if code not in mws_map:
            mws_map[code] = {'name': name, 'qty': 0.0, 'unit': unit, 'kg': 0.0, 'rolls': 0.0}
        mws_map[code]['qty'] += val
        if not mws_map[code]['name'] and name:
            mws_map[code]['name'] = name
    return mws_map


# ─────────────────────────────────────────────────────
# 본사 전산 CSV vs MWS 재고 대조 API (POST /api/reconcile)
# - hq_file(필수)을 파싱하고, mws_file이 있으면 업로드 CSV 기준,
#   없으면 현재 data.json의 미소진 재고 기준으로 품번별 수량 비교
# - 차이(mws_qty - hq_qty)가 0.05 이하이면 'match'(일치),
#   음수이면 'short'(부족), 양수이면 'over'(과다)로 분류
# ─────────────────────────────────────────────────────
@inventory_bp.route('/api/reconcile', methods=['POST'])
def reconcile_inventory():
    if 'hq_file' not in request.files:
        return jsonify({'success': False, 'message': '본사 전산 CSV 파일을 첨부해 주세요'}), 400

    hq_file = request.files['hq_file']
    hq_text = _decode_csv_bytes(hq_file.read())
    hq_map = _parse_hq_csv(hq_text)

    if not hq_map:
        return jsonify({'success': False, 'message': '본사 CSV에서 유효한 품번/수량 데이터를 찾지 못했습니다'}), 400

    catalog = load_catalog()
    cat_names = {(c.get('code') or '').strip().upper(): (c.get('name') or '') for c in catalog}

    mws_file = request.files.get('mws_file')
    use_uploaded_mws = bool(mws_file and mws_file.filename)

    mws_db_map = {}
    if use_uploaded_mws:
        mws_text = _decode_csv_bytes(mws_file.read())
        mws_csv_map = _parse_mws_csv(mws_text)
        for code, info in mws_csv_map.items():
            mws_db_map[code] = {
                'name': info['name'] or cat_names.get(code, ''),
                'ea': info['qty'] if info['unit'] == 'ea' else 0.0,
                'set': info['qty'] if info['unit'] == 'set' else 0.0,
                'kg': info['qty'] if info['unit'] == 'kg' else 0.0,
                'm': info['qty'] if info['unit'] == 'm' else 0.0,
                'roll': info['qty'] if info['unit'] == 'roll' else 0.0,
                'default_unit': info['unit'],
            }
    else:
        data = load_data()
        for d in data:
            if d.get('kind') not in ('in', 'hwanjip') or d.get('depleted'):
                continue
            code = (d.get('code') or '').strip().upper()
            if not code:
                continue
            if code not in mws_db_map:
                mws_db_map[code] = {
                    'name': d.get('name') or cat_names.get(code, ''),
                    'ea': 0.0, 'set': 0.0, 'kg': 0.0, 'm': 0.0, 'roll': 0.0,
                    'default_unit': 'ea',
                    'is_film': False,
                }
            if not mws_db_map[code]['name'] and d.get('name'):
                mws_db_map[code]['name'] = d.get('name')
            if (d.get('cat') or '').strip() == '필름' or '필름' in (d.get('name') or ''):
                mws_db_map[code]['is_film'] = True

            if d.get('item_type') == 'fabric':
                fu = d.get('fabric_unit') or 'roll'
                if fu == 'roll':
                    mws_db_map[code]['roll'] += float(d.get('rolls') or 0)
                    mws_db_map[code]['kg'] += float(d.get('weight') or 0)
                    mws_db_map[code]['default_unit'] = 'kg'
                elif fu == 'kg':
                    mws_db_map[code]['kg'] += float(d.get('weight') or d.get('qty') or 0)
                    mws_db_map[code]['default_unit'] = 'kg'
                elif fu == 'm':
                    mws_db_map[code]['m'] += float(d.get('meters') or d.get('qty') or 0)
                    mws_db_map[code]['default_unit'] = 'm'
                elif fu == 'set':
                    mws_db_map[code]['set'] += float(d.get('qty') or 0)
                    mws_db_map[code]['default_unit'] = 'set'
                else:
                    mws_db_map[code]['ea'] += float(d.get('qty') or 0)
                    mws_db_map[code]['default_unit'] = 'ea'
            else:
                mws_db_map[code]['ea'] += float(d.get('qty') or 0)

    all_codes = sorted(set(hq_map.keys()) | set(mws_db_map.keys()))
    results = []
    summary = {'total': 0, 'match': 0, 'short': 0, 'over': 0}

    for code in all_codes:
        hq_info = hq_map.get(code)
        mws_info = mws_db_map.get(code)

        unit = hq_info['unit'] if hq_info else (mws_info['default_unit'] if mws_info else 'ea')
        hq_qty = round(hq_info['qty'], 3) if hq_info else 0.0

        if mws_info:
            mws_qty = round(mws_info.get(unit, 0.0), 3)
            # 기존에 '개'(ea)로 등록된 필름 품목은 roll/m 대조 시에도 수량 반영
            if mws_qty == 0 and mws_info.get('is_film') and unit in ('roll', 'm') and mws_info.get('ea', 0) > 0:
                mws_qty = round(mws_info['ea'], 3)
            if mws_qty == 0 and unit == 'ea' and mws_info.get('set', 0) > 0:
                mws_qty = round(mws_info['set'], 3)
        else:
            mws_qty = 0.0

        diff = round(mws_qty - hq_qty, 3)
        if abs(diff) <= 0.05:
            diff = 0.0
            status = 'match'
            summary['match'] += 1
        elif diff < 0:
            status = 'short'
            summary['short'] += 1
        else:
            status = 'over'
            summary['over'] += 1

        summary['total'] += 1
        name = (mws_info['name'] if mws_info and mws_info['name'] else cat_names.get(code, '-'))

        results.append({
            'code': code,
            'name': name,
            'hq_qty': hq_qty,
            'mws_qty': mws_qty,
            'diff': diff,
            'unit': unit,
            'status': status,
        })

    return jsonify({
        'success': True,
        'summary': summary,
        'results': results,
        'source': '업로드된 MWS CSV' if use_uploaded_mws else 'MWS 실시간 재고',
    })