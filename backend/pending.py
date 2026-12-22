# =====================================================
# pending.py - 입고 대기 목록 관리, 업체명/위치 고정 및 전작업 되돌리기 API
# - pending_inbound.json 읽기/쓰기 관리
# - 입고 대기 단건 및 명세서(OCR) 일괄 등록(POST /api/pending)
#   및 직접 입력한 업체명 고정(last_supplier) 저장/반환
# - 미완료(remain_qty > 0) 입고 대기 목록 조회(GET /api/pending)
#   및 고정 업체명(last_supplier), 고정 위치(last_location) 반환
# - 파레트/수량 단위 분할 적치 확정(POST /api/pending/<id>/receive):
#   실제 재고('in') 추가, 카탈로그 갱신, 대기 잔량 차감, 적치 이력 기록
#   및 사용된 창고/위치 고정(last_location) 갱신
# - 전작업 되돌리기(POST /api/pending/<id>/undo):
#   자재팀/관리자/운영자 권한 확인, 이미 일부 불출된 재고 통째 삭제 방지 및
#   직전 적치 내역만큼 대기 잔량 복원
# - 입고 대기 항목 삭제(DELETE /api/pending/<id>):
#   자재팀/관리자/운영자 권한 확인 후 삭제
# =====================================================

from datetime import date
import json
import os
import time

from flask import Blueprint, jsonify, request, session
from catalog import load_catalog, upsert_catalog
from database import add_record, detect_category, load_data, save_data

pending_bp = Blueprint('pending', __name__)

PENDING_FILE = os.path.join(os.path.dirname(__file__), 'pending_inbound.json')

_LAST_SUPPLIER = ''
_LAST_LOCATION = None


def load_pending():
    """입고 대기 목록 JSON 파일을 읽어 리스트로 반환합니다."""
    if not os.path.exists(PENDING_FILE):
        return []
    try:
        with open(PENDING_FILE, 'r', encoding='utf-8') as f:
            data = json.load(f)
            return data if isinstance(data, list) else []
    except (json.JSONDecodeError, IOError):
        return []


def save_pending(items):
    """입고 대기 목록을 JSON 파일에 저장합니다."""
    try:
        with open(PENDING_FILE, 'w', encoding='utf-8') as f:
            json.dump(items, f, ensure_ascii=False, indent=2)
        return True
    except IOError:
        return False


def _has_pending_manage_permission():
    """입고 대기 삭제/되돌리기 허용 권한(자재팀 또는 관리자/운영자)을 확인합니다."""
    if 'user_id' not in session:
        return False, jsonify({'success': False, 'message': '로그인이 필요합니다'}), 401
    role = session.get('role')
    team = session.get('team')
    if role in ('admin', 'manager') or team == 'material':
        return True, None, None
    return False, jsonify({'success': False, 'message': '자재팀 또는 관리자만 처리할 수 있습니다'}), 403


def _get_fixed_supplier(items):
    """고정 업체명을 조회합니다."""
    global _LAST_SUPPLIER
    if _LAST_SUPPLIER:
        return _LAST_SUPPLIER
    for item in reversed(items):
        s = (item.get('supplier') or '').strip()
        if s:
            _LAST_SUPPLIER = s
            return _LAST_SUPPLIER
    return ''


def _update_fixed_location(wh='', loc='', st='', extra=None):
    """고정 창고/보관 위치 정보를 갱신합니다."""
    global _LAST_LOCATION
    wh_clean = (wh or '').strip()
    loc_clean = (loc or '').strip()
    if not wh_clean and not loc_clean:
        return _LAST_LOCATION

    current = dict(_LAST_LOCATION) if isinstance(_LAST_LOCATION, dict) else {}
    if wh_clean:
        current['wh'] = wh_clean
    if st:
        current['st'] = st
    if loc_clean:
        current['loc'] = loc_clean
    if isinstance(extra, dict):
        for k, v in extra.items():
            if v is not None and v != '':
                current[k] = v

    _LAST_LOCATION = current
    return _LAST_LOCATION


@pending_bp.route('/api/pending', methods=['GET'])
def get_pending():
    """남은 대기 수량이 있는 입고 대기 항목과 고정 업체명/위치를 반환합니다."""
    items = load_pending()
    fixed_supplier = _get_fixed_supplier(items)
    active = [i for i in items if float(i.get('remain_qty') or 0) > 0]
    active.sort(key=lambda x: (x.get('due_date') or '9999-99-99', x.get('id', 0)))
    return jsonify({
        'success': True,
        'data': active,
        'count': len(active),
        'last_supplier': fixed_supplier,
        'last_location': _LAST_LOCATION,
    })


@pending_bp.route('/api/pending', methods=['POST'])
def add_pending():
    """단건 또는 일괄 입고 대기 항목을 등록하고 고정 업체명/위치를 갱신합니다."""
    global _LAST_SUPPLIER
    body = request.get_json(silent=True)
    if not body:
        return jsonify({'success': False, 'message': '데이터가 없습니다'}), 400

    rows = body.get('items') if isinstance(body.get('items'), list) else [body]
    items = load_pending()

    explicit_supplier = (body.get('supplier') or '').strip()
    if not explicit_supplier:
        for r in rows:
            s = (r.get('supplier') or '').strip()
            if s:
                explicit_supplier = s
                break
    if explicit_supplier:
        _LAST_SUPPLIER = explicit_supplier

    default_supplier = explicit_supplier or _get_fixed_supplier(items)

    loc_extra_keys = ('zone', 'rn', 'fl', 'd_fzone', 'd_fcol', 't_zone', 'col')
    loc_extra = {k: body.get(k) for k in loc_extra_keys if body.get(k) not in (None, '')}
    if body.get('wh') or body.get('loc') or loc_extra:
        _update_fixed_location(
            wh=body.get('wh', ''),
            loc=body.get('loc', ''),
            st=body.get('st', ''),
            extra=loc_extra,
        )

    catalog = load_catalog()
    cat_map = {(c.get('code') or '').strip().upper(): c for c in catalog if c.get('code')}

    existing_ids = {i.get('id') for i in items}
    base_id = int(time.time() * 1000)
    added = 0

    for r in rows:
        code = (r.get('code') or '').strip().upper()
        name = (r.get('name') or '').strip()
        try:
            qty = float(r.get('qty') or 0)
        except (TypeError, ValueError):
            qty = 0.0
        if not name and code in cat_map:
            name = cat_map[code].get('name', '')
        if not (code or name) or qty <= 0:
            continue

        while base_id in existing_ids:
            base_id += 1
        existing_ids.add(base_id)

        cat_item = cat_map.get(code)
        is_fabric = (
            (r.get('item_type') == 'fabric')
            or code.startswith('A')
            or (cat_item and cat_item.get('item_type') == 'fabric')
        )
        cat = r.get('cat') or (cat_item.get('cat') if cat_item else '') or detect_category(name, code)
        row_supplier = (r.get('supplier') or '').strip() or default_supplier

        items.append({
            'id': base_id,
            'code': code,
            'name': name,
            'cat': cat,
            'item_type': 'fabric' if is_fabric else 'normal',
            'fabric_unit': r.get('fabric_unit') or (cat_item.get('fabric_unit') if cat_item else ('roll' if is_fabric else '')),
            'spec_w': float(r.get('spec_w') or (cat_item.get('spec_w') if cat_item else 0) or 0),
            'spec_l': float(r.get('spec_l') or (cat_item.get('spec_l') if cat_item else 0) or 0),
            'spec_m': float(r.get('spec_m') or (cat_item.get('spec_m') if cat_item else 0) or 0),
            'unit_weight': float(r.get('unit_weight') or (cat_item.get('unit_weight') if cat_item else 0) or 0),
            'total_qty': qty,
            'received_qty': 0,
            'remain_qty': qty,
            'unit': r.get('unit') or ('롤' if is_fabric else '개'),
            'lot': (r.get('lot') or r.get('similar_id') or '').strip().upper(),
            'po': (r.get('po') or '').strip(),
            'supplier': row_supplier,
            'due_date': (r.get('due_date') or date.today().isoformat()).strip(),
            'note': (r.get('note') or '').strip(),
            'created_by': session.get('username', ''),
            'receive_history': [],
        })
        added += 1

    if added == 0:
        return jsonify({'success': False, 'message': '등록할 유효한 품목이 없습니다'}), 400

    save_pending(items)
    return jsonify({
        'success': True,
        'added': added,
        'last_supplier': _get_fixed_supplier(items),
        'last_location': _LAST_LOCATION,
    }), 201


@pending_bp.route('/api/pending/<int:pending_id>/receive', methods=['POST'])
def receive_pending_part(pending_id):
    """입고 대기 수량 일부 또는 전량을 실제 재고('in')로 분할 적치합니다."""
    body = request.get_json(silent=True) or {}
    try:
        take_qty = float(body.get('qty') or 0)
    except (TypeError, ValueError):
        take_qty = 0.0
    wh = (body.get('wh') or '').strip()
    loc = (body.get('loc') or '').strip()

    loc_extra_keys = ('zone', 'rn', 'fl', 'd_fzone', 'd_fcol', 't_zone', 'col')
    loc_extra = {k: body.get(k) for k in loc_extra_keys if body.get(k) not in (None, '')}
    if wh or loc or loc_extra:
        _update_fixed_location(wh=wh, loc=loc, st=body.get('st', ''), extra=loc_extra)

    if take_qty <= 0:
        return jsonify({'success': False, 'message': '입고할 수량을 입력하세요'}), 400
    if not wh or not loc:
        return jsonify({'success': False, 'message': '창고와 보관 위치를 모두 선택하세요'}), 400

    items = load_pending()
    target = next((i for i in items if i.get('id') == pending_id), None)
    if not target:
        return jsonify({'success': False, 'message': '입고 대기 항목을 찾을 수 없습니다'}), 404

    remain = float(target.get('remain_qty') or 0)
    if take_qty > remain + 0.0001:
        return jsonify({'success': False, 'message': f'남은 대기 수량({remain})보다 많이 입력할 수 없습니다'}), 400

    is_fabric = target.get('item_type') == 'fabric'
    fu = target.get('fabric_unit') or 'roll'
    sw = float(body.get('spec_w') or target.get('spec_w') or 0)
    sl = float(body.get('spec_l') or target.get('spec_l') or 0)
    sm = float(body.get('spec_m') or target.get('spec_m') or 0)
    uw = float(body.get('unit_weight') or target.get('unit_weight') or 0)

    if sw > 0 and sl > 0 and sm > 0:
        uw = round((sw * sl * sm) / 1000000.0, 6)

    rolls = 0.0
    weight = 0.0
    meters = 0.0
    if is_fabric:
        if fu == 'roll':
            rolls = take_qty
            weight = float(body.get('weight') or 0) or (round(rolls * uw, 3) if uw > 0 else 0.0)
        elif fu == 'm':
            meters = take_qty
        elif fu == 'kg':
            weight = take_qty

    lot_val = (body.get('lot') or target.get('lot') or '').strip().upper()
    po_val = (body.get('po') if body.get('po') is not None else (target.get('po') or '')).strip()
    date_val = (body.get('date') or date.today().isoformat()).strip()
    note_val = (body.get('note') or target.get('note') or '').strip()

    record = {
        'item_type': 'fabric' if is_fabric else 'normal',
        'fabric_unit': fu if is_fabric else '',
        'spec_w': sw,
        'spec_l': sl,
        'spec_m': sm,
        'unit_weight': uw,
        'person': session.get('name', ''),
        'wh': wh,
        'name': target.get('name', ''),
        'code': target.get('code', ''),
        'loc': loc,
        'qty': take_qty,
        'rolls': rolls,
        'weight': weight,
        'meters': meters,
        'lot': lot_val,
        'cat': target.get('cat') or detect_category(target.get('name', ''), target.get('code', '')),
        'po': po_val,
        'route': '',
        'date': date_val,
        'note': note_val,
        'created_by': session.get('username', ''),
        'kind': 'in',
        'depleted': False,
    }

    created_record = add_record(record)
    upsert_catalog(record)

    target['received_qty'] = round(float(target.get('received_qty') or 0) + take_qty, 3)
    target['remain_qty'] = round(max(0.0, remain - take_qty), 3)

    history = target.get('receive_history')
    if not isinstance(history, list):
        history = []
    history.append({
        'record_id': created_record.get('id'),
        'qty': take_qty,
        'rolls': rolls,
        'weight': weight,
        'meters': meters,
        'wh': wh,
        'loc': loc,
        'time': time.strftime('%H:%M'),
    })
    target['receive_history'] = history

    save_pending(items)

    return jsonify({
        'success': True,
        'remain_qty': target['remain_qty'],
        'received_qty': target['received_qty'],
        'completed': target['remain_qty'] <= 0,
        'can_undo': len(history) > 0,
        'last_location': _LAST_LOCATION,
    })


@pending_bp.route('/api/pending/<int:pending_id>/undo', methods=['POST'])
def undo_last_receive(pending_id):
    """권한을 확인하고 직전 적치 내역을 되돌립니다(이미 일부 불출된 재고는 통째 삭제 차단)."""
    allowed, err_resp, err_code = _has_pending_manage_permission()
    if not allowed:
        return err_resp, err_code

    items = load_pending()
    target = next((i for i in items if i.get('id') == pending_id), None)
    if not target:
        return jsonify({'success': False, 'message': '입고 대기 항목을 찾을 수 없습니다'}), 404

    history = target.get('receive_history') or []
    if not history:
        return jsonify({'success': False, 'message': '되돌릴 이전 적치 작업이 없습니다'}), 400

    last_step = history[-1]
    undo_qty = float(last_step.get('qty') or 0)
    record_id = last_step.get('record_id')

    if record_id is not None:
        db_data = load_data()
        rec_item = next((d for d in db_data if d.get('id') == record_id), None)

        # 해당 재고 항목에서 이미 불출/확정 차감이 발생했는지 확인
        has_outbound = any(
            d.get('kind') == 'out' and (
                d.get('from_id') == record_id
                or record_id in (d.get('from_ids') or [])
                or any((s or {}).get('id') == record_id for s in (d.get('sources') or []))
            )
            for d in db_data
        )
        has_req_deduct = any(
            d.get('kind') == 'request'
            and d.get('status') in ('confirmed', 'completed')
            and d.get('from_id') == record_id
            for d in db_data
        )

        is_partially_used = False
        if rec_item is not None:
            if rec_item.get('depleted'):
                is_partially_used = True
            elif rec_item.get('item_type') == 'fabric':
                fu = rec_item.get('fabric_unit') or 'roll'
                if fu == 'roll' and float(rec_item.get('rolls') or 0) + 1e-6 < float(last_step.get('rolls') or undo_qty):
                    is_partially_used = True
                elif fu == 'kg' and float(rec_item.get('weight') or 0) + 1e-6 < float(last_step.get('weight') or undo_qty):
                    is_partially_used = True
                elif fu == 'm' and float(rec_item.get('meters') or 0) + 1e-6 < float(last_step.get('meters') or undo_qty):
                    is_partially_used = True
                elif float(rec_item.get('qty') or 0) + 1e-6 < undo_qty:
                    is_partially_used = True
            else:
                if float(rec_item.get('qty') or 0) + 1e-6 < undo_qty:
                    is_partially_used = True

        if has_outbound or has_req_deduct or is_partially_used:
            return jsonify({
                'success': False,
                'message': '적치된 재고가 이미 일부 불출 또는 확정 사용되어 되돌릴 수 없습니다. 먼저 불출/확정 내역을 취소하세요.'
            }), 400

        history.pop()
        filtered_db = [d for d in db_data if d.get('id') != record_id]
        if len(filtered_db) != len(db_data):
            save_data(filtered_db)
    else:
        history.pop()

    total_qty = float(target.get('total_qty') or 0)
    new_received = round(max(0.0, float(target.get('received_qty') or 0) - undo_qty), 3)
    new_remain = round(min(total_qty, float(target.get('remain_qty') or 0) + undo_qty), 3)

    target['received_qty'] = new_received
    target['remain_qty'] = new_remain
    target['receive_history'] = history
    save_pending(items)

    return jsonify({
        'success': True,
        'message': f'직전 적치({undo_qty}) 작업을 되돌렸습니다',
        'undone_qty': undo_qty,
        'remain_qty': target['remain_qty'],
        'received_qty': target['received_qty'],
        'can_undo': len(history) > 0,
    })


@pending_bp.route('/api/pending/<int:pending_id>', methods=['DELETE'])
def delete_pending(pending_id):
    """권한을 확인한 뒤 입고 대기 항목을 삭제합니다."""
    allowed, err_resp, err_code = _has_pending_manage_permission()
    if not allowed:
        return err_resp, err_code

    items = load_pending()
    new_items = [i for i in items if i.get('id') != pending_id]
    if len(new_items) == len(items):
        return jsonify({'success': False, 'message': '항목을 찾을 수 없습니다'}), 404
    save_pending(new_items)
    return jsonify({'success': True, 'message': '삭제 완료'})