// =====================================================
// admin.js - 운영자(admin) 전용 직원 계정 관리 및 관리자 등급 지정
// - 직원 목록 조회 및 상태별 정렬(승인대기 → 활성 → 비활성) (GET /api/users)
// - 가입 승인/거절, 강제탈퇴(비활성), 계정 복구 (POST /api/users/<id>/<action>)
// - 관리자(manager) 권한 지정/해제 (POST /api/users/<id>/set-role)
// =====================================================

// ─────────────────────────────────────────────────────
// 직원 목록 조회, 요약 카운트 및 상태·역할·팀 배지 렌더링
// ─────────────────────────────────────────────────────
async function loadUsers() {
  var list = document.getElementById('admin-list');
  if (!list) return;
  list.innerHTML = '<div class="loading">불러오는 중...</div>';

  try {
    var res = await fetch(API + '/users', { credentials: 'include' });
    var json = await res.json();
    var users = json.data || [];

    var total = users.filter(function (u) { return u.status !== 'pending'; }).length;
    var pending = users.filter(function (u) { return u.status === 'pending'; }).length;
    var totalEl = document.getElementById('admin-total');
    var pendingEl = document.getElementById('admin-pending');
    if (totalEl) totalEl.textContent = total;
    if (pendingEl) pendingEl.textContent = pending;

    if (!users.length) {
      list.innerHTML = '<p class="loading">직원 없음</p>';
      return;
    }

    var statusOrder = { pending: 0, active: 1, inactive: 2 };
    users.sort(function (a, b) {
      return (statusOrder[a.status] || 0) - (statusOrder[b.status] || 0);
    });

    list.innerHTML = users.map(function (u) {
      var statusMap = {
        pending: { label: '승인 대기', bg: 'var(--yellow-bg)', color: 'var(--yellow)' },
        active: { label: '활성', bg: 'var(--green-bg)', color: 'var(--green)' },
        inactive: { label: '비활성', bg: 'var(--danger-bg)', color: 'var(--danger)' },
      };
      var st = statusMap[u.status] || statusMap.active;

      var roleBadge = u.role === 'admin'
        ? '<span style="font-size:11.5px;padding:2px 8px;border-radius:6px;background:var(--blue-bg);color:var(--blue);font-weight:700;margin-left:4px">운영자</span>'
        : (u.role === 'manager'
          ? '<span style="font-size:11.5px;padding:2px 8px;border-radius:6px;background:var(--yellow-bg);color:var(--yellow);font-weight:700;margin-left:4px">관리자</span>'
          : '');

      var teamMap = {
        material: { label: '자재팀', bg: 'var(--green-bg)', color: 'var(--green)' },
        production: { label: '생산팀', bg: 'var(--blue-bg)', color: 'var(--blue)' },
      };
      var tm = teamMap[u.team] || teamMap.material;
      var teamBadge = u.role !== 'admin'
        ? '<span style="font-size:11.5px;padding:2px 8px;border-radius:6px;font-weight:700;margin-left:4px;background:' + tm.bg + ';color:' + tm.color + '">' + tm.label + '</span>'
        : '';

      var btns = '';
      if (u.status === 'pending') {
        btns =
          '<button type="button" class="user-action" data-id="' + u.id + '" data-action="approve" style="font-size:12px;padding:5px 10px;border:1px solid var(--green);border-radius:6px;background:var(--green-bg);color:var(--green);font-weight:700;cursor:pointer;margin-right:6px">승인</button>' +
          '<button type="button" class="user-action" data-id="' + u.id + '" data-action="reject" style="font-size:12px;padding:5px 10px;border:1px solid var(--danger);border-radius:6px;background:var(--danger-bg);color:var(--danger);font-weight:700;cursor:pointer">거절</button>';
      } else if (u.status === 'active' && u.role !== 'admin') {
        if (u.role === 'manager') {
          btns = '<button type="button" class="user-role" data-id="' + u.id + '" data-role="user" style="font-size:12px;padding:5px 10px;border:1px solid var(--yellow-b);border-radius:6px;background:var(--yellow-bg);color:var(--yellow);font-weight:700;cursor:pointer;margin-right:6px">관리자 해제</button>';
        } else {
          btns = '<button type="button" class="user-role" data-id="' + u.id + '" data-role="manager" style="font-size:12px;padding:5px 10px;border:1px solid var(--yellow-b);border-radius:6px;background:var(--yellow-bg);color:var(--yellow);font-weight:700;cursor:pointer;margin-right:6px">관리자 지정</button>';
        }
        btns += '<button type="button" class="user-action" data-id="' + u.id + '" data-action="deactivate" style="font-size:12px;padding:5px 10px;border:1px solid var(--danger);border-radius:6px;background:var(--danger-bg);color:var(--danger);font-weight:700;cursor:pointer">강제탈퇴</button>';
      } else if (u.status === 'inactive') {
        btns = '<button type="button" class="user-action" data-id="' + u.id + '" data-action="activate" style="font-size:12px;padding:5px 10px;border:1px solid var(--green);border-radius:6px;background:var(--green-bg);color:var(--green);font-weight:700;cursor:pointer">복구</button>';
      }

      return '<div class="item">' +
        '<div class="item-top">' +
          '<div>' +
            '<div class="item-name">' + u.name + roleBadge + teamBadge + '</div>' +
            '<div class="item-code">@' + u.username + ' · ' + (u.created || '') + '</div>' +
          '</div>' +
          '<div class="item-right">' +
            '<span style="font-size:12px;padding:3px 9px;border-radius:6px;font-weight:700;background:' + st.bg + ';color:' + st.color + '">' + st.label + '</span>' +
          '</div>' +
        '</div>' +
        '<div style="margin-top:8px">' + btns + '</div>' +
        '</div>';
    }).join('');

    list.querySelectorAll('.user-action').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = parseInt(this.dataset.id, 10);
        var action = this.dataset.action;
        handleUserAction(id, action);
      });
    });

    list.querySelectorAll('.user-role').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = parseInt(this.dataset.id, 10);
        var role = this.dataset.role;
        var msg = role === 'manager'
          ? '이 직원을 관리자로 지정할까요?\n(남이 등록한 항목도 수정·취소할 수 있게 됩니다)'
          : '관리자 권한을 해제할까요?';
        if (!confirm(msg)) return;
        handleSetRole(id, role);
      });
    });
  } catch (e) {
    list.innerHTML = '<p class="loading text-danger">서버 연결 오류</p>';
  }
}

// ─────────────────────────────────────────────────────
// 관리자 권한 지정 및 해제 요청
// ─────────────────────────────────────────────────────
async function handleSetRole(id, role) {
  try {
    var res = await fetch(API + '/users/' + id + '/set-role', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: role }),
    });
    var json = await res.json();
    showToast(json.success ? '✓ ' + json.message : '오류: ' + json.message);
    if (json.success) loadUsers();
  } catch (e) {
    showToast('서버 연결 오류');
  }
}

// ─────────────────────────────────────────────────────
// 계정 상태 변경(승인, 거절, 강제탈퇴, 복구) 요청
// ─────────────────────────────────────────────────────
async function handleUserAction(id, action) {
  var confirmMsg = {
    approve: '승인하시겠습니까?',
    reject: '가입을 거절하시겠습니까?',
    deactivate: '강제 탈퇴시키겠습니까?',
    activate: '계정을 복구하시겠습니까?',
  };
  if (!confirm(confirmMsg[action] || '진행하시겠습니까?')) return;

  try {
    var res = await fetch(API + '/users/' + id + '/' + action, {
      method: 'POST',
      credentials: 'include',
    });
    var json = await res.json();
    showToast(json.success ? '✓ ' + json.message : '오류: ' + json.message);
    if (json.success) loadUsers();
  } catch (e) {
    showToast('서버 연결 오류');
  }
}

window.loadUsers = loadUsers;
window.handleSetRole = handleSetRole;
window.handleUserAction = handleUserAction;