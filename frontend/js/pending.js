// =====================================================
// pending.js - 입고 대기 목록, 업체/위치 고정, 분할 적치 및 되돌리기
// =====================================================

var pendingListCache = [];
var ocrParsedRows = [];
var receivingItem = null;
var selectedPendingGroup = null;
var selectedPendingCat = '';

var FIXED_SUPPLIER_KEY = 'cntech_pending_fixed_supplier';
var FIXED_LOCATION_KEY = 'cntech_pending_fixed_location';

// ─────────────────────────────────────────────────────
// 날짜 및 고정값(공급업체 / 창고·위치) 읽기·저장 헬퍼
// ─────────────────────────────────────────────────────
function getPendingToday() {
  if (typeof todayStr === 'function') return todayStr();
  if (typeof getLocalToday === 'function') return getLocalToday();
  var d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function getSavedSupplier() {
  try {
    return (localStorage.getItem(FIXED_SUPPLIER_KEY) || '').trim();
  } catch (e) {
    return '';
  }
}

function saveFixedSupplier(sup) {
  var clean = (sup || '').trim();
  if (!clean) return;
  try {
    localStorage.setItem(FIXED_SUPPLIER_KEY, clean);
  } catch (e) {}
  var pdSup = document.getElementById('pd-supplier');
  if (pdSup) pdSup.value = clean;
}

function getSavedLocation() {
  try {
    var raw = localStorage.getItem(FIXED_LOCATION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function captureCurrentReceiveLocation() {
  var wh = (document.getElementById('rcv-wh') && document.getElementById('rcv-wh').value) || '';
  var st = (document.getElementById('rcv-st') && document.getElementById('rcv-st').value) || 'rack';
  if (!wh) return null;

  var locData = {
    wh: wh,
    st: st,
    zone: (document.getElementById('rcv-zone') && document.getElementById('rcv-zone').value) || '',
    rn: (document.getElementById('rcv-rn') && document.getElementById('rcv-rn').value) || '',
    fl: (document.getElementById('rcv-fl') && document.getElementById('rcv-fl').value) || '',
    d_fzone: (document.getElementById('rcv-d-fzone') && document.getElementById('rcv-d-fzone').value) || '',
    d_fcol: (document.getElementById('rcv-d-fcol') && document.getElementById('rcv-d-fcol').value) || '',
    t_zone: (document.getElementById('rcv-t-zone') && document.getElementById('rcv-t-zone').value) || '',
    col: (document.getElementById('rcv-col') && document.getElementById('rcv-col').value) || '',
  };

  try {
    localStorage.setItem(FIXED_LOCATION_KEY, JSON.stringify(locData));
  } catch (e) {}
  return locData;
}

function applySavedReceiveLocation(locData) {
  var saved = locData || getSavedLocation();
  var whEl = document.getElementById('rcv-wh');
  if (!whEl) return;

  if (!saved || !saved.wh) {
    whEl.value = '';
    if (typeof updateWh === 'function') updateWh('rcv');
    return;
  }

  whEl.value = saved.wh;
  if (typeof updateWh === 'function') updateWh('rcv');

  var stEl = document.getElementById('rcv-st');
  if (stEl && saved.st) {
    stEl.value = saved.st;
    if (typeof updateStorage === 'function') updateStorage('rcv');
  }

  var fieldMap = {
    'rcv-zone': saved.zone,
    'rcv-rn': saved.rn,
    'rcv-fl': saved.fl,
    'rcv-d-fzone': saved.d_fzone,
    'rcv-d-fcol': saved.d_fcol,
    'rcv-t-zone': saved.t_zone,
    'rcv-col': saved.col,
  };
  Object.keys(fieldMap).forEach(function (id) {
    var el = document.getElementById(id);
    if (el && fieldMap[id]) el.value = fieldMap[id];
  });

  if (typeof updateLocPreview === 'function') updateLocPreview('rcv');
}

// ─────────────────────────────────────────────────────
// 입고 대기 목록 조회 및 뱃지 갱신
// ─────────────────────────────────────────────────────
async function loadPending() {
  var wrap = document.getElementById('pending-list');
  if (!wrap) return;
  wrap.innerHTML = '<div class="loading">불러오는 중...</div>';

  try {
    var res = await fetch(API + '/pending', { credentials: 'include' });
    var json = await res.json();
    pendingListCache = json.data || [];

    if (json.last_supplier) {
      saveFixedSupplier(json.last_supplier);
    } else {
      var pdSup = document.getElementById('pd-supplier');
      if (pdSup && !pdSup.value && getSavedSupplier()) {
        pdSup.value = getSavedSupplier();
      }
    }

    if (json.last_location && !getSavedLocation()) {
      try {
        localStorage.setItem(FIXED_LOCATION_KEY, JSON.stringify(json.last_location));
      } catch (e) {}
    }

    var badge = document.getElementById('pending-nav-badge');
    if (badge) {
      badge.textContent = pendingListCache.length;
      badge.style.display = pendingListCache.length > 0 ? 'inline-block' : 'none';
    }

    renderPendingView();
  } catch (e) {
    wrap.innerHTML = '<p class="loading text-danger">불러오기 오류</p>';
  }
}

// ─────────────────────────────────────────────────────
// 1단계(업체·예정일 묶음) / 2단계(업체 내 카테고리 필터 및 항목) 렌더링
// ─────────────────────────────────────────────────────
function renderPendingView() {
  var wrap = document.getElementById('pending-list');
  if (!wrap) return;

  if (!pendingListCache.length) {
    selectedPendingGroup = null;
    wrap.innerHTML = '<p class="loading">현재 입고 대기 중인 품목이 없습니다</p>';
    return;
  }

  var groups = {};
  var groupOrder = [];
  pendingListCache.forEach(function (item) {
    var sup = (item.supplier || '').trim() || '업체 미지정';
    var dt = (item.due_date || '').trim() || '날짜 미정';
    var key = sup + '||' + dt;
    if (!groups[key]) {
      groups[key] = { key: key, supplier: sup, due_date: dt, items: [], cats: {} };
      groupOrder.push(key);
    }
    groups[key].items.push(item);
    var c = item.cat || '기타';
    groups[key].cats[c] = (groups[key].cats[c] || 0) + 1;
  });

  if (selectedPendingGroup && groups[selectedPendingGroup]) {
    var grp = groups[selectedPendingGroup];
    var catKeys = Object.keys(grp.cats);
    if (selectedPendingCat && !grp.cats[selectedPendingCat]) {
      selectedPendingCat = '';
    }

    var filtered = selectedPendingCat
      ? grp.items.filter(function (i) { return (i.cat || '기타') === selectedPendingCat; })
      : grp.items;

    var catTabsHtml =
      '<div class="cat-filter" style="margin-top:10px;margin-bottom:0">' +
        '<button type="button" class="cat-btn ' + (selectedPendingCat === '' ? 'on' : '') + '" onclick="filterPendingCat(\'\')">전체 (' + grp.items.length + ')</button>' +
        catKeys.map(function (c) {
          var active = selectedPendingCat === c ? 'on' : '';
          return '<button type="button" class="cat-btn ' + active + '" onclick="filterPendingCat(\'' + c + '\')">' + c + ' (' + grp.cats[c] + ')</button>';
        }).join('') +
      '</div>';

    var headerHtml =
      '<div class="card" style="border-left:4px solid var(--blue)">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">' +
          '<button type="button" class="btn-reset-date" onclick="closePendingGroup()">← 업체 목록</button>' +
          '<div style="text-align:right">' +
            '<div style="font-size:16px;font-weight:800;color:var(--txt)">🏢 ' + grp.supplier + '</div>' +
            '<div style="font-size:12.5px;color:var(--txt2)">예정일: ' + grp.due_date + ' · 총 ' + grp.items.length + '건</div>' +
          '</div>' +
        '</div>' +
        catTabsHtml +
      '</div>';

    var cardsHtml = filtered.map(function (item) {
      var pct = item.total_qty > 0 ? Math.min(100, Math.round((item.received_qty / item.total_qty) * 100)) : 0;
      var catBadge = item.cat ? '<span class="cat-lbl cl-' + item.cat + '">' + item.cat + '</span>' : '';
      var canUndo = Array.isArray(item.receive_history) && item.receive_history.length > 0;

      return '<div class="card" style="margin-bottom:10px">' +
        '<div class="item-top">' +
          '<div style="min-width:0;flex:1">' +
            '<div class="item-name">' + (item.name || item.code) + catBadge + '</div>' +
            '<div class="item-code">' +
              (item.code || '-') +
              (item.lot ? ' · Lot: <b>' + item.lot + '</b>' : '') +
              (item.po ? ' · PO: ' + item.po : '') +
            '</div>' +
          '</div>' +
          '<button type="button" onclick="deletePendingItem(' + item.id + ')" class="modal-close" title="대기 삭제">✕</button>' +
        '</div>' +

        '<div style="background:var(--surface-2);border-radius:10px;padding:10px 12px;margin-top:10px;display:flex;justify-content:space-between;align-items:center">' +
          '<div style="font-size:12.5px;color:var(--txt2)">' +
            '총 예정: <b>' + item.total_qty + item.unit + '</b> · 적치완료: <b style="color:var(--green)">' + item.received_qty + item.unit + '</b>' +
          '</div>' +
          '<div style="font-size:15px;font-weight:800;color:var(--blue)">' +
            '잔여 ' + item.remain_qty + item.unit +
          '</div>' +
        '</div>' +

        '<div style="height:6px;background:var(--border);border-radius:99px;overflow:hidden;margin-top:8px">' +
          '<div style="height:100%;width:' + pct + '%;background:var(--blue)"></div>' +
        '</div>' +

        '<div style="display:flex;gap:8px;margin-top:10px">' +
          '<button type="button" class="btn btn-dark" onclick="openReceiveModal(' + item.id + ')" style="margin-top:0;flex:2;padding:11px 14px;font-size:14px">' +
            '📦 파레트 적치 / 부분 입고' +
          '</button>' +
          (canUndo
            ? '<button type="button" class="btn btn-light" onclick="undoPendingById(' + item.id + ')" style="margin-top:0;flex:1;padding:11px 10px;font-size:13px">↩ 전작업 되돌리기</button>'
            : '') +
        '</div>' +
      '</div>';
    }).join('');

    wrap.innerHTML = headerHtml + cardsHtml;
    return;
  }

  selectedPendingGroup = null;
  wrap.innerHTML = groupOrder.map(function (key) {
    var grp = groups[key];
    var catSummary = Object.keys(grp.cats).map(function (c) {
      return '<span class="cat-lbl cl-' + c + '" style="margin-left:0;margin-right:4px">' + c + ' ' + grp.cats[c] + '건</span>';
    }).join('');

    var totalItems = grp.items.length;
    var inProgress = grp.items.filter(function (i) { return (i.received_qty || 0) > 0; }).length;

    return '<div class="card" onclick="openPendingGroup(\'' + key.replace(/'/g, "\\'") + '\')" style="cursor:pointer">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px">' +
        '<div style="min-width:0;flex:1">' +
          '<div style="font-size:16px;font-weight:800;color:var(--txt)">🏢 ' + grp.supplier + '</div>' +
          '<div style="font-size:13px;color:var(--txt2);margin-top:4px">' +
            '입고 예정일: <b>' + grp.due_date + '</b>' +
            (inProgress > 0 ? ' · <span style="color:var(--blue);font-weight:700">부분적치 ' + inProgress + '건 진행중</span>' : '') +
          '</div>' +
          '<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:4px">' + catSummary + '</div>' +
        '</div>' +
        '<div style="text-align:right;flex-shrink:0">' +
          '<div style="font-size:18px;font-weight:800;color:var(--blue)">' + totalItems + '건 ›</div>' +
          '<div style="font-size:11.5px;color:var(--txt2);margin-top:2px">눌러서 보기</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }).join('');
}

function openPendingGroup(key) {
  selectedPendingGroup = key;
  selectedPendingCat = '';
  renderPendingView();
}

function closePendingGroup() {
  selectedPendingGroup = null;
  selectedPendingCat = '';
  renderPendingView();
}

function filterPendingCat(cat) {
  selectedPendingCat = cat;
  renderPendingView();
}

// ─────────────────────────────────────────────────────
// 수기 입고 대기 등록 (공급업체 고정 저장)
// ─────────────────────────────────────────────────────
async function submitManualPending() {
  var code = document.getElementById('pd-code').value.trim().toUpperCase();
  var name = document.getElementById('pd-name').value.trim();
  var qty = parseFloat(document.getElementById('pd-qty').value) || 0;
  var unit = document.getElementById('pd-unit').value;
  var lot = document.getElementById('pd-lot').value.trim().toUpperCase();
  var sup = document.getElementById('pd-supplier').value.trim() || getSavedSupplier();
  var dt = document.getElementById('pd-date').value;

  if (!code && !name) {
    showToast('품번 또는 품목명을 입력하세요');
    return;
  }
  if (qty <= 0) {
    showToast('예정 수량을 입력하세요');
    return;
  }

  try {
    var res = await fetch(API + '/pending', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code, name: name, qty: qty, unit: unit, lot: lot, supplier: sup, due_date: dt }),
    });
    var json = await res.json();
    if (json.success) {
      if (sup) saveFixedSupplier(json.last_supplier || sup);
      showToast('✓ 입고 대기 등록 완료');
      ['pd-code', 'pd-name', 'pd-qty', 'pd-lot'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.value = '';
      });
      var pdSup = document.getElementById('pd-supplier');
      if (pdSup) pdSup.value = getSavedSupplier();
      loadPending();
    } else {
      showToast('오류: ' + json.message);
    }
  } catch (e) {
    showToast('서버 연결 오류');
  }
}

// ─────────────────────────────────────────────────────
// 거래명세서 OCR 일괄 인식 및 등록 (공급업체 고정 반영)
// ─────────────────────────────────────────────────────
async function handleStatementOcr(e) {
  var file = e.target.files && e.target.files[0];
  if (!file) return;
  var btn = document.getElementById('btn-ocr-statement');
  btn.textContent = '🔄 명세서 AI 판독 중...';
  btn.disabled = true;

  try {
    var reader = new FileReader();
    reader.onload = async function () {
      var base64 = reader.result.split(',')[1];
      var res = await fetch(API + '/ocr/statement', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: base64, mime_type: file.type || 'image/jpeg' }),
      });
      var json = await res.json();
      btn.textContent = '📷 거래명세서 촬영으로 일괄 대기 등록';
      btn.disabled = false;
      e.target.value = '';

      if (!json.success) {
        showToast('인식 실패: ' + (json.message || ''));
        return;
      }
      ocrParsedRows = json.items || [];
      renderOcrPreviewModal(json.supplier || getSavedSupplier(), json.due_date || getPendingToday());
    };
    reader.readAsDataURL(file);
  } catch (err) {
    btn.textContent = '📷 거래명세서 촬영으로 일괄 대기 등록';
    btn.disabled = false;
    showToast('OCR 오류');
  }
}

function renderOcrPreviewModal(supplier, dueDate) {
  var modal = document.getElementById('pending-ocr-modal');
  var body = document.getElementById('pending-ocr-tbody');
  document.getElementById('pd-ocr-supplier').value = supplier || getSavedSupplier();
  document.getElementById('pd-ocr-date').value = dueDate;

  if (!ocrParsedRows.length) {
    body.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:16px">인식된 품목이 없습니다</td></tr>';
  } else {
    body.innerHTML = ocrParsedRows.map(function (r, idx) {
      return '<tr>' +
        '<td><input type="text" value="' + (r.code || '') + '" onchange="ocrParsedRows[' + idx + '].code=this.value.toUpperCase()" style="padding:6px;font-size:12px;min-width:95px"></td>' +
        '<td><input type="text" value="' + (r.name || '') + '" onchange="ocrParsedRows[' + idx + '].name=this.value" style="padding:6px;font-size:12px;min-width:130px"></td>' +
        '<td><input type="text" value="' + (r.lot || '') + '" placeholder="Lot No" onchange="ocrParsedRows[' + idx + '].lot=this.value.toUpperCase()" style="padding:6px;font-size:12px;width:85px"></td>' +
        '<td><input type="number" value="' + (r.qty || 0) + '" onchange="ocrParsedRows[' + idx + '].qty=parseFloat(this.value)||0" style="padding:6px;font-size:12px;width:75px"></td>' +
        '<td><input type="text" value="' + (r.unit || '개') + '" onchange="ocrParsedRows[' + idx + '].unit=this.value" style="padding:6px;font-size:12px;width:55px"></td>' +
        '<td><button type="button" onclick="ocrParsedRows.splice(' + idx + ',1);renderOcrPreviewModal(document.getElementById(\'pd-ocr-supplier\').value, document.getElementById(\'pd-ocr-date\').value)" class="modal-close" style="color:var(--danger)">✕</button></td>' +
      '</tr>';
    }).join('');
  }
  modal.style.display = 'flex';
}

async function confirmOcrPendingBatch() {
  if (!ocrParsedRows.length) {
    showToast('등록할 항목이 없습니다');
    return;
  }
  var sup = document.getElementById('pd-ocr-supplier').value.trim() || getSavedSupplier();
  var dt = document.getElementById('pd-ocr-date').value;
  var payload = ocrParsedRows.map(function (r) {
    return Object.assign({}, r, { supplier: sup, due_date: dt });
  });

  try {
    var res = await fetch(API + '/pending', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: payload }),
    });
    var json = await res.json();
    if (json.success) {
      if (sup) saveFixedSupplier(json.last_supplier || sup);
      showToast('✓ ' + json.added + '건 입고 대기 등록 완료!');
      document.getElementById('pending-ocr-modal').style.display = 'none';
      loadPending();
    } else {
      showToast('오류: ' + json.message);
    }
  } catch (e) {
    showToast('서버 연결 오류');
  }
}

// ─────────────────────────────────────────────────────
// 파레트 분할 적치 모달 열기/확정/전작업 되돌리기
// - 창고·보관 위치는 변경할 때까지 고정 유지
// - 실수 적치 시 전작업 되돌리기(POST /api/pending/<id>/undo) 지원
// ─────────────────────────────────────────────────────
function openReceiveModal(id) {
  var item = pendingListCache.find(function (x) { return x.id === id; });
  if (!item) return;
  receivingItem = item;

  var autoLot = (item.lot || item.similar_id || '').trim().toUpperCase();

  document.getElementById('rcv-title').textContent = (item.name || item.code);
  document.getElementById('rcv-sub').textContent = (item.code || '') + ' · 남은 대기 수량: ' + item.remain_qty + item.unit;
  document.getElementById('rcv-qty').value = '';
  document.getElementById('rcv-qty').placeholder = '예: 300 (최대 ' + item.remain_qty + ')';
  document.getElementById('rcv-lot').value = autoLot;
  var rcvPo = document.getElementById('rcv-po');
  if (rcvPo) rcvPo.value = '';
  document.getElementById('rcv-date').value = getPendingToday();
  document.getElementById('rcv-note').value = item.note || '';

  applySavedReceiveLocation(getSavedLocation());

  var undoBtn = document.getElementById('btn-rcv-undo');
  if (undoBtn) {
    var hasHistory = Array.isArray(item.receive_history) && item.receive_history.length > 0;
    undoBtn.style.display = hasHistory ? 'block' : 'none';
  }

  document.getElementById('receive-modal').style.display = 'flex';
}

function setRcvAllQty() {
  if (!receivingItem) return;
  document.getElementById('rcv-qty').value = receivingItem.remain_qty;
}

async function submitReceivePart() {
  if (!receivingItem) return;
  var wh = document.getElementById('rcv-wh').value;
  var st = document.getElementById('rcv-st') ? document.getElementById('rcv-st').value : 'rack';
  var loc = typeof buildLoc === 'function' ? buildLoc('rcv') : '';
  var qty = parseFloat(document.getElementById('rcv-qty').value) || 0;

  if (!wh) {
    showToast('창고를 선택하세요');
    return;
  }
  if (!loc) {
    showToast('보관 위치를 모두 선택하세요');
    return;
  }
  if (qty <= 0) {
    showToast('적치할 수량을 입력하세요');
    return;
  }

  var savedLoc = captureCurrentReceiveLocation();

  try {
    var res = await fetch(API + '/pending/' + receivingItem.id + '/receive', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        wh: wh,
        st: st,
        loc: loc,
        qty: qty,
        lot: document.getElementById('rcv-lot').value.trim().toUpperCase(),
        po: document.getElementById('rcv-po') ? document.getElementById('rcv-po').value.trim() : '',
        date: document.getElementById('rcv-date').value,
        note: document.getElementById('rcv-note').value,
      }),
    });
    var json = await res.json();
    if (json.success) {
      if (json.last_location) {
        try {
          localStorage.setItem(FIXED_LOCATION_KEY, JSON.stringify(Object.assign({}, savedLoc, json.last_location)));
        } catch (e) {}
      }
      document.getElementById('receive-modal').style.display = 'none';
      if (json.completed) {
        showToast('✓ 전량 적치 완료! 입고 대기가 종료되었습니다.');
      } else {
        showToast('✓ ' + qty + receivingItem.unit + ' 적치 완료! (남은 대기: ' + json.remain_qty + receivingItem.unit + ')');
      }
      loadPending();
    } else {
      showToast('오류: ' + json.message);
    }
  } catch (e) {
    showToast('서버 연결 오류');
  }
}

async function undoPendingById(id) {
  if (!confirm('방금 한 적치 작업을 되돌리고 대기 잔량을 복원할까요?')) return;
  try {
    var res = await fetch(API + '/pending/' + id + '/undo', {
      method: 'POST',
      credentials: 'include',
    });
    var json = await res.json();
    if (json.success) {
      showToast('✓ ' + (json.message || '전작업이 되돌려졌습니다'));
      loadPending();
    } else {
      showToast('오류: ' + (json.message || '되돌리기 실패'));
    }
  } catch (e) {
    showToast('서버 연결 오류');
  }
}

async function undoLastReceiveStep() {
  if (!receivingItem) return;
  await undoPendingById(receivingItem.id);
  document.getElementById('receive-modal').style.display = 'none';
}

async function deletePendingItem(id) {
  if (!confirm('이 입고 대기 항목을 삭제할까요?')) return;
  try {
    var res = await fetch(API + '/pending/' + id, { method: 'DELETE', credentials: 'include' });
    var json = await res.json();
    if (json.success) {
      showToast('✓ 삭제 완료');
      loadPending();
    }
  } catch (e) {}
}

window.openPendingGroup = openPendingGroup;
window.closePendingGroup = closePendingGroup;
window.filterPendingCat = filterPendingCat;
window.submitManualPending = submitManualPending;
window.handleStatementOcr = handleStatementOcr;
window.confirmOcrPendingBatch = confirmOcrPendingBatch;
window.openReceiveModal = openReceiveModal;
window.setRcvAllQty = setRcvAllQty;
window.submitReceivePart = submitReceivePart;
window.undoPendingById = undoPendingById;
window.undoLastReceiveStep = undoLastReceiveStep;
window.deletePendingItem = deletePendingItem;

// ─────────────────────────────────────────────────────
// 공급업체 즉시 고정 + 품번 입력 시 품목명 자동 조회
// ─────────────────────────────────────────────────────
var pendingNameManualEdited = false;
var pendingCodeLookupTimer = null;

function hydratePendingInputs() {
  var supEl = document.getElementById('pd-supplier');
  var savedSup = getSavedSupplier();
  if (supEl && !supEl.value.trim() && savedSup) {
    supEl.value = savedSup;
  }

  var dateEl = document.getElementById('pd-date');
  if (dateEl && !dateEl.value) {
    dateEl.value = getPendingToday();
  }
}

async function lookupPendingCatalogName(code) {
  var cleanCode = (code || '').trim().toUpperCase();
  var nameEl = document.getElementById('pd-name');
  if (!cleanCode || !nameEl || pendingNameManualEdited) return;

  // 1) 이미 로드된 캐시/헬퍼 함수가 있으면 먼저 활용
  if (typeof catalogCache !== 'undefined' && Array.isArray(catalogCache)) {
    var cached = catalogCache.find(function (it) {
      return (it.code || '').toUpperCase() === cleanCode;
    });
    if (cached && cached.name) {
      nameEl.value = cached.name;
      return;
    }
  }

  // 2) 카탈로그 API 조회 (프로젝트 라우트에 맞게 실패 시 조용히 무시)
  try {
    var res = await fetch(API + '/catalog?q=' + encodeURIComponent(cleanCode), {
      credentials: 'include',
    });
    if (!res.ok) return;
    var json = await res.json();
    var list = Array.isArray(json) ? json : (json.data || json.items || []);
    var exact = list.find(function (it) {
      return (it.code || '').toUpperCase() === cleanCode;
    }) || list[0];
    if (exact && exact.name && !pendingNameManualEdited) {
      nameEl.value = exact.name;
    }
  } catch (e) {}
}

function bindPendingAutoHelpers() {
  var supEl = document.getElementById('pd-supplier');
  var codeEl = document.getElementById('pd-code');
  var nameEl = document.getElementById('pd-name');

  hydratePendingInputs();

  if (supEl && !supEl.dataset.boundFixed) {
    supEl.dataset.boundFixed = '1';
    var syncSupplier = function () {
      var val = supEl.value.trim();
      if (val) {
        saveFixedSupplier(val);
      } else {
        try { localStorage.removeItem(FIXED_SUPPLIER_KEY); } catch (e) {}
      }
    };
    supEl.addEventListener('input', syncSupplier);
    supEl.addEventListener('change', syncSupplier);
  }

  if (nameEl && !nameEl.dataset.boundManual) {
    nameEl.dataset.boundManual = '1';
    nameEl.addEventListener('input', function () {
      pendingNameManualEdited = nameEl.value.trim().length > 0;
    });
  }

  if (codeEl && !codeEl.dataset.boundLookup) {
    codeEl.dataset.boundLookup = '1';
    var scheduleLookup = function () {
      pendingNameManualEdited = false;
      clearTimeout(pendingCodeLookupTimer);
      pendingCodeLookupTimer = setTimeout(function () {
        lookupPendingCatalogName(codeEl.value);
      }, 200);
    };
    codeEl.addEventListener('input', scheduleLookup);
    codeEl.addEventListener('change', function () {
      lookupPendingCatalogName(codeEl.value);
    });
  }
}

var _origSubmitManualPending = submitManualPending;
submitManualPending = async function () {
  var supEl = document.getElementById('pd-supplier');
  if (supEl && supEl.value.trim()) {
    saveFixedSupplier(supEl.value.trim());
  }
  await _origSubmitManualPending();
  pendingNameManualEdited = false;
  hydratePendingInputs();
};

var _origLoadPending = loadPending;
loadPending = async function () {
  await _origLoadPending();
  bindPendingAutoHelpers();
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bindPendingAutoHelpers);
} else {
  bindPendingAutoHelpers();
}