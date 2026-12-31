// =====================================================
// inventory.js - 재고 조회, 창고/환입/1개월이상/카테고리/날짜 필터링 및 위치이동·수정 진입
// - 창고/구분별(전체, D창고, 천막동, 사무동, 환입재고, 1개월 이상) 필터링(GET /api/inventory)
// - 일반/원단(롤, kg, m, SET, 개) 단위별 그룹 합산 및 상세 행 렌더링
// - 그룹별 입고 기간(최초~최근) 및 상세 행 년/개월/일 경과 표시
// - 빠른 위치이동(openMoveModal) 및 항목 수정(openEditModal) 모달 연동
// =====================================================

var currentStockWh = 'all';

// ─────────────────────────────────────────────────────
// 창고/환입재고/1개월 이상 탭 선택 및 재고 목록 재조회
// ─────────────────────────────────────────────────────
function setStockWh(wh) {
  currentStockWh = wh;
  ['all', 'D', 'T', 'O', 'hj', 'aged'].forEach(function (w) {
    var el = document.getElementById('st-wh-' + w);
    if (el) el.classList.toggle('on', w === wh);
  });
  loadStock();
}

// ─────────────────────────────────────────────────────
// 개별 재고 항목 수량 텍스트 포맷터
// ─────────────────────────────────────────────────────
function formatItemQtyText(item) {
  if (item.item_type === 'fabric') {
    var fu = item.fabric_unit || 'roll';
    if (fu === 'kg') return (item.weight || item.qty || 0) + ' kg';
    if (fu === 'm') return (item.meters || item.qty || 0) + ' m';
    if (fu === 'set') return (item.qty || 0) + ' SET';
    if (fu === 'ea') return (item.qty || 0) + ' 개';
    var wStr = item.weight ? (' (' + item.weight + 'kg)') : '';
    var specStr = item.spec_m ? (' · ' + item.spec_m + 'm규격') : '';
    return (item.rolls || 0) + '롤' + wStr + specStr;
  }
  return (item.qty || 0) + '개';
}

// ─────────────────────────────────────────────────────
// 날짜 문자열 정규화(YYYY-MM-DD)
// ─────────────────────────────────────────────────────
function normalizeDateYMD(dateStr) {
  var raw = (dateStr || '').trim().replace(/[./]/g, '-').slice(0, 10);
  if (!raw) return '';
  var base = new Date(raw + 'T00:00:00');
  return isNaN(base.getTime()) ? '' : raw;
}

// ─────────────────────────────────────────────────────
// 입고일 기준 경과 일수 계산
// ─────────────────────────────────────────────────────
function getAgeDays(dateStr) {
  var raw = normalizeDateYMD(dateStr);
  if (!raw) return 0;
  var base = new Date(raw + 'T00:00:00');
  var now = new Date();
  var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.floor((today - base) / 86400000);
}

// ─────────────────────────────────────────────────────
// 입고일 기준 경과 기간(년/개월/일) 텍스트 포맷터
// ─────────────────────────────────────────────────────
function formatElapsedYMD(dateStr) {
  var raw = normalizeDateYMD(dateStr);
  if (!raw) return '';
  var base = new Date(raw + 'T00:00:00');

  var now = new Date();
  var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (today <= base) return '';

  var years = today.getFullYear() - base.getFullYear();
  var months = today.getMonth() - base.getMonth();
  var days = today.getDate() - base.getDate();

  if (days < 0) {
    months -= 1;
    var prevMonthLastDay = new Date(today.getFullYear(), today.getMonth(), 0).getDate();
    days += prevMonthLastDay;
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }

  var parts = [];
  if (years > 0) parts.push(years + '년');
  if (months > 0) parts.push(months + '개월');
  if (days > 0 || parts.length === 0) parts.push(days + '일');

  return parts.join(' ') + ' 경과';
}

// ─────────────────────────────────────────────────────
// 그룹 입고 기간(최초~최근) 및 30일 경과 계산
// ─────────────────────────────────────────────────────
function getGroupDateMeta(items) {
  var activeItems = (items || []).filter(function (it) { return !it.depleted; });
  var targetItems = activeItems.length ? activeItems : (items || []);
  var dates = targetItems
    .map(function (it) { return normalizeDateYMD(it.date); })
    .filter(Boolean)
    .sort();
  if (!dates.length) return { text: '', days: 0, over30: false };

  var firstDate = dates[0];
  var lastDate = dates[dates.length - 1];
  var days = getAgeDays(firstDate);

  return {
    text: firstDate === lastDate ? firstDate : (firstDate + ' ~ ' + lastDate),
    days: days,
    over30: days >= 30,
  };
}

// ─────────────────────────────────────────────────────
// 재고 목록 조회, 그룹핑 및 렌더링
// ─────────────────────────────────────────────────────
async function loadStock() {
  var q = (((document.getElementById('st-q') || {}).value) || '').trim();
  var dateVal = (((document.getElementById('st-date') || {}).value) || '');
  var list = document.getElementById('stock-list');
  if (!list) return;
  list.innerHTML = '<div class="loading">불러오는 중...</div>';

  try {
    var params = new URLSearchParams();
    if (q) params.set('q', q);
    if (currentCat) params.set('cat', currentCat);
    if (dateVal) params.set('date', dateVal);

    var res = await fetch(API + '/inventory?' + params, { credentials: 'include' });
    var json = await res.json();
    var items = json.data || [];

    if (currentStockWh === 'D') items = items.filter(function (i) { return i.wh === 'D' && i.kind !== 'hwanjip'; });
    if (currentStockWh === 'T') items = items.filter(function (i) { return i.wh === 'T' && i.kind !== 'hwanjip'; });
    if (currentStockWh === 'O') items = items.filter(function (i) { return i.wh === 'O' && i.kind !== 'hwanjip'; });
    if (currentStockWh === 'hj') items = items.filter(function (i) { return i.kind === 'hwanjip'; });
    if (currentStockWh === 'aged') {
      items = items.filter(function (i) { return !i.depleted && getAgeDays(i.date) >= 30; });
    }

    if (!items.length) {
      list.innerHTML = '<p class="loading">조건에 맞는 재고가 없습니다</p>';
      return;
    }

    var groups = {};
    var groupOrder = [];
    items.forEach(function (item) {
      var key = item.code || item.name || 'unknown';
      if (!groups[key]) {
        groups[key] = {
          items: [],
          name: item.name,
          code: item.code,
          cat: item.cat,
          isFabric: item.item_type === 'fabric',
          totalQty: 0,
          totalRolls: 0,
          totalWeight: 0,
          totalMeters: 0,
          totalSet: 0,
        };
        groupOrder.push(key);
      }
      groups[key].items.push(item);
      if (item.item_type === 'fabric') {
        var fu = item.fabric_unit || 'roll';
        if (fu === 'roll') {
          groups[key].totalRolls += (item.rolls || 0);
          groups[key].totalWeight += (item.weight || 0);
        } else if (fu === 'kg') {
          groups[key].totalWeight += (item.weight || item.qty || 0);
        } else if (fu === 'm') {
          groups[key].totalMeters += (item.meters || item.qty || 0);
        } else if (fu === 'set') {
          groups[key].totalSet += (item.qty || 0);
        } else {
          groups[key].totalQty += (item.qty || 0);
        }
      } else {
        groups[key].totalQty += (item.qty || 0);
      }
    });
    groupOrder.sort();

    var html = groupOrder.map(function (key, gi) {
      var g = groups[key];
      var totalParts = [];
      if (g.isFabric) {
        if (g.totalRolls > 0) totalParts.push((Math.round(g.totalRolls * 1000) / 1000) + '롤');
        if (g.totalWeight > 0) totalParts.push((Math.round(g.totalWeight * 1000) / 1000) + 'kg');
        if (g.totalMeters > 0) totalParts.push((Math.round(g.totalMeters * 1000) / 1000) + 'm');
        if (g.totalSet > 0) totalParts.push(g.totalSet + ' SET');
        if (g.totalQty > 0) totalParts.push(g.totalQty + '개');
      } else {
        totalParts.push(g.totalQty + '개');
      }
      var totalTxt = totalParts.join(' / ') || '0';
      var catLabel = g.cat ? '<span class="cat-lbl cl-' + g.cat + '">' + g.cat + '</span>' : '';
      var count = g.items.length;
      var dateMeta = getGroupDateMeta(g.items);

      var rows = g.items.map(function (item) {
        var badgeCls = item.kind === 'hwanjip' ? 'b-r' : item.wh === 'D' ? 'b-d' : 'b-t';
        var badgeLabel = item.kind === 'hwanjip'
          ? '환입'
          : item.wh === 'D' ? 'D창고'
          : item.wh === 'O' ? '사무동' : '천막동';
        var qtyTxt = formatItemQtyText(item);
        var depCls = item.depleted ? 'depleted' : '';
        var depBadge = item.depleted ? '<span class="depleted-badge">소진</span>' : '';
        var ageDays = getAgeDays(item.date);
        var elapsedTxt = (!item.depleted && ageDays >= 30) ? formatElapsedYMD(item.date) : '';
        var canEdit = currentUser && (
          currentUser.role === 'admin' ||
          currentUser.role === 'manager' ||
          item.created_by === currentUser.username
        );
        var canMove = currentUser && (
          currentUser.role === 'admin' ||
          currentUser.role === 'manager' ||
          currentUser.team === 'material'
        );

        return '<div class="stock-row ' + depCls + '" style="padding:10px 0;border-top:1px solid var(--border)">' +
          '<div style="display:flex;justify-content:space-between;align-items:flex-start">' +
            '<div style="min-width:0;flex:1">' +
              '<div class="item-code">' + (item.lot ? 'Lot: <b>' + item.lot + '</b>' : '-') + depBadge + '</div>' +
              '<div style="font-size:13.5px;color:var(--txt);font-weight:700;margin-top:2px">📍 ' + (item.loc || '-') + ' <span style="font-weight:400;color:var(--txt2);font-size:12px">· ' + (item.date || '-') + (elapsedTxt ? ' (' + elapsedTxt + ')' : '') + '</span></div>' +
              (item.po
                ? '<div style="font-size:12px;margin-top:2px"><span style="background:var(--yellow-bg);color:var(--yellow);padding:2px 6px;border-radius:4px;font-size:11.5px;font-weight:700">PO: ' + item.po + '</span></div>'
                : '') +
              (item.note ? '<div class="item-code">📝 ' + item.note + '</div>' : '') +
            '</div>' +
            '<div style="text-align:right;flex-shrink:0;margin-left:8px">' +
              '<span class="badge ' + badgeCls + '" style="display:inline-block;margin-bottom:4px">' + badgeLabel + '</span>' +
              '<div class="item-qty" style="font-size:13.5px">' + qtyTxt + '</div>' +
              '<div style="display:flex;gap:4px;justify-content:flex-end;margin-top:5px">' +
                (canMove
                  ? '<button type="button" class="move-btn" data-id="' + item.id + '" style="font-size:11.5px;padding:4px 8px;border:1px solid var(--blue);border-radius:6px;background:var(--blue-bg);color:var(--blue);font-weight:700;cursor:pointer">위치이동</button>'
                  : '') +
                (canEdit
                  ? '<button type="button" class="edit-btn" data-id="' + item.id + '" style="font-size:11.5px;padding:4px 8px;border:1px solid var(--border2);border-radius:6px;background:var(--surface-2);color:var(--txt);font-weight:600;cursor:pointer">수정</button>'
                  : '') +
              '</div>' +
            '</div>' +
          '</div>' +
          '</div>';
      }).join('');

      return '<div class="card stock-group-card" style="margin-bottom:10px">' +
        '<div class="stock-group-header" data-gi="' + gi + '" style="display:flex;justify-content:space-between;align-items:center;gap:8px;cursor:pointer" onclick="toggleStockGroup(' + gi + ')">' +
          '<div style="min-width:0;flex:1">' +
            '<div class="item-name" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + (g.name || '-') + catLabel + '</div>' +
            '<div class="item-code" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' +
              (g.code || '') + ' · ' + count + '건' +
              (dateMeta.text ? ' · 입고 ' + dateMeta.text : '') +
            '</div>' +
          '</div>' +
          '<div style="text-align:right;flex-shrink:0">' +
            '<div class="item-qty">' + totalTxt + '</div>' +
            '<div class="item-code" id="stock-arrow-' + gi + '">▼ 펼치기</div>' +
          '</div>' +
        '</div>' +
        '<div id="stock-detail-' + gi + '" style="display:none">' + rows + '</div>' +
        '</div>';
    }).join('');

    list.innerHTML = html;

    list.querySelectorAll('.move-btn').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (typeof openMoveModal === 'function') {
          openMoveModal(parseInt(this.dataset.id, 10));
        }
      });
    });

    list.querySelectorAll('.edit-btn').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (typeof openEditModal === 'function') {
          openEditModal(parseInt(this.dataset.id, 10));
        }
      });
    });
  } catch (e) {
    list.innerHTML = '<p class="loading text-danger">서버에 연결할 수 없습니다</p>';
  }
}

// ─────────────────────────────────────────────────────
// 품목 그룹 상세 펼치기/접기 토글
// ─────────────────────────────────────────────────────
function toggleStockGroup(gi) {
  var detail = document.getElementById('stock-detail-' + gi);
  var arrow = document.getElementById('stock-arrow-' + gi);
  if (!detail) return;
  var open = detail.style.display === 'block';
  detail.style.display = open ? 'none' : 'block';
  if (arrow) arrow.textContent = open ? '▼ 펼치기' : '▲ 접기';
}

window.setStockWh = setStockWh;
window.formatItemQtyText = formatItemQtyText;
window.loadStock = loadStock;
window.toggleStockGroup = toggleStockGroup;