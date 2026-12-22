// =====================================================
// ocr.js - 식별표 사진 압축·OCR 분석(POST /api/ocr) 및 입/환입 폼 자동 입력
// - HEIC/HEIF 이미지 변환 지원(heic2any) 및 모바일 대용량 사진 캔버스 압축
// - 추출 데이터(품목명, 품번, 유형, 수량, 롤수, 무게, 단위, LotNo, 입고일, 비고) 반영
// - 입고/환입 화면 전환 및 품번 기반 Lot/규격 조회 연동
// =====================================================

// ─────────────────────────────────────────────────────
// OCR API 키 상태 표시 헬퍼(테마 변수 기반)
// ─────────────────────────────────────────────────────
function loadApiKey() {
  return localStorage.getItem('cntech_gemini_key') || '';
}

function saveApiKey(key) {
  localStorage.setItem('cntech_gemini_key', (key || '').trim());
}

function updateKeyStatus() {
  var key = loadApiKey();
  var statusEl = document.getElementById('ocr-key-status');
  var inputEl = document.getElementById('ocr-api-key');
  if (!statusEl) return;
  if (key) {
    statusEl.textContent = '✓ 설정됨';
    statusEl.style.color = 'var(--green)';
    if (inputEl) inputEl.placeholder = '...' + key.slice(-4) + ' (저장됨)';
  } else {
    statusEl.textContent = '미설정';
    statusEl.style.color = 'var(--danger)';
  }
}

// ─────────────────────────────────────────────────────
// HEIC/HEIF 파일 변환 및 캔버스 리사이징 후 Base64 추출
// ─────────────────────────────────────────────────────
async function normalizeImageFile(file) {
  var name = (file.name || '').toLowerCase();
  var type = (file.type || '').toLowerCase();
  var isHeic = type.includes('heic') || type.includes('heif') || name.endsWith('.heic') || name.endsWith('.heif');

  if (isHeic && typeof heic2any === 'function') {
    var converted = await heic2any({
      blob: file,
      toType: 'image/jpeg',
      quality: 0.85,
    });
    var blob = Array.isArray(converted) ? converted[0] : converted;
    return { blob: blob, mimeType: 'image/jpeg' };
  }

  return { blob: file, mimeType: file.type || 'image/jpeg' };
}

async function compressFileToBase64(file, maxSize, quality) {
  var normalized = await normalizeImageFile(file);
  var targetBlob = normalized.blob;
  var outMime = 'image/jpeg';

  return new Promise(function (resolve, reject) {
    var img = new Image();
    var url = URL.createObjectURL(targetBlob);
    img.onload = function () {
      var canvas = document.createElement('canvas');
      var limit = maxSize || 720;
      var w = img.width;
      var h = img.height;
      if (w > limit || h > limit) {
        if (w > h) {
          h = (h * limit) / w;
          w = limit;
        } else {
          w = (w * limit) / h;
          h = limit;
        }
      }
      canvas.width = Math.round(w);
      canvas.height = Math.round(h);
      var ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      var dataUrl = canvas.toDataURL(outMime, quality || 0.75);
      URL.revokeObjectURL(url);
      resolve({
        base64: dataUrl.split(',')[1],
        mimeType: outMime,
        dataUrl: dataUrl,
      });
    };
    img.onerror = function (err) {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

// ─────────────────────────────────────────────────────
// 식별표 사진 OCR 분석 요청 및 추출 결과 렌더링
// ─────────────────────────────────────────────────────
async function doOCR(event) {
  var file = event && event.target && event.target.files && event.target.files[0];
  if (!file) return;

  var ocrStatus = document.getElementById('ocr-status');
  var ocrResult = document.getElementById('ocr-result');
  if (ocrStatus) ocrStatus.textContent = 'AI가 식별표를 분석하는 중...';
  if (ocrResult) ocrResult.style.display = 'none';

  try {
    var compressed = await compressFileToBase64(file, 720, 0.75);

    var ocrImg = document.getElementById('ocr-img');
    var ocrPreview = document.getElementById('ocr-preview');
    if (ocrImg) ocrImg.src = compressed.dataUrl;
    if (ocrPreview) ocrPreview.style.display = 'block';

    var resp = await fetch(API + '/ocr', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: compressed.base64, mime_type: compressed.mimeType }),
    });

    var json = await resp.json();
    if (!json.success) throw new Error(json.message);
    ocrData = json.data || {};

    var fields = [
      { k: '품목명', l: '품목명' },
      { k: '품번', l: '품번' },
      { k: '유형', l: '유형' },
      { k: '수량', l: '수량' },
      { k: '롤수', l: '롤 수' },
      { k: '무게', l: '무게(kg)' },
      { k: '입고일', l: '입고일' },
      { k: 'LotNo', l: 'Lot No.' },
      { k: '비고', l: '비고' },
    ];
    var rows = fields
      .filter(function (f) { return ocrData[f.k]; })
      .map(function (f) {
        return '<div class="ocr-frow"><span class="ocr-fl">' + f.l + '</span><span class="ocr-fv">' + ocrData[f.k] + '</span></div>';
      })
      .join('');

    var ocrFc = document.getElementById('ocr-fc');
    if (ocrFc) ocrFc.innerHTML = rows || '<p class="item-code">읽지 못했습니다</p>';
    if (ocrResult) ocrResult.style.display = 'block';
    if (ocrStatus) ocrStatus.textContent = '추출 완료! 확인 후 버튼을 눌러주세요';
  } catch (e) {
    showToast('OCR 오류: ' + (e.message || 'API 호출 실패'));
  }
}

// ─────────────────────────────────────────────────────
// OCR 결과를 입고 등록 폼에 자동 입력
// ─────────────────────────────────────────────────────
function applyOcrToInbound() {
  switchTab('inbound', document.getElementById('nav-inbound'));
  if (ocrData['유형'] === '원단') setType('in', 'fabric');
  else setType('in', 'normal');

  if (ocrData['품목명']) {
    document.getElementById('in-name').value = ocrData['품목명'];
    if (typeof autoCat === 'function') autoCat('in');
  }
  if (ocrData['품번']) {
    document.getElementById('in-code').value = String(ocrData['품번']).toUpperCase();
  }
  if (ocrData['LotNo']) {
    var lotUpper = String(ocrData['LotNo']).toUpperCase();
    document.getElementById('in-lot').value = lotUpper;
    var inLotFab = document.getElementById('in-lot-fabric');
    if (inLotFab) inLotFab.value = lotUpper;
  }
  if (ocrData['입고일']) {
    document.getElementById('in-date').value = ocrData['입고일'];
  }
  if (ocrData['비고']) {
    document.getElementById('in-note').value = ocrData['비고'];
  }

  if (ocrData['유형'] === '원단') {
    var rawQtyText = String(ocrData['수량'] || '');
    var numVal = rawQtyText.replace(/[^0-9.]/g, '');
    var rawUnit = String(ocrData['단위'] || rawQtyText).toLowerCase();

    if (rawUnit.includes('set')) {
      setFabricUnit('in', 'set');
      var otherSet = document.getElementById('in-fabric-other-qty');
      if (otherSet && numVal) otherSet.value = numVal;
    } else if (rawUnit.includes('m') || rawUnit.includes('미터')) {
      setFabricUnit('in', 'm');
      var otherM = document.getElementById('in-fabric-other-qty');
      if (otherM && numVal) otherM.value = numVal;
    } else {
      setFabricUnit('in', 'roll');
      if (ocrData['롤수']) document.getElementById('in-rolls').value = ocrData['롤수'];
      if (ocrData['무게']) document.getElementById('in-weight').value = ocrData['무게'];
    }
  } else if (ocrData['수량']) {
    document.getElementById('in-qty').value = String(ocrData['수량']).replace(/[^0-9.]/g, '');
  }

  if (ocrData['품번'] && typeof onInboundCodeInput === 'function') {
    onInboundCodeInput('in');
  }
  showToast('입고 화면에 자동 입력 완료! 창고/위치만 선택해주세요');
}

// ─────────────────────────────────────────────────────
// OCR 결과를 환입 등록 폼에 자동 입력
// ─────────────────────────────────────────────────────
function applyOcrToReturn() {
  switchTab('hwanjip', document.getElementById('nav-hwanjip'));
  if (ocrData['유형'] === '원단') setType('hj', 'fabric');
  else setType('hj', 'normal');

  if (ocrData['품목명']) {
    document.getElementById('hj-name').value = ocrData['품목명'];
    if (typeof autoCat === 'function') autoCat('hj');
  }
  if (ocrData['품번']) {
    document.getElementById('hj-code').value = String(ocrData['품번']).toUpperCase();
  }
  if (ocrData['LotNo']) {
    var lotUpper = String(ocrData['LotNo']).toUpperCase();
    document.getElementById('hj-lot').value = lotUpper;
    var hjLotFab = document.getElementById('hj-lot-fabric');
    if (hjLotFab) hjLotFab.value = lotUpper;
  }

  if (ocrData['유형'] === '원단') {
    var rawQtyText = String(ocrData['수량'] || '');
    var numVal = rawQtyText.replace(/[^0-9.]/g, '');
    var rawUnit = String(ocrData['단위'] || rawQtyText).toLowerCase();

    if (rawUnit.includes('set')) {
      setFabricUnit('hj', 'set');
      if (numVal) document.getElementById('hj-weight').value = numVal;
    } else if (rawUnit.includes('m') || rawUnit.includes('미터')) {
      setFabricUnit('hj', 'm');
      if (numVal) document.getElementById('hj-weight').value = numVal;
    } else {
      setFabricUnit('hj', 'kg');
      if (ocrData['무게']) document.getElementById('hj-weight').value = ocrData['무게'];
      else if (numVal) document.getElementById('hj-weight').value = numVal;
    }
  } else if (ocrData['수량']) {
    document.getElementById('hj-qty').value = String(ocrData['수량']).replace(/[^0-9.]/g, '');
  }

  if (ocrData['품번'] && typeof onInboundCodeInput === 'function') {
    onInboundCodeInput('hj');
  }
  showToast('환입 화면에 자동 입력 완료! 창고/위치만 선택해주세요');
}

window.loadApiKey = loadApiKey;
window.saveApiKey = saveApiKey;
window.updateKeyStatus = updateKeyStatus;
window.compressFileToBase64 = compressFileToBase64;
window.doOCR = doOCR;
window.applyOcrToInbound = applyOcrToInbound;
window.applyOcrToReturn = applyOcrToReturn;