# =====================================================
# req.py - 생산팀 불출 신청 및 자재팀 처리 API
# - 생산팀(production) 불출 신청 등록(POST /api/request)
# - 자재팀(material) / 운영자(admin) 불출 신청 목록 조회(GET /api/requests)
#   및 품번·수량(NaN/초과 차단)·선입선출(FIFO) 연동 불출 확정(PUT /api/request/<id>)
# - 불출 신청 반려(POST /api/request/<id>/reject),
#   불출 확정 취소 및 원단/일반 재고 복원(POST /api/request/<id>/undo),
#   전산 이동 완료 처리(POST /api/request/<id>/complete)
# - 생산팀 본인 신청 현황 조회(GET /api/my-requests, pending/confirmed 보존)
#   및 대기중 신청 취소(POST /api/request/<id>/cancel)
# =====================================================

from datetime import date, timedelta
import math
import time

from flask import Blueprint, jsonify, request, session
from database import DB_FILE, load_data, save_data
from json_store import StoreAbort, run_edit

requests_bp = Blueprint('requests', __name__)


def _parse_positive_qty(raw_val):
    """수량을 float로 변환하되 NaN/inf 및 0 이하 값을 차단합니다."""
    if raw_val is None or isinstance(raw_val, bool):
        return None
    try:
        val = float(raw_val)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(val) or val <= 0:
        return None
    return val


def _get_avail_qty(item):
    """원본 재고 항목의 단위 기준 가용 수량을 반환합니다."""
    if item.get('depleted'):
        return 0.0
    if item.get('item_type') == 'fabric':
        fu = item.get('fabric_unit') or 'roll'
        if fu == 'kg':
            return float(item.get('weight') if item.get('weight') is not None else (item.get('qty') or 0))
        if fu == 'm':
            return float(item.get('meters') if item.get('meters') is not None else (item.get('qty') or 0))
        if fu in ('set', 'ea'):
            return float(item.get('qty') or 0)
        return float(item.get('rolls') or 0)
    return float(item.get('qty') or 0)


def _deduct_from_item(item, amount, today_iso):
    """원본 재고에서 amount만큼 차감하고 차감 상세 스냅샷을 반환합니다."""
    is_fabric = item.get('item_type') == 'fabric'
    fu = item.get('fabric_unit') or ('roll' if is_fabric else '')

    snapshot = {
        'item_type': 'fabric' if is_fabric else 'normal',
        'fabric_unit': fu,
        'amount': amount,
        'qty': amount,
    }

    if is_fabric:
        if fu == 'kg':
            orig_w = float(item.get('weight') if item.get('weight') is not None else (item.get('qty') or 0))
            next_w = round(max(0.0, orig_w - amount), 3)
            item['weight'] = next_w
            item['qty'] = next_w
            snapshot['weight'] = amount
            if next_w <= 0:
                item['depleted'] = True
                item['depleted_at'] = today_iso
        elif fu == 'm':
            orig_m = float(item.get('meters') if item.get('meters') is not None else (item.get('qty') or 0))
            next_m = round(max(0.0, orig_m - amount), 3)
            item['meters'] = next_m
            item['qty'] = next_m
            snapshot['meters'] = amount
            if next_m <= 0:
                item['depleted'] = True
                item['depleted_at'] = today_iso
        elif fu in ('set', 'ea'):
            orig_q = float(item.get('qty') or 0)
            next_q = round(max(0.0, orig_q - amount), 3)
            item['qty'] = next_q
            snapshot['qty'] = amount
            if next_q <= 0:
                item['depleted'] = True
                item['depleted_at'] = today_iso
        else:
            orig_r = float(item.get('rolls') or 0)
            orig_w = float(item.get('weight') or 0)
            uw = float(item.get('unit_weight') or 0)
            if uw <= 0 and orig_r > 0 and orig_w > 0:
                uw = orig_w / orig_r

            if abs(amount - orig_r) <= 1e-6:
                take_w = round(orig_w, 3)
            elif uw > 0:
                take_w = round(min(orig_w, amount * uw), 3)
            else:
                take_w = 0.0

            next_r = round(max(0.0, orig_r - amount), 3)
            next_w = round(max(0.0, orig_w - take_w), 3)
            item['rolls'] = next_r
            item['weight'] = next_w
            item['qty'] = next_r
            snapshot['rolls'] = amount
            snapshot['weight'] = take_w
            snapshot['unit_weight'] = uw
            if next_r <= 0:
                item['depleted'] = True
                item['depleted_at'] = today_iso
    else:
        orig_q = float(item.get('qty') or 0)
        next_q = round(max(0.0, orig_q - amount), 3)
        item['qty'] = next_q
        snapshot['qty'] = amount
        if next_q <= 0:
            item['depleted'] = True
            item['depleted_at'] = today_iso

    return snapshot


def _restore_to_item(item, req):
    """확정 취소 시 원본 재고에 차감된 수량(원단 rolls/weight/meters 포함)을 복원합니다."""
    snap = req.get('deducted_snapshot') or {}
    amt = float(snap.get('amount') if snap.get('amount') is not None else (req.get('qty') or 0))
    is_fabric = (item.get('item_type') == 'fabric') or (snap.get('item_type') == 'fabric')
    fu = item.get('fabric_unit') or snap.get('fabric_unit') or ('roll' if is_fabric else '')

    if is_fabric:
        if fu == 'kg':
            w_add = float(snap.get('weight') if snap.get('weight') is not None else amt)
            next_w = round(float(item.get('weight') or 0) + w_add, 3)
            item['weight'] = next_w
            item['qty'] = next_w
        elif fu == 'm':
            m_add = float(snap.get('meters') if snap.get('meters') is not None else amt)
            next_m = round(float(item.get('meters') or 0) + m_add, 3)
            item['meters'] = next_m
            item['qty'] = next_m
        elif fu in ('set', 'ea'):
            q_add = float(snap.get('qty') if snap.get('qty') is not None else amt)
            item['qty'] = round(float(item.get('qty') or 0) + q_add, 3)
        else:
            r_add = float(snap.get('rolls') if snap.get('rolls') is not None else amt)
            w_add = float(snap.get('weight') or 0)
            if w_add <= 0 and r_add > 0:
                uw = float(item.get('unit_weight') or snap.get('unit_weight') or 0)
                if uw > 0:
                    w_add = round(r_add * uw, 3)
            next_r = round(float(item.get('rolls') or 0) + r_add, 3)
            next_w = round(float(item.get('weight') or 0) + w_add, 3)
            item['rolls'] = next_r
            item['weight'] = next_w
            item['qty'] = next_r
    else:
        q_add = float(snap.get('qty') if snap.get('qty') is not None else amt)
        item['qty'] = round(float(item.get('qty') or 0) + q_add, 3)

    item['depleted'] = False
    item.pop('depleted_at', None)


@requests_bp.route('/api/request', methods=['POST'])
def create_request():
    """생산팀 불출 신청을 등록합니다."""
    if 'user_id' not in session:
        return jsonify({'success': False, 'message': '로그인이 필요합니다.'}), 401
    if session.get('team') != 'production':
        return jsonify({'success': False, 'message': '생산팀만 불출 신청이 가능합니다.'}), 403

    body = request.get_json(silent=True)
    if not body:
        return jsonify({'success': False, 'message': '데이터가 없습니다'}), 400
    if not (body.get('code') or '').strip():
        return jsonify({'success': False, 'message': '품번을 입력하세요'}), 400

    qty_val = _parse_positive_qty(body.get('qty'))
    if qty_val is None:
        return jsonify({'success': False, 'message': '유효한 수량(0보다 큰 숫자)을 입력하세요'}), 400

    new_request = {
        'kind': 'request',
        'status': 'pending',
        'code': (body.get('code') or '').strip().upper(),
        'name': body.get('name', ''),
        'qty': qty_val,
        'date': body.get('date', ''),
        'note': body.get('note', ''),
        'requested_by': session.get('username', ''),
        'requested_name': session.get('name', ''),
        'created': time.strftime('%Y-%m-%d'),
        'floor': body.get('floor', ''),
        'fifo_po': body.get('fifo_po', ''),
    }

    def work(docs):
        data = docs[DB_FILE].data
        new_id = int(time.time() * 1000)
        existing = {d.get('id') for d in data}
        while new_id in existing:
            new_id += 1
        new_request['id'] = new_id
        data.append(new_request)
        return jsonify({'success': True, 'data': new_request}), 201

    return run_edit([(DB_FILE, [])], work)


@requests_bp.route('/api/requests', methods=['GET'])
def get_requests():
    """자재팀/운영자용 불출 신청 목록을 상태 및 날짜별로 조회합니다."""
    if 'user_id' not in session:
        return jsonify({'success': False, 'message': '로그인이 필요합니다'}), 401
    if session.get('team') != 'material' and session.get('role') != 'admin':
        return jsonify({'success': False, 'message': '자재팀만 조회할 수 있습니다'}), 403

    status_filter = request.args.get('status', 'pending')
    date_filter = request.args.get('date', '')
    data = load_data()

    requests_list = [d for d in data if d.get('kind') == 'request']

    if status_filter != 'all':
        requests_list = [r for r in requests_list if r.get('status') == status_filter]

    today = date.today().isoformat()
    target_date = date_filter if date_filter else today

    if status_filter != 'all':
        requests_list = [
            r for r in requests_list
            if r.get('confirmed_at', r.get('created', '')) == target_date
            or (status_filter == 'pending' and r.get('created', '') == target_date)
            or (status_filter == 'completed' and r.get('completed_at', '') == target_date)
            or (status_filter == 'rejected' and r.get('rejected_at', '') == target_date)
        ]

    requests_list = sorted(requests_list, key=lambda x: x.get('created', ''), reverse=True)

    return jsonify({'success': True, 'data': requests_list, 'date': target_date})


@requests_bp.route('/api/request/<int:request_id>', methods=['PUT'])
def confirm_request(request_id):
    """품번 일치, 유효 수량 및 재고 잔량을 검증한 뒤 불출 신청을 확정합니다."""
    if 'user_id' not in session:
        return jsonify({'success': False, 'message': '로그인이 필요합니다'}), 401
    if session.get('team') != 'material' and session.get('role') != 'admin':
        return jsonify({'success': False, 'message': '자재팀만 확정할 수 있습니다'}), 403

    body = request.get_json(silent=True)
    if not body:
        return jsonify({'success': False, 'message': '데이터가 없습니다'}), 400

    data = load_data()

    req = next((d for d in data if d.get('id') == request_id and d.get('kind') == 'request'), None)
    if not req:
        return jsonify({'success': False, 'message': '신청 항목을 찾을 수 없습니다'}), 404
    if req.get('status') != 'pending':
        return jsonify({'success': False, 'message': '이미 처리된 신청입니다'}), 400

    raw_qty = body.get('qty') if 'qty' in body else req.get('qty')
    final_qty = _parse_positive_qty(raw_qty)
    if final_qty is None:
        return jsonify({'success': False, 'message': '유효한 확정 수량(0보다 큰 숫자)을 입력하세요'}), 400

    from_id = body.get('from_id')
    if not from_id:
        return jsonify({'success': False, 'message': '출고할 재고 위치를 선택하세요'}), 400

    target_item = next((item for item in data if item.get('id') == from_id), None)
    if not target_item or target_item.get('kind') not in ('in', 'hwanjip'):
        return jsonify({'success': False, 'message': '선택한 원본 재고를 찾을 수 없습니다'}), 404

    req_code = (req.get('code') or '').strip().upper()
    item_code = (target_item.get('code') or '').strip().upper()
    if req_code and item_code != req_code:
        return jsonify({
            'success': False,
            'message': f'신청 품번({req_code})과 다른 품번({item_code})의 재고에서는 차감할 수 없습니다'
        }), 400

    avail_qty = _get_avail_qty(target_item)
    if final_qty - avail_qty > 1e-6:
        return jsonify({
            'success': False,
            'message': f'선택 재고 잔량({round(avail_qty, 3)})을 초과해 확정할 수 없습니다'
        }), 400

    today_iso = date.today().isoformat()
    snapshot = _deduct_from_item(target_item, final_qty, today_iso)

    req['status'] = 'confirmed'
    req['qty'] = final_qty
    req['from_id'] = from_id
    req['from_loc'] = body.get('from_loc', '') or target_item.get('loc', '')
    req['deducted_snapshot'] = snapshot
    req['confirmed_by'] = session.get('name', '')
    req['confirmed_at'] = today_iso

    save_data(data)
    return jsonify({'success': True, 'data': req})


@requests_bp.route('/api/request/<int:request_id>/reject', methods=['POST'])
def reject_request(request_id):
    """반려 사유를 기록하고 대기중 불출 신청을 반려합니다."""
    if 'user_id' not in session:
        return jsonify({'success': False, 'message': '로그인이 필요합니다'}), 401
    if session.get('team') != 'material' and session.get('role') != 'admin':
        return jsonify({'success': False, 'message': '자재팀만 반려할 수 있습니다'}), 403

    body = request.get_json(silent=True)
    reason = (body.get('reason') or '').strip() if body else ''
    if not reason:
        return jsonify({'success': False, 'message': '반려 사유를 입력하세요'}), 400

    data = load_data()

    req = next((d for d in data if d.get('id') == request_id and d.get('kind') == 'request'), None)
    if not req:
        return jsonify({'success': False, 'message': '신청 항목을 찾을 수 없습니다'}), 404
    if req.get('status') != 'pending':
        return jsonify({'success': False, 'message': '이미 처리된 신청입니다'}), 400

    req['status'] = 'rejected'
    req['reason'] = reason
    req['rejected_by'] = session.get('name', '')
    req['rejected_at'] = date.today().isoformat()

    save_data(data)
    return jsonify({'success': True, 'data': req})


@requests_bp.route('/api/my-requests', methods=['GET'])
def get_my_requests():
    """본인 신청 내역을 조회합니다(pending 및 전산완료 전 confirmed 건은 보존)."""
    if 'user_id' not in session:
        return jsonify({'success': False, 'message': '로그인이 필요합니다'}), 401

    today = date.today()
    cutoff = (today - timedelta(days=30)).isoformat()

    data = load_data()
    my_username = session.get('username', '')

    # pending 및 전산완료 전 confirmed 건은 보존하고, 종료된(completed/rejected) 30일 경과 건만 정리
    before = len(data)
    data = [
        d for d in data
        if not (
            d.get('kind') == 'request'
            and d.get('status') in ('completed', 'rejected')
            and d.get('created', '') < cutoff
        )
    ]
    if len(data) < before:
        save_data(data)

    date_filter = request.args.get('date', '')

    my_requests = [
        d for d in data
        if d.get('kind') == 'request'
        and d.get('requested_by') == my_username
    ]

    if date_filter:
        my_requests = [r for r in my_requests if r.get('created', '') == date_filter]

    my_requests = sorted(my_requests, key=lambda x: x.get('created', ''), reverse=True)

    return jsonify({'success': True, 'data': my_requests})


@requests_bp.route('/api/request/<int:request_id>/cancel', methods=['POST'])
def cancel_request(request_id):
    """본인이 등록한 대기중 불출 신청을 취소합니다."""
    if 'user_id' not in session:
        return jsonify({'success': False, 'message': '로그인이 필요합니다'}), 401
    data = load_data()
    req = next((d for d in data if d.get('id') == request_id and d.get('kind') == 'request'), None)
    if not req:
        return jsonify({'success': False, 'message': '신청 항목을 찾을 수 없습니다'}), 404
    if req.get('status') != 'pending':
        return jsonify({'success': False, 'message': '대기중인 신청만 취소할 수 있습니다'}), 400
    if req.get('requested_by') != session.get('username'):
        return jsonify({'success': False, 'message': '본인 신청만 취소할 수 있습니다'}), 403
    data = [d for d in data if d.get('id') != request_id]
    save_data(data)
    return jsonify({'success': True, 'message': '신청이 취소됐습니다'})


@requests_bp.route('/api/request/<int:request_id>/undo', methods=['POST'])
def undo_confirm(request_id):
    """불출 확정을 취소하고 원본 재고를 복원합니다."""
    # 1. 로그인 및 권한 확인
    if 'user_id' not in session:
        return jsonify({'success': False, 'message': '로그인이 필요합니다'}), 401
    if session.get('team') != 'material' and session.get('role') != 'admin':
        return jsonify({'success': False, 'message': '자재팀만 취소할 수 있습니다'}), 403

    # 2. 신청 건 찾기
    data = load_data()
    req = next((d for d in data if d.get('id') == request_id and d.get('kind') == 'request'), None)
    if not req:
        return jsonify({'success': False, 'message': '신청 항목을 찾을 수 없습니다'}), 404
    if req.get('status') not in ('confirmed', 'completed'):
        return jsonify({'success': False, 'message': '확정 또는 전산완료 상태만 취소할 수 있습니다'}), 400

    # 3. 원본 재고 복원
    from_id = req.get('from_id')
    if from_id:
        item = next((d for d in data if d.get('id') == from_id), None)

        # 원본이 없으면 신청 기록을 지우지 않고 중단
        if not item:
            return jsonify({'success': False, 'message': '원본 재고가 이미 정리되어 취소할 수 없습니다'}), 409

        if req.get('deducted_snapshot'):
            # 새 방식으로 확정한 건: 차감 기록대로 복원
            _restore_to_item(item, req)
        else:
            # 예전 방식으로 확정한 건: 그때 뺐던 qty만 복원
            item['qty'] = round(float(item.get('qty') or 0) + float(req.get('qty') or 0), 3)
            item['depleted'] = False
            item.pop('depleted_at', None)

    # 4. 신청 기록 삭제 후 저장
    data = [d for d in data if d.get('id') != request_id]
    save_data(data)
    return jsonify({'success': True, 'message': '확정이 취소되고 재고가 복원됐습니다'})

@requests_bp.route('/api/request/<int:request_id>/complete', methods=['POST'])
def complete_request(request_id):
    """확정된 불출 신청 건을 전산 이동 완료 상태로 전환합니다."""
    if 'user_id' not in session:
        return jsonify({'success': False, 'message': '로그인이 필요합니다'}), 401
    if session.get('team') != 'material' and session.get('role') != 'admin':
        return jsonify({'success': False, 'message': '자재팀만 완료 처리할 수 있습니다'}), 403
    data = load_data()
    req = next((d for d in data if d.get('id') == request_id and d.get('kind') == 'request'), None)
    if not req:
        return jsonify({'success': False, 'message': '신청 항목을 찾을 수 없습니다'}), 404
    if req.get('status') != 'confirmed':
        return jsonify({'success': False, 'message': '확정된 신청만 완료 처리할 수 있습니다'}), 400
    req['status'] = 'completed'
    req['completed_by'] = session.get('name', '')
    req['completed_at'] = date.today().isoformat()
    save_data(data)
    return jsonify({'success': True, 'message': '전산 이동 완료 처리됐습니다'})