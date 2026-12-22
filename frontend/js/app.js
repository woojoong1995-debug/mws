// =====================================================
// app.js - 앱 공통 상태, 인증/권한 분기, 탭 전환 및 테마 제어
// =====================================================

const API = window.location.origin + '/api';

// ─────────────────────────────────────────────────────
// 한국 시간 기준 오늘 날짜 문자열(YYYY-MM-DD) 반환
// ─────────────────────────────────────────────────────
function getLocalToday() {
  var d = new Date();
  var m = String(d.getMonth() + 1).padStart(2, '0');
  var day = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + '-' + m + '-' + day;
}

const TODAY = getLocalToday();
var currentUser = null;
var currentTab = '';

// 전역 상태 변수
let inType = 'normal';
let dpType = 'normal';
let hjType = 'normal';
let currentCat = '';
let currentPsCat = '';
let selectedDpItem = null;
let selectedFifoItems = [];
let ocrData = {};

// ─────────────────────────────────────────────────────
// 로그인 세션 확인 및 인증/메인 화면 전환
// ─────────────────────────────────────────────────────
async function checkLoginStatus() {
  try {
    var res = await fetch(API + '/auth/me', { credentials: 'include' });
    var json = await res.json();
    if (json.success) {
      currentUser = json.user;
      showMainApp();
    } else {
      showAuthScreen();
    }
  } catch (e) {
    showAuthScreen();
  }
}

function showAuthScreen() {
  document.getElementById('auth-screen').style.display = 'flex';
  document.getElementById('main-app').style.display = 'none';
  var savedUsername = localStorage.getItem('saved_username');
  var savedPassword = localStorage.getItem('saved_password');
  if (savedUsername && savedPassword) {
    document.getElementById('login-username').value = savedUsername;
    document.getElementById('login-password').value = savedPassword;
    document.getElementById('save-login').checked = true;
  }
}

// ─────────────────────────────────────────────────────
// 메인 앱 화면 표시 및 팀/권한(admin, manager, user)별 메뉴 노출
// - 직원관리 및 전체 초기화: admin 전용
// - 품목관리: admin + manager
// - 불출 처리: admin 제외(manager 및 자재팀 가능)
// ─────────────────────────────────────────────────────
function showMainApp() {
  document.getElementById('auth-screen').style.display = 'none';
  document.getElementById('main-app').style.display = 'block';
  document.getElementById('header-name').textContent = currentUser.name + ' 님';

  var team = currentUser.team || 'material';
  var role = currentUser.role;

  var badge = document.getElementById('home-team-badge');
  if (role === 'admin') {
    badge.textContent = '운영자(총괄)';
    badge.style.background = 'var(--blue-bg)';
    badge.style.color = 'var(--blue)';
  } else if (role === 'manager') {
    badge.textContent = (team === 'production' ? '생산팀' : '자재팀') + ' · 관리자';
    badge.style.background = 'var(--yellow-bg)';
    badge.style.color = 'var(--yellow)';
  } else if (team === 'production') {
    badge.textContent = '생산팀';
    badge.style.background = 'var(--blue-bg)';
    badge.style.color = 'var(--blue)';
  } else {
    badge.textContent = '자재팀';
    badge.style.background = 'var(--green-bg)';
    badge.style.color = 'var(--green)';
  }

  var materialTabs = document.querySelectorAll('.material-tab');
  var productionTabs = document.querySelectorAll('.production-tab');

  if (role === 'admin' || role === 'manager' || team === 'material') {
    materialTabs.forEach(function (t) { t.style.display = 'block'; });
    productionTabs.forEach(function (t) { t.style.display = 'none'; });
    document.getElementById('nav-req-manage').style.display = 'block';
    document.getElementById('home-grid-material').style.display = 'grid';
    document.getElementById('home-grid-production').style.display = 'none';
  } else {
    materialTabs.forEach(function (t) { t.style.display = 'none'; });
    productionTabs.forEach(function (t) { t.style.display = 'block'; });
    document.getElementById('nav-req-manage').style.display = 'none';
    document.getElementById('home-grid-material').style.display = 'none';
    document.getElementById('home-grid-production').style.display = 'grid';
  }

  var adminTab = document.getElementById('nav-admin');
  var adminBtn = document.getElementById('home-admin-btn');
  var catalogTab = document.getElementById('nav-catalog');
  var catalogBtn = document.getElementById('home-catalog-btn');

  if (role === 'admin') {
    adminTab.style.display = 'block';
    if (adminBtn) adminBtn.style.display = 'block';
  } else {
    adminTab.style.display = 'none';
    if (adminBtn) adminBtn.style.display = 'none';
  }

  if (role === 'admin' || role === 'manager') {
    if (catalogTab) catalogTab.style.display = 'block';
    if (catalogBtn) catalogBtn.style.display = 'flex';
  } else {
    if (catalogTab) catalogTab.style.display = 'none';
    if (catalogBtn) catalogBtn.style.display = 'none';
  }

  var dispatchNav = document.getElementById('nav-dispatch');
  var dispatchHome = document.getElementById('home-dispatch-btn');
  if (role === 'admin') {
    if (dispatchNav) dispatchNav.style.display = 'none';
    if (dispatchHome) dispatchHome.style.display = 'none';
  } else {
    if (dispatchNav) dispatchNav.style.display = 'block';
    if (dispatchHome) dispatchHome.style.display = 'flex';
  }

  ['in-person', 'dp-person', 'hj-person'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.value = currentUser.name;
  });

  var days = ['일', '월', '화', '수', '목', '금', '토'];
  var now = new Date();
  document.getElementById('home-greeting').textContent = currentUser.name + ' 님, 안녕하세요 👋';
  document.getElementById('home-date').textContent =
    now.getFullYear() + '년 ' + (now.getMonth() + 1) + '월 ' + now.getDate() + '일 (' + days[now.getDay()] + ')';

  currentTab = '';
  switchTab('home', document.getElementById('nav-home'));
}

// ─────────────────────────────────────────────────────
// 홈 대시보드 요약 카드 클릭 → 해당 재고/이력 화면 이동
// ─────────────────────────────────────────────────────
function openDashboardDetail(target) {
  var today = getLocalToday();
  if (target === 'stock') {
    if (currentUser && currentUser.team === 'production' && currentUser.role === 'user') {
      switchTab('prod-stock', document.getElementById('nav-prod-stock'));
    } else {
      var stDate = document.getElementById('st-date');
      if (stDate) stDate.value = '';
      switchTab('stock', document.getElementById('nav-stock'));
    }
    return;
  }

  currentTab = 'history';
  document.querySelectorAll('.section').forEach(function (s) { s.classList.remove('active'); });
  document.querySelectorAll('.nav button').forEach(function (b) { b.classList.remove('active'); });
  document.getElementById('sec-history').classList.add('active');
  var navBtn = document.getElementById('nav-history');
  if (navBtn) navBtn.classList.add('active');

  var hsDate = document.getElementById('hs-date');
  if (hsDate) hsDate.value = today;

  document.querySelectorAll('.hist-tab').forEach(function (b) {
    var isTarget = b.dataset.kind === target;
    b.classList.toggle('on', isTarget);
    b.style.background = isTarget ? 'var(--blue)' : 'var(--card)';
    b.style.color = isTarget ? '#ffffff' : 'var(--txt2)';
  });

  if (typeof loadHistory === 'function') loadHistory();
}
window.openDashboardDetail = openDashboardDetail;

// ─────────────────────────────────────────────────────
// 회원가입 팀 선택 및 로그인/가입/로그아웃 처리
// ─────────────────────────────────────────────────────
function selectRegTeam(team) {
  document.getElementById('reg-team').value = team;
  var matEl = document.getElementById('reg-team-material');
  var prodEl = document.getElementById('reg-team-production');
  if (team === 'material') {
    matEl.classList.add('selected');
    prodEl.classList.remove('selected');
  } else {
    prodEl.classList.add('selected');
    matEl.classList.remove('selected');
  }
}

function showAuthTab(tab) {
  var isLogin = tab === 'login';
  document.getElementById('login-form').style.display = isLogin ? 'block' : 'none';
  document.getElementById('register-form').style.display = isLogin ? 'none' : 'block';
  document.getElementById('tab-login').classList.toggle('active', isLogin);
  document.getElementById('tab-register').classList.toggle('active', !isLogin);
}

async function doLogin() {
  var username = document.getElementById('login-username').value.trim();
  var password = document.getElementById('login-password').value.trim();
  var errDiv = document.getElementById('login-error');
  if (!username || !password) {
    errDiv.style.display = 'block';
    errDiv.textContent = '아이디와 비밀번호를 입력하세요';
    return;
  }
  try {
    var res = await fetch(API + '/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ username, password }),
    });
    var json = await res.json();
    if (json.success) {
      currentUser = json.user;
      errDiv.style.display = 'none';
      var saveEl = document.getElementById('save-login');
      if (saveEl && saveEl.checked) {
        localStorage.setItem('saved_username', username);
        localStorage.setItem('saved_password', password);
      } else {
        localStorage.removeItem('saved_username');
        localStorage.removeItem('saved_password');
      }
      showMainApp();
    } else {
      errDiv.style.display = 'block';
      errDiv.textContent = json.message;
    }
  } catch (e) {
    errDiv.style.display = 'block';
    errDiv.textContent = '서버에 연결할 수 없습니다';
  }
}

async function doRegister() {
  var name = document.getElementById('reg-name').value.trim();
  var username = document.getElementById('reg-username').value.trim();
  var password = document.getElementById('reg-password').value.trim();
  var team = document.getElementById('reg-team').value;
  var msgDiv = document.getElementById('reg-msg');
  if (!name || !username || !password) {
    msgDiv.style.display = 'block';
    msgDiv.style.background = 'var(--danger-bg)';
    msgDiv.style.color = 'var(--danger)';
    msgDiv.textContent = '모든 항목을 입력하세요';
    return;
  }
  try {
    var res = await fetch(API + '/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ name, username, password, team }),
    });
    var json = await res.json();
    msgDiv.style.display = 'block';
    if (json.success) {
      msgDiv.style.background = 'var(--green-bg)';
      msgDiv.style.color = 'var(--green)';
      msgDiv.textContent = json.message;
      ['reg-name', 'reg-username', 'reg-password'].forEach(function (id) {
        document.getElementById(id).value = '';
      });
      selectRegTeam('material');
    } else {
      msgDiv.style.background = 'var(--danger-bg)';
      msgDiv.style.color = 'var(--danger)';
      msgDiv.textContent = json.message;
    }
  } catch (e) {
    msgDiv.style.display = 'block';
    msgDiv.style.background = 'var(--danger-bg)';
    msgDiv.style.color = 'var(--danger)';
    msgDiv.textContent = '서버에 연결할 수 없습니다';
  }
}

async function doLogout() {
  try {
    await fetch(API + '/auth/logout', { method: 'POST', credentials: 'include' });
  } catch (e) {}
  currentUser = null;
  showAuthScreen();
}

// ─────────────────────────────────────────────────────
// 초기 이벤트 바인딩 (탭, 폼, 모달, 테마, OCR)
// ─────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', function () {
  checkLoginStatus();

  document.getElementById('btn-login').addEventListener('click', doLogin);
  document.getElementById('btn-register').addEventListener('click', doRegister);
  document.getElementById('btn-logout').addEventListener('click', doLogout);
  document.getElementById('btn-change-pw').addEventListener('click', function () {
    document.getElementById('pw-msg').style.display = 'none';
    document.getElementById('pw-current').value = '';
    document.getElementById('pw-new').value = '';
    document.getElementById('pw-modal').style.display = 'flex';
  });
  document.getElementById('pw-modal-close').addEventListener('click', function () {
    document.getElementById('pw-modal').style.display = 'none';
  });
  document.getElementById('pw-submit').addEventListener('click', doChangePassword);
  document.getElementById('login-password').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') doLogin();
  });
  document.getElementById('login-username').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') doLogin();
  });

  ['in-date', 'dp-date', 'hj-date', 'ra-date', 'pd-date'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.value = TODAY;
  });
  fetch(API + '/cleanup', { method: 'POST', credentials: 'include' }).catch(function () {});

  // 탭 네비게이션
  document.getElementById('nav-home').addEventListener('click', function () { switchTab('home', this); });
  document.getElementById('nav-inbound').addEventListener('click', function () { switchTab('inbound', this); });
  var navPending = document.getElementById('nav-pending');
  if (navPending) navPending.addEventListener('click', function () { switchTab('pending', this); });
  document.getElementById('nav-dispatch').addEventListener('click', function () { switchTab('dispatch', this); });
  document.getElementById('nav-hwanjip').addEventListener('click', function () { switchTab('hwanjip', this); });
  document.getElementById('nav-stock').addEventListener('click', function () { switchTab('stock', this); });
  document.getElementById('nav-history').addEventListener('click', function () { switchTab('history', this); });
  var navReconcile = document.getElementById('nav-reconcile');
  if (navReconcile) navReconcile.addEventListener('click', function () { switchTab('reconcile', this); });
  document.getElementById('nav-req-manage').addEventListener('click', function () { switchTab('req-manage', this); });
  document.getElementById('nav-req-apply').addEventListener('click', function () { switchTab('req-apply', this); });
  document.getElementById('nav-req-status').addEventListener('click', function () { switchTab('req-status', this); });
  document.getElementById('nav-prod-stock').addEventListener('click', function () { switchTab('prod-stock', this); });
  document.getElementById('nav-admin').addEventListener('click', function () { switchTab('admin', this); });
  var navCatalog = document.getElementById('nav-catalog');
  if (navCatalog) navCatalog.addEventListener('click', function () { switchTab('catalog', this); });

  // 입고 이벤트
  document.getElementById('in-type-normal').addEventListener('click', function () { setType('in', 'normal'); });
  document.getElementById('in-type-fabric').addEventListener('click', function () { setType('in', 'fabric'); });
  document.getElementById('in-wh').addEventListener('change', function () { updateWh('in'); });
  document.getElementById('in-st').addEventListener('change', function () { updateStorage('in'); });
  document.getElementById('in-zone').addEventListener('change', function () { updateLocPreview('in'); });
  document.getElementById('in-rn').addEventListener('change', function () { updateLocPreview('in'); });
  document.getElementById('in-fl').addEventListener('change', function () { updateLocPreview('in'); });
  document.getElementById('in-name').addEventListener('input', function () { autoCat('in'); });
  document.getElementById('btn-submit-in').addEventListener('click', submitInbound);

  // 불출 이벤트
  document.getElementById('dp-suffix').addEventListener('input', searchBySuffix);
  document.getElementById('btn-max').addEventListener('click', setMaxQty);
  document.getElementById('btn-max-fabric').addEventListener('click', setMaxQty);
  document.getElementById('btn-submit-dp').addEventListener('click', submitDispatch);
  document.getElementById('btn-reset-dp').addEventListener('click', resetDispatch);

  // 환입 이벤트
  document.getElementById('hj-type-normal').addEventListener('click', function () { setType('hj', 'normal'); });
  document.getElementById('hj-type-fabric').addEventListener('click', function () { setType('hj', 'fabric'); });
  document.getElementById('hj-wh').addEventListener('change', function () { updateWh('hj'); });
  document.getElementById('hj-st').addEventListener('change', function () { updateStorage('hj'); });
  document.getElementById('hj-zone').addEventListener('change', function () { updateLocPreview('hj'); });
  document.getElementById('hj-rn').addEventListener('change', function () { updateLocPreview('hj'); });
  document.getElementById('hj-fl').addEventListener('change', function () { updateLocPreview('hj'); });
  document.getElementById('hj-name').addEventListener('input', function () { autoCat('hj'); });
  document.getElementById('btn-submit-hj').addEventListener('click', submitReturn);

  // 재고 필터
  document.getElementById('st-q').addEventListener('input', loadStock);
  document.querySelectorAll('.cat-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      currentCat = this.dataset.cat;
      document.querySelectorAll('.cat-btn').forEach(function (b) { b.classList.remove('on'); });
      this.classList.add('on');
      loadStock();
    });
  });

  // 생산팀 재고 필터
  document.getElementById('ps-q').addEventListener('input', loadProdStock);
  document.querySelectorAll('.ps-cat-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      currentPsCat = this.dataset.cat;
      document.querySelectorAll('.ps-cat-btn').forEach(function (b) { b.classList.remove('on'); });
      this.classList.add('on');
      loadProdStock();
    });
  });

  // 이력 및 불출요청 필터 탭
  document.getElementById('hs-date').addEventListener('change', loadHistory);
  document.getElementById('hs-code').addEventListener('input', loadHistory);
  document.querySelectorAll('.hist-tab').forEach(function (btn) {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.hist-tab').forEach(function (b) {
        b.style.background = 'var(--card)';
        b.style.color = 'var(--txt2)';
        b.classList.remove('on');
      });
      this.style.background = 'var(--blue)';
      this.style.color = '#ffffff';
      this.classList.add('on');
      loadHistory();
    });
  });

  document.getElementById('rm-date').addEventListener('change', loadReqManage);
  document.querySelectorAll('.req-tab').forEach(function (btn) {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.req-tab').forEach(function (b) {
        b.style.background = 'var(--card)';
        b.style.color = 'var(--txt2)';
        b.classList.remove('on');
      });
      this.style.background = 'var(--blue)';
      this.style.color = '#ffffff';
      this.classList.add('on');
      loadReqManage();
    });
  });

  document.getElementById('ra-suffix').addEventListener('input', searchRaSuffix);
  document.getElementById('btn-submit-ra').addEventListener('click', submitRequest);
  document.getElementById('btn-reset-ra').addEventListener('click', resetRequest);
  document.getElementById('btn-export').addEventListener('click', function () {
    window.open(API + '/export', '_blank');
  });

  // 로고 클릭 시 홈 이동 확인
  document.getElementById('logo-btn').addEventListener('click', function () {
    if (currentTab === 'home') return;
    document.getElementById('home-confirm-modal').style.display = 'flex';
  });
  document.getElementById('btn-home-cancel').addEventListener('click', function () {
    document.getElementById('home-confirm-modal').style.display = 'none';
  });
  document.getElementById('btn-home-confirm').addEventListener('click', function () {
    document.getElementById('home-confirm-modal').style.display = 'none';
    currentTab = '';
    switchTab('home', document.getElementById('nav-home'));
  });

  // 라이트/다크 테마 전환
  var savedTheme = localStorage.getItem('theme') || 'light';
  document.documentElement.setAttribute('data-theme', savedTheme);
  document.getElementById('btn-theme').textContent = savedTheme === 'dark' ? '☀️' : '🌙';
  function updateLogoTheme(theme) {
    var src = theme === 'dark' ? '/b-logo.png' : '/a-logo.png';
    var a = document.getElementById('logo-img');
    var b = document.getElementById('login-logo-img');
    if (a) a.src = src;
    if (b) b.src = src;
  }
  updateLogoTheme(savedTheme);
  document.getElementById('btn-theme').addEventListener('click', function () {
    var cur = document.documentElement.getAttribute('data-theme');
    var next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('theme', next);
    this.textContent = next === 'dark' ? '☀️' : '🌙';
    updateLogoTheme(next);
  });

  // OCR 촬영 입력
  document.getElementById('btn-ocr-camera-in').addEventListener('click', function () {
    document.getElementById('ocr-file-in').click();
  });
  document.getElementById('ocr-file-in').addEventListener('change', function (e) {
    var btn = document.getElementById('btn-ocr-camera-in');
    btn.textContent = '🔄 식별 중...';
    btn.disabled = true;
    doOCR(e)
      .then(function () {
        applyOcrToInbound();
        btn.textContent = '📷 식별표 촬영으로 자동 입력';
        btn.disabled = false;
      })
      .catch(function () {
        btn.textContent = '📷 식별표 촬영으로 자동 입력';
        btn.disabled = false;
      });
  });

  document.getElementById('btn-ocr-camera-hj').addEventListener('click', function () {
    document.getElementById('ocr-file-hj').click();
  });
  document.getElementById('ocr-file-hj').addEventListener('change', function (e) {
    var btn = document.getElementById('btn-ocr-camera-hj');
    btn.textContent = '🔄 식별 중...';
    btn.disabled = true;
    doOCR(e)
      .then(function () {
        applyOcrToReturn();
        btn.textContent = '📷 식별표 촬영으로 자동 입력';
        btn.disabled = false;
      })
      .catch(function () {
        btn.textContent = '📷 식별표 촬영으로 자동 입력';
        btn.disabled = false;
      });
  });

  // 전체 데이터 초기화 모달(운영자 전용)
  document.getElementById('btn-reset-data').addEventListener('click', function () {
    document.getElementById('reset-pw').value = '';
    document.getElementById('reset-modal').style.display = 'flex';
  });
  document.getElementById('btn-reset-cancel').addEventListener('click', function () {
    document.getElementById('reset-modal').style.display = 'none';
  });
  document.getElementById('btn-reset-confirm').addEventListener('click', async function () {
    var pw = document.getElementById('reset-pw').value.trim();
    if (!pw) {
      showToast('비밀번호를 입력하세요');
      return;
    }
    var res = await fetch(API + '/reset-data', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pw }),
    });
    var json = await res.json();
    if (json.success) {
      document.getElementById('reset-modal').style.display = 'none';
      showToast('✓ 전체 데이터가 초기화됐습니다');
      loadHomeStats();
    } else {
      showToast('오류: ' + json.message);
    }
  });

  // 수정 모달 제어
  document.getElementById('edit-close').addEventListener('click', function () {
    document.getElementById('edit-modal').style.display = 'none';
  });
  document.getElementById('btn-edit-save').addEventListener('click', saveEdit);
  document.getElementById('btn-edit-delete').addEventListener('click', async function () {
    if (!editingId) return;
    if (!confirm('이 항목을 삭제할까요?')) return;
    try {
      var res = await fetch(API + '/record/' + editingId, { method: 'DELETE', credentials: 'include' });
      var json = await res.json();
      if (json.success) {
        showToast('✓ 삭제 완료!');
        document.getElementById('edit-modal').style.display = 'none';
        loadStock();
      } else {
        showToast('오류: ' + json.message);
      }
    } catch (e) {
      showToast('서버 연결 오류');
    }
  });
  document.getElementById('edit-modal').addEventListener('click', function (e) {
    if (e.target === this) this.style.display = 'none';
  });

  document.getElementById('edit-st').addEventListener('change', function () {
    var wh = document.getElementById('edit-wh').value;
    if (wh === 'T' || wh === 'O') {
      document.getElementById('edit-rack-fields').style.display = 'none';
      document.getElementById('edit-floor-fields').style.display = 'none';
      document.getElementById('edit-t-fields').style.display = 'block';
    } else {
      document.getElementById('edit-rack-fields').style.display = this.value === 'rack' ? 'block' : 'none';
      document.getElementById('edit-floor-fields').style.display = this.value === 'floor' ? 'block' : 'none';
      document.getElementById('edit-t-fields').style.display = 'none';
    }
  });
  document.getElementById('edit-wh').addEventListener('change', function () {
    var wh = this.value;
    if (wh === 'T' || wh === 'O') {
      document.getElementById('edit-st').value = 'floor';
      document.getElementById('edit-rack-fields').style.display = 'none';
      document.getElementById('edit-floor-fields').style.display = 'none';
      document.getElementById('edit-t-fields').style.display = 'block';
    } else {
      document.getElementById('edit-st').value = 'rack';
      document.getElementById('edit-rack-fields').style.display = 'block';
      document.getElementById('edit-floor-fields').style.display = 'none';
      document.getElementById('edit-t-fields').style.display = 'none';
    }
  });

  document.getElementById('btn-confirm-cancel').addEventListener('click', function () {
    confirmingRequestId = null;
    document.getElementById('confirm-modal').style.display = 'none';
  });
  document.getElementById('confirm-modal').addEventListener('click', function (e) {
    if (e.target === this) {
      confirmingRequestId = null;
      this.style.display = 'none';
    }
  });
  document.getElementById('btn-reject-cancel').addEventListener('click', function () {
    document.getElementById('reject-modal').style.display = 'none';
  });
});

// ─────────────────────────────────────────────────────
// 탭 전환 및 해당 탭 데이터 로더 호출
// ─────────────────────────────────────────────────────
function switchTab(name, btn) {
  if (currentTab === name) return;
  currentTab = name;
  document.querySelectorAll('.section').forEach(function (s) { s.classList.remove('active'); });
  document.querySelectorAll('.nav button').forEach(function (b) { b.classList.remove('active'); });
  var sec = document.getElementById('sec-' + name);
  if (sec) sec.classList.add('active');
  var navBtn = btn || document.getElementById('nav-' + name);
  if (navBtn) navBtn.classList.add('active');

  if (name === 'dispatch' && currentUser) {
    var dpPerson = document.getElementById('dp-person');
    if (dpPerson && !dpPerson.value) dpPerson.value = currentUser.name;
  }
  if (name === 'pending' && typeof loadPending === 'function') loadPending();
  if (name === 'stock') if (typeof loadStock === 'function') loadStock();
  if (name === 'prod-stock') if (typeof loadProdStock === 'function') loadProdStock();
  if (name === 'history') {
    var dateInput = document.getElementById('hs-date');
    if (dateInput && !dateInput.value) dateInput.value = getLocalToday();
    if (typeof loadHistory === 'function') loadHistory();
  }
  if (name === 'admin') if (typeof loadUsers === 'function') loadUsers();
  if (name === 'catalog') if (typeof loadCatalog === 'function') loadCatalog();
  if (name === 'home') if (typeof loadHomeStats === 'function') loadHomeStats();
  if (name === 'req-manage') {
    var rmDate = document.getElementById('rm-date');
    if (rmDate && !rmDate.value) rmDate.value = getLocalToday();
    if (typeof loadReqManage === 'function') loadReqManage();
  }
  if (name === 'req-status') if (typeof loadReqStatus === 'function') loadReqStatus();
}
window.switchTab = switchTab;

// ─────────────────────────────────────────────────────
// 홈 대시보드 통계 조회 (오늘 입/출/환입 및 전체 재고)
// ─────────────────────────────────────────────────────
async function loadHomeStats() {
  try {
    var today = getLocalToday();
    var invRes = await fetch(API + '/inventory', { credentials: 'include' });
    var outRes = await fetch(API + '/history?kind=out&date=' + today, { credentials: 'include' });
    var inv = await invRes.json();
    var out = await outRes.json();
    document.getElementById('home-today-in').textContent = inv.today_in || 0;
    document.getElementById('home-today-out').textContent = out.today || 0;
    document.getElementById('home-today-hj').textContent = inv.today_hj || 0;
    document.getElementById('home-total-hj').textContent = inv.total_hj || 0;
    document.getElementById('home-total-stock').textContent = (inv.data || []).length;
  } catch (e) {}
}

// ─────────────────────────────────────────────────────
// 비밀번호 변경 요청
// ─────────────────────────────────────────────────────
async function doChangePassword() {
  var current = document.getElementById('pw-current').value.trim();
  var newPw = document.getElementById('pw-new').value.trim();
  var msgDiv = document.getElementById('pw-msg');
  if (!current || !newPw) {
    msgDiv.style.display = 'block';
    msgDiv.style.background = 'var(--danger-bg)';
    msgDiv.style.color = 'var(--danger)';
    msgDiv.textContent = '모든 항목을 입력하세요';
    return;
  }
  try {
    var res = await fetch(API + '/auth/change-password', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ current, new_password: newPw }),
    });
    var json = await res.json();
    msgDiv.style.display = 'block';
    msgDiv.style.background = json.success ? 'var(--green-bg)' : 'var(--danger-bg)';
    msgDiv.style.color = json.success ? 'var(--green)' : 'var(--danger)';
    msgDiv.textContent = json.message;
    if (json.success) {
      setTimeout(function () {
        document.getElementById('pw-modal').style.display = 'none';
      }, 1500);
    }
  } catch (e) {
    msgDiv.style.display = 'block';
    msgDiv.style.background = 'var(--danger-bg)';
    msgDiv.style.color = 'var(--danger)';
    msgDiv.textContent = '서버 연결 오류';
  }
}

// ─────────────────────────────────────────────────────
// 품번 · Lot · 검색창 영문 소문자 → 대문자 자동 변환
// ─────────────────────────────────────────────────────
(function () {
  var upperIds = [
    'in-code', 'in-lot', 'in-lot-fabric',
    'hj-code', 'hj-lot', 'hj-lot-fabric',
    'edit-code', 'edit-lot',
    'cat-code', 'pd-code', 'pd-lot', 'rcv-lot',
    'st-q', 'ps-q', 'hs-code', 'cat-search', 'rec-search',
    'stock-search', 'out-search', 'hist-search',
  ];

  document.addEventListener('input', function (e) {
    var el = e.target;
    if (!el || !el.id) return;
    if (upperIds.indexOf(el.id) !== -1) {
      var start = el.selectionStart;
      var end = el.selectionEnd;
      var upper = el.value.toUpperCase();
      if (el.value !== upper) {
        el.value = upper;
        if (typeof start === 'number') {
          el.setSelectionRange(start, end);
        }
      }
    }
  });
})();