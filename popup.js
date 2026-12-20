// YouTube VietDub — Popup Controller

const DEFAULT_SETTINGS = {
  enabled: false,
  translationEngine: 'google',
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
  modeBadge: document.getElementById('modeBadge'),
  statusMeta: document.getElementById('statusMeta'),
  statusActions: document.getElementById('statusActions'),
  toggleBtn: document.getElementById('toggleBtn'),
  reloadBtn: document.getElementById('reloadBtn'),

  tabBtns: Array.from(document.querySelectorAll('.tab-btn')),
  tabPanels: {
    basic: document.getElementById('panelBasic'),
    ai: document.getElementById('panelAi'),
    advanced: document.getElementById('panelAdvanced')
  },

  ttsEngine: document.getElementById('ttsEngine'),
  speechVoiceWrap: document.getElementById('speechVoiceWrap'),
  speechVoiceUri: document.getElementById('speechVoiceUri'),
  speechVoiceHint: document.getElementById('speechVoiceHint'),

  voiceVolume: document.getElementById('voiceVolume'),
  voiceVolumeVal: document.getElementById('voiceVolumeVal'),
  originalVolume: document.getElementById('originalVolume'),
  originalVolumeVal: document.getElementById('originalVolumeVal'),
  autoDuck: document.getElementById('autoDuck'),

  subtitleSegBtns: Array.from(document.querySelectorAll('#subtitleSegmented .seg-btn')),
  subtitleSmaller: document.getElementById('subtitleSmaller'),
  subtitleLarger: document.getElementById('subtitleLarger'),
  subtitleFontSize: document.getElementById('subtitleFontSize'),
  subtitleFontSizeVal: document.getElementById('subtitleFontSizeVal'),

  cloudProvider: document.getElementById('cloudProvider'),
  cloudKeyLink: document.getElementById('cloudKeyLink'),
  cloudHost: document.getElementById('cloudHost'),
  cloudflareWrap: document.getElementById('cloudflareWrap'),
  cloudflareAccount: document.getElementById('cloudflareAccount'),
  geminiAudioRow: document.getElementById('geminiAudioRow'),
  geminiPermBanner: document.getElementById('geminiPermBanner'),
  grantGeminiPerm: document.getElementById('grantGeminiPerm'),
  geminiKey: document.getElementById('geminiKey'),
  refreshGemini: document.getElementById('refreshGemini'),
  geminiCaptionModel: document.getElementById('geminiCaptionModel'),
  geminiAudioModel: document.getElementById('geminiAudioModel'),
  geminiAudioHint: document.getElementById('geminiAudioHint'),
  forgetGemini: document.getElementById('forgetGemini'),
  geminiStatus: document.getElementById('geminiStatus'),

  localPermBanner: document.getElementById('localPermBanner'),
  grantLocalPerm: document.getElementById('grantLocalPerm'),
  checkLocal: document.getElementById('checkLocal'),
  startLocal: document.getElementById('startLocal'),
  ollamaBadge: document.getElementById('ollamaBadge'),
  whisperBadge: document.getElementById('whisperBadge'),
  localStatus: document.getElementById('localStatus'),

  baseRate: document.getElementById('baseRate'),
  baseRateVal: document.getElementById('baseRateVal'),
  maxAutoRate: document.getElementById('maxAutoRate'),
  maxAutoRateVal: document.getElementById('maxAutoRateVal'),
  autoEnable: document.getElementById('autoEnable'),
  dataHint: document.getElementById('dataHint')
};

const cloudSources = {
  gemini: { name: 'Gemini', host: 'generativelanguage.googleapis.com', keys: 'https://aistudio.google.com/api-keys' },
  openrouter: { name: 'OpenRouter', host: 'openrouter.ai', keys: 'https://openrouter.ai/settings/keys' },
  groq: { name: 'Groq', host: 'api.groq.com', keys: 'https://console.groq.com/keys' },
  deepseek: { name: 'DeepSeek', host: 'api.deepseek.com', keys: 'https://platform.deepseek.com/api_keys' },
  cloudflare: { name: 'Cloudflare', host: 'api.cloudflare.com', keys: 'https://dash.cloudflare.com/profile/api-tokens' }
};
const grantLabel = els.grantGeminiPerm.textContent;
const cloudActions = [['captions', els.geminiCaptionModel], ['audio', els.geminiAudioModel]];
let selectedProvider = 'gemini';
let savedAccount = '';
let activeCloudProvider = '';
const localOrigins = ['http://127.0.0.1/*'];
const reloadLabel = els.reloadBtn.textContent;

let activeTabId = null;
let activeVideoId = null;
let cloudBusy = true;
let localBusy = false;
let hasCloudKey = false;
let hasCloudPerm = false;
let hasLocalPerm = false;
let cloudModels = [];
let lastVoiceSignature = null;
let whisperReadyInTab = false;
let activeCloudMode = '';
let currentSettings = { ...DEFAULT_SETTINGS };

let pendingSyncPatch = {};
let syncDebounceTimer = null;

function flushPendingSettings() {
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }
  const keys = Object.keys(pendingSyncPatch);
  if (!keys.length) return;
  const patch = pendingSyncPatch;
  pendingSyncPatch = {};
  chrome.storage.sync.set(patch);
}

function saveSetting(patch) {
  currentSettings = { ...currentSettings, ...patch };
  pendingSyncPatch = { ...pendingSyncPatch, ...patch };
  flushPendingSettings();
}

function saveSettingDebounced(patch, delay = 180) {
  currentSettings = { ...currentSettings, ...patch };
  pendingSyncPatch = { ...pendingSyncPatch, ...patch };
  if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
  syncDebounceTimer = setTimeout(flushPendingSettings, delay);
}

async function hasOriginPermission(origins) {
  try {
    return Boolean(await chrome.permissions.contains({ origins }));
  } catch (_e) {
    return false;
  }
}

async function ensureOriginPermission(origins) {
  if (await hasOriginPermission(origins)) return true;
  try {
    return Boolean(await chrome.permissions.request({ origins }));
  } catch (_e) {
    return false;
  }
}

async function refreshPermissionBanners() {
  const provider = selectedProvider;
  const [gOk, lOk] = await Promise.all([
    hasOriginPermission(cloudOrigins()),
    hasOriginPermission(localOrigins)
  ]);
  if (provider !== selectedProvider) return;
  hasCloudPerm = gOk;
  hasLocalPerm = lOk;
  els.geminiPermBanner.hidden = gOk;
  els.localPermBanner.hidden = lOk;
  updateCloudControls();
}

function switchTab(tabName) {
  const target = els.tabPanels[tabName] ? tabName : 'basic';
  for (const btn of els.tabBtns) {
    const active = btn.dataset.tab === target;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  for (const [name, panel] of Object.entries(els.tabPanels)) {
    panel.hidden = name !== target;
  }
}

function updateSliderLabels() {
  els.voiceVolumeVal.textContent = `${Math.round(currentSettings.voiceVolume * 100)}%`;
  els.originalVolumeVal.textContent = `${Math.round(currentSettings.originalVolume * 100)}%`;
  els.baseRateVal.textContent = `${Number(currentSettings.baseRate).toFixed(2).replace('.', ',')}×`;
  els.maxAutoRateVal.textContent = `${Number(currentSettings.maxAutoRate).toFixed(2).replace('.', ',')}×`;
  const size = currentSettings.subtitleFontSize;
  els.subtitleFontSizeVal.textContent = `${size} px`;
  els.subtitleSmaller.disabled = size <= Number(els.subtitleFontSize.min);
  els.subtitleLarger.disabled = size >= Number(els.subtitleFontSize.max);
  byId('subtitlePreview').style.fontSize = size + 'px';
  byId('subtitleOriginal').style.fontSize = Math.max(12, Math.round(size * 0.72)) + 'px';
}

function updateSubtitleModeUI() {
  const mode = currentSettings.subtitleMode || 'bilingual';
  for (const btn of els.subtitleSegBtns) {
    const active = btn.dataset.value === mode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-checked', active ? 'true' : 'false');
  }
  byId('subtitleOriginal').hidden = mode !== 'bilingual';
  byId('subtitleHiddenHint').hidden = mode !== 'off';
}

const byId = id => document.getElementById(id);
const sourceButtons = Array.from(document.querySelectorAll('[data-source]'));
const inputMode = byId('inputMode');
let source = 'google';
let localInfo = null;
let activeSource = '';
let activeModel = '';
let pendingModel = '';
let starting = false;
let initialVideo = true;

function modelName(id) {
  return localInfo?.models?.find(m => m.id === id)?.label || 'Ollama';
}

function chooseSource(next, mode = 'captions') {
  source = next;
  inputMode.value = mode;
  byId('actionMessage').textContent = '';
  updateCloudControls();
  if (next === 'ollama' || (next === 'google' && mode === 'audio')) checkLocal(null, true);
}

function updateTranslation() {
  const cloud = source === 'cloud';
  const local = source === 'ollama';
  const gemini = cloud && selectedProvider === 'gemini';
  if (cloud && !gemini) inputMode.value = 'captions';
  const audio = inputMode.value === 'audio';
  const whisper = audio && !cloud;
  const selected = localModel.value;
  const provider = cloud ? cloudSources[selectedProvider].name : local ? modelName(selected) : 'Google Dịch';
  for (const button of sourceButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.source === source));
    button.disabled = starting;
  }
  byId('localOptions').hidden = !local;
  byId('cloudOptions').hidden = !cloud;
  byId('cloudNotice').hidden = !cloud;
  const configuring = cloud ? !hasCloudPerm || !hasCloudKey : local && !localInfo?.ollamaOnline;
  byId('inputOptions').hidden = configuring || (cloud && !gemini);
  inputMode.disabled = starting;
  const audioLabel = gemini ? 'Âm thanh video · Gemini' : 'Âm thanh tiếng Anh · Whisper';
  if (inputMode.options[1].text !== audioLabel) inputMode.options[1].text = audioLabel;
  byId('inputHint').textContent = audio
    ? gemini ? 'Gemini nhận từng đoạn âm thanh dài 5 giây từ video.' : 'Whisper nhận dạng tiếng Anh trên máy. ' + provider + ' dịch lời thoại.'
    : local ? 'Chỉ dịch phụ đề có sẵn, không thu âm thanh.' : cloud ? '' : 'Dịch phụ đề có sẵn sang tiếng Việt. Không cần khóa API.';
  byId('cloudCaptionRow').hidden = configuring || !cloud || audio;
  els.geminiAudioRow.hidden = configuring || !gemini || !audio;
  byId('localConnection').hidden = !local && !whisper;
  byId('whisperStatus').hidden = !whisper;
  byId('checkWhisper').hidden = local;
  const cloudModel = audio ? els.geminiAudioModel : els.geminiCaptionModel;
  const same = source === activeSource && (cloud
    ? activeCloudProvider === selectedProvider && activeCloudMode === inputMode.value && activeModel === cloudModel.value
    : whisper === whisperReadyInTab && (!local || !selected || selected === localInfo?.selectedModel));
  els.toggleBtn.hidden = configuring || same || (local && !selected);
  els.toggleBtn.disabled = starting || !activeVideoId || (cloud && (cloudModel.disabled || !cloudModel.value)) ||
    (local && (!localInfo?.ollamaOnline || !selected || modelAction || localBusy)) ||
    (whisper && (localBusy || !localInfo?.whisper));
  const target = whisper ? 'Whisper + ' + provider : gemini && audio ? 'Gemini dịch âm thanh' : provider;
  els.toggleBtn.textContent = starting ? 'Đang bật…' : (activeSource ? 'Chuyển sang ' : 'Bật ') + target;
  const defaultName = currentSettings.translationEngine === 'ollama' ? modelName(localInfo?.selectedModel) : 'Google Dịch';
  byId('defaultSource').textContent = 'Mặc định dùng ' + defaultName + ' để dịch phụ đề.';
  const privacy = [cloud ? (audio ? 'Gemini nhận âm thanh video.' : provider + ' nhận phụ đề gốc.')
    : local ? 'Văn bản được dịch trên máy.' : 'Google Dịch nhận văn bản gốc.'];
  if (whisper) privacy.push('Whisper xử lý âm thanh trên máy.');
  privacy.push(currentSettings.ttsEngine === 'google' ? 'Google TTS nhận bản dịch để tạo giọng đọc.' : 'Một số giọng trình duyệt dùng mạng.');
  els.dataHint.textContent = privacy.join(' ');
}

function updateSpeechVoiceVisibility() {
  els.speechVoiceWrap.hidden = currentSettings.ttsEngine !== 'speech';
  updateReloadButton();
  updateTranslation();
}

function uiError(error) {
  const text = String(error);
  const reason = text.split(' · ').at(-1);
  const translated = {
    'Request rejected. Check the selected model.': 'Yêu cầu bị từ chối. Kiểm tra mô hình đã chọn.',
    'Invalid API key.': 'Khóa API không hợp lệ.',
    'Insufficient credits.': 'Tài khoản không đủ số dư.',
    'Access denied. Check key permissions.': 'Kiểm tra quyền của khóa API.',
    'Model or endpoint unavailable.': 'Mô hình hoặc dịch vụ không khả dụng.',
    'Rate limit reached. Check your quota.': 'Đã chạm giới hạn. Kiểm tra hạn mức.',
    'No text models available.': 'Không có mô hình dịch văn bản.',
    'Invalid model list.': 'Danh sách mô hình không hợp lệ.',
    'Reload the key and models.': 'Nhập lại khóa và lấy danh sách mô hình.',
    'Incomplete translation. Try another text model.': 'Bản dịch bị thiếu. Hãy thử mô hình khác.',
    'Incomplete caption translation.': 'Bản dịch phụ đề chưa đầy đủ.',
    'Grant host access first.': 'Hãy cấp quyền kết nối trước.',
    'Check API access, network and account settings.': 'Kiểm tra quyền API, kết nối mạng và tài khoản.',
    'Select a compatible provider and model.': 'Chọn nhà cung cấp và mô hình tương thích.',
    'Invalid caption batch.': 'Dữ liệu phụ đề không hợp lệ.',
    'Enter an API key.': 'Hãy nhập khóa API.',
    'Unknown translation provider.': 'Không tìm thấy nhà cung cấp đã chọn.',
    'This provider supports captions only.': 'Nhà cung cấp này chỉ hỗ trợ phụ đề.'
  }[reason];
  return translated || text.replace('Request failed (HTTP', 'Yêu cầu thất bại (HTTP').replace(/\bmodel\b/g, 'mô hình');
}

const localModel = document.getElementById('localModel');
const modelManager = document.getElementById('modelManager');
const modelList = document.getElementById('modelList');
const downloadButton = document.getElementById('downloadModels');
const downloadStatus = document.getElementById('downloadStatus');
let modelTimer;
let modelAction = false;
let downloading = false;

function gbLabel(gb) {
  return gb.toLocaleString('vi-VN', { maximumFractionDigits: 2 }) + ' GB';
}

function checkedModels() {
  return Array.from(modelList.querySelectorAll('input:checked:not(:disabled)'));
}

function updateDownloadButton() {
  const checked = checkedModels();
  const gb = checked.reduce((total, box) => total + Number(box.dataset.gb), 0);
  downloadButton.disabled = modelAction || downloading || !checked.length;
  downloadButton.textContent = downloading ? 'Đang tải…' : checked.length
    ? `Tải ${checked.length} mô hình · khoảng ${gbLabel(gb)}` : 'Tải mô hình đã chọn';
}

function renderModels(status) {
  clearTimeout(modelTimer);
  localInfo = status;
  modelManager.hidden = !status?.ollamaOnline || !Array.isArray(status.models);
  if (modelManager.hidden) return;
  document.getElementById('modelFolder').title = status.modelDirectory;
  const checked = new Set(checkedModels().map(box => box.value));
  const installed = status.models.filter(m => m.installed);
  downloading = status.models.some(m => m.job && m.job !== 'Failed');
  localModel.replaceChildren();
  byId('modelCount').textContent = downloading ? '· Đang tải' : '· ' + installed.length + ' đã cài';
  if (!installed.length || downloading) byId('downloads').open = true;
  if (!installed.some(m => m.id === pendingModel)) pendingModel = '';
  if (!installed.length) {
    localModel.add(new Option('Tải mô hình bên dưới', ''));
    localModel.options[0].disabled = true;
  }
  for (const model of installed) localModel.add(new Option(model.label, model.id));
  localModel.value = pendingModel || status.selectedModel || installed[0]?.id || '';
  localModel.disabled = !installed.length || modelAction;
  modelList.replaceChildren();
  for (const model of status.models) {
    const row = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = model.id;
    box.dataset.gb = model.gb;
    box.disabled = downloading || model.installed || modelAction;
    box.checked = !box.disabled && checked.has(model.id);
    const detail = document.createElement('small');
    detail.textContent = model.installed ? 'Đã cài' : ({ Queued: 'Đang chờ', Failed: 'Tải lỗi', Downloading: 'Đang tải' })[model.job] || model.job || gbLabel(model.gb);
    detail.dataset.state = model.installed ? 'ready' : model.job === 'Failed' ? 'failed' : '';
    row.append(box, model.label, detail);
    modelList.append(row);
  }
  updateDownloadButton();
  const failed = status.models.some(m => !m.installed && m.job === 'Failed');
  downloadStatus.textContent = downloading ? 'Có thể đóng cửa sổ này. Hãy để VietDub AI tiếp tục chạy.'
    : failed ? 'Kiểm tra mạng và dung lượng trống. Chọn mô hình bị lỗi để tải lại.' : '';
  if (downloading) modelTimer = setTimeout(() => checkLocal(null, true), 1500);
}

async function modelCommand(action, body) {
  if (modelAction || localBusy || !hasLocalPerm) return;
  modelAction = true;
  clearTimeout(modelTimer);
  localModel.disabled = downloadButton.disabled = true;
  let error = '';
  try {
    // Only the popup can issue management actions. No content script message routes here.
    const response = await fetch('http://127.0.0.1:8765/' + action, {
      method: 'POST', redirect: 'error', credentials: 'omit', keepalive: true,
      headers: { 'X-VietDub': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error();
    if (action === 'select') pendingModel = '';
  } catch {
    error = 'Không cập nhật được mô hình. Kiểm tra VietDub AI rồi thử lại.';
  } finally {
    modelAction = false;
    await checkLocal(null, true);
  }
  if (error) els.localStatus.textContent = error;
  return !error;
}

function setServiceBadges(status) {
  renderModels(status);
  if (!status) {
    els.ollamaBadge.dataset.state = 'unknown';
    els.ollamaBadge.textContent = 'Ollama';
    els.whisperBadge.dataset.state = 'unknown';
    els.whisperBadge.textContent = 'Whisper';
    return;
  }
  const online = status.ollamaOnline ?? status.ollama;
  els.ollamaBadge.dataset.state = online ? 'ready' : 'missing';
  els.ollamaBadge.textContent = online ? 'Ollama đã kết nối' : 'Ollama chưa kết nối';
  els.whisperBadge.dataset.state = status.whisper ? 'ready' : 'missing';
  els.whisperBadge.textContent = status.whisper ? 'Whisper sẵn sàng' : 'Whisper chưa sẵn sàng';
}

async function checkLocal(required, silent = false, launch = false) {
  if (localBusy || modelAction) return false;
  if (silent && !hasLocalPerm) return false;
  localBusy = true;
  els.checkLocal.disabled = byId('checkWhisper').disabled = els.startLocal.disabled = true;
  if (launch) els.startLocal.textContent = 'Đang khởi động…';
  if (!modelManager.hidden) {
    localModel.disabled = true;
    downloadButton.disabled = true;
  }
  if (!silent) {
    updateTranslation();
    els.localStatus.textContent = launch ? 'Đang đợi dịch vụ trên máy phản hồi…' : 'Đang kiểm tra VietDub AI…';
  }
  try {
    const allowed = silent ? await hasOriginPermission(localOrigins) : await ensureOriginPermission(localOrigins);
    hasLocalPerm = allowed;
    els.localPermBanner.hidden = allowed;
    if (!allowed) {
      els.startLocal.hidden = true;
      els.localStatus.textContent = 'Cần quyền kết nối 127.0.0.1 để dùng AI cục bộ.';
      setServiceBadges(null);
      return false;
    }
    const status = await chrome.runtime.sendMessage({ type: launch ? 'START_LOCAL' : 'LOCAL_STATUS' });
    if (!status?.ok) {
      setServiceBadges({ ollama: false, whisper: false });
      els.startLocal.hidden = !hasLocalPerm;
      const errors = {
        registration: 'Chưa kết nối được với trình khởi động. Mở PowerShell trong thư mục tiện ích và chạy .\\VietDub-AI.cmd /register một lần.',
        permission: 'Hãy cấp quyền kết nối với máy này.',
        setup: 'Lần đầu, hãy mở VietDub-AI.cmd trong thư mục tiện ích để cài đặt.',
        timeout: 'Chưa kết nối được sau 45 giây. Kiểm tra lại hoặc mở VietDub-AI.cmd để xem lỗi.',
        failed: 'Không khởi động được. Mở VietDub-AI.cmd để xem lỗi.'
      };
      els.localStatus.textContent = errors[status?.reason] || 'Khởi động dịch vụ trên máy để sử dụng AI cục bộ.';
      return false;
    }
    els.startLocal.hidden = true;
    setServiceBadges(status);
    els.localStatus.textContent = !status.models ? 'Mở lại VietDub-AI.cmd để quản lý mô hình.'
      : !status.ollamaOnline && source === 'ollama' ? 'Khởi động lại VietDub-AI.cmd rồi kiểm tra kết nối.' : '';
    if (required && !status[required]) {
      els.localStatus.textContent = required === 'whisper'
        ? 'Whisper chưa sẵn sàng. Mở VietDub-AI.cmd rồi kiểm tra lại.'
        : 'Mở VietDub-AI.cmd rồi chọn một mô hình đã cài.';
    }
    return Boolean(required ? status[required] : (status.ollama || status.whisper));
  } catch (_e) {
    setServiceBadges({ ollama: false, whisper: false });
    els.startLocal.hidden = !hasLocalPerm;
    els.localStatus.textContent = 'Không kết nối được với tiện ích. Hãy tải lại VietDub trong Chrome.';
    return false;
  } finally {
    localBusy = false;
    els.checkLocal.disabled = byId('checkWhisper').disabled = els.startLocal.disabled = false;
    els.startLocal.textContent = 'Khởi động VietDub AI';
    updateTranslation();
  }
}

function populateSpeechVoices(tabVoices = []) {
  const localVoices = (window.speechSynthesis ? window.speechSynthesis.getVoices() : [])
    .filter((v) => v.lang && (v.lang.toLowerCase().startsWith('vi') || /viet/i.test(v.name)))
    .map((v) => ({ name: v.name, lang: v.lang, voiceURI: v.voiceURI }));

  const map = new Map();
  for (const v of [...tabVoices, ...localVoices]) {
    if (!map.has(v.voiceURI)) map.set(v.voiceURI, v);
  }
  const voices = Array.from(map.values());
  const signature = voices.map((v) => `${v.voiceURI}|${v.name}|${v.lang}`).join('\n');

  if (signature === lastVoiceSignature && els.speechVoiceUri.options?.length > 0) {
    if (document.activeElement !== els.speechVoiceUri && voices.length > 0) {
      els.speechVoiceUri.value = currentSettings.speechVoiceUri || '';
    }
    return;
  }
  lastVoiceSignature = signature;

  els.speechVoiceUri.replaceChildren();
  if (voices.length === 0) {
    els.speechVoiceUri.add(new Option('Không tìm thấy giọng tiếng Việt trên máy', ''));
    els.speechVoiceHint.textContent =
      'Không tìm thấy giọng tiếng Việt. Hãy chọn Google TTS.';
  } else {
    els.speechVoiceUri.add(new Option('Tự chọn giọng tiếng Việt', ''));
    for (const v of voices) {
      els.speechVoiceUri.add(new Option(`${v.name} (${v.lang})`, v.voiceURI));
    }
    els.speechVoiceUri.value = currentSettings.speechVoiceUri || '';
    els.speechVoiceHint.textContent = `Tìm thấy ${voices.length} giọng tiếng Việt.`;
  }
}

function chooseDefaultGeminiModel(options, savedId) {
  if (!options.length) return '';
  if (savedId && options.some((m) => m.id === savedId)) return savedId;
  if (options.some((m) => m.id === 'gemini-3.1-flash-lite')) return 'gemini-3.1-flash-lite';
  const sortedNewest = [...options].sort((a, b) => b.id.localeCompare(a.id, 'en', { numeric: true }));
  const flashLite = sortedNewest.find((m) => /flash-lite/i.test(m.id));
  if (flashLite) return flashLite.id;
  const flash = sortedNewest.find((m) => /flash/i.test(m.id));
  if (flash) return flash.id;
  return sortedNewest[0].id;
}

function cloudOrigins() {
  return ['https://' + cloudSources[selectedProvider].host + '/*'];
}

function updateCloudControls() {
  const source = cloudSources[selectedProvider];
  const gemini = selectedProvider === 'gemini';
  const workers = selectedProvider === 'cloudflare';
  const editing = Boolean(els.geminiKey.value.trim()) ||
    (workers && els.cloudflareAccount.value.trim() !== savedAccount);
  const blocked = editing || cloudBusy || !hasCloudKey || !hasCloudPerm;
  els.cloudProvider.disabled = cloudBusy || starting;
  els.cloudflareAccount.disabled = cloudBusy;
  els.cloudflareWrap.hidden = !workers || !hasCloudPerm;
  byId('apiCredentials').hidden = !hasCloudPerm && !hasCloudKey;

  els.cloudKeyLink.href = source.keys;
  els.cloudHost.textContent = source.host;
  els.grantGeminiPerm.textContent = grantLabel.replace('Gemini', source.name);
  els.grantGeminiPerm.disabled = cloudBusy;
  els.geminiKey.disabled = cloudBusy || !hasCloudPerm;
  els.geminiKey.placeholder = hasCloudKey ? 'Đã lưu khóa API' : 'Dán khóa API tại đây';
  els.forgetGemini.disabled = cloudBusy || !hasCloudKey;
  els.refreshGemini.disabled = cloudBusy || !hasCloudPerm;
  els.refreshGemini.textContent = hasCloudKey && !editing ? 'Làm mới' : 'Xem danh sách';
  for (const [, select] of cloudActions) {
    select.disabled = blocked || !select.options[select.options.length - 1]?.value;
  }
  els.forgetGemini.hidden = !hasCloudKey;
  updateTranslation();
  const audio = cloudModels.find(m => m.id === els.geminiAudioModel.value);
  els.geminiAudioHint.hidden = !gemini || audio?.audio !== 'unknown';
  els.geminiAudioHint.textContent = 'Google chưa xác nhận mô hình này có thể nhận âm thanh.';
}

async function restoreCloudModels() {
  const id = selectedProvider;
  const [session, saved] = await Promise.all([
    chrome.storage.session.get([id + 'Key', id + 'Models', id + 'Account']),
    chrome.storage.local.get([id + 'CaptionModel', 'geminiAudioModel'])
  ]);
  hasCloudKey = Boolean(session[id + 'Key']);
  cloudModels = hasCloudKey ? session[id + 'Models'] || [] : [];
  savedAccount = session[id + 'Account'] || '';
  els.cloudflareAccount.value = savedAccount;
  for (const select of [els.geminiCaptionModel, els.geminiAudioModel]) {
    const audio = select === els.geminiAudioModel;
    select.replaceChildren();
    if (audio && id !== 'gemini') continue;
    const options = cloudModels.filter(m => !audio || m.audio !== 'no');
    if (audio) options.sort((a, b) => Number(b.audio === 'yes') - Number(a.audio === 'yes'));
    if (!options.length) {
      select.add(new Option(cloudModels.length ? 'Không có mô hình nhận âm thanh' : 'Chưa tải danh sách', ''));
      continue;
    }
    const last = saved[audio ? 'geminiAudioModel' : id + 'CaptionModel'];
    // Avoid selecting an arbitrary paid model when a saved model disappears.
    const chosen = id === 'gemini' ? chooseDefaultGeminiModel(options, last)
      : options.find(m => m.id === last)?.id || options.find(m => m.id.endsWith(':free'))?.id;
    if (!chosen) select.add(new Option('Chọn mô hình', ''));
    for (const m of options) {
      const option = new Option(m.id, m.id);
      option.title = m.name;
      select.add(option);
    }
    select.value = chosen || '';
  }
}

async function switchProvider(id) {
  cloudBusy = true;
  selectedProvider = Object.hasOwn(cloudSources, id) ? id : 'gemini';
  els.cloudProvider.value = selectedProvider;
  els.geminiKey.value = '';
  els.geminiStatus.textContent = '';
  hasCloudPerm = false;
  updateCloudControls();
  try {
    await Promise.all([restoreCloudModels(), refreshPermissionBanners()]);
  } finally {
    cloudBusy = false;
    updateCloudControls();
  }
}

async function stopCloudTabs(provider) {
  const tabs = await chrome.tabs.query({ url: 'https://www.youtube.com/*' });
  await Promise.allSettled(tabs.map(tab => chrome.tabs.sendMessage(tab.id, { type: 'STOP_CLOUD', provider })));
}

async function allowProvider() {
  hasCloudPerm = await ensureOriginPermission(cloudOrigins());
  els.geminiPermBanner.hidden = hasCloudPerm;
  if (!hasCloudPerm) els.geminiStatus.textContent = 'Cho phép kết nối với ' + cloudSources[selectedProvider].host;
  return hasCloudPerm;
}

async function loadCloudModels() {
  if (cloudBusy) return;
  const id = selectedProvider;
  const account = els.cloudflareAccount.value.trim();
  if (id === 'cloudflare' && !/^[a-f0-9]{32}$/i.test(account)) {
    els.geminiStatus.textContent = 'Nhập mã tài khoản Cloudflare gồm 32 ký tự.';
    els.cloudflareAccount.focus();
    return;
  }
  const typedKey = els.geminiKey.value.trim();
  if (!typedKey && !hasCloudKey) {
    els.geminiStatus.textContent = 'Nhập khóa API của ' + cloudSources[id].name;
    els.geminiKey.focus();
    return;
  }
  cloudBusy = true;
  updateCloudControls();
  els.geminiStatus.textContent = 'Đang kết nối với ' + cloudSources[id].name + '…';
  try {
    if (!(await allowProvider())) return;
    const oldKey = (await chrome.storage.session.get(id + 'Key'))[id + 'Key'];
    const key = typedKey || oldKey;
    const type = id === 'gemini' ? 'LIST_GEMINI_MODELS' : 'LIST_CLOUD_MODELS';
    const result = await chrome.runtime.sendMessage({ type, engine: id, key, account });
    if (!result?.ok) {
      els.geminiStatus.textContent = uiError(result?.error || 'Không lấy được danh sách mô hình.');
      return;
    }
    if (oldKey && (key !== oldKey || account !== savedAccount)) await stopCloudTabs(id);
    const patch = { [id + 'Key']: key, [id + 'Models']: result.models };
    if (id === 'cloudflare') patch.cloudflareAccount = account;
    await chrome.storage.session.set(patch);
    els.geminiKey.value = '';
    await restoreCloudModels();
    els.geminiStatus.textContent = cloudSources[id].name + ' · ' + result.models.length + ' mô hình';
  } catch {
    els.geminiStatus.textContent = 'Không lấy được danh sách mô hình. Kiểm tra quyền kết nối và thử lại.';
  } finally {
    cloudBusy = false;
    updateCloudControls();
  }
}

async function startCloud(mode) {
  const tabId = activeTabId;
  const videoId = activeVideoId;
  const provider = selectedProvider;
  const model = mode === 'audio' ? els.geminiAudioModel.value : els.geminiCaptionModel.value;
  if (!tabId || !videoId || !model || cloudBusy || (mode === 'audio' && provider !== 'gemini')) return;
  cloudBusy = true;
  updateCloudControls();
  els.geminiStatus.textContent = '';
  try {
    if (!(await allowProvider())) return;
    const type = provider === 'gemini' ? 'START_GEMINI' : 'START_CLOUD';
    const result = await chrome.tabs.sendMessage(tabId, { type, provider, mode, model, videoId });
    if (!result?.ok) els.geminiStatus.textContent = uiError(result?.error || 'Hãy mở video YouTube trước.');
  } catch {
    els.geminiStatus.textContent = 'Tải lại tab YouTube rồi thử lại.';
  } finally {
    cloudBusy = false;
    updateCloudControls();
  }
}

function reloadSource() {
  if (activeCloudProvider && activeCloudProvider !== 'gemini') return activeCloudProvider;
  return activeCloudMode || (whisperReadyInTab ? 'whisper' : '');
}

function updateReloadButton() {
  const provider = currentSettings.translationEngine === 'ollama' ? 'Ollama' : 'Google Dịch';
  els.reloadBtn.textContent = reloadSource() ? `${reloadLabel} → ${provider}` : reloadLabel;
}

async function startTranslation() {
  if (starting || !activeTabId || !activeVideoId || els.toggleBtn.disabled) return;
  const tab = activeTabId;
  const videoId = activeVideoId;
  const mode = inputMode.value;
  const model = localModel.value;
  const message = byId('actionMessage');
  message.textContent = '';
  starting = true;
  updateTranslation();
  try {
    if (source === 'cloud') return await startCloud(mode);
    const local = source === 'ollama';
    if (local || mode === 'audio') {
      const ok = local && model !== localInfo?.selectedModel
        ? await modelCommand('select', { model })
        : await checkLocal(local ? 'ollama' : 'whisper');
      if (!ok || (local && localInfo?.selectedModel !== model) || (mode === 'audio' && !localInfo?.whisper)) {
        message.textContent = 'Kiểm tra VietDub AI và mô hình đã chọn.';
        return;
      }
    }
    if (tab !== activeTabId || videoId !== activeVideoId) throw new Error();
    // Keep the default for Alt+V and automatic playback limited to Google and Ollama.
    if (activeSource) await chrome.tabs.sendMessage(tab, { type: 'TOGGLE_DUB', force: false });
    if (source !== currentSettings.translationEngine) {
      await chrome.storage.sync.set({ translationEngine: source });
      currentSettings.translationEngine = source;
    }
    const request = mode === 'audio' ? { type: 'START_WHISPER', videoId }
      : { type: 'RELOAD_SUBS', videoId, engine: source, from: '', confirmed: false };
    const result = await chrome.tabs.sendMessage(tab, request);
    if (!result?.ok) message.textContent = uiError(result?.error || 'Video hoặc nguồn dịch đã thay đổi. Hãy thử lại.');
  } catch {
    message.textContent = 'Không thể bật thuyết minh. Kiểm tra kết nối và tải lại tab YouTube.';
  } finally {
    starting = false;
    updateCloudControls();
    queryActiveTabStatus();
  }
}

function renderStatus(status) {
  activeVideoId = status?.ok ? status.videoId : null;
  const running = Boolean(activeVideoId && status.enabled);
  whisperReadyInTab = Boolean(running && status.whisper);
  activeCloudMode = running ? status.cloudMode || status.geminiMode || '' : '';
  activeCloudProvider = activeCloudMode ? status.cloudProvider || 'gemini' : '';
  activeSource = running ? activeCloudMode ? 'cloud' : status.translationEngine || currentSettings.translationEngine : '';
  activeModel = status?.cloudModel || status?.geminiModel || '';
  if (initialVideo) {
    initialVideo = false;
    if (activeCloudProvider && activeCloudProvider !== selectedProvider) switchProvider(activeCloudProvider);
    chooseSource(activeSource || currentSettings.translationEngine, whisperReadyInTab ? 'audio' : activeCloudMode || 'captions');
  }
  byId('stopDub').hidden = !running;
  byId('shortcut').hidden = running;
  els.statusActions.hidden = !running && !status?.loadError;
  els.reloadBtn.hidden = !running;
  els.modeBadge.hidden = !running;
  const provider = activeCloudProvider ? cloudSources[activeCloudProvider].name
    : activeSource === 'ollama' ? modelName(localInfo?.selectedModel) : 'Google Dịch';
  els.modeBadge.textContent = whisperReadyInTab ? 'Whisper · ' + provider
    : provider + (activeCloudMode === 'audio' ? ' · Âm thanh 5 giây' : ' · Phụ đề');
  let state = running ? 'active' : 'idle';
  let title = !status?.ok ? 'Mở video YouTube hoặc tải lại tab' : !activeVideoId ? 'Chọn một video YouTube'
    : running ? 'Đang thuyết minh' : 'Chưa bật thuyết minh';
  let meta = activeModel || (whisperReadyInTab ? 'Đang nhận dạng lời thoại tiếng Anh' :
    `Đã dịch ${status?.translatedCount || 0}/${status?.cueCount || 0} đoạn phụ đề`);
  if (status?.isLoadingSubs) {
    state = 'loading';
    title = 'Đang tải phụ đề…';
    meta = activeModel;
  } else if (status?.retryingTranslation || status?.ttsWarning) {
    state = 'warn';
    if (status.retryingTranslation) title = 'Đang thử dịch lại…';
    meta = uiError(status.ttsWarning || status.loadError || 'Một số đoạn chưa dịch được.');
  } else if (status?.loadError) {
    state = 'error';
    title = 'Không thể thuyết minh';
    meta = uiError(status.loadError);
  }
  els.statusCard.dataset.state = state;
  if (els.statusTitle.textContent !== title) els.statusTitle.textContent = title;
  els.statusMeta.textContent = meta;
  updateReloadButton();
  updateCloudControls();
  if (Array.isArray(status?.viVoices)) populateSpeechVoices(status.viVoices);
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
      if (chrome.runtime.lastError) renderStatus(null);
      else renderStatus(res);
    });
  });
}

function bindEvents() {
  for (const btn of els.tabBtns) {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.tab);
      if (btn.dataset.tab === 'basic' && source === 'ollama') checkLocal(null, true);
    });
  }

  els.toggleBtn.addEventListener('click', startTranslation);
  byId('stopDub').addEventListener('click', () => {
    if (activeTabId) chrome.tabs.sendMessage(activeTabId, { type: 'TOGGLE_DUB', force: false }, queryActiveTabStatus);
  });
  for (const button of sourceButtons) {
    button.addEventListener('click', () => {
      if (source !== button.dataset.source) chooseSource(button.dataset.source);
    });
  }
  inputMode.addEventListener('change', () => chooseSource(source, inputMode.value));

  els.reloadBtn.addEventListener('click', () => {
    if (!activeTabId || !activeVideoId) return;
    const from = reloadSource();
    if (from && !window.confirm(`Dừng ${els.modeBadge.textContent} và tải lại phụ đề bằng ${currentSettings.translationEngine === 'ollama' ? 'Ollama' : 'Google Dịch'}?`)) return;
    chrome.tabs.sendMessage(activeTabId, {
      type: 'RELOAD_SUBS', videoId: activeVideoId, from,
      engine: from ? currentSettings.translationEngine : activeSource, confirmed: Boolean(from)
    }, queryActiveTabStatus);
  });

  els.ttsEngine.addEventListener('change', () => {
    saveSetting({ ttsEngine: els.ttsEngine.value });
    updateSpeechVoiceVisibility();
  });

  els.cloudProvider.addEventListener('change', () => {
    const id = els.cloudProvider.value;
    inputMode.value = 'captions';
    chrome.storage.local.set({ cloudProvider: id });
    switchProvider(id);
  });
  els.grantGeminiPerm.addEventListener('click', async () => {
    cloudBusy = true;
    updateCloudControls();
    try { await allowProvider(); } finally {
      cloudBusy = false;
      updateCloudControls();
    }
  });
  els.grantLocalPerm.addEventListener('click', async () => {
    await ensureOriginPermission(localOrigins);
    await refreshPermissionBanners();
    await checkLocal(null, true);
  });

  els.refreshGemini.addEventListener('click', loadCloudModels);
  els.cloudflareAccount.addEventListener('input', updateCloudControls);
  els.geminiKey.addEventListener('input', event => {
    updateCloudControls();
    if (event.inputType === 'insertFromPaste' && hasCloudPerm) loadCloudModels();
    else els.geminiStatus.textContent = els.geminiKey.value ? 'Nhấn Enter để lấy danh sách mô hình.' : '';
  });
  els.geminiKey.addEventListener('keydown', event => {
    if (event.key === 'Enter') loadCloudModels();
  });
  for (const [mode, select] of cloudActions) {
    select.addEventListener('change', () => {
      const key = mode === 'audio' ? 'geminiAudioModel' : selectedProvider + 'CaptionModel';
      chrome.storage.local.set({ [key]: select.value });
      updateCloudControls();
    });
  }
  els.forgetGemini.addEventListener('click', async () => {
    const id = selectedProvider;
    cloudBusy = true;
    updateCloudControls();
    try {
      await chrome.storage.session.remove([id + 'Key', id + 'Models', id + 'Account']);
      els.geminiKey.value = '';
      await stopCloudTabs(id);
      await restoreCloudModels();
      els.geminiStatus.textContent = cloudSources[id].name + ' · Đã xóa khóa trong phiên.';
      queryActiveTabStatus();
    } finally {
      cloudBusy = false;
      updateCloudControls();
    }
  });

  els.checkLocal.addEventListener('click', () => checkLocal());
  els.startLocal.addEventListener('click', () => checkLocal(null, false, true));
  byId('checkWhisper').addEventListener('click', () => checkLocal('whisper'));
  modelList?.addEventListener('change', updateDownloadButton);
  downloadButton?.addEventListener('click', () => {
    const models = checkedModels().map(box => box.value);
    if (models.length) modelCommand('download', { models });
  });
  localModel.addEventListener('change', () => {
    pendingModel = localModel.value;
    updateTranslation();
  });

  els.speechVoiceUri.addEventListener('change', () => {
    saveSetting({ speechVoiceUri: els.speechVoiceUri.value });
  });

  els.voiceVolume.addEventListener('input', () => {
    saveSettingDebounced({ voiceVolume: Number(els.voiceVolume.value) / 100 });
    updateSliderLabels();
  });
  els.voiceVolume.addEventListener('change', flushPendingSettings);

  els.originalVolume.addEventListener('input', () => {
    saveSettingDebounced({ originalVolume: Number(els.originalVolume.value) / 100 });
    updateSliderLabels();
  });
  els.originalVolume.addEventListener('change', flushPendingSettings);

  els.autoDuck.addEventListener('change', () => {
    saveSetting({ autoDuck: els.autoDuck.checked });
  });

  for (const btn of els.subtitleSegBtns) {
    btn.addEventListener('click', () => {
      saveSetting({ subtitleMode: btn.dataset.value });
      updateSubtitleModeUI();
    });
  }

  function resizeSubtitles(delta) {
    const slider = els.subtitleFontSize;
    const size = Math.max(Number(slider.min), Math.min(Number(slider.max), Number(slider.value) + delta));
    slider.value = String(size);
    saveSettingDebounced({ subtitleFontSize: size });
    updateSliderLabels();
  }
  els.subtitleSmaller.addEventListener('click', () => resizeSubtitles(-1));
  els.subtitleLarger.addEventListener('click', () => resizeSubtitles(1));
  els.subtitleFontSize.addEventListener('input', () => resizeSubtitles(0));
  els.subtitleFontSize.addEventListener('change', flushPendingSettings);

  els.baseRate.addEventListener('input', () => {
    const val = Number(els.baseRate.value);
    const patch = { baseRate: val };
    if (val > currentSettings.maxAutoRate) {
      patch.maxAutoRate = val;
      els.maxAutoRate.value = String(val);
    }
    saveSettingDebounced(patch);
    updateSliderLabels();
  });
  els.baseRate.addEventListener('change', flushPendingSettings);

  els.maxAutoRate.addEventListener('input', () => {
    const val = Number(els.maxAutoRate.value);
    const patch = { maxAutoRate: val };
    if (val < currentSettings.baseRate) {
      patch.baseRate = val;
      els.baseRate.value = String(val);
    }
    saveSettingDebounced(patch);
    updateSliderLabels();
  });
  els.maxAutoRate.addEventListener('change', flushPendingSettings);

  els.autoEnable.addEventListener('change', () => {
    saveSetting({ autoEnable: els.autoEnable.checked });
  });

  window.addEventListener('pagehide', flushPendingSettings);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPendingSettings();
  });
}

function init() {
  const ready = chrome.storage.local.get('cloudProvider').then(saved => switchProvider(saved.cloudProvider));
  chrome.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
    currentSettings = { ...DEFAULT_SETTINGS, ...stored };
    if (currentSettings.ttsEngine !== 'speech') currentSettings.ttsEngine = DEFAULT_SETTINGS.ttsEngine;

    source = currentSettings.translationEngine;
    els.ttsEngine.value = currentSettings.ttsEngine;
    els.voiceVolume.value = String(Math.round(currentSettings.voiceVolume * 100));
    els.originalVolume.value = String(Math.round(currentSettings.originalVolume * 100));
    els.autoDuck.checked = Boolean(currentSettings.autoDuck);
    els.baseRate.value = String(currentSettings.baseRate);
    els.maxAutoRate.value = String(currentSettings.maxAutoRate);
    els.subtitleFontSize.value = String(currentSettings.subtitleFontSize);
    els.autoEnable.checked = Boolean(currentSettings.autoEnable);

    updateSliderLabels();
    updateSubtitleModeUI();
    updateSpeechVoiceVisibility();
    populateSpeechVoices();
    ready.then(queryActiveTabStatus);
  });

  if (window.speechSynthesis) {
    window.speechSynthesis.onvoiceschanged = () => populateSpeechVoices();
  }

  bindEvents();
  setInterval(queryActiveTabStatus, 1200);
}

init();
