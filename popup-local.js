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
  // Older running companions can still advertise retired models.
  if (Array.isArray(status?.models)) {
    const supported = ['translategemma:4b', 'hf.co/tencent/Hy-MT2-1.8B-GGUF:Q4_K_M',
      'hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M'];
    const models = status.models.filter(model => supported.includes(model.id));
    const selectedModel = models.some(model => model.id === status.selectedModel) ? status.selectedModel : '';
    status = { ...status, models, selectedModel };
  }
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

function postModelAction(action, body, timeout = 5000) {
  // Only the popup can issue management actions. No content script message routes here.
  return fetch('http://127.0.0.1:8765/' + action, {
    method: 'POST', redirect: 'error', credentials: 'omit', keepalive: true,
    headers: { 'X-VietDub': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(timeout)
  });
}

async function warmLocalModel() {
  const model = localModel?.value;
  if (!model || !hasLocalPerm || source !== 'ollama' || downloading ||
      !localInfo?.models?.some(m => m.installed && m.id === model)) return;
  try {
    await postModelAction('warm', { model }, 27000);
  } catch {
    // Playback can load the model normally if preloading fails.
  }
}

async function modelCommand(action, body) {
  if (modelAction || localBusy || !hasLocalPerm) return;
  modelAction = true;
  clearTimeout(modelTimer);
  localModel.disabled = downloadButton.disabled = true;
  let error = '';
  try {
    const response = await postModelAction(action, body);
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

function setServiceBadge(badge, ready, name, connected, unavailable) {
  if (typeof ready !== 'boolean') {
    badge.dataset.state = 'unknown';
    badge.textContent = name;
    return;
  }
  badge.dataset.state = ready ? 'ready' : 'missing';
  badge.textContent = ready ? connected : unavailable;
}

function setServiceBadges(status) {
  renderModels(status);
  setServiceBadge(els.ollamaBadge, status?.ollamaOnline ?? status?.ollama,
    'Ollama', 'Ollama đã kết nối', 'Ollama chưa kết nối');
  setServiceBadge(els.whisperBadge, status?.whisper,
    'Whisper', 'Whisper sẵn sàng', 'Whisper chưa sẵn sàng');
}

async function checkLocal(required, silent = false, launch = false) {
  if (localBusy || modelAction) return false;
  if (silent && !hasLocalPerm) return false;
  localBusy = true;
  els.checkLocal.disabled = byId('checkWhisper').disabled = els.startLocal.disabled = true;
  if (launch) els.startLocal.hidden = false;
  if (launch) els.startLocal.textContent = 'Đang khởi động…';
  if (!modelManager.hidden) {
    localModel.disabled = true;
    downloadButton.disabled = true;
  }
  if (!silent || launch) {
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
      setServiceBadges(null);
      els.startLocal.hidden = !hasLocalPerm;
      els.localStatus.textContent = localStartError(status?.reason, status?.nativeError);
      return false;
    }
    els.startLocal.hidden = true;
    setServiceBadges(status);
    if (launch && !required) warmLocalModel();
    if (source === 'ollama' && status.ollamaOnline === false) {
      els.localStatus.textContent = 'Khởi động lại VietDub-AI.cmd rồi kiểm tra kết nối.';
    } else if (required && !status[required]) {
      els.localStatus.textContent = required === 'whisper'
        ? 'Whisper chưa sẵn sàng. Mở VietDub-AI.cmd rồi kiểm tra lại.'
        : 'Mở VietDub-AI.cmd rồi chọn một mô hình đã cài.';
    } else {
      els.localStatus.textContent = status.models ? '' : 'Mở lại VietDub-AI.cmd để quản lý mô hình.';
    }
    return Boolean(required ? status[required] : (status.ollama || status.whisper));
  } catch (_e) {
    setServiceBadges(null);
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
