// =====================================================
// reconcile.js - SAP(본사) CSV vs MWS(화성공장) 재고 자동 대조 및 CSV 내보내기
// - SAP(본사) CSV 필수 및 MWS(화성공장) CSV 선택 업로드 후 대조(POST /api/reconcile)
// - 요약 카드 필터(all, diff, short, over) + 품번 첫 글자 카테고리 필터 + 검색 연동
// - 대조 결과 테이블 렌더링 및 UTF-8 BOM CSV 다운로드
// =====================================================

var _reconcileData = [];
var _reconcileFilter = 'all';
var _reconcileCategory = 'ALL';

var RECONCILE_CATEGORY_MAP = {
  A: '원단,벌크',
  B: '스티커',
  C: '필름',
  E: '단상자',
  F: '인박스',
  G: '카톤',
  H: '튜브',
  Q: '사급제품',
  Y: '반제품',
};

var RECONCILE_CATEGORY_ORDER = [
  'ALL',
  '원단,벌크',
  '스티커',
  '필름',
  '단상자',
  '인박스',
  '카톤',
  '튜브',
  '사급제품',
  '반제품',
  '기타',
];

function getReconcileCategory(code) {
  var prefix = String(code || '').trim().charAt(0).toUpperCase();
  return RECONCILE_CATEGORY_MAP[prefix] || '기타';
}

// ─────────────────────────────────────────────────────
// 로컬 기준 오늘 날짜 문자열(YYYY-MM-DD) 반환
// ─────────────────────────────────────────────────────
function getReconcileToday() {
  if (typeof getLocalToday === 'function') return getLocalToday();
  if (typeof todayStr === 'function') return todayStr();
  var d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// ─────────────────────────────────────────────────────
// 재고대조 탭 클릭 이벤트 바인딩
// ─────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', function () {
  var navRec = document.getElementById('nav-reconcile');
  if (navRec) {
    navRec.addEventListener('click', function () {
      switchTab('reconcile', navRec);
    });
  }
});

// ─────────────────────────────────────────────────────
// SAP vs MWS 재고 대조 실행 및 요약 카드 갱신
// ─────────────────────────────────────────────────────
async function runReconcile() {
  var hqInput = document.getElementById('rec-hq-file');
  var mwsInput = document.getElementById('rec-mws-file');

  if (!hqInput || !hqInput.files || !hqInput.files.length) {
    showToast('SAP(본사) CSV 파일을 먼저 선택하세요');
    return;
  }

  var hasCustomMws = Boolean(mwsInput && mwsInput.files && mwsInput.files.length);
  var btn = document.getElementById('btn-run-reconcile');
  var origTxt = btn ? btn.textContent : '🔍 재고 자동 대조 실행';
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ 데이터 합산 및 대조 중...';
  }

  try {
    var fd = new FormData();
    fd.append('hq_file', hqInput.files[0]);
    if (hasCustomMws) {
      fd.append('mws_file', mwsInput.files[0]);
    }

    var res = await fetch(API + '/reconcile', {
      method: 'POST',
      credentials: 'include',
      body: fd,
    });
    var json = await res.json();

    if (!json.success) {
      showToast('오류: ' + (json.message || '대조 실패'));
      return;
    }

    _reconcileData = (json.results || []).map(function (item) {
      return Object.assign({}, item, {
        category: item.category || getReconcileCategory(item.code),
      });
    });
    _reconcileCategory = 'ALL';

    var s = json.summary || { total: 0, match: 0, short: 0, over: 0 };

    document.getElementById('rec-cnt-all').textContent = s.total;
    document.getElementById('rec-cnt-diff').textContent = (s.short + s.over);
    document.getElementById('rec-cnt-short').textContent = s.short;
    document.getElementById('rec-cnt-over').textContent = s.over;

    var badgeEl = document.getElementById('rec-source-badge');
    if (badgeEl) {
      badgeEl.textContent = hasCustomMws
        ? '✓ 비교 기준: SAP(본사) CSV vs MWS(화성공장) 업로드 CSV'
        : '✓ 비교 기준: SAP(본사) CSV vs MWS(화성공장) 실시간 재고';
    }

    document.getElementById('rec-result-area').style.display = 'block';
    renderReconcileCategoryBar();

    var defaultFilter = (s.short + s.over) > 0 ? 'diff' : 'all';
    var cardEl = document.querySelector('.rec-stat-card[data-filter="' + defaultFilter + '"]');
    filterReconcile(defaultFilter, cardEl);

    showToast('✓ 총 ' + s.total + '개 품번 대조 완료!');
  } catch (e) {
    showToast('서버 통신 오류가 발생했습니다');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origTxt;
    }
  }
}

// ─────────────────────────────────────────────────────
// 카테고리 필터 바 확보 및 렌더링
// ─────────────────────────────────────────────────────
function ensureReconcileCategoryBar() {
  var bar = document.getElementById('rec-cat-filters');
  if (bar) return bar;

  var area = document.getElementById('rec-result-area');
  if (!area) return null;

  var table = area.querySelector('table');
  bar = document.createElement('div');
  bar.id = 'rec-cat-filters';
  bar.className = 'rec-cat-bar';
  bar.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;';

  if (table && table.parentNode) {
    table.parentNode.insertBefore(bar, table);
  } else {
    area.prepend(bar);
  }
  return bar;
}

function renderReconcileCategoryBar() {
  var bar = ensureReconcileCategoryBar();
  if (!bar) return;

  var counts = {};
  var diffCounts = {};
  _reconcileData.forEach(function (item) {
    var cat = item.category || getReconcileCategory(item.code);
    counts[cat] = (counts[cat] || 0) + 1;
    if (item.status !== 'match') {
      diffCounts[cat] = (diffCounts[cat] || 0) + 1;
    }
  });

  var totalDiff = _reconcileData.filter(function (i) { return i.status !== 'match'; }).length;

  bar.innerHTML = RECONCILE_CATEGORY_ORDER.filter(function (cat) {
    return cat === 'ALL' || (counts[cat] || 0) > 0;
  }).map(function (cat) {
    var isActive = _reconcileCategory === cat;
    var label = cat === 'ALL' ? '전체' : cat;
    var cnt = cat === 'ALL' ? _reconcileData.length : (counts[cat] || 0);
    var diffCnt = cat === 'ALL' ? totalDiff : (diffCounts[cat] || 0);
    var diffBadge = diffCnt > 0
      ? ' <span style="color:#dc2626;font-weight:800">불일치 ' + diffCnt + '</span>'
      : '';

    var style = isActive
      ? 'padding:5px 10px;border-radius:999px;border:1px solid var(--txt);background:var(--txt);color:#fff;font-size:12px;font-weight:700;cursor:pointer;'
      : 'padding:5px 10px;border-radius:999px;border:1px solid var(--border2);background:#fff;color:var(--txt);font-size:12px;font-weight:600;cursor:pointer;';

    return '<button type="button" onclick="filterReconcileCategory(\'' + cat.replace(/'/g, "\\'") + '\')" style="' + style + '">' +
      label + ' (' + cnt + ')' + diffBadge +
      '</button>';
  }).join('');
}

function filterReconcileCategory(category) {
  _reconcileCategory = category || 'ALL';
  renderReconcileCategoryBar();
  renderReconcileTable();
}

// ─────────────────────────────────────────────────────
// 요약 필터 선택 및 숫자 포맷 헬퍼
// ─────────────────────────────────────────────────────
function filterReconcile(filterType, el) {
  _reconcileFilter = filterType;
  document.querySelectorAll('.rec-stat-card').forEach(function (c) {
    c.classList.remove('on');
  });
  if (el) el.classList.add('on');
  renderReconcileTable();
}

function fmtNum(n) {
  if (n === null || n === undefined) return '0';
  return Number(n).toLocaleString('ko-KR', { maximumFractionDigits: 2 });
}

function getFilteredReconcileData() {
  var searchEl = document.getElementById('rec-search');
  var q = ((searchEl && searchEl.value) || '').trim().toLowerCase();

  return _reconcileData.filter(function (item) {
    if (_reconcileFilter === 'diff' && item.status === 'match') return false;
    if (_reconcileFilter === 'short' && item.status !== 'short') return false;
    if (_reconcileFilter === 'over' && item.status !== 'over') return false;

    var cat = item.category || getReconcileCategory(item.code);
    if (_reconcileCategory !== 'ALL' && cat !== _reconcileCategory) return false;

    if (q) {
      var codeMatch = (item.code || '').toLowerCase().includes(q);
      var nameMatch = (item.name || '').toLowerCase().includes(q);
      var catMatch = cat.toLowerCase().includes(q);
      if (!codeMatch && !nameMatch && !catMatch) return false;
    }
    return true;
  });
}

// ─────────────────────────────────────────────────────
// 필터·카테고리·검색어 기준 대조 결과 테이블 렌더링
// ─────────────────────────────────────────────────────
function renderReconcileTable() {
  var tbody = document.getElementById('rec-tbody');
  if (!tbody) return;

  var filtered = getFilteredReconcileData();

  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="loading">해당 조건의 품목이 없습니다</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map(function (item) {
    var cat = item.category || getReconcileCategory(item.code);
    var absDiff = Math.abs(item.diff);
    var diffTxt = '0';
    var diffColor = 'var(--green)';
    var badgeHtml = '<span class="rec-badge rec-badge-match">일치</span>';

    if (item.status === 'short') {
      diffTxt = 'SAP +' + fmtNum(absDiff);
      diffColor = 'var(--danger)';
      badgeHtml = '<span class="rec-badge rec-badge-short">SAP(본사) 많음</span>';
    } else if (item.status === 'over') {
      diffTxt = 'MWS +' + fmtNum(absDiff);
      diffColor = 'var(--blue)';
      badgeHtml = '<span class="rec-badge rec-badge-over">MWS(화성) 많음</span>';
    }

    return '<tr>' +
      '<td><span style="display:inline-block;padding:2px 7px;border-radius:6px;background:#f1f5f9;font-size:11px;font-weight:700;color:var(--txt2)">' + cat + '</span></td>' +
      '<td style="font-weight:700;color:var(--txt)">' + item.code + '</td>' +
      '<td style="color:var(--txt)">' + (item.name || '-') + '</td>' +
      '<td style="text-align:right;font-weight:600">' + fmtNum(item.hq_qty) + '</td>' +
      '<td style="text-align:right;font-weight:600">' + fmtNum(item.mws_qty) + '</td>' +
      '<td style="text-align:right;font-weight:800;color:' + diffColor + '">' + diffTxt + '</td>' +
      '<td style="color:var(--txt2);font-weight:600">' + (item.unit || '') + '</td>' +
      '<td>' + badgeHtml + '</td>' +
      '</tr>';
  }).join('');
}

// ─────────────────────────────────────────────────────
// 대조 결과 CSV 파일 다운로드(UTF-8 BOM 포함)
// ─────────────────────────────────────────────────────
function downloadReconcileCsv() {
  if (!_reconcileData.length) {
    showToast('다운로드할 대조 결과가 없습니다');
    return;
  }
  var rows = getFilteredReconcileData();
  if (!rows.length) {
    showToast('현재 필터 조건에 맞는 다운로드 항목이 없습니다');
    return;
  }

  var lines = ['\ufeff카테고리,품번,품목명,SAP(본사),MWS(화성공장),차이수량,단위,구분'];

  rows.forEach(function (r) {
    var cat = r.category || getReconcileCategory(r.code);
    var safeCat = '"' + cat.replace(/"/g, '""') + '"';
    var safeName = '"' + (r.name || '').replace(/"/g, '""') + '"';
    var absDiff = Math.abs(r.diff);
    var diffLabel = r.status === 'short'
      ? ('SAP +' + absDiff)
      : (r.status === 'over' ? ('MWS +' + absDiff) : '0');
    var statusLabel = r.status === 'short'
      ? 'SAP(본사) 많음'
      : (r.status === 'over' ? 'MWS(화성공장) 많음' : '일치');

    lines.push([
      safeCat,
      r.code,
      safeName,
      r.hq_qty,
      r.mws_qty,
      diffLabel,
      r.unit || '',
      statusLabel,
    ].join(','));
  });

  var blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = 'SAP_MWS_재고대조_' + getReconcileToday() + '.csv';
  a.click();
  URL.revokeObjectURL(url);
}

window.runReconcile = runReconcile;
window.filterReconcile = filterReconcile;
window.filterReconcileCategory = filterReconcileCategory;
window.renderReconcileTable = renderReconcileTable;
window.downloadReconcileCsv = downloadReconcileCsv;