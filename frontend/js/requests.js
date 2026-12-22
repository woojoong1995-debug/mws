// =====================================================
// requests.js - 생산팀 불출 신청/현황 및 자재팀 불출 요청 관리
// - 생산팀: 품번 끝자리 검색, FIFO 선택, 배달 위치/수량 신청, 신청 취소
// - 자재팀: 요청 목록 조회(대기/확정/반려/전산완료), FIFO 확정, 반려,
//           전산 이동 완료 및 확정/전산완료 취소(재고 복원)
// =====================================================

var confirmingRequestId = null;
var rejectingRequestId = null;
var selectedRaItem = null;
var selectedRaFifo = null;
var confirmFifoList = [];
var selectedConfirmFifo = null;

// ─────────────────────────────────────────────────────
// 로컬 기준 오늘 날짜 문자열 반환
// ─────────────────────────────────────────────────────
function getReqToday() {
  if (typeof getLocalToday === 'function') return getLocalToday();
  if (typeof todayStr === 'function') return todayStr();
  var d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// ─────────────────────────────────────────────────────
// 불출 요청 상태 배지 스타일(테마 변수 기반)
// ─────────────────────────────────────────────────────
function reqStatusLabel(status) {
  if (status === 'pending') return { text: '대기중', bg: 'var(--yellow-bg)', color: 'var(--yellow)' };
  if (status === 'confirmed') return { text: '확정', bg: 'var(--green-bg)', color: 'var(--green)' };
  if (status === 'rejected') return { text: '반려', bg: 'var(--danger-bg)', color: 'var(--danger)' };
  if (status === 'completed') return { text: '전산완료', bg: 'var(--blue-bg)', color: 'var(--blue)' };
  return { text: status, bg: 'var(--surface-2)', color: 'var(--txt2)' };
}

// ─────────────────────────────────────────────────────
// 생산팀: 품번 끝자리로 재고 품목 검색
// ─────────────────────────────────────────────────────
async function searchRaSuffix() {
  var suffix = document.getElementById('ra-suffix').value.trim();

  document.getElementById('ra-step2').style.display = 'none';
  document.getElementById('ra-step3').style.display = 'none';
  selectedRaItem = null;
  selectedRaFifo = null;

  if (suffix.length < 2) return;

  try {
    var res = await fetch(API + '/fifo?code=' + encodeURIComponent(suffix), { credentials: 'include' });
    var json = await res.json();
    var matches = json.data || [];

    if (!matches.length) {
      document.getElementById('ra-step2').style.display = 'block';
      document.getElementById('ra-item-list').innerHTML = '<p class="loading">해당 품번 없음</p>';
      return;
    }

    var seen = {};
    var unique = [];
    matches.forEach(function (m) {
      if (m.code && !seen[m.code]) {
        seen[m.code] = true;
        unique.push(m);
      }
    });

    if (unique.length === 1) {
      selectRaItem(unique[0]);
      return;
    }

    document.getElementById('ra-step2').style.display = 'block';
    document.getElementById('ra-item-list').innerHTML = unique.map(function (item) {
      return '<div class="ra-item-card" data-code="' + item.code + '" ' +
        'style="padding:12px;border:1px solid var(--border2);border-radius:var(--r-md);margin-bottom:8px;cursor:pointer;background:var(--surface-2);color:var(--txt)">' +
        '<div class="item-name">' + (item.name || '-') + '</div>' +
        '<div class="item-code">' + item.code + '</div>' +
        '</div>';
    }).join('');

    document.querySelectorAll('.ra-item-card').forEach(function (card) {
      card.addEventListener('click', function () {
        var code = this.dataset.code;
        var found = unique.find(function (u) { return u.code === code; });
        if (found) selectRaItem(found);
      });
    });
  } catch (e) {
    showToast('서버 연결 오류');
  }
}

// ─────────────────────────────────────────────────────
// 생산팀: 품목 선택 후 FIFO 재고 목록 렌더링
// ─────────────────────────────────────────────────────
async function selectRaItem(item) {
  selectedRaItem = item;
  selectedRaFifo = null;

  document.getElementById('ra-step2').style.display = 'none';
  document.getElementById('ra-step3').style.display = 'block';

  document.getElementById('ra-selected-info').innerHTML =
    '<div style="font-size:14px;font-weight:700;color:var(--blue)">' + (item.name || '-') + '</div>' +
    '<div style="font-size:12.5px;color:var(--txt2);margin-top:2px">' + item.code + '</div>';

  try {
    var res = await fetch(API + '/fifo?code=' + encodeURIComponent(item.code), { credentials: 'include' });
    var json = await res.json();
    var list = json.data || [];

    var wrap = document.getElementById('ra-fifo-wrap');
    if (!list.length) {
      wrap.innerHTML = '';
      return;
    }

    var isFabric = list[0].item_type === 'fabric';
    var totalQty = 0;
    var totalRolls = 0;
    list.forEach(function (m) {
      if (isFabric) totalRolls += (m.rolls || 0);
      else totalQty += (m.qty || 0);
    });
    var totalTxt = isFabric ? (totalRolls + '롤') : (totalQty + '개');

    var rows = list.map(function (m, idx) {
      var qty = isFabric
        ? (m.rolls + '롤/' + m.weight + 'kg' + (m.meters ? '/' + m.meters + 'm' : ''))
        : (m.qty + '개');
      var tag = m.kind === 'hwanjip' ? '<span class="hj-tag">환입</span>' : '';
      var poTag = m.po
        ? ' · <span style="background:var(--yellow-bg);color:var(--yellow);padding:1px 6px;border-radius:4px;font-size:11.5px;font-weight:700">PO:' + m.po + '</span>'
        : '';

      return '<div class="fifo-row ra-fifo-row" data-id="' + m.id + '" style="cursor:pointer">' +
        '<div class="fifo-n">' + (idx + 1) + '</div>' +
        '<div class="fifo-info">' +
          '<div class="fifo-name">' + (m.name || m.code) + tag + '</div>' +
          '<div class="fifo-sub">📍 ' + (m.loc || '-') + ' · ' + qty + (m.lot ? ' · Lot:' + m.lot : '') + poTag + '</div>' +
        '</div>' +
        '<div class="fifo-dt">' + m.date + '</div>' +
        '</div>';
    }).join('');

    wrap.innerHTML =
      '<div class="fifo-box">' +
        '<div class="fifo-hd" style="display:flex;justify-content:space-between;align-items:center">' +
          '<span>재고 현황 (환입 우선 · 날짜순) — 탭해서 선택</span>' +
          '<span style="font-size:13px;font-weight:700;color:var(--txt)">총 ' + totalTxt + '</span>' +
        '</div>' +
        rows +
        '</div>';

    wrap.querySelectorAll('.ra-fifo-row').forEach(function (row) {
      row.addEventListener('click', function () {
        var id = parseInt(this.dataset.id, 10);
        var found = list.find(function (m) { return m.id === id; });
        if (!found) return;
        wrap.querySelectorAll('.ra-fifo-row').forEach(function (r) { r.classList.remove('selected'); });
        this.classList.add('selected');
        selectedRaFifo = found;
        var maxVal = isFabric ? (found.rolls || 0) : (found.qty || 0);
        var unit = isFabric ? '롤' : '개';
        document.getElementById('ra-max-hint').textContent = '선택된 항목: ' + maxVal + unit + (found.po ? ' · PO:' + found.po : '');
        document.getElementById('ra-max-btn').style.display = 'block';
      });
    });

    var qtyInput = document.getElementById('ra-qty');
    var firstQty = isFabric ? (list[0].rolls || 0) : (list[0].qty || 0);
    var unit = isFabric ? '롤' : '개';
    qtyInput.placeholder = '최대 ' + firstQty + unit;

    document.getElementById('ra-max-btn').style.display = 'none';
    document.getElementById('ra-max-hint').textContent = '';

    if (list.length) wrap.querySelectorAll('.ra-fifo-row')[0].click();
  } catch (e) {
    showToast('재고 조회 오류');
  }
}

// ─────────────────────────────────────────────────────
// 생산팀: MAX 수량 입력 및 신청 폼 초기화/제출
// ─────────────────────────────────────────────────────
function setRaMax() {
  if (!selectedRaFifo) {
    showToast('먼저 항목을 선택하세요');
    return;
  }
  var isFabric = selectedRaFifo.item_type === 'fabric';
  document.getElementById('ra-qty').value = isFabric
    ? (selectedRaFifo.rolls || 0)
    : (selectedRaFifo.qty || 0);
}

function resetRequest() {
  selectedRaItem = null;
  selectedRaFifo = null;
  document.getElementById('ra-suffix').value = '';
  document.getElementById('ra-step2').style.display = 'none';
  document.getElementById('ra-step3').style.display = 'none';
  document.getElementById('ra-fifo-wrap').innerHTML = '';
  document.getElementById('ra-item-list').innerHTML = '';
  ['ra-qty', 'ra-note'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.value = '';
  });
  document.getElementById('ra-qty').placeholder = '0';
  document.getElementById('ra-date').value = getReqToday();
  var maxBtn = document.getElementById('ra-max-btn');
  if (maxBtn) maxBtn.style.display = 'none';
  var maxHint = document.getElementById('ra-max-hint');
  if (maxHint) maxHint.textContent = '';
  selectRaDest('본사 2층');
}

async function submitRequest() {
  if (!selectedRaItem) {
    showToast('품목을 먼저 선택하세요');
    return;
  }

  var qty = parseFloat(document.getElementById('ra-qty').value) || 0;
  var date = document.getElementById('ra-date').value;
  var note = document.getElementById('ra-note').value;

  if (!qty) {
    showToast('수량을 입력하세요');
    return;
  }

  try {
    var res = await fetch(API + '/request', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: selectedRaItem.code,
        name: selectedRaItem.name,
        fifo_id: selectedRaFifo ? selectedRaFifo.id : null,
        fifo_po: selectedRaFifo ? (selectedRaFifo.po || '') : '',
        floor: document.getElementById('ra-floor').value,
        qty,
        date,
        note,
      }),
    });
    var json = await res.json();
    if (json.success) {
      showToast('✓ 불출 신청 완료! 자재팀 확인 후 처리됩니다');
      resetRequest();
    } else {
      showToast('오류: ' + json.message);
    }
  } catch (e) {
    showToast('서버 연결 오류');
  }
}

// ─────────────────────────────────────────────────────
// 생산팀: 내 신청 현황 조회 및 대기 건 취소
// ─────────────────────────────────────────────────────
async function loadReqStatus() {
  var list = document.getElementById('req-status-list');
  list.innerHTML = '<div class="loading">불러오는 중...</div>';

  try {
    var res = await fetch(API + '/my-requests', { credentials: 'include' });
    var json = await res.json();
    var reqs = json.data || [];

    if (!reqs.length) {
      list.innerHTML = '<p class="loading">신청 내역이 없습니다</p>';
      return;
    }

    list.innerHTML = reqs.map(function (r) {
      var st = reqStatusLabel(r.status);
      var extra = '';
      if (r.status === 'confirmed') {
        extra = '<div style="font-size:12.5px;color:var(--green);margin-top:4px;font-weight:600">✓ 확정 수량: ' + r.qty + '개 · ' + (r.confirmed_by || '') + ' · ' + (r.confirmed_at || '') + '</div>';
        if (r.from_loc) extra += '<div class="item-code">📍 ' + r.from_loc + '</div>';
      } else if (r.status === 'rejected') {
        extra = '<div style="font-size:12.5px;color:var(--danger);margin-top:4px;font-weight:600">✕ 반려 사유: ' + (r.reason || '-') + '</div>';
      }

      return '<div class="card" style="margin-bottom:10px">' +
        '<div class="item-top">' +
          '<div style="min-width:0;flex:1">' +
            '<div class="item-name">' + (r.name || r.code || '-') + '</div>' +
            '<div class="item-code">' + (r.code || '') + ' · 신청 ' + r.qty + '개' + (r.floor ? ' · 🏢 ' + r.floor : '') + '</div>' +
            '<div class="item-code">📅 ' + (r.date || r.created || '') + (r.note ? ' · ' + r.note : '') + '</div>' +
            extra +
          '</div>' +
          '<span style="font-size:12px;padding:4px 9px;border-radius:6px;font-weight:700;background:' + st.bg + ';color:' + st.color + ';flex-shrink:0;margin-left:8px">' + st.text + '</span>' +
        '</div>' +
        (r.status === 'pending'
          ? '<button type="button" class="ra-cancel-btn btn btn-delete-soft" data-id="' + r.id + '" style="margin-top:10px;padding:9px;font-size:13px">신청 취소</button>'
          : '') +
        '</div>';
    }).join('');

    document.querySelectorAll('.ra-cancel-btn').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        if (!confirm('신청을 취소하시겠습니까?')) return;
        var id = parseInt(this.dataset.id, 10);
        try {
          var res = await fetch(API + '/request/' + id + '/cancel', {
            method: 'POST',
            credentials: 'include',
          });
          var json = await res.json();
          if (json.success) {
            showToast('✓ 신청이 취소됐습니다');
            loadReqStatus();
          } else {
            showToast('오류: ' + json.message);
          }
        } catch (e) {
          showToast('서버 연결 오류');
        }
      });
    });
  } catch (e) {
    list.innerHTML = '<p class="loading text-danger">서버 연결 오류</p>';
  }
}

// ─────────────────────────────────────────────────────
// 자재팀: 불출 요청 목록 조회, 확정/반려/전산완료/취소 처리
// ─────────────────────────────────────────────────────
async function loadReqManage() {
  var list = document.getElementById('req-manage-list');
  var activeTab = document.querySelector('.req-tab.on');
  var status = (activeTab && activeTab.dataset.status) || 'pending';
  var dateFilter = document.getElementById('rm-date') ? document.getElementById('rm-date').value : '';
  list.innerHTML = '<div class="loading">불러오는 중...</div>';

  try {
    var params = new URLSearchParams();
    params.set('status', status);
    if (dateFilter) params.set('date', dateFilter);
    var res = await fetch(API + '/requests?' + params, { credentials: 'include' });
    var json = await res.json();
    var reqs = json.data || [];

    var allRes = await fetch(API + '/requests?status=all', { credentials: 'include' });
    var allJson = await allRes.json();
    var allReqs = allJson.data || [];
    var today = getReqToday();
    document.getElementById('rm-pending').textContent = allReqs.filter(function (r) { return r.status === 'pending'; }).length;
    document.getElementById('rm-confirmed').textContent = allReqs.filter(function (r) { return r.status === 'confirmed' && r.confirmed_at === today; }).length;

    if (!reqs.length) {
      list.innerHTML = '<p class="loading">해당 항목 없음</p>';
      return;
    }

    list.innerHTML = reqs.map(function (r) {
      var st = reqStatusLabel(r.status);
      var btns = '';
      if (r.status === 'pending') {
        btns = '<div style="display:flex;gap:8px;margin-top:10px">' +
          '<button type="button" class="req-confirm-btn btn btn-dark" data-id="' + r.id + '" data-qty="' + r.qty + '" data-name="' + (r.name || r.code) + '" data-code="' + (r.code || '') + '" data-floor="' + (r.floor || '') + '" data-fipo="' + (r.fifo_po || '') + '" ' +
          'style="flex:1;margin-top:0;padding:9px;font-size:13px">불출 확정</button>' +
          '<button type="button" class="req-reject-btn btn btn-delete-soft" data-id="' + r.id + '" ' +
          'style="flex:1;margin-top:0;padding:9px;font-size:13px">반려</button>' +
          '</div>';
      }

      var extra = '';
      if (r.status === 'confirmed') {
        extra = '<div style="font-size:12.5px;color:var(--green);margin-top:4px;font-weight:600">✓ 확정 ' + r.qty + '개 · ' + (r.confirmed_by || '') + ' · ' + (r.confirmed_at || '') + '</div>';
        if (r.from_loc) extra += '<div class="item-code">📍 ' + r.from_loc + '</div>';
        btns = '<div style="display:flex;gap:8px;margin-top:10px">' +
          '<button type="button" class="req-complete-btn btn btn-primary" data-id="' + r.id + '" style="flex:1;margin-top:0;padding:9px;font-size:13px">✓ 전산 이동 완료</button>' +
          '<button type="button" class="req-undo-btn btn btn-delete-soft" data-id="' + r.id + '" style="flex:1;margin-top:0;padding:9px;font-size:13px">취소</button>' +
          '</div>';
      } else if (r.status === 'completed') {
        extra = '<div style="font-size:12.5px;color:var(--blue);margin-top:4px;font-weight:600">✓ 전산완료 · ' + (r.completed_by || '') + ' · ' + (r.completed_at || '') + '</div>';
        btns = '<button type="button" class="req-undo-btn btn btn-delete-soft" data-id="' + r.id + '" style="margin-top:10px;padding:9px;font-size:13px">전산완료 취소</button>';
      } else if (r.status === 'rejected') {
        extra = '<div style="font-size:12.5px;color:var(--danger);margin-top:4px;font-weight:600">✕ ' + (r.reason || '') + '</div>';
      }

      return '<div class="card" style="margin-bottom:10px">' +
        '<div class="item-top">' +
          '<div style="min-width:0;flex:1">' +
            '<div class="item-name">' + (r.name || r.code || '-') + '</div>' +
            '<div class="item-code">' + (r.code || '') + ' · 신청 ' + r.qty + '개' + (r.floor ? ' · 🏢 ' + r.floor : '') + '</div>' +
            '<div class="item-code">👤 ' + (r.requested_name || '') + ' · ' + (r.date || r.created || '') + '</div>' +
            (r.note ? '<div class="item-code">📝 ' + r.note + '</div>' : '') +
            extra +
          '</div>' +
          '<span style="font-size:12px;padding:4px 9px;border-radius:6px;font-weight:700;background:' + st.bg + ';color:' + st.color + ';flex-shrink:0;margin-left:8px">' + st.text + '</span>' +
        '</div>' +
        btns +
        '</div>';
    }).join('');

    document.querySelectorAll('.req-confirm-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var reqId = parseInt(this.dataset.id, 10);
        var reqQty = this.dataset.qty;
        var reqCode = this.dataset.code;
        var reqName = this.dataset.name;
        var reqFloor = this.dataset.floor;

        confirmingRequestId = reqId;
        document.getElementById('confirm-qty').value = reqQty;
        document.getElementById('confirm-modal-info').textContent = reqName + ' · 신청 ' + reqQty + '개';

        var floorEl = document.getElementById('confirm-floor-info');
        if (floorEl) {
          if (reqFloor) {
            floorEl.style.display = 'block';
            floorEl.textContent = '🏢 배달 위치: ' + reqFloor;
          } else {
            floorEl.style.display = 'none';
          }
        }
        document.getElementById('confirm-modal').style.display = 'flex';
        loadConfirmFifo(reqCode, this.dataset.fipo);
      });
    });

    document.querySelectorAll('.req-reject-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        rejectingRequestId = parseInt(this.dataset.id, 10);
        document.getElementById('reject-reason').value = '';
        document.getElementById('reject-modal').style.display = 'flex';
      });
    });

    document.getElementById('btn-confirm-cancel').onclick = function () {
      confirmingRequestId = null;
      document.getElementById('confirm-modal').style.display = 'none';
    };

    document.getElementById('btn-confirm-ok').onclick = async function () {
      if (!confirmingRequestId) return;
      var qty = parseFloat(document.getElementById('confirm-qty').value) || 0;
      if (!qty) {
        showToast('수량을 입력하세요');
        return;
      }
      if (!selectedConfirmFifo) {
        showToast('위치를 선택하세요');
        return;
      }
      try {
        var res = await fetch(API + '/request/' + confirmingRequestId, {
          method: 'PUT',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            qty,
            from_id: selectedConfirmFifo.id,
            from_loc: selectedConfirmFifo.loc || '',
          }),
        });
        var json = await res.json();
        if (json.success) {
          document.getElementById('confirm-modal').style.display = 'none';
          showToast('✓ 불출 확정 완료!');
          confirmingRequestId = null;
          loadReqManage();
        } else {
          showToast('오류: ' + json.message);
        }
      } catch (e) {
        showToast('서버 연결 오류');
      }
    };

    document.getElementById('btn-reject-ok').onclick = async function () {
      if (!rejectingRequestId) return;
      var reason = document.getElementById('reject-reason').value.trim();
      if (!reason) {
        showToast('반려 사유를 입력하세요');
        return;
      }
      try {
        var res = await fetch(API + '/request/' + rejectingRequestId + '/reject', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason }),
        });
        var json = await res.json();
        if (json.success) {
          document.getElementById('reject-modal').style.display = 'none';
          showToast('반려 처리됐습니다');
          rejectingRequestId = null;
          loadReqManage();
        } else {
          showToast('오류: ' + json.message);
        }
      } catch (e) {
        showToast('서버 연결 오류');
      }
    };

    document.querySelectorAll('.req-complete-btn').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        if (!confirm('전산 이동 완료 처리하시겠습니까?')) return;
        var id = parseInt(this.dataset.id, 10);
        try {
          var res = await fetch(API + '/request/' + id + '/complete', {
            method: 'POST',
            credentials: 'include',
          });
          var json = await res.json();
          if (json.success) {
            showToast('✓ 전산 이동 완료!');
            loadReqManage();
          } else {
            showToast('오류: ' + json.message);
          }
        } catch (e) {
          showToast('서버 연결 오류');
        }
      });
    });

    document.querySelectorAll('.req-undo-btn').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        if (!confirm('확정을 취소하고 재고를 복원하시겠습니까?')) return;
        var id = parseInt(this.dataset.id, 10);
        try {
          var res = await fetch(API + '/request/' + id + '/undo', {
            method: 'POST',
            credentials: 'include',
          });
          var json = await res.json();
          if (json.success) {
            showToast('✓ 확정 취소! 재고가 복원됐습니다');
            loadReqManage();
          } else {
            showToast('오류: ' + json.message);
          }
        } catch (e) {
          showToast('서버 연결 오류');
        }
      });
    });
  } catch (e) {
    list.innerHTML = '<p class="loading text-danger">서버 연결 오류</p>';
  }
}

// ─────────────────────────────────────────────────────
// 생산팀: 재고 현황(읽기 전용) 및 그룹 접기/펼치기
// ─────────────────────────────────────────────────────
async function loadProdStock() {
  var q = document.getElementById('ps-q').value.trim();
  var list = document.getElementById('prod-stock-list');
  list.innerHTML = '<div class="loading">불러오는 중...</div>';

  try {
    var params = new URLSearchParams();
    if (q) params.set('q', q);
    if (currentPsCat) params.set('cat', currentPsCat);

    var res = await fetch(API + '/inventory?' + params, { credentials: 'include' });
    var json = await res.json();
    var items = json.data || [];

    document.getElementById('ps-total').textContent = json.total_in || 0;
    document.getElementById('ps-today').textContent = json.today_in || 0;

    if (!items.length) {
      list.innerHTML = '<p class="loading">항목 없음</p>';
      return;
    }

    var groups = {};
    var groupOrder = [];
    items.slice().reverse().forEach(function (item) {
      var key = item.code || item.name || 'unknown';
      if (!groups[key]) {
        groups[key] = { items: [], name: item.name, code: item.code, cat: item.cat, totalQty: 0, totalRolls: 0 };
        groupOrder.push(key);
      }
      groups[key].items.push(item);
      if (item.item_type === 'fabric') groups[key].totalRolls += (item.rolls || 0);
      else groups[key].totalQty += (item.qty || 0);
    });

    list.innerHTML = groupOrder.map(function (key, gi) {
      var g = groups[key];
      var isFabric = g.items[0].item_type === 'fabric';
      var totalTxt = isFabric ? (g.totalRolls + '롤') : (g.totalQty + '개');
      var catLabel = g.cat ? '<span class="cat-lbl cl-' + g.cat + '">' + g.cat + '</span>' : '';

      var rows = g.items.map(function (item) {
        var qtyTxt = isFabric ? (item.rolls + '롤/' + item.weight + 'kg') : (item.qty + '개');
        var kindBadge = item.kind === 'hwanjip' ? '<span class="hj-tag" style="margin-left:4px">환입</span>' : '';
        var poTag = item.po
          ? ' · <span style="background:var(--yellow-bg);color:var(--yellow);padding:1px 6px;border-radius:4px;font-size:11.5px;font-weight:700">PO:' + item.po + '</span>'
          : '';
        return '<div style="padding:10px 0;border-top:1px solid var(--border)">' +
          '<div style="display:flex;justify-content:space-between">' +
            '<div class="item-code">📍 ' + (item.loc || '-') + ' · ' + item.date + kindBadge + poTag + '</div>' +
            '<div style="font-size:13.5px;font-weight:700;color:var(--txt)">' + qtyTxt + '</div>' +
          '</div>' +
          '</div>';
      }).join('');

      return '<div class="card" style="margin-bottom:10px">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;cursor:pointer" onclick="toggleProdGroup(' + gi + ')">' +
          '<div style="min-width:0;flex:1">' +
            '<div class="item-name">' + (g.name || '-') + catLabel + '</div>' +
            '<div class="item-code">' + (g.code || '') + ' · ' + g.items.length + '건</div>' +
          '</div>' +
          '<div style="text-align:right;flex-shrink:0;margin-left:8px">' +
            '<div class="item-qty">' + totalTxt + '</div>' +
            '<div class="item-code" id="ps-arrow-' + gi + '">▼ 펼치기</div>' +
          '</div>' +
        '</div>' +
        '<div id="ps-detail-' + gi + '" style="display:none">' + rows + '</div>' +
        '</div>';
    }).join('');
  } catch (e) {
    list.innerHTML = '<p class="loading text-danger">서버에 연결할 수 없습니다</p>';
  }
}

function toggleProdGroup(gi) {
  var detail = document.getElementById('ps-detail-' + gi);
  var arrow = document.getElementById('ps-arrow-' + gi);
  if (!detail) return;
  var open = detail.style.display === 'block';
  detail.style.display = open ? 'none' : 'block';
  if (arrow) arrow.textContent = open ? '▼ 펼치기' : '▲ 접기';
}

// ─────────────────────────────────────────────────────
// 자재팀: 확정 모달 내 FIFO 목록 로드 및 수량 MAX 설정
// ─────────────────────────────────────────────────────
async function loadConfirmFifo(code, filterPo) {
  var wrap = document.getElementById('confirm-fifo-list');
  wrap.innerHTML = '<div class="item-code" style="padding:8px 0">재고 조회 중...</div>';
  confirmFifoList = [];
  selectedConfirmFifo = null;

  if (!code) {
    wrap.innerHTML = '';
    return;
  }

  try {
    var res = await fetch(API + '/fifo?code=' + encodeURIComponent(code), { credentials: 'include' });
    var json = await res.json();
    var allList = json.data || [];

    if (filterPo) {
      confirmFifoList = allList.filter(function (m) { return m.po === filterPo; });
      if (!confirmFifoList.length) confirmFifoList = allList;
    } else {
      confirmFifoList = allList;
    }

    if (!confirmFifoList.length) {
      wrap.innerHTML = '<p class="item-code text-danger" style="padding:8px 0">재고 없음</p>';
      return;
    }

    var isFabric = confirmFifoList[0].item_type === 'fabric';

    wrap.innerHTML = confirmFifoList.map(function (m, idx) {
      var qty = isFabric
        ? (m.rolls + '롤/' + m.weight + 'kg' + (m.meters ? '/' + m.meters + 'm' : ''))
        : (m.qty + '개');
      var tag = m.kind === 'hwanjip' ? '<span class="hj-tag" style="margin-left:4px">환입</span>' : '';

      return '<div class="confirm-fifo-row" data-idx="' + idx + '" ' +
        'style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border:1px solid var(--border2);border-radius:10px;margin-bottom:6px;cursor:pointer;background:var(--surface-2)">' +
        '<div style="min-width:0;flex:1">' +
          '<div class="fifo-name">📍 ' + (m.loc || '-') + tag + '</div>' +
          '<div class="fifo-sub">' + m.date + (m.lot ? ' · Lot:' + m.lot : '') + '</div>' +
          (m.po
            ? '<div style="margin-top:4px"><span style="background:var(--yellow-bg);color:var(--yellow);padding:2px 7px;border-radius:5px;font-size:11.5px;font-weight:700">PO: ' + m.po + '</span></div>'
            : '') +
        '</div>' +
        '<div class="item-qty" style="flex-shrink:0;margin-left:8px">' + qty + '</div>' +
        '</div>';
    }).join('');

    wrap.querySelectorAll('.confirm-fifo-row').forEach(function (row) {
      row.addEventListener('click', function () {
        wrap.querySelectorAll('.confirm-fifo-row').forEach(function (r) {
          r.style.borderColor = 'var(--border2)';
          r.style.background = 'var(--surface-2)';
        });
        this.style.borderColor = 'var(--blue)';
        this.style.background = 'var(--blue-bg)';
        var idx = parseInt(this.dataset.idx, 10);
        selectedConfirmFifo = confirmFifoList[idx];
        var fab = selectedConfirmFifo.item_type === 'fabric';
        document.getElementById('confirm-qty').value = fab
          ? (selectedConfirmFifo.rolls || 0)
          : (selectedConfirmFifo.qty || 0);
      });
    });

    if (wrap.querySelectorAll('.confirm-fifo-row').length) {
      wrap.querySelectorAll('.confirm-fifo-row')[0].click();
    }
  } catch (e) {
    wrap.innerHTML = '<p class="item-code text-danger" style="padding:8px 0">재고 조회 오류</p>';
  }
}

function setConfirmMax() {
  if (!selectedConfirmFifo) {
    showToast('먼저 위치를 선택하세요');
    return;
  }
  var isFabric = selectedConfirmFifo.item_type === 'fabric';
  document.getElementById('confirm-qty').value = isFabric
    ? (selectedConfirmFifo.rolls || 0)
    : (selectedConfirmFifo.qty || 0);
}

// ─────────────────────────────────────────────────────
// 생산팀: 배달 위치 선택
// ─────────────────────────────────────────────────────
function selectRaDest(dest) {
  document.getElementById('ra-floor').value = dest;
  var ids = ['ra-dest-1', 'ra-dest-2', 'ra-dest-3'];
  var vals = ['본사 2층', '본사 3층', '주향'];
  ids.forEach(function (id, idx) {
    var el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle('selected', vals[idx] === dest);
  });
}

function selectRaFloor(floor) {
  selectRaDest(floor);
}

window.searchRaSuffix = searchRaSuffix;
window.setRaMax = setRaMax;
window.resetRequest = resetRequest;
window.submitRequest = submitRequest;
window.loadReqStatus = loadReqStatus;
window.loadReqManage = loadReqManage;
window.loadProdStock = loadProdStock;
window.toggleProdGroup = toggleProdGroup;
window.setConfirmMax = setConfirmMax;
window.selectRaDest = selectRaDest;
window.selectRaFloor = selectRaFloor;