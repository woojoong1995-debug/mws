# =====================================================
# outbound.py - 불출(출고) 처리, 취소 및 이력 조회 API
# - 잔여 재고 판별(_item_has_remain) 및 선입선출(FIFO) 후보 조회
#   (1순위 환입 -> 2순위 Lot/날짜 -> 3순위 잔량 적은 순)
# - 음수/0 이하 및 재고 초과 불출 차단 + 다중 원본(from_ids) 순차 차감
# - 불출 이력(sources) 기록 및 불출 취소 시 본인/관리자 권한 확인 + 원상 복구
# - 불출 이력 조회(GET /api/history) 및 60일 경과 불출 기록 자동 정리
# =====================================================

from datetime import date, timedelta
import time

from flask import Blueprint, jsonify, request, session
from database import DB_FILE, load_data
from json_store import StoreAbort, run_edit

outbound_bp = Blueprint('outbound', __name__)


def _item_has_remain(d):
    """항목에 차감 가능한 잔여 재고가 남아 있는지 확인합니다."""
    if d.get('depleted'):
        return False
    if d.get('item_type') == 'fabric':
        fu = d.get('fabric_unit') or 'roll'
        if fu == 'kg':
            return (float(d.get('weight') or 0)) > 0
        if fu == 'm':
            return (float(d.get('meters') or 0)) > 0
        if fu in ('set', 'ea'):
            return (float(d.get('qty') or 0)) > 0
        return (float(d.get('rolls') or 0)) > 0 or (float(d.get('weight') or 0)) > 0
    return (float(d.get('qty') or 0)) > 0


def _get_item_avail(item, is_fabric, fu):
    """단위별 최대 차감 가능 수량을 반환합니다."""
    if is_fabric:
        if fu == 'kg':
            return float(item.get('weight') or item.get('qty') or 0)
        if fu == 'm':
            return float(item.get('meters') or item.get('qty') or 0)
        if fu in ('set', 'ea'):
            return float(item.get('qty') or 0)
        return float(item.get('rolls') or 0)
    return float(item.get('qty') or 0)


@outbound_bp.route('/api/fifo', methods=['GET'])
def get_fifo():
    """선입선출(FIFO) 출고 대상 재고를 조회합니다."""
    code = request.args.get('code', '').strip()
    cat = request.args.get('cat', '').strip()
    if not code and not cat:
        return jsonify({'success': False, 'message': '품번을 입력하세요'}), 400

    data = load_data()

    def _code_match(d):
        if not code:
            return True
        return (d.get('code') or '').upper().endswith(code.upper())

    def _cat_match(d):
        if not cat:
            return True
        return (d.get('cat') or '기타') == cat

    matches = [
        d for d in data
        if d.get('kind') in ('in', 'hwanjip')
        and _code_match(d)
        and _cat_match(d)
        and _item_has_remain(d)
    ]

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

    matches.sort(key=lambda x: (
        0 if x.get('kind') == 'hwanjip' else 1,
        x.get('lot', '') or x.get('date', ''),
        _qty_of(x),
    ))

    return jsonify({'success': True, 'data': matches})


@outbound_bp.route('/api/outbound', methods=['POST'])
def add_outbound():
    """불출 수량을 검증하고 원본 재고에서 차감한 뒤 이력을 저장합니다."""
    if session.get('role') == 'admin':
        return jsonify({'success': False, 'message': '운영자 계정은 불출할 수 없습니다'}), 403

    body = request.get_json(silent=True)
    if not body:
        return jsonify({'success': False, 'message': '데이터가 없습니다'}), 400
    if not body.get('code'):
        return jsonify({'success': False, 'message': '품번을 입력하세요'}), 400
    if not body.get('person'):
        return jsonify({'success': False, 'message': '담당자 이름을 입력하세요'}), 400

    def work(docs):
        data = docs[DB_FILE].data
        today_iso = date.today().isoformat()
        return _add_outbound_locked(data, body, today_iso)

    return run_edit([(DB_FILE, [])], work)


def _add_outbound_locked(data, body, today_iso):
    """잠금이 잡힌 data 목록에서 불출 수량을 검사하고 차감한다."""
    item_map = {item.get('id'): item for item in data if item.get('id') is not None}

    from_id = body.get('from_id')
    from_ids = []
    for fid in list(body.get('from_ids', [])) + ([from_id] if from_id else []):
        if fid is not None and fid not in from_ids:
            from_ids.append(fid)

    if not from_ids:
        raise StoreAbort((jsonify({'success': False, 'message': '불출할 원본 재고를 선택하세요'}), 400))

    target_items = []
    for fid in from_ids:
        found = item_map.get(fid)
        if not found or found.get('kind') not in ('in', 'hwanjip') or found.get('depleted'):
            raise StoreAbort((jsonify({'success': False, 'message': f'원본 재고({fid})를 찾을 수 없거나 이미 소진되었습니다'}), 400))
        target_items.append(found)

    first_item = target_items[0]
    is_fabric = first_item.get('item_type') == 'fabric' or body.get('item_type') == 'fabric'
    fu = first_item.get('fabric_unit') or body.get('fabric_unit') or ('roll' if is_fabric else '')

    # 요청 수량 추출 및 0 이하(음수 포함) 검증
    if is_fabric and fu == 'roll':
        req_amount = float(body.get('rolls') if body.get('rolls') is not None else (body.get('qty') or 0))
    elif is_fabric and fu == 'kg':
        req_amount = float(body.get('weight') if body.get('weight') is not None else (body.get('qty') or 0))
    elif is_fabric and fu == 'm':
        req_amount = float(body.get('meters') if body.get('meters') is not None else (body.get('qty') or 0))
    else:
        req_amount = float(body.get('qty') or 0)

    if req_amount <= 0:
        raise StoreAbort((jsonify({'success': False, 'message': '불출 수량은 0보다 커야 합니다'}), 400))

    total_avail = sum(max(0.0, _get_item_avail(it, is_fabric, fu)) for it in target_items)
    if req_amount - total_avail > 1e-6:
        raise StoreAbort((jsonify({
            'success': False,
            'message': f'재고 잔량({round(total_avail, 3)})을 초과해 불출할 수 없습니다'
        }), 400))

    rem = req_amount
    total_deducted_weight = 0.0
    total_deducted_meters = 0.0
    sources_log = []

    for item in target_items:
        if rem <= 1e-9:
            break
        avail = max(0.0, _get_item_avail(item, is_fabric, fu))
        if avail <= 0:
            continue

        take = round(min(rem, avail), 3)
        rem = round(rem - take, 3)
        if take <= 0:
            continue

        src_entry = {
            'id': item.get('id'),
            'item_type': 'fabric' if is_fabric else 'normal',
            'fabric_unit': fu,
            'lot': item.get('lot', ''),
            'route': item.get('route', ''),
            'po': item.get('po', ''),
            'wh': item.get('wh', ''),
            'loc': item.get('loc', ''),
        }

        if is_fabric:
            body['fabric_unit'] = fu
            if fu == 'kg':
                item['weight'] = round(max(0.0, float(item.get('weight') or 0) - take), 3)
                item['qty'] = item['weight']
                total_deducted_weight = round(total_deducted_weight + take, 3)
                src_entry['weight'] = take
                src_entry['qty'] = take
                if item['weight'] <= 0:
                    item['depleted'] = True
                    item['depleted_at'] = today_iso
            elif fu == 'm':
                item['meters'] = round(max(0.0, float(item.get('meters') or 0) - take), 3)
                item['qty'] = item['meters']
                total_deducted_meters = round(total_deducted_meters + take, 3)
                src_entry['meters'] = take
                src_entry['qty'] = take
                if item['meters'] <= 0:
                    item['depleted'] = True
                    item['depleted_at'] = today_iso
            elif fu in ('set', 'ea'):
                item['qty'] = round(max(0.0, float(item.get('qty') or 0) - take), 3)
                src_entry['qty'] = take
                if item['qty'] <= 0:
                    item['depleted'] = True
                    item['depleted_at'] = today_iso
            else:
                uw = float(item.get('unit_weight') or body.get('unit_weight') or 0)
                if uw <= 0 and float(item.get('rolls') or 0) > 0 and float(item.get('weight') or 0) > 0:
                    uw = float(item.get('weight') or 0) / float(item.get('rolls') or 0)

                orig_rolls = float(item.get('rolls') or 0)
                if abs(take - orig_rolls) <= 1e-6:
                    take_w = round(float(item.get('weight') or 0), 3)
                elif uw > 0:
                    take_w = round(min(float(item.get('weight') or 0), take * uw), 3)
                else:
                    take_w = 0.0

                item['rolls'] = round(max(0.0, orig_rolls - take), 3)
                item['weight'] = round(max(0.0, float(item.get('weight') or 0) - take_w), 3)
                item['qty'] = item['rolls']
                total_deducted_weight = round(total_deducted_weight + take_w, 3)

                src_entry['unit_weight'] = uw
                src_entry['rolls'] = take
                src_entry['weight'] = take_w
                src_entry['qty'] = take
                if item['rolls'] <= 0:
                    item['depleted'] = True
                    item['depleted_at'] = today_iso
        else:
            item['qty'] = round(max(0.0, float(item.get('qty') or 0) - take), 3)
            src_entry['qty'] = take
            if item['qty'] <= 0:
                item['depleted'] = True
                item['depleted_at'] = today_iso

        sources_log.append(src_entry)

    body['kind'] = 'out'
    body['qty'] = req_amount
    if is_fabric:
        if fu == 'roll':
            body['rolls'] = req_amount
            body['weight'] = total_deducted_weight
        elif fu == 'kg':
            body['weight'] = req_amount
        elif fu == 'm':
            body['meters'] = req_amount
    if not body.get('from_loc') and first_item.get('loc'):
        body['from_loc'] = first_item.get('loc')
    if session.get('username') and not body.get('created_by'):
        body['created_by'] = session.get('username')
    body['sources'] = sources_log
    body['time'] = time.strftime('%H:%M')

    new_id = int(time.time() * 1000)
    existing_ids = {d.get('id') for d in data}
    while new_id in existing_ids:
        new_id += 1
    body['id'] = new_id

    data.append(body)
    return jsonify({'success': True, 'data': body}), 201


@outbound_bp.route('/api/outbound/<int:record_id>', methods=['DELETE'])
def cancel_outbound(record_id):
    """본인 또는 관리자 권한을 확인한 뒤 불출을 취소하고 재고를 복원합니다."""
    role = session.get('role')
    if role == 'admin':
        return jsonify({'success': False, 'message': '운영자 계정은 불출 취소를 할 수 없습니다'}), 403

    username = session.get('username')
    user_name = session.get('name')
    if not username and not user_name:
        return jsonify({'success': False, 'message': '로그인이 필요합니다'}), 401

    def work(docs):
        doc = docs[DB_FILE]
        data = doc.data
        out = next((d for d in data if d.get('id') == record_id and d.get('kind') == 'out'), None)
        if not out:
            raise StoreAbort((jsonify({'success': False, 'message': '불출 이력을 찾을 수 없습니다'}), 404))
        response = _cancel_outbound_locked(data, out, role, username, user_name)
        doc.data = [d for d in data if d.get('id') != record_id]
        return response

    return run_edit([(DB_FILE, [])], work)


def _cancel_outbound_locked(data, out, role, username, user_name):

    is_owner = (
        (out.get('created_by') and username and out.get('created_by') == username)
        or (not out.get('created_by') and user_name and out.get('person') == user_name)
    )
    if role != 'manager' and not is_owner:
        raise StoreAbort((jsonify({'success': False, 'message': '본인이 등록한 불출 이력만 취소할 수 있습니다'}), 403))

    def restore_one(fid, info):
        for item in data:
            if fid is not None and item.get('id') == fid:
                if info.get('item_type') == 'fabric' or item.get('item_type') == 'fabric':
                    fu = info.get('fabric_unit') or item.get('fabric_unit') or 'roll'
                    if fu == 'kg':
                        w_add = float(info.get('weight') or info.get('qty') or 0)
                        item['weight'] = round(float(item.get('weight') or 0) + w_add, 3)
                        item['qty'] = item['weight']
                    elif fu == 'm':
                        m_add = float(info.get('meters') or info.get('qty') or 0)
                        item['meters'] = round(float(item.get('meters') or 0) + m_add, 3)
                        item['qty'] = item['meters']
                    elif fu in ('set', 'ea'):
                        item['qty'] = round(float(item.get('qty') or 0) + float(info.get('qty') or 0), 3)
                    else:
                        r_add = float(info.get('rolls') or info.get('qty') or 0)
                        w_add = float(info.get('weight') or 0)
                        m_add = float(info.get('meters') or 0)
                        item['rolls'] = round(float(item.get('rolls') or 0) + r_add, 3)
                        item['weight'] = round(float(item.get('weight') or 0) + w_add, 3)
                        item['meters'] = round(float(item.get('meters') or 0) + m_add, 3)
                        item['qty'] = item['rolls']
                else:
                    item['qty'] = round(float(item.get('qty') or 0) + float(info.get('qty') or 0), 3)
                item['depleted'] = False
                item.pop('depleted_at', None)
                return

        loc_txt = info.get('from_loc', out.get('from_loc', '')) or info.get('loc', '')
        wh_val = info.get('wh', out.get('wh', ''))
        if not wh_val:
            if 'D동' in loc_txt or 'D창고' in loc_txt:
                wh_val = 'D'
            elif '천막동' in loc_txt:
                wh_val = 'T'
            elif '사무동' in loc_txt:
                wh_val = 'O'

        new_item = {
            'id': int(time.time() * 1000) + len(data) + 1,
            'kind': 'hwanjip' if info.get('fabric_unit') == 'kg' else 'in',
            'item_type': info.get('item_type', 'normal'),
            'fabric_unit': info.get('fabric_unit', 'roll' if info.get('item_type') == 'fabric' else ''),
            'unit_weight': info.get('unit_weight', 0),
            'code': out.get('code', ''),
            'name': out.get('name', ''),
            'cat': out.get('cat', ''),
            'lot': info.get('lot', out.get('lot', '')),
            'route': info.get('route', out.get('route', '')),
            'po': info.get('po', out.get('po', '')),
            'wh': wh_val,
            'loc': loc_txt,
            'date': out.get('date', ''),
            'person': out.get('person', ''),
            'created_by': out.get('created_by', ''),
            'depleted': False,
        }
        if info.get('item_type') == 'fabric':
            new_item['rolls'] = float(info.get('rolls') or 0)
            new_item['weight'] = float(info.get('weight') or 0)
            new_item['meters'] = float(info.get('meters') or 0)
            new_item['qty'] = float(info.get('qty') or new_item['rolls'] or new_item['weight'] or 0)
        else:
            new_item['qty'] = float(info.get('qty') or 0)
        data.append(new_item)

    sources = out.get('sources', [])
    if sources:
        for s in sources:
            restore_one(s.get('id'), s)
    else:
        from_ids = list(out.get('from_ids', []))
        from_id = out.get('from_id')
        if from_id and from_id not in from_ids:
            from_ids.append(from_id)
        if from_ids:
            for fid in from_ids:
                restore_one(fid, out)
        else:
            restore_one(None, out)

    return jsonify({'success': True, 'message': '불출 취소 완료. 재고가 복원됐습니다'})


@outbound_bp.route('/api/history', methods=['GET'])
def get_history():
    """60일 경과 불출 기록을 정리하고 조건별 이력을 조회합니다."""
    today = date.today()
    today_str = today.isoformat()

    cutoff = (today - timedelta(days=60)).isoformat()

    def work(docs):
        doc = docs[DB_FILE]
        data = [d for d in doc.data if not (d.get('kind') == 'out' and d.get('date', '') < cutoff)]
        if len(data) == len(doc.data):
            doc.skip = True
        else:
            doc.data = data
        return _history_response(data, today_str)

    return run_edit([(DB_FILE, [])], work)


def _history_response(data, today_str):
    all_outs = [d for d in data if d.get('kind') == 'out']
    date_filter = request.args.get('date', '')
    kind_filter = request.args.get('kind', 'out')

    items = [d for d in data if d.get('kind') == kind_filter]
    if date_filter:
        items = [o for o in items if o.get('date', '') == date_filter]

    transfer_filter = request.args.get('transfer_done', '')
    if transfer_filter == 'true':
        items = [o for o in items if o.get('transfer_done')]

    items = sorted(items, key=lambda x: (x.get('date', ''), x.get('id', 0)), reverse=True)

    return jsonify({
        'success': True,
        'data': items,
        'total': len(all_outs),
        'filtered': len(items),
        'today': len([o for o in all_outs if o.get('date') == today_str]),
    })
