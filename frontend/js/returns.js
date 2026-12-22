// =====================================================
// returns.js - 생산 라인 잔여 자재 환입 등록, 초기화 및 카탈로그 검색
// - 일반/원단(무게 KG 기본, SET/길이 M/개수 지원) 환입 등록(POST /api/return)
// - 등록 및 초기화 시 창고·보관 위치 고정 유지(inbound.js 헬퍼 연동)
// - 품번/품목명 기반 카탈로그 검색 및 선택 시 보유 Lot 조회 연동
// =====================================================

// ─────────────────────────────────────────────────────
// 환입 폼 초기화 (창고·보관 위치는 고정 유지)
// ─────────────────────────────────────────────────────
function clearReturnForm() {
  if (typeof saveInboundFixedLocation === 'function') {
    saveInboundFixedLocation('hj');
  }

  ['hj-code', 'hj-name', 'hj-lot', 'hj-lot-fabric', 'hj-qty', 'hj-po', 'hj-rolls', 'hj-weight', 'hj-meters', 'hj-note'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.value = '';
  });

  var catHidden = document.getElementById('hj-cat');
  if (catHidden) catHidden.value = '';
  document.querySelectorAll('.cat-choice[data-p="hj"]').forEach(function (el) {
    el.classList.remove('on');
  });

  var lotWrap = document.getElementById('hj-lot-suggest-wrap');
  if (lotWrap) lotWrap.style.display = 'none';

  if (typeof restoreInboundFixedLocation === 'function') {
    restoreInboundFixedLocation('hj');
  }

  showToast('새 품목 입력 준비 완료 (고정 창고·위치 유지)');
}

// ─────────────────────────────────────────────────────
// 환입 등록 처리
// ─────────────────────────────────────────────────────
async function submitReturn() {
  var wh = document.getElementById('hj-wh').value;
  var code = document.getElementById('hj-code').value.trim();
  var name = document.getElementById('hj-name').value.trim();
  var loc = typeof buildLoc === 'function' ? buildLoc('hj') : '';

  if (!wh) { showToast('창고를 선택하세요'); return; }
  if (!code && !name) { showToast('품번 또는 품목명을 입력하세요'); return; }
  if (!loc) { showToast('보관 위치를 모두 선택하세요'); return; }

  var catVal = document.getElementById('hj-cat').value;
  if (!catVal) { showToast('카테고리를 선택하세요'); return; }

  if (typeof saveInboundFixedLocation === 'function') {
    saveInboundFixedLocation('hj');
  }

  var qty = 0;
  var rolls = 0;
  var weight = 0;
  var meters = 0;
  var fabricUnit = '';

  if (hjType === 'fabric') {
    fabricUnit = document.getElementById('hj-fabric-unit').value || 'kg';
    var inputVal = parseFloat(document.getElementById('hj-weight').value) || 0;
    if (!inputVal) { showToast('환입 수량/무게를 입력하세요'); return; }

    if (fabricUnit === 'kg') {
      weight = inputVal;
      qty = inputVal;
    } else if (fabricUnit === 'm') {
      meters = inputVal;
      qty = inputVal;
    } else {
      qty = inputVal;
    }
  } else {
    qty = parseFloat(document.getElementById('hj-qty').value) || 0;
    if (!qty) { showToast('환입 수량을 입력하세요'); return; }
  }

  var lotVal = hjType === 'fabric'
    ? document.getElementById('hj-lot-fabric').value.trim()
    : document.getElementById('hj-lot').value.trim();

  var body = {
    item_type: hjType,
    fabric_unit: fabricUnit,
    person: document.getElementById('hj-person').value,
    wh: wh,
    code: code,
    name: name,
    loc: loc,
    qty: qty,
    rolls: rolls,
    weight: weight,
    meters: meters,
    lot: lotVal,
    cat: catVal,
    po: hjType === 'normal' ? document.getElementById('hj-po').value : '',
    route: '',
    date: document.getElementById('hj-date').value,
    note: document.getElementById('hj-note').value,
  };

  try {
    var res = await fetch(API + '/return', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    var json = await res.json();
    if (json.success) {
      showToast('✓ 환입 등록 완료! (창고·위치 유지됨)');
      ['hj-qty', 'hj-rolls', 'hj-weight', 'hj-meters', 'hj-note'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.value = '';
      });
    } else {
      showToast('오류: ' + json.message);
    }
  } catch (e) {
    showToast('서버 연결 오류');
  }
}

// ─────────────────────────────────────────────────────
// 카탈로그에서 이전 환입/입고 품목 검색 및 자동 입력
// ─────────────────────────────────────────────────────
async function searchPrevReturn() {
  var code = document.getElementById('hj-code').value.trim();
  var name = document.getElementById('hj-name').value.trim();
  var query = code || name;
  var list = document.getElementById('hj-search-list');

  if (!query) { showToast('품번 또는 품목명을 입력하세요'); return; }

  try {
    var res = await fetch(API + '/catalog?q=' + encodeURIComponent(query), { credentials: 'include' });
    var json = await res.json();
    var items = json.data || [];

    if (!items.length) {
      list.style.display = 'block';
      list.innerHTML = '<div class="loading">검색 결과 없음</div>';
      return;
    }

    list.style.display = 'block';
    list.innerHTML = items.map(function (item) {
      return '<div class="prev-hj-item" style="padding:10px 12px;cursor:pointer;border-bottom:1px solid var(--border);font-size:13px" ' +
        'data-name="' + (item.name || '') + '" ' +
        'data-code="' + (item.code || '') + '" ' +
        'data-cat="' + (item.cat || '') + '" ' +
        'data-type="' + (item.item_type || 'normal') + '" ' +
        'data-funit="' + (item.fabric_unit || 'roll') + '">' +
        '<div class="item-name">' + (item.name || '-') + '</div>' +
        '<div class="item-code">' + (item.code || '') + '</div>' +
        '</div>';
    }).join('');

    list.querySelectorAll('.prev-hj-item').forEach(function (el) {
      el.addEventListener('click', function () {
        var d = this.dataset;
        setType('hj', d.type === 'fabric' ? 'fabric' : 'normal');
        document.getElementById('hj-name').value = d.name;
        document.getElementById('hj-code').value = d.code;
        if (d.cat) pickCat('hj', d.cat);
        if (d.type === 'fabric') {
          var hjUnit = (d.funit && d.funit !== 'roll') ? d.funit : 'kg';
          setFabricUnit('hj', hjUnit);
        }
        list.style.display = 'none';
        if (typeof onInboundCodeInput === 'function') {
          onInboundCodeInput('hj');
        }
      });
    });
  } catch (e) {
    showToast('검색 오류');
  }
}

document.addEventListener('click', function (e) {
  var list = document.getElementById('hj-search-list');
  if (list && !list.contains(e.target) && e.target.id !== 'hj-name' && e.target.id !== 'hj-code') {
    list.style.display = 'none';
  }
});

window.clearReturnForm = clearReturnForm;
window.submitReturn = submitReturn;
window.searchPrevReturn = searchPrevReturn;
