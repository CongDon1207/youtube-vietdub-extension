const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const vm = require('node:vm');

function localPopup(app) {
  const els = {};
  for (const id of ['ollamaBadge', 'whisperBadge', 'startLocal', 'checkLocal', 'checkWhisper',
    'localStatus', 'localPermBanner', 'modelManager']) {
    els[id] = { dataset: {}, hidden: true };
  }
  const byId = id => els[id];
  const context = vm.createContext({
    document: { getElementById: byId }, byId, els, clearTimeout,
    chrome: { runtime: { sendMessage: msg => app.localMessage(msg.type) } },
    source: 'ollama', localBusy: false, hasLocalPerm: true, localOrigins: [],
    ensureOriginPermission: async () => true, updateTranslation() {}
  });
  for (const file of ['local-errors.js', 'popup-local.js']) {
    vm.runInContext(readFileSync(join(__dirname, '..', file), 'utf8'), context, { filename: file });
  }
  return { els, start: () => context.checkLocal(null, false, true) };
}

module.exports = function registerLocalTests({ setup, settle }) {
  test('Windows host accepts only framed start objects before checking setup', {
    skip: process.platform !== 'win32'
  }, t => {
    const project = resolve(__dirname, '..').replace(/^[a-z]/, drive => drive.toUpperCase());
    const id = createHash('sha256').update(project, 'utf16le').digest('hex').slice(0, 32)
      .replace(/./g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
    const script = [
      'function Test-Path { return $false }',
      "function Start-Process { throw 'Unexpected launch' }",
      "& .\\local-ai\\ChromeHost.ps1 -Origin 'chrome-extension://" + id + "/'"
    ].join('\n');
    function request(json, length = Buffer.byteLength(json)) {
      const header = Buffer.alloc(4);
      header.writeUInt32LE(length);
      const result = spawnSync('pwsh.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
          cwd: project, input: Buffer.concat([header, Buffer.from(json)]), windowsHide: true, timeout: 10000
        });
      if (result.error?.code === 'ENOENT') return null;
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr.toString());
      assert.equal(result.stdout.readUInt32LE(), result.stdout.length - 4);
      return JSON.parse(result.stdout.toString('utf8', 4)).status;
    }
    const valid = request('{"action":"start"}');
    if (valid === null) return t.skip('PowerShell Core unavailable');
    assert.equal(valid, 'setup');
    assert.equal(request('"start"'), 'invalid');
    assert.equal(request('{"action":"stop"}'), 'invalid');
    assert.equal(request('{"action":"start","args":"extra"}'), 'invalid');
    assert.equal(request('{"action":"start"}', 19), 'invalid');
    assert.equal(request('', 65536), 'invalid');
  });

  test('Only a permitted popup can start local AI, and existing services are reused', async () => {
    let launches = 0;
    const nativeStart = () => { launches++; };
    const app = setup({ nativeStart, localHealth: () => Response.json({ ollamaOnline: true }) });
    assert.equal(await app.localMessage('START_LOCAL', 'https://www.youtube.com/watch?v=A'), null);
    assert.equal(app.localCalls.length, 0);
    const denied = setup({ nativeStart, cloudPermission: false });
    assert.equal((await denied.localMessage('START_LOCAL')).reason, 'permission');
    assert.equal((await app.localMessage('START_LOCAL')).ollamaOnline, true);
    assert.equal(launches, 0);
  });

  test('A new popup and duplicate clicks share one launch until the health check succeeds', async () => {
    const calls = [];
    let checks = 0;
    const app = setup({
      nativeStart: async (host, message) => {
        if (!message || typeof message !== 'object' || Array.isArray(message)) {
          throw new TypeError('No matching signature.');
        }
        calls.push([host, JSON.stringify(message)]);
        return { status: 'started' };
      },
      localHealth() {
        if (++checks < 3) throw new TypeError('Failed to fetch');
        return Response.json({ ollamaOnline: true, whisper: true, selectedModel: 'qwen' });
      }
    });
    const first = app.localMessage('START_LOCAL');
    const second = app.localMessage('START_LOCAL');
    await settle();
    assert.deepEqual(calls, [['com.vietdub.launcher', '{"action":"start"}']]);
    const reopened = app.localMessage('LOCAL_STATUS');
    app.fire(1000);
    await settle();
    app.fire(1000);
    for (const response of await Promise.all([first, second, reopened])) {
      assert.equal(response.ok, true);
      assert.equal(response.selectedModel, 'qwen');
    }
    assert.equal(checks, 3);
    assert.equal((await app.localMessage('START_LOCAL')).ok, true);
    assert.equal(calls.length, 1);
  });

  test('Rapid clicks in the same popup disable the button until startup finishes', async () => {
    let launches = 0;
    const app = setup({
      nativeStart() {
        launches++;
        return { status: 'started' };
      },
      localHealth() {
        if (!launches) throw new TypeError('Failed to fetch');
        return Response.json({ ollamaOnline: true, ollama: true, whisper: true });
      }
    });
    const popup = localPopup(app);
    const first = popup.start();
    assert.equal(popup.els.startLocal.disabled, true);
    assert.equal(await popup.start(), false);
    await settle();
    assert.equal(await popup.start(), false);
    assert.equal(launches, 1);
    app.fire(1000);
    assert.equal(await first, true);
    assert.equal(popup.els.startLocal.hidden, true);
    assert.equal(popup.els.ollamaBadge.dataset.state, 'ready');
    assert.equal(launches, 1);
  });

  test('Local startup reports missing registration and permits another attempt', async () => {
    let calls = 0;
    const app = setup({ offline: true, nativeStart() {
      if (++calls === 1) throw new Error('Native host unavailable');
      return { status: 'setup' };
    } });
    assert.equal((await app.localMessage('START_LOCAL')).reason, 'registration');
    assert.equal((await app.localMessage('START_LOCAL')).reason, 'setup');
    assert.equal(calls, 2);
  });

  test('Popup preserves Chrome errors and only suggests registration for a missing host', async () => {
    for (const message of [
      'Native host has exited.',
      'Access to the specified native messaging host is forbidden.',
      'Error when communicating with the native messaging host. <detail>',
      'Specified native messaging host not found.'
    ]) {
      const app = setup({ offline: true, nativeStart: async () => { throw new Error(message); } });
      const popup = localPopup(app);
      await popup.start();
      const { localStatus, ollamaBadge, whisperBadge, startLocal } = popup.els;
      assert.ok(localStatus.textContent.includes(message));
      assert.match(localStatus.textContent, /Chrome Native Messaging/);
      assert.equal(localStatus.textContent.includes('Setup-VietDub-AI.cmd'), message.endsWith('not found.'));
      assert.equal(ollamaBadge.dataset.state, 'unknown');
      assert.equal(whisperBadge.dataset.state, 'unknown');
      assert.equal(startLocal.disabled, false);
      assert.equal(startLocal.hidden, false);
    }
  });

  test('Popup replaces a bridge error with the actual Ollama and Whisper states on retry', async () => {
    let online = false;
    const app = setup({
      localHealth() {
        if (!online) throw new TypeError('Failed to fetch');
        return Response.json({ ollamaOnline: false, whisper: true, models: [] });
      },
      nativeStart() { throw new Error('Native host has exited.'); }
    });
    const popup = localPopup(app);
    await popup.start();
    assert.match(popup.els.localStatus.textContent, /Native host has exited/);
    online = true;
    await popup.start();
    assert.equal(popup.els.ollamaBadge.dataset.state, 'missing');
    assert.equal(popup.els.whisperBadge.dataset.state, 'ready');
    assert.doesNotMatch(popup.els.localStatus.textContent, /Native|Setup/);
  });

  test('A shortcut and popup share startup and retry the local translation once', async () => {
    let running = false;
    let launches = 0;
    const app = setup({
      translationEngine: 'ollama',
      localTask() {
        if (!running) throw new TypeError('Failed to fetch');
        return Response.json({ translations: ['Xin chào'] });
      },
      localHealth() {
        if (!running) throw new TypeError('Failed to fetch');
        return Response.json({ ollamaOnline: true, ollama: true, whisper: true });
      },
      nativeStart() {
        launches++;
        return { status: 'started' };
      }
    });
    app.toggle();
    await settle();
    const popup = app.localMessage('START_LOCAL');
    running = true;
    app.fire(1000);
    assert.equal((await popup).ok, true);
    await settle();
    assert.equal(app.status().translatedCount, 1);
    assert.equal(launches, 1);
    assert.deepEqual(app.localCalls.map(c => c.path), ['/translate', '/health', '/health', '/translate']);
  });

  test('An HTTP failure never starts a second service or repeats the request', async () => {
    let launches = 0;
    const app = setup({
      translationEngine: 'ollama',
      nativeStart() { launches++; },
      localTask: () => new Response(null, { status: 503 })
    });
    app.toggle();
    await settle();
    assert.equal(launches, 0);
    assert.deepEqual(app.localCalls.map(c => c.path), ['/translate']);
    assert.deepEqual(app.queries, []);
  });

  test('A failed launcher reports the error and permits a fresh check', async () => {
    const app = setup({ offline: true, nativeStart: () => ({ status: 'failed' }) });
    const popup = localPopup(app);
    await popup.start();
    assert.match(popup.els.localStatus.textContent, /VietDub launcher/);
    assert.doesNotMatch(popup.els.localStatus.textContent, /Chrome|Ollama|Setup/);
    assert.equal(popup.els.ollamaBadge.dataset.state, 'unknown');
    assert.equal((await app.localMessage('START_LOCAL')).reason, 'launcher');
  });

  test('A stalled startup times out and a later request can try again', async () => {
    let launches = 0;
    const app = setup({ offline: true, nativeStart() {
      launches++;
      return { status: launches === 1 ? 'started' : 'failed' };
    } });
    const pending = app.localMessage('START_LOCAL');
    await settle();
    app.advance(45000);
    app.fire(1000);
    assert.equal((await pending).reason, 'timeout');
    assert.equal((await app.localMessage('START_LOCAL')).reason, 'launcher');
    assert.equal(launches, 2);
  });

  test('Whisper starts on demand even when no translation model is selected', async () => {
    let ready = false;
    const app = setup({
      direct: false,
      localTask() {
        if (!ready) throw new TypeError('Failed to fetch');
        return Response.json({ text: 'Hello' });
      },
      localHealth() {
        if (!ready) throw new TypeError('Failed to fetch');
        return Response.json({ whisper: true, ollamaOnline: true, ollama: false });
      },
      nativeStart() {
        ready = true;
        return { status: 'started' };
      }
    });
    app.whisper();
    app.fire(5000);
    await settle();
    app.fire(1000);
    await settle();
    assert.deepEqual(app.localCalls.map(c => c.path), ['/listen', '/health', '/health', '/listen']);
    assert.deepEqual(app.queries, ['Hello']);
  });
};
