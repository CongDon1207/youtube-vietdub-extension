async function localRequest(path, body) {
  const audio = path === 'listen';
  const res = await fetch('http://127.0.0.1:8765/' + path, {
    method: 'POST', redirect: 'error', credentials: 'omit',
    headers: { 'X-VietDub': '1', 'Content-Type': audio ? 'audio/webm' : 'application/json' },
    body: audio ? Uint8Array.from(atob(body), c => c.charCodeAt(0)) : JSON.stringify(body),
    signal: AbortSignal.timeout(path === 'health' ? 4000 : 27000)
  }).catch(error => {
    if (error.name === 'TypeError') throw new LocalConnectionError();
    throw error;
  });
  if (!res.ok) throw new Error('VietDub AI HTTP ' + res.status);
  return res.json();
}

class LocalConnectionError extends Error {}

let localStartup = null;

function ensureLocalService() {
  localStartup ??= startLocalService()
    .catch(() => ({ ok: false, reason: 'failed' }))
    .finally(() => { localStartup = null; });
  return localStartup;
}

async function startLocalService() {
  const allowed = await chrome.permissions.contains({ origins: ['http://127.0.0.1/*'] });
  if (!allowed) return { ok: false, reason: 'permission' };
  const check = () => localRequest('health', {}).catch(error => {
    if (error instanceof LocalConnectionError) return null;
    throw error;
  });
  const existing = await check();
  if (existing) return { ...existing, ok: true };

  let reply;
  try {
    reply = await chrome.runtime.sendNativeMessage('com.vietdub.launcher', { action: 'start' });
  } catch (error) {
    const nativeError = typeof error === 'string' ? error : error?.message;
    const missing = /host.*not found|host.*unavailable/i.test(nativeError);
    return { ok: false, reason: missing ? 'registration' : 'native', nativeError };
  }
  if (reply?.status === 'setup') return { ok: false, reason: 'setup' };
  if (reply?.status !== 'started') return { ok: false, reason: 'launcher' };
  const deadline = Date.now() + 45000;
  do {
    await new Promise(resolve => setTimeout(resolve, 1000));
    const status = await check();
    if (status?.ollamaOnline != null || status?.whisper) return { ...status, ok: true };
  } while (Date.now() < deadline);
  return { ok: false, reason: 'timeout' };
}

async function runLocalTask(path, body) {
  // A successful request already proves readiness. Only retry a connection failure.
  try {
    return await localRequest(path, body);
  } catch (error) {
    if (!(error instanceof LocalConnectionError)) throw error;
  }
  const status = await ensureLocalService();
  // Keep Chrome's diagnostic in the popup, out of the YouTube tab.
  if (!status.ok) return { ok: false, reason: status.reason, error: localStartError(status.reason) };
  if (path === 'listen' && !status.whisper) return { ok: false, reason: 'setup', error: localStartError('setup') };
  if (path === 'translate' && !status.ollama) {
    return { ok: false, reason: 'model', error: status.ollamaOnline
      ? 'Chọn mô hình đã cài trong mục AI trên máy.'
      : 'Ollama chưa kết nối. Kiểm tra VietDub AI trên máy.' };
  }
  return localRequest(path, body);
}
