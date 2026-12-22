// =====================================================
// history.js - 입/출/환입/전산완료 이력 조회 및 날짜·품번 끝자리 필터링
// - 탭 구분(out: 불출, in: 입고, hwanjip: 환입, transfer: 전산완료)별 조회(GET /api/history)
// - 날짜 및 품번 끝자리(endsWith) 필터링
// - 불출 취소(cancelOutbound), 전산 완료 처리(POST /api/record/<id>/transfer),
//   입고/환입 항목 수정(openEditModal) 연동
// =====================================================

// ─────────────────────────────────────────────────────
// 조건별 이력 목록 조회 및 렌더링
// ─────────────────────────────────────────────────────
async function loadHistory() {
  var list = document.getElementById('history-list');
  if (!list) return;
  list.innerHTML = '<div class="loading">불러오는 중...</div>';

  var histDate = (document.getElementById('hs-date') && document.getElementById('hs-date').value) || '';
  var histCode = (((document.getElementById('hs-code') && document.getElementById('hs-code').value) || '')).trim().toUpperCase();
  var activeTab = document.querySelector('.hist-tab.on');
  var histKind = (activeTab && activeTab.dataset.kind) || 'out';

  try {
    var params = new URLSearchParams();
    if (histDate) params.set('date', histDate);

    if (histKind === 'transfer') {
      params.set('kind', 'out');
      params.set('transfer_done', 'true');
    } else {
      params.set('kind', histKind);
    }

    var res = await fetch(API + '/history?' + params, { credentials: 'include' });
    var json = await res.json();
    var outs = json.data || [];

    if (histKind === 'transfer') {
      outs = outs.filter(function (o) { return o.transfer_done; });
    } else if (histKind === 'out') {
      outs = outs.filter(function (o) { return !o.transfer_done; });
    }

    if (histCode) {
      outs = outs.filter(function (o) { return (o.code || '').toUpperCase().endsWith(histCode); });
    }

    var totalEl = document.getElementById('hs-total');
    var filteredEl = document.getElementById('hs-filtered');
    if (totalEl) totalEl.textContent = json.total || 0;
    if (filteredEl) filteredEl.textContent = outs.length;

    if (!outs.length) {
      list.innerHTML = '<p class="loading">해당 날짜/조건의 내역이 없습니다</p>';
      return;
    }

    outs.sort(function (a, b) { return (b.id || 0) - (a.id || 0); });

    var html = outs.map(function (item) {
      var isFabric = item.item_type === 'fabric';
      var qtyTxt = '';
      if (isFabric) {
        var fu = item.fabric_unit || 'roll';
        if (fu === 'kg') qtyTxt = (item.weight || item.qty || 0) + ' kg';
        else if (fu === 'm') qtyTxt = (item.meters || item.qty || 0) + ' m';
        else if (fu === 'set') qtyTxt = (item.qty || 0) + ' SET';
        else if (fu === 'ea') qtyTxt = (item.qty || 0) + ' 개';
        else {
          qtyTxt = (item.rolls || 0) + '롤' + (item.weight
            ? ('<div style="font-size:12px;color:var(--blue);font-weight:700">전산: ' + item.weight + ' kg</div>')
            : '');
        }
      } else {
        qtyTxt = (item.qty || 0) + '개';
      }

      var locTxt = item.from_loc || item.loc || '-';
      var metaParts = [];
      if (item.lot) metaParts.push('루트번호: <b>' + item.lot + '</b>');
      if (item.route) metaParts.push('<span style="background:var(--blue-bg);color:var(--blue);padding:2px 6px;border-radius:4px;font-size:11.5px;font-weight:700">루트:' + item.route + '</span>');
      if (item.po) metaParts.push('<span style="background:var(--yellow-bg);color:var(--yellow);padding:2px 6px;border-radius:4px;font-size:11.5px;font-weight:700">PO:' + item.po + '</span>');
      var metaLine = metaParts.length
        ? '<div class="item-code">' + metaParts.join(' · ') + '</div>'
        : '';

      var btns = '';
      if (histKind === 'out') {
        btns =
          '<button type="button" class="cancel-btn" data-id="' + item.id + '" style="margin-top:6px;font-size:12px;padding:5px 10px;border:1px solid var(--danger);border-radius:6px;background:var(--danger-bg);color:var(--danger);font-weight:700;cursor:pointer">취소</button>' +
          '<button type="button" class="transfer-btn" data-id="' + item.id + '" style="margin-top:5px;font-size:12px;padding:5px 10px;border:1px solid var(--blue);border-radius:6px;background:var(--blue-bg);color:var(--blue);font-weight:700;cursor:pointer">전산 완료</button>';
      } else if ((histKind === 'in' || histKind === 'hwanjip') && currentUser && (
        currentUser.role === 'admin' ||
        currentUser.role === 'manager' ||
        item.created_by === currentUser.username
      )) {
        btns = '<button type="button" class="hist-edit-btn" data-id="' + item.id + '" style="margin-top:6px;font-size:12px;padding:5px 10px;border:1px solid var(--border2);border-radius:6px;background:var(--surface-2);color:var(--txt);font-weight:600;cursor:pointer">수정/삭제</button>';
      }

      return '<div class="card" style="margin-bottom:10px">' +
        '<div class="item-top">' +
          '<div style="min-width:0;flex:1">' +
            '<div class="item-name">' + (item.name || '-') + '</div>' +
            '<div class="item-code">' + (item.code || '') + '</div>' +
            '<div class="item-code" style="margin-top:6px">📍 ' + locTxt + '</div>' +
            metaLine +
            '<div style="font-size:12.5px;margin-top:4px"><b style="color:var(--blue)">' + (item.person || '미입력') + '</b> · ' + (item.date || '') + (item.time ? ' ' + item.time : '') + '</div>' +
            (item.note ? '<div class="item-code">📝 ' + item.note + '</div>' : '') +
          '</div>' +
          '<div style="text-align:right;flex-shrink:0;margin-left:8px;display:flex;flex-direction:column;align-items:flex-end">' +
            '<div class="item-qty">' + qtyTxt + '</div>' +
            btns +
          '</div>' +
        '</div>' +
        '</div>';
    }).join('');

    list.innerHTML = html;

    list.querySelectorAll('.cancel-btn').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (typeof cancelOutbound === 'function') {
          cancelOutbound(parseInt(this.dataset.id, 10));
        }
      });
    });

    list.querySelectorAll('.hist-edit-btn').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (typeof openEditModal === 'function') {
          openEditModal(parseInt(this.dataset.id, 10));
        }
      });
    });

    list.querySelectorAll('.transfer-btn').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var id = parseInt(this.dataset.id, 10);
        if (!confirm('전산 완료 처리하시겠습니까?')) return;
        fetch(API + '/record/' + id + '/transfer', {
          method: 'POST',
          credentials: 'include',
        })
          .then(function (r) { return r.json(); })
          .then(function (json) {
            if (json.success) {
              showToast('✓ 전산 완료 처리됐습니다');
              loadHistory();
            } else {
              showToast('오류: ' + json.message);
            }
          })
          .catch(function () { showToast('서버 연결 오류'); });
      });
    });
  } catch (e) {
    list.innerHTML = '<p class="loading text-danger">서버에 연결할 수 없습니다</p>';
  }
}

window.loadHistory = loadHistory;