// YouTube VietDub — Popup Controller

const DEFAULT_SETTINGS = {
  enabled: false,
  ttsEngine: 'google',
  speechVoiceUri: '',
  voiceVolume: 1.0,
  originalVolume: 0.15,
  autoDuck: true,
  baseRate: 1.05,
  maxAutoRate: 1.65,
  subtitleMode: 'bilingual',
  subtitleFontSize: 20,
  autoEnable: false
};

const els = {
  statusCard: document.getElementById('statusCard'),
  statusTitle: document.getElementById('statusTitle'),
  statusMeta: document.getElementById('statusMeta'),
  statusActions: document.getElementById('statusActions'),
  toggleBtn: document.getElementById('toggleBtn'),
  reloadBtn: document.getElementById('reloadBtn'),

  ttsEngine: document.getElementById('ttsEngine'),
  speechVoiceWrap: document.getElementById('speechVoiceWrap'),
  speechVoiceUri: document.getElementById('speechVoiceUri'),
  speechVoiceHint: document.getElementById('speechVoiceHint'),

  voiceVolume: document.getElementById('voiceVolume'),
  voiceVolumeVal: document.getElementById('voiceVolumeVal'),
  originalVolume: document.getElementById('originalVolume'),
  originalVolumeVal: document.getElementById('originalVolumeVal'),
  autoDuck: document.getElementById('autoDuck'),

  baseRate: document.getElementById('baseRate'),
  baseRateVal: document.getElementById('baseRateVal'),
  maxAutoRate: document.getElementById('maxAutoRate'),
  maxAutoRateVal: document.getElementById('maxAutoRateVal'),

  subtitleMode: document.getElementById('subtitleMode'),
  subtitleFontSize: document.getElementById('subtitleFontSize'),
  subtitleFontSizeVal: document.getElementById('subtitleFontSizeVal'),

  autoEnable: document.getElementById('autoEnable')
};

let activeTabId = null;
let currentSettings = { ...DEFAULT_SETTINGS };

function saveSetting(patch) {
  currentSettings = { ...currentSettings, ...patch };
  chrome.storage.sync.set(patch);
}

function updateSliderLabels() {
  els.voiceVolumeVal.textContent = `${Math.round(currentSettings.voiceVolume * 100)}%`;
  els.originalVolumeVal.textContent = `${Math.round(currentSettings.originalVolume * 100)}%`;
  els.baseRateVal.textContent = `${Number(currentSettings.baseRate).toFixed(2)}x`;
  els.maxAutoRateVal.textContent = `${Number(currentSettings.maxAutoRate).toFixed(2)}x`;
  els.subtitleFontSizeVal.textContent = `${currentSettings.subtitleFontSize}px`;
}

function updateSpeechVoiceVisibility() {
  const show = currentSettings.ttsEngine === 'speech';
  els.speechVoiceWrap.style.display = show ? 'flex' : 'none';
}

function populateSpeechVoices(tabVoices = []) {
  // Combine voices from active tab + popup's speechSynthesis
  const localVoices = (window.speechSynthesis ? window.speechSynthesis.getVoices() : [])
    .filter((v) => v.lang && (v.lang.toLowerCase().startsWith('vi') || /viet/i.test(v.name)))
    .map((v) => ({ name: v.name, lang: v.lang, voiceURI: v.voiceURI }));

  const map = new Map();
  for (const v of [...tabVoices, ...localVoices]) {
    if (!map.has(v.voiceURI)) map.set(v.voiceURI, v);
  }
  const voices = Array.from(map.values());

  els.speechVoiceUri.innerHTML = '';
  if (voices.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Không tìm thấy giọng tiếng Việt trên máy';
    els.speechVoiceUri.appendChild(opt);
    els.speechVoiceHint.textContent =
      'Chrome Windows thường không cài sẵn giọng tiếng Việt. Hãy dùng Google TTS (mặc định) để nghe ổn định nhất.';
  } else {
    const autoOpt = document.createElement('option');
    autoOpt.value = '';
    autoOpt.textContent = 'Tự động chọn giọng hay nhất';
    els.speechVoiceUri.appendChild(autoOpt);

    for (const v of voices) {
      const opt = document.createElement('option');
      opt.value = v.voiceURI;
      opt.textContent = `${v.name} (${v.lang})`;
      els.speechVoiceUri.appendChild(opt);
    }
    els.speechVoiceUri.value = currentSettings.speechVoiceUri || '';
    els.speechVoiceHint.textContent = `Đã phát hiện ${voices.length} giọng tiếng Việt có sẵn trên trình duyệt.`;
  }
}

function renderStatus(status) {
  if (!status || !status.ok) {
    els.statusCard.classList.remove('active');
    els.statusTitle.textContent = 'Chưa kết nối với YouTube';
    els.statusMeta.textContent = 'Hãy mở một video trên youtube.com (hoặc tải lại trang YouTube)';
    els.toggleBtn.disabled = true;
    els.toggleBtn.textContent = 'Bật';
    els.toggleBtn.classList.remove('is-on');
    els.statusActions.style.display = 'none';
    return;
  }

  if (!status.videoId) {
    els.statusCard.classList.remove('active');
    els.statusTitle.textContent = 'Đang ở trang chủ YouTube';
    els.statusMeta.textContent = 'Mở một video bất kỳ để bắt đầu thuyết minh';
    els.toggleBtn.disabled = true;
    els.toggleBtn.textContent = 'Bật';
    els.toggleBtn.classList.remove('is-on');
    els.statusActions.style.display = 'none';
    return;
  }

  els.toggleBtn.disabled = false;
  els.statusActions.style.display = 'flex';

  if (status.enabled) {
    els.statusCard.classList.add('active');
    els.toggleBtn.textContent = 'Đang bật';
    els.toggleBtn.classList.add('is-on');

    if (status.isLoadingSubs) {
      els.statusTitle.textContent = 'Đang tải & dịch phụ đề...';
      els.statusMeta.textContent = 'Vui lòng chờ vài giây';
    } else if (status.loadError) {
      els.statusTitle.textContent = 'Không thể thuyết minh';
      els.statusMeta.textContent = status.loadError;
    } else {
      els.statusTitle.textContent = 'Đang thuyết minh Tiếng Việt';
      els.statusMeta.textContent = `Đã dịch ${status.translatedCount}/${status.cueCount} đoạn (${status.sourceLang || 'en'} → vi)`;
    }
  } else {
    els.statusCard.classList.remove('active');
    els.toggleBtn.textContent = 'Bật';
    els.toggleBtn.classList.remove('is-on');
    els.statusTitle.textContent = 'Sẵn sàng thuyết minh';
    els.statusMeta.textContent = 'Nhấn "Bật", bấm nút micro trên YouTube hoặc nhấn Alt+V';
  }

  if (Array.isArray(status.viVoices)) {
    populateSpeechVoices(status.viVoices);
  }
}

function queryActiveTabStatus() {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs && tabs[0];
    if (!tab || !tab.id || !tab.url || !tab.url.startsWith('https://www.youtube.com/')) {
      activeTabId = null;
      renderStatus(null);
      return;
    }
    activeTabId = tab.id;
    chrome.tabs.sendMessage(tab.id, { type: 'GET_STATUS' }, (res) => {
      if (chrome.runtime.lastError) {
        renderStatus(null);
      } else {
        renderStatus(res);
      }
    });
  });
}

function bindEvents() {
  els.toggleBtn.addEventListener('click', () => {
    if (!activeTabId) return;
    chrome.tabs.sendMessage(activeTabId, { type: 'TOGGLE_DUB' }, () => {
      setTimeout(queryActiveTabStatus, 250);
    });
  });

  els.reloadBtn.addEventListener('click', () => {
    if (!activeTabId) return;
    chrome.tabs.sendMessage(activeTabId, { type: 'RELOAD_SUBS' }, () => {
      setTimeout(queryActiveTabStatus, 350);
    });
  });

  els.ttsEngine.addEventListener('change', () => {
    saveSetting({ ttsEngine: els.ttsEngine.value });
    updateSpeechVoiceVisibility();
  });

  els.speechVoiceUri.addEventListener('change', () => {
    saveSetting({ speechVoiceUri: els.speechVoiceUri.value });
  });

  els.voiceVolume.addEventListener('input', () => {
    saveSetting({ voiceVolume: Number(els.voiceVolume.value) / 100 });
    updateSliderLabels();
  });

  els.originalVolume.addEventListener('input', () => {
    saveSetting({ originalVolume: Number(els.originalVolume.value) / 100 });
    updateSliderLabels();
  });

  els.autoDuck.addEventListener('change', () => {
    saveSetting({ autoDuck: els.autoDuck.checked });
  });

  els.baseRate.addEventListener('input', () => {
    const val = Number(els.baseRate.value);
    const patch = { baseRate: val };
    if (val > currentSettings.maxAutoRate) {
      patch.maxAutoRate = val;
      els.maxAutoRate.value = String(val);
    }
    saveSetting(patch);
    updateSliderLabels();
  });

  els.maxAutoRate.addEventListener('input', () => {
    const val = Number(els.maxAutoRate.value);
    const patch = { maxAutoRate: val };
    if (val < currentSettings.baseRate) {
      patch.baseRate = val;
      els.baseRate.value = String(val);
    }
    saveSetting(patch);
    updateSliderLabels();
  });

  els.subtitleMode.addEventListener('change', () => {
    saveSetting({ subtitleMode: els.subtitleMode.value });
  });

  els.subtitleFontSize.addEventListener('input', () => {
    saveSetting({ subtitleFontSize: Number(els.subtitleFontSize.value) });
    updateSliderLabels();
  });

  els.autoEnable.addEventListener('change', () => {
    saveSetting({ autoEnable: els.autoEnable.checked });
  });
}

function init() {
  chrome.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
    currentSettings = { ...DEFAULT_SETTINGS, ...stored };

    els.ttsEngine.value = currentSettings.ttsEngine;
    els.voiceVolume.value = String(Math.round(currentSettings.voiceVolume * 100));
    els.originalVolume.value = String(Math.round(currentSettings.originalVolume * 100));
    els.autoDuck.checked = Boolean(currentSettings.autoDuck);
    els.baseRate.value = String(currentSettings.baseRate);
    els.maxAutoRate.value = String(currentSettings.maxAutoRate);
    els.subtitleMode.value = currentSettings.subtitleMode;
    els.subtitleFontSize.value = String(currentSettings.subtitleFontSize);
    els.autoEnable.checked = Boolean(currentSettings.autoEnable);

    updateSliderLabels();
    updateSpeechVoiceVisibility();
    populateSpeechVoices();
    queryActiveTabStatus();
  });

  if (window.speechSynthesis) {
    window.speechSynthesis.onvoiceschanged = () => populateSpeechVoices();
  }

  bindEvents();
  // Refresh status periodically while popup is open
  setInterval(queryActiveTabStatus, 1200);
}

init();
