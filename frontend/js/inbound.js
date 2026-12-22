// =====================================================
// inbound.js - 입고/환입 공통 위치·단위·규격 계산 및 입고 등록 처리
// - 품목 유형(일반/원단) 및 원단 관리 단위(롤+KG, SET, M, 개수) 전환
// - 원단 규격(가로×세로×길이 ÷ 1,000,000) 기반 1롤당 무게·총 무게 계산
// - 창고/보관방식(D창고 렉·바닥, 천막동/사무동) 위치 문자열 조합 및 미리보기
// - 품번 조회(보유 Lot 칩·카탈로그 자동 입력) 및 입고 등록/초기화
// =====================================================

var INBOUND_FIXED_LOC_KEY = 'cntech_inbound_fixed_location';
var _lotSearchTimer = null;

// ─────────────────────────────────────────────────────
// 창고/보관 위치 고정 저장 및 불러오기 헬퍼
// ─────────────────────────────────────────────────────
function saveInboundFixedLocation(prefix) {
  var whEl = document.getElementById(prefix + '-wh');
  var stEl = document.getElementById(prefix + '-st');
  var wh = whEl ? whEl.value : '';
  if (!wh) return;

  var payload = {
    wh: wh,
    st: stEl ? stEl.value : 'rack',
    zone: (document.getElementById(prefix + '-zone') && document.getElementById(prefix + '-zone').value) || '',
    rn: (document.getElementById(prefix + '-rn') && document.getElementById(prefix + '-rn').value) || '',
    fl: (document.getElementById(prefix + '-fl') && document.getElementById(prefix + '-fl').value) || '',
    d_fzone: (document.getElementById(prefix + '-d-fzone') && document.getElementById(prefix + '-d-fzone').value) || '',
    d_fcol: (document.getElementById(prefix + '-d-fcol') && document.getElementById(prefix + '-d-fcol').value) || '',
    t_zone: (document.getElementById(prefix + '-t-zone') && document.getElementById(prefix + '-t-zone').value) || '',
    col: (document.getElementById(prefix + '-col') && document.getElementById(prefix + '-col').value) || '',
  };

  try {
    localStorage.setItem(INBOUND_FIXED_LOC_KEY + '_' + prefix, JSON.stringify(payload));
  } catch (e) {}
}

function restoreInboundFixedLocation(prefix) {
  try {
    var raw = localStorage.getItem(INBOUND_FIXED_LOC_KEY + '_' + prefix);
    if (!raw) return;
    var loc = JSON.parse(raw);
    if (!loc || !loc.wh) return;

    var whEl = document.getElementById(prefix + '-wh');
    if (whEl) whEl.value = loc.wh;
    updateWh(prefix);

    var stEl = document.getElementById(prefix + '-st');
    if (stEl && loc.st && !stEl.disabled) {
      stEl.value = loc.st;
      updateStorage(prefix);
    }

    var map = {
      'zone': loc.zone,
      'rn': loc.rn,
      'fl': loc.fl,
      'd-fzone': loc.d_fzone,
      'd-fcol': loc.d_fcol,
      't-zone': loc.t_zone,
      'col': loc.col,
    };
    Object.keys(map).forEach(function (suffix) {
      var el = document.getElementById(prefix + '-' + suffix);
      if (el && map[suffix]) el.value = map[suffix];
    });
    updateLocPreview(prefix);
  } catch (e) {}
}

// ─────────────────────────────────────────────────────
// 품목 유형 토글 (일반 / 원단)
// ─────────────────────────────────────────────────────
function setType(prefix, type) {
  var btnNorm = document.getElementById(prefix + '-type-normal');
  var btnFab = document.getElementById(prefix + '-type-fabric');
  if (btnNorm) btnNorm.classList.toggle('on', type === 'normal');
  if (btnFab) btnFab.classList.toggle('on', type === 'fabric');

  if (prefix === 'in') inType = type;
  else if (prefix === 'dp') dpType = type;
  else hjType = type;

  var normalDiv = document.getElementById(prefix + '-qty-normal');
  var fabricDiv = document.getElementById(prefix + '-qty-fabric');
  if (normalDiv) normalDiv.style.display = type === 'normal' ? 'block' : 'none';
  if (fabricDiv) fabricDiv.style.display = type === 'fabric' ? 'block' : 'none';

  var catNormal = document.getElementById(prefix + '-cat-normal');
  var catFabric = document.getElementById(prefix + '-cat-fabric');
  if (catNormal && catFabric) {
    catNormal.style.display = type === 'normal' ? 'grid' : 'none';
    catFabric.style.display = type === 'fabric' ? 'grid' : 'none';
    var catHidden = document.getElementById(prefix + '-cat');
    if (catHidden) catHidden.value = '';
    document.querySelectorAll('.cat-choice[data-p="' + prefix + '"]').forEach(function (el) {
      el.classList.remove('on');
    });
  }
}

// ─────────────────────────────────────────────────────
// 원단 관리 단위 선택 (roll, set, m, ea / 환입 kg)
// ─────────────────────────────────────────────────────
function setFabricUnit(prefix, unit) {
  var catVal = ((document.getElementById(prefix + '-cat') || {}).value) || '';
  var nextUnit = unit;

  if (catVal === '필름' && nextUnit === 'kg') {
    nextUnit = 'roll';
  }

  var hidden = document.getElementById(prefix + '-fabric-unit');
  if (hidden) hidden.value = nextUnit;

  document.querySelectorAll('.funit-btn[data-p="' + prefix + '"]').forEach(function (btn) {
    btn.classList.toggle('on', btn.dataset.u === nextUnit);
  });

  if (prefix === 'in') {
    var rollBox = document.getElementById('in-fbox-roll');
    var otherBox = document.getElementById('in-fbox-other');
    var otherLbl = document.getElementById('in-fbox-other-label');
    if (nextUnit === 'roll') {
      if (rollBox) rollBox.style.display = 'block';
      if (otherBox) otherBox.style.display = 'none';
    } else {
      if (rollBox) rollBox.style.display = 'none';
      if (otherBox) otherBox.style.display = 'block';
      var lblMap = { set: '입고 수량 (SET)', m: '입고 길이 (m)', ea: '입고 개수 (개)' };
      if (otherLbl) otherLbl.textContent = lblMap[nextUnit] || '수량';
    }
  } else if (prefix === 'hj') {
    var hjLbl = document.getElementById('hj-fabric-qty-label');
    var hjMap = { kg: '환입 무게 (kg)', set: '환입 수량 (SET)', m: '환입 길이 (m)', ea: '환입 개수 (개)' };
    if (hjLbl) hjLbl.textContent = hjMap[nextUnit] || '환입 수량';
  }
}

// ─────────────────────────────────────────────────────
// 원단 규격 기반 1롤당 무게 & 총 무게 실시간 자동 계산
// ─────────────────────────────────────────────────────
function calcFabricWeight(prefix) {
  var w = parseFloat(((document.getElementById(prefix + '-spec-w') || {}).value)) || 0;
  var l = parseFloat(((document.getElementById(prefix + '-spec-l') || {}).value)) || 0;
  var m = parseFloat(((document.getElementById(prefix + '-spec-m') || {}).value)) || 0;
  var uwInput = document.getElementById(prefix + '-unit-weight');
  var tipEl = document.getElementById(prefix + '-unit-weight-tip');

  var uw = parseFloat(((uwInput || {}).value)) || 0;
  if (w > 0 && l > 0 && m > 0) {
    uw = Math.round(((w * l * m) / 1000000.0) * 1000000) / 1000000;
    if (uwInput) uwInput.value = uw;
    if (tipEl) tipEl.textContent = '✓ 1롤당 무게: ' + uw + ' kg (' + w + ' × ' + l + ' × ' + m + ' ÷ 1,000,000)';
  } else if (uw > 0) {
    if (tipEl) tipEl.textContent = '✓ 1롤당 무게: ' + uw + ' kg';
  } else {
    if (tipEl) tipEl.textContent = '1롤당 무게: 규격을 입력하면 자동 계산됩니다';
  }

  var rolls = parseFloat(((document.getElementById(prefix + '-rolls') || {}).value)) || 0;
  var weightEl = document.getElementById(prefix + '-weight');
  if (uw > 0 && rolls > 0 && weightEl) {
    weightEl.value = Math.round(rolls * uw * 1000) / 1000;
  }
}

// ─────────────────────────────────────────────────────
// 카테고리 선택 및 1순위 품번 코드·품목명 기반 카테고리 추론
// ─────────────────────────────────────────────────────
function pickCat(prefix, cat) {
  var hidden = document.getElementById(prefix + '-cat');
  if (hidden) hidden.value = cat;
  document.querySelectorAll('.cat-choice[data-p="' + prefix + '"]').forEach(function (el) {
    el.classList.toggle('on', el.dataset.cat === cat);
  });

  if (cat === '필름' && typeof setFabricUnit === 'function') {
    var curUnit = ((document.getElementById(prefix + '-fabric-unit') || {}).value);
    if (curUnit !== 'm' && curUnit !== 'roll') {
      setFabricUnit(prefix, 'roll');
    }
  }
}

function detectCat(name, code) {
  var c = (code || '').trim().toUpperCase();
  if (c.startsWith('A')) return '원단';
  var n = (name || '').toLowerCase().replace(/[\s.\-_]/g, '');
  if (n.includes('필름')) return '필름';
  if (n.includes('카톤')) return '카톤';
  if (n.includes('단상자')) return '단상자';
  if (n.includes('인박스')) return '인박스';
  if (n.includes('스티커')) return '스티커';
  if (n.includes('튜브')) return '튜브';
  if (n.includes('사급')) return '사급제품';
  if (n.includes('원단') && (n.includes('손') || n.includes('발') || n.includes('마스크'))) return '손발원단';
  if (n.includes('원단')) return '원단';
  return '기타';
}

function autoCat(p) {
  var nameEl = document.getElementById(p + '-name');
  var codeEl = document.getElementById(p + '-code');
  var hidden = document.getElementById(p + '-cat');
  if (!nameEl || !hidden || hidden.value) return;
  var guess = detectCat(nameEl.value, codeEl ? codeEl.value : '');
  var btn = document.querySelector('.cat-choice[data-p="' + p + '"][data-cat="' + guess + '"]');
  if (btn && btn.closest('div') && btn.closest('div').style.display !== 'none') {
    pickCat(p, guess);
  }
}

// ─────────────────────────────────────────────────────
// 창고/보관방식 변경 및 위치 문자열 조합·미리보기
// ─────────────────────────────────────────────────────
function updateWh(p) {
  var whEl = document.getElementById(p + '-wh');
  var stEl = document.getElementById(p + '-st');
  if (!whEl) return;
  var wh = whEl.value;

  if (wh === 'T' || wh === 'O') {
    if (stEl) {
      stEl.value = 'floor';
      stEl.disabled = true;
    }
  } else if (stEl) {
    stEl.disabled = false;
    if (!stEl.value) stEl.value = 'rack';
  }
  updateStorage(p);
  saveInboundFixedLocation(p);
}

function updateStorage(p) {
  var wh = ((document.getElementById(p + '-wh') || {}).value) || '';
  var st = ((document.getElementById(p + '-st') || {}).value) || 'rack';
  var rf = document.getElementById(p + '-rack-fields');
  var ff = document.getElementById(p + '-floor-fields');
  var tf = document.getElementById(p + '-t-fields');

  if (wh === 'T' || wh === 'O') {
    if (rf) rf.style.display = 'none';
    if (ff) ff.style.display = 'none';
    if (tf) tf.style.display = 'block';
  } else {
    if (tf) tf.style.display = 'none';
    if (rf) rf.style.display = st === 'rack' ? 'block' : 'none';
    if (ff) ff.style.display = st === 'floor' ? 'block' : 'none';
  }
  updateLocPreview(p);
  saveInboundFixedLocation(p);
}

function buildLoc(p) {
  var wh = ((document.getElementById(p + '-wh') || {}).value) || '';
  if (!wh) return '';
  var st = ((document.getElementById(p + '-st') || {}).value) || 'rack';

  if (wh === 'T' || wh === 'O') {
    var whName = wh === 'T' ? '천막동' : '사무동';
    var tZone = ((document.getElementById(p + '-t-zone') || {}).value) || '';
    var tCol = ((document.getElementById(p + '-col') || {}).value) || '';
    if (tZone && tCol) return whName + ' ' + tZone + '구역 ' + tCol + '열';
    return '';
  }

  if (st === 'rack') {
    var zone = ((document.getElementById(p + '-zone') || {}).value) || '';
    var rn = ((document.getElementById(p + '-rn') || {}).value) || '';
    var fl = ((document.getElementById(p + '-fl') || {}).value) || '';
    var parts = ['D창고', zone ? zone + '동' : '', rn ? rn + '호' : '', fl ? fl + '층' : ''].filter(Boolean);
    return parts.length >= 2 ? parts.join(' ') : '';
  }

  var dZone = ((document.getElementById(p + '-d-fzone') || {}).value) || '';
  var dCol = ((document.getElementById(p + '-d-fcol') || {}).value) || '';
  if (dZone && dCol) return 'D창고 바닥 ' + dZone + '구역 ' + dCol + '열';
  return '';
}

function updateLocPreview(p) {
  var preview = document.getElementById(p + '-loc-preview');
  if (!preview) return;
  var loc = buildLoc(p);
  if (loc) {
    preview.style.display = 'block';
    preview.textContent = '📍 ' + loc;
  } else {
    preview.style.display = 'none';
  }
  saveInboundFixedLocation(p);
}

// ─────────────────────────────────────────────────────
// 토스트 알림 출력
// ─────────────────────────────────────────────────────
function showToast(msg) {
  var t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(function () { t.classList.remove('show'); }, 2500);
}

// ─────────────────────────────────────────────────────
// 품번 입력 시 카탈로그 자동 입력 및 보유 Lot 칩 추천
// ─────────────────────────────────────────────────────
function onInboundCodeInput(prefix) {
  clearTimeout(_lotSearchTimer);
  var code = (((document.getElementById(prefix + '-code') || {}).value) || '').trim();
  var wrap = document.getElementById(prefix + '-lot-suggest-wrap');
  var chips = document.getElementById(prefix + '-lot-chips');

  if (!code || code.length < 3) {
    if (wrap) wrap.style.display = 'none';
    return;
  }

  _lotSearchTimer = setTimeout(async function () {
    try {
      var res = await fetch(API + '/lots?code=' + encodeURIComponent(code), { credentials: 'include' });
      var json = await res.json();
      if (!json.success) return;

      var catItem = json.catalog;
      if (catItem) {
        var nameEl = document.getElementById(prefix + '-name');
        if (nameEl && !nameEl.value) nameEl.value = catItem.name || '';
        setType(prefix, catItem.item_type === 'fabric' ? 'fabric' : 'normal');
        if (catItem.cat) pickCat(prefix, catItem.cat);

        if (catItem.item_type === 'fabric') {
          if (prefix === 'in') {
            setFabricUnit('in', catItem.fabric_unit || 'roll');
            if (catItem.spec_w) document.getElementById('in-spec-w').value = catItem.spec_w;
            if (catItem.spec_l) document.getElementById('in-spec-l').value = catItem.spec_l;
            if (catItem.spec_m) document.getElementById('in-spec-m').value = catItem.spec_m;
            if (catItem.unit_weight) document.getElementById('in-unit-weight').value = catItem.unit_weight;
            calcFabricWeight('in');
          } else if (prefix === 'hj') {
            var hjUnit = (catItem.fabric_unit && catItem.fabric_unit !== 'roll') ? catItem.fabric_unit : 'kg';
            setFabricUnit('hj', hjUnit);
          }
        }
      }

      var lots = json.lots || [];
      if (!lots.length) {
        if (wrap) wrap.style.display = 'none';
        return;
      }
      if (wrap && chips) {
        wrap.style.display = 'block';
        chips.innerHTML = lots.map(function (l) {
          return '<span class="lot-chip" data-lot="' + l.lot + '" data-po="' + (l.po || '') + '">' +
            l.lot + (l.loc ? ' (' + l.loc + ')' : '') + '</span>';
        }).join('');

        chips.querySelectorAll('.lot-chip').forEach(function (chip) {
          chip.addEventListener('click', function () {
            var lotVal = this.dataset.lot;
            var poVal = this.dataset.po;
            var lotNorm = document.getElementById(prefix + '-lot');
            var lotFab = document.getElementById(prefix + '-lot-fabric');
            if (lotNorm) lotNorm.value = lotVal;
            if (lotFab) lotFab.value = lotVal;
            var poEl = document.getElementById(prefix + '-po');
            if (poEl && poVal && !poEl.value) poEl.value = poVal;
            showToast('✓ 루트번호 ' + lotVal + ' 입력됨');
          });
        });
      }
    } catch (e) {}
  }, 250);
}

// ─────────────────────────────────────────────────────
// 입고 등록 및 폼 초기화
// - 등록 후 창고·보관 위치는 고정 유지
// ─────────────────────────────────────────────────────
async function submitInbound() {
  var wh = document.getElementById('in-wh').value;
  var name = document.getElementById('in-name').value.trim();
  var loc = buildLoc('in');

  if (!wh) { showToast('창고를 선택하세요'); return; }
  if (!name) { showToast('품목명을 입력하세요'); return; }
  if (!loc) { showToast('보관 위치를 모두 선택하세요'); return; }

  var catVal = document.getElementById('in-cat').value;
  if (!catVal) { showToast('카테고리를 선택하세요'); return; }

  saveInboundFixedLocation('in');

  var qty = 0, rolls = 0, weight = 0, meters = 0;
  var fabricUnit = '', specW = 0, specL = 0, specM = 0, unitWeight = 0;
  var updateDefaultSpec = false;

  if (inType === 'fabric') {
    fabricUnit = document.getElementById('in-fabric-unit').value || 'roll';
    if (fabricUnit === 'roll') {
      specW = parseFloat(document.getElementById('in-spec-w').value) || 0;
      specL = parseFloat(document.getElementById('in-spec-l').value) || 0;
      specM = parseFloat(document.getElementById('in-spec-m').value) || 0;
      unitWeight = parseFloat(document.getElementById('in-unit-weight').value) || 0;
      rolls = parseFloat(document.getElementById('in-rolls').value) || 0;
      weight = parseFloat(document.getElementById('in-weight').value) || 0;
      qty = rolls;
      var defChk = document.getElementById('in-update-default-spec');
      updateDefaultSpec = defChk ? defChk.checked : false;
      if (!rolls) { showToast('입고 롤 수를 입력하세요'); return; }
    } else if (fabricUnit === 'm') {
      meters = parseFloat(document.getElementById('in-fabric-other-qty').value) || 0;
      qty = meters;
      if (!meters) { showToast('입고 길이(m)를 입력하세요'); return; }
    } else {
      qty = parseFloat(document.getElementById('in-fabric-other-qty').value) || 0;
      if (!qty) { showToast('입고 수량을 입력하세요'); return; }
    }
  } else {
    qty = parseFloat(document.getElementById('in-qty').value) || 0;
    if (!qty) { showToast('수량을 입력하세요'); return; }
  }

  var body = {
    item_type: inType,
    fabric_unit: fabricUnit,
    spec_w: specW,
    spec_l: specL,
    spec_m: specM,
    unit_weight: unitWeight,
    update_default_spec: updateDefaultSpec,
    person: document.getElementById('in-person').value,
    wh: wh,
    name: name,
    loc: loc,
    qty: qty,
    rolls: rolls,
    weight: weight,
    meters: meters,
    code: document.getElementById('in-code').value.trim(),
    lot: inType === 'fabric' ? document.getElementById('in-lot-fabric').value.trim() : document.getElementById('in-lot').value.trim(),
    cat: catVal,
    po: inType === 'normal' ? document.getElementById('in-po').value : '',
    route: '',
    date: document.getElementById('in-date').value,
    note: document.getElementById('in-note').value,
  };

  try {
    var res = await fetch(API + '/inbound', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    var json = await res.json();
    if (json.success) {
      showToast('✓ 입고 등록 완료! (창고·위치 유지됨)');
      ['in-qty', 'in-rolls', 'in-weight', 'in-fabric-other-qty', 'in-note'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.value = '';
      });
      var defChk = document.getElementById('in-update-default-spec');
      if (defChk) defChk.checked = false;
    } else {
      showToast('오류: ' + json.message);
    }
  } catch (e) {
    showToast('서버 연결 오류');
  }
}

function clearInboundForm() {
  saveInboundFixedLocation('in');
  ['in-name', 'in-code', 'in-lot', 'in-lot-fabric', 'in-qty', 'in-po', 'in-rolls', 'in-weight', 'in-spec-w', 'in-spec-l', 'in-spec-m', 'in-fabric-other-qty', 'in-note'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.value = '';
  });
  var uwEl = document.getElementById('in-unit-weight');
  if (uwEl) uwEl.value = '0';
  var tipEl = document.getElementById('in-unit-weight-tip');
  if (tipEl) tipEl.textContent = '1롤당 무게: 규격을 입력하면 자동 계산됩니다';
  var defChk = document.getElementById('in-update-default-spec');
  if (defChk) defChk.checked = false;
  var catHidden = document.getElementById('in-cat');
  if (catHidden) catHidden.value = '';
  document.querySelectorAll('.cat-choice[data-p="in"]').forEach(function (el) { el.classList.remove('on'); });
  var lotWrap = document.getElementById('in-lot-suggest-wrap');
  if (lotWrap) lotWrap.style.display = 'none';
  restoreInboundFixedLocation('in');
  showToast('새 품목 입력 준비 완료 (고정 창고·위치 유지)');
}

// ─────────────────────────────────────────────────────
// 카탈로그 검색 및 자동 채우기
// ─────────────────────────────────────────────────────
async function searchPrevInbound() {
  var code = document.getElementById('in-code').value.trim();
  var name = document.getElementById('in-name').value.trim();
  var query = code || name;
  var list = document.getElementById('in-search-list');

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
      var specTxt = (item.spec_w && item.spec_l && item.spec_m)
        ? (' · 규격:' + item.spec_w + '×' + item.spec_l + '×' + item.spec_m + ' (' + item.unit_weight + 'kg/롤)')
        : '';
      return '<div class="prev-in-item" style="padding:10px 12px;cursor:pointer;border-bottom:1px solid var(--border);font-size:13px" ' +
        'data-name="' + (item.name || '') + '" ' +
        'data-code="' + (item.code || '') + '" ' +
        'data-cat="' + (item.cat || '') + '" ' +
        'data-type="' + (item.item_type || 'normal') + '" ' +
        'data-funit="' + (item.fabric_unit || 'roll') + '" ' +
        'data-sw="' + (item.spec_w || 0) + '" ' +
        'data-sl="' + (item.spec_l || 0) + '" ' +
        'data-sm="' + (item.spec_m || 0) + '" ' +
        'data-uw="' + (item.unit_weight || 0) + '">' +
        '<div class="item-name">' + (item.name || '-') + '</div>' +
        '<div class="item-code">' + (item.code || '') + specTxt + '</div>' +
        '</div>';
    }).join('');

    list.querySelectorAll('.prev-in-item').forEach(function (el) {
      el.addEventListener('click', function () {
        var d = this.dataset;
        setType('in', d.type === 'fabric' ? 'fabric' : 'normal');
        document.getElementById('in-name').value = d.name;
        document.getElementById('in-code').value = d.code;
        if (d.cat) pickCat('in', d.cat);
        if (d.type === 'fabric') {
          setFabricUnit('in', d.funit || 'roll');
          document.getElementById('in-spec-w').value = d.sw > 0 ? d.sw : '';
          document.getElementById('in-spec-l').value = d.sl > 0 ? d.sl : '';
          document.getElementById('in-spec-m').value = d.sm > 0 ? d.sm : '';
          document.getElementById('in-unit-weight').value = d.uw || 0;
          calcFabricWeight('in');
        }
        list.style.display = 'none';
        onInboundCodeInput('in');
      });
    });
  } catch (e) {
    showToast('검색 오류');
  }
}

document.addEventListener('click', function (e) {
  var list = document.getElementById('in-search-list');
  if (list && !list.contains(e.target) && e.target.id !== 'in-name' && e.target.id !== 'in-code') {
    list.style.display = 'none';
  }
});