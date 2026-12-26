// Run with node --test (Node 22+). No network or browser profile is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const settle = () => new Promise(resolve => setImmediate(resolve));
const captionModel = 'gemini-3.1-flash-lite';
const audioModel = 'gemini-3.8-flash';

function setup({ volume = 0.45, autoEnable = false, direct = true, lang = 'en', secondCue = false,
  nativeStart, localHealth, directCaptionReply,
  translate = () => 'Xin chào', translateReply, delayAudio = false, captions, ttsEngine = 'google',
  cloudReply, cloudPermission = true, localOnly = false,
  chunks = ['audio'], chunkLengths, translationEngine = 'google', offline = false,
  originalVolume = 0.15, autoDuck = true, audioGraph = false, noTracks = false,
  ccButton = null, geminiKey = 'test-key', geminiReply, silent = false, listReply, ttsReply,
  geminiModels = [{ id: captionModel, audio: 'yes' }, { id: audioModel, audio: 'yes' }] } = {}) {
  const window = Object.assign(new EventTarget(), {
    location: new URL('https://www.youtube.com/watch?v=A')
  });
  const video = Object.assign(new EventTarget(), {
    volume, currentTime: 0, paused: false, playbackRate: 1, seeking: false
  });
  const overlay = {};
  const createClassList = () => {
    const classes = new Set();
    return {
      toggle(name, force) {
        const add = force === undefined ? !classes.has(name) : Boolean(force);
        if (add) classes.add(name);
        else classes.delete(name);
        return add;
      },
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name)
    };
  };
  const element = () => ({
    setAttribute(name, value) { this[name] = value; },
    classList: createClassList(),
    style: {}, appendChild(child) { overlay[child.id || child.className] = child; }, contains: () => true,
    set innerHTML(value) { this.value = value; }
  });
  const player = element();
  let playerButton;
  const controls = {
    querySelector: () => playerButton,
    insertBefore(button) { playerButton = button; }
  };
  let notifyClassChange;
  player.getPlayerResponse = () => {
    const videoId = window.location.searchParams.get('v');
    const baseUrl = direct ? 'https://www.youtube.com/api/timedtext?v=' + videoId + '&lang=' + lang : '';
    return {
      videoDetails: { videoId },
      captions: { playerCaptionsTracklistRenderer: { captionTracks: noTracks ? [] : [{ languageCode: lang, baseUrl }] } }
    };
  };
  const document = Object.assign(new EventTarget(), {
    getElementById: () => player,
    querySelector: q => {
      if (q.startsWith('video')) return video;
      if (q === '.ytp-right-controls') return controls;
      if (q === '.ytp-vietdub-btn') return playerButton;
      if (q === '.ytp-subtitles-button') return ccButton;
      return null;
    },
    createElement: tag => tag === 'button' ? Object.assign(new EventTarget(), element()) : element()
  });
  const timers = new Map();
  let timerId = 0;
  const schedule = (fn, ms, repeat = false) => {
    timers.set(++timerId, { fn, ms, repeat });
    return timerId;
  };
  function fire(ms) {
    for (const [id, timer] of [...timers]) {
      if (timer.ms !== ms || !timers.has(id)) continue;
      if (!timer.repeat) timers.delete(id);
      timer.fn();
    }
  }

  const queries = [], queryOptions = [], tts = [], plays = [], ttsRequests = [];
  const session = { geminiKey, geminiModels };
  const localCalls = [], tracks = [], geminiCalls = [], listCalls = [], graphState = { gains: [] };
  let storageChanged = null;
  video.captureStream = () => {
    const track = { readyState: 'live', stop() { this.readyState = 'ended'; } };
    tracks.push(track);
    return { getAudioTracks: () => [track], getTracks: () => [track] };
  };
  if (audioGraph) {
    window.AudioContext = class {
      constructor() { this.destination = {}; }
      resume() { return Promise.resolve(); }
      createMediaElementSource() { return { connect() {} }; }
      createGain() {
        const node = { gain: { value: 1 }, connect() {} };
        graphState.gains.push(node);
        return node;
      }
      createMediaStreamDestination() {
        const baseTrack = {
          readyState: 'live',
          clone() {
            const cloned = { readyState: 'live', stop() { this.readyState = 'ended'; } };
            tracks.push(cloned);
            return cloned;
          },
          stop() { this.readyState = 'ended'; }
        };
        return { stream: { getAudioTracks: () => [baseTrack], getTracks: () => [baseTrack] } };
      }
    };
  }
  const syncWrites = [];
  let releaseAudio, background, content, audio, install;
  async function fetch(input, options) {
    const url = typeof input === 'string' ? input : input?.url || input?.href || String(input);
    if (cloudReply && /^(openrouter\.ai|api\.(groq|deepseek|cloudflare)\.com)$/.test(new URL(url).hostname)) {
      return cloudReply(url, options);
    }
    if (url.startsWith('https://translate.google.com/translate_tts')) {
      ttsRequests.push({ url, options });
      return ttsReply();
    }
    if (url.startsWith('https://generativelanguage.googleapis.com/')) {
      if (!options.body) {
        listCalls.push({ url, headers: options.headers });
        return listReply(new URL(url).searchParams.get('pageToken'));
      }
      const body = JSON.parse(options.body);
      geminiCalls.push({ url, headers: options.headers, body, signal: options.signal });
      if (geminiReply) return geminiReply(body);
      const fields = body.generationConfig.responseJsonSchema.required;
      const result = fields.includes('original')
        ? { original: 'Hello', vietnamese: '[Nhạc] Xin chào!' }
        : Object.fromEntries(fields.reverse().map(key => [key, 'Dịch ' + key]));
      return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(result) }] } }] });
    }
    if (url.startsWith('http://127.0.0.1:8765/')) {
      const path = new URL(url).pathname;
      const data = path === '/listen' ? options.body : JSON.parse(options.body);
      localCalls.push({ path, data });
      if (path === '/health' && localHealth) return localHealth();
      if (offline) throw new Error('Offline');
      if (path === '/listen') return Response.json({ text: '[Music] Hello' });
      return Response.json({ translations: data.lines.map(line => 'Dịch ' + line) });
    }
    const params = new URL(url).searchParams;
    if (url.includes('/api/timedtext')) {
      if (directCaptionReply && params.get('fmt') === 'json3') return directCaptionReply(options);
      if (captions) return Response.json({ events: captions });
      const utf8 = params.get('tlang') || params.get('kind') ||
        ({ fr: 'Bonjour', vi: 'Xin chào', en: 'Hello' })[params.get('lang')];
      const events = [{ tStartMs: 0, dDurationMs: 5000, segs: [{ utf8 }] }];
      if (secondCue) events.push({ tStartMs: 6000, dDurationMs: 2000, segs: [{ utf8: 'Bye' }] });
      return Response.json({ events });
    }
    queries.push(params.get('q'));
    queryOptions.push(options);
    if (translateReply) return translateReply(params.get('q'), options);
    const value = await translate();
    return value === null ? new Response('', { status: 503 }) : Response.json([[[value]]]);
  }
  window.fetch = fetch;
  const chrome = {
    permissions: { contains: async () => cloudPermission },
    storage: {
      local: { setAccessLevel: async () => {} },
      session: { get: async () => session, set: async patch => Object.assign(session, patch) },
      sync: {
        get: (defaults, cb) => cb({ ...defaults, autoEnable, ttsEngine, translationEngine, originalVolume, autoDuck, localOnly }),
        set: patch => {
          syncWrites.push({ ...patch });
          if (patch.ttsEngine) ttsEngine = patch.ttsEngine;
        }
      },
      onChanged: { addListener(fn) { storageChanged = fn; } }
    },
    runtime: {
      sendNativeMessage: nativeStart,
      getURL: file => 'chrome-extension://example/' + file,
      onInstalled: { addListener(fn) { install = fn; } },
      onMessage: { addListener(fn) { background = fn; } },
      sendMessage(msg, cb) {
        if (msg.type !== 'FETCH_TTS' || ttsReply) return background(msg, {}, cb);
        tts.push(msg.text);
        releaseAudio = () => cb({ ok: true, chunks, chunkLengths });
        if (!delayAudio) releaseAudio();
      }
    }
  };
  let now = Date.now();
  const context = vm.createContext({
    importScripts: run,
    Date: { now: () => now, parse: Date.parse },
    window, document, fetch, chrome, URL, CustomEvent, AbortController, AbortSignal, btoa, atob, TextEncoder,
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(target) {
        assert.equal(target, player);
        notifyClassChange = this.callback;
      }
      disconnect() { notifyClassChange = null; }
    },
    OfflineAudioContext: class {
      async decodeAudioData() {
        return {
          numberOfChannels: 2, length: 2,
          getChannelData: i => silent ? [0, 0] : [i, -i]
        };
      }
    },
    MediaStream: class {
      constructor(streamTracks = []) { this._tracks = streamTracks; }
      getTracks() { return this._tracks; }
      getAudioTracks() { return this._tracks; }
    },
    MediaRecorder: class {
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        setImmediate(() => {
          this.ondataavailable({ data: new Blob(['clip']) });
          this.onstop();
        });
      }
    },
    XMLHttpRequest: class {},
    Audio: class {
      constructor() { audio = this; this.currentTime = 0; }
      pause() { this.paused = true; }
      load() {}
      removeAttribute() { this.src = ''; }
      async play() { this.paused = false; plays.push(this.src); }
    },
    setTimeout: schedule, setInterval: (fn, ms) => schedule(fn, ms, true),
    clearTimeout: id => timers.delete(id), clearInterval: id => timers.delete(id)
  });
  function run(file) {
    vm.runInContext(readFileSync(join(__dirname, '..', file), 'utf8'), context, { filename: file });
  }
  run('background.js');
  install();
  chrome.runtime.onMessage.addListener = fn => { content = fn; };
  run('page-bridge.js');
  run('content.js');
  function message(type, args) {
    let result;
    content({ type, ...args }, {}, res => { result = res; });
    return result;
  }
  return {
    video, player, queries, queryOptions, tts, plays, fire, overlay, localCalls, tracks, geminiCalls,
    ttsRequests, session, graphState, syncWrites,
    localMessage(type, url = chrome.runtime.getURL('popup.html')) {
      return new Promise(resolve => {
        if (!background({ type }, { url }, resolve)) resolve(null);
      });
    },
    emitSyncChange: changes => storageChanged?.(changes, 'sync'),
    translateBatch: (texts, sl = 'auto', tl = 'vi') =>
      new Promise(resolve => background({ type: 'TRANSLATE_BATCH', texts, sl, tl }, {}, resolve)),
    requestAudio: text => new Promise(resolve => background({ type: 'FETCH_TTS', text }, {}, resolve)),
    setVoice: (voice, videoId = 'A') => message('SET_GEMINI_VOICE', { voice, videoId }),
    listCalls,
    listModels: () => new Promise(resolve => background(
      { type: 'LIST_GEMINI_MODELS', key: geminiKey }, { url: chrome.runtime.getURL('popup.html') }, resolve
    )),
    gemini: (mode, videoId = 'A', model = mode === 'audio' ? audioModel : captionModel) =>
      message('START_GEMINI', { mode, videoId, model }),
    stopGemini: () => message('STOP_GEMINI'),
    startCloud: (provider, model, mode = 'captions') => message('START_CLOUD', { provider, model, mode, videoId: 'A' }),
    stopCloud: provider => message('STOP_CLOUD', { provider }),
    listCloud: (engine, key, account) => new Promise(resolve => background(
      { type: 'LIST_CLOUD_MODELS', engine, key, account }, { url: chrome.runtime.getURL('popup.html') }, resolve
    )),
    ttsEngine,
    whisper: (videoId = 'A') => message('START_WHISPER', { videoId }),
    reload: args => message('RELOAD_SUBS', args),
    get audio() { return audio; },
    setAd(showing) {
      player.classList.toggle('ad-showing', showing);
      notifyClassChange?.();
    },
    advance(ms) { now += ms; },
    status: () => message('GET_STATUS'),
    toggle: () => message('TOGGLE_DUB'),
    clickPlayer: () => playerButton.dispatchEvent(new Event('click')),
    releaseAudio: () => releaseAudio(),
    pause(paused) {
      video.paused = paused;
      video.dispatchEvent(new Event(paused ? 'pause' : 'play'));
    },
    navigate(id) {
      window.location.search = '?v=' + id;
      window.dispatchEvent(new Event('yt-navigate-finish'));
    },
    async capture(params) {
      await window.fetch('https://www.youtube.com/api/timedtext?v=A&' + params);
      await settle();
    },
    async captureUrl(params) {
      await window.fetch(new URL('https://www.youtube.com/api/timedtext?v=A&' + params));
      await settle();
    }
  };
}

const voiceTests = require('./gemini-tts');
voiceTests.registerVoiceTests({ setup, settle });
require('./playback-regressions')({ setup, settle });

test('Gemini list follows pages, filters incompatible endpoints and does not generate content', async () => {
  const entry = (id, extra = {}) => ({
    name: 'models/' + id, supportedGenerationMethods: ['generateContent'], ...extra
  });
  const app = setup({ listReply: token => Response.json(token ? {
    models: [entry(captionModel), entry('gemini-new', { inputModalities: ['TEXT', 'AUDIO'] }),
      entry('gemini-text-test', { inputModalities: ['TEXT'] }), entry('gemini-next')]
  } : {
    models: [entry(captionModel), entry('gemini-test-tts'), entry('gemini-4-live-translate'),
      entry('gemini-image-preview'), entry('gemini-special', { outputModalities: ['IMAGE'] }),
      entry('gemini-wrong', { supportedGenerationMethods: ['embedContent'] }), entry('gemini-bad/extra')],
    nextPageToken: 'next +/= token'
  }) });
  const result = await app.listModels();
  assert.equal(result.ok, true);
  assert.equal(app.listCalls.length, 2);
  assert.equal(new URL(app.listCalls[1].url).searchParams.get('pageToken'), 'next +/= token');
  for (const call of app.listCalls) {
    assert.equal(call.headers['x-goog-api-key'], 'test-key');
    assert.ok(!call.url.includes('test-key'));
  }
  assert.deepEqual(Object.fromEntries(result.models.map(m => [m.id, m.audio])), {
    [captionModel]: 'yes', 'gemini-new': 'yes', 'gemini-text-test': 'no', 'gemini-next': 'unknown'
  });
  assert.equal(app.geminiCalls.length, 0);
});

test('Gemini list reports invalid keys, empty results and repeated page tokens safely', async () => {
  for (const listReply of [
    () => new Response('secret server error', { status: 403 }),
    () => Response.json({}),
    () => Response.json({ nextPageToken: 'loop' })
  ]) {
    const app = setup({ listReply });
    const result = await app.listModels();
    assert.equal(result.ok, false);
    assert.ok(result.error && !result.error.includes('secret'));
    assert.ok(app.listCalls.length <= 2);
  }
});

test('Gemini refuses stale model IDs and text-only models for audio without fallback', async () => {
  for (const model of ['gemini-unavailable', captionModel]) {
    const app = setup({ geminiModels: [{ id: captionModel, audio: 'no' }] });
    app.gemini('audio', 'A', model);
    app.fire(5000);
    await settle();
    await settle();
    assert.ok(app.status().loadError);
    assert.equal(app.geminiCalls.length, 0);
    assert.equal(app.localCalls.length, 0);
  }
});

test('Gemini captions use a small context window, map keys to cues and never capture audio', async () => {
  const captions = Array.from({ length: 20 }, (_, i) => ({
    tStartMs: i * 3000, dDurationMs: 2800, segs: [{ utf8: 'Line ' + i + '.' }]
  }));
  const app = setup({ captions });
  assert.equal(app.gemini('captions', 'B').ok, false);
  assert.equal(app.gemini('captions').ok, true);
  await settle();
  assert.equal(app.geminiCalls.length, 1);
  const { body, headers, url } = app.geminiCalls[0];
  assert.ok(url.endsWith('/' + captionModel + ':generateContent'));
  assert.equal(app.status().geminiModel, captionModel);
  assert.equal(headers['x-goog-api-key'], 'test-key');
  assert.ok(!url.includes('test-key') && !JSON.stringify(body).includes('test-key'));
  const input = JSON.parse(body.contents[0].parts[0].text);
  assert.equal(input.lines.line0, 'Line 0.');
  assert.deepEqual(input.context.after, ['Line 8.', 'Line 9.']);
  assert.equal(app.status().translatedCount, 8);
  assert.equal(app.tts[0], 'Dịch line0');
  assert.equal(app.tracks.length, 0);
  assert.deepEqual(app.queries, []);
  app.navigate('B');
  app.fire(650);
  await settle();
  assert.equal(app.status().geminiMode, '');
  assert.equal(app.geminiCalls.length, 1);
});

test('Gemini reuses captions only on the current video and only for the same model and text', async () => {
  const captions = [{ tStartMs: 0, dDurationMs: 3000, segs: [{ utf8: 'Hello.' }] }];
  const app = setup({ captions });
  async function play(video, model, expectedCalls) {
    app.gemini('captions', video, model);
    await settle();
    assert.equal(app.status().translatedCount, 1);
    assert.equal(app.geminiCalls.length, expectedCalls);
    app.stopGemini();
  }
  await play('A', captionModel, 1);
  await play('A', captionModel, 1);
  await play('A', audioModel, 2);
  await play('A', captionModel, 2);
  captions[0].segs[0].utf8 = 'Changed.';
  await play('A', captionModel, 3);
  app.navigate('B');
  await play('B', captionModel, 4);
  app.navigate('A');
  await play('A', captionModel, 5);
});

test('A late Gemini response cannot repopulate the cache after navigation', async () => {
  let finish;
  const app = setup({ geminiReply: () => new Promise(resolve => { finish = resolve; }) });
  app.gemini('captions');
  await settle();
  app.navigate('B');
  finish(Response.json({ candidates: [{ content: { parts: [{ text: '{"line0":"Old"}' }] } }] }));
  await settle();
  app.gemini('captions', 'B');
  await settle();
  assert.equal(app.geminiCalls.length, 2);
  finish(Response.json({ candidates: [{ content: { parts: [{ text: '{"line0":"New"}' }] } }] }));
  await settle();
  assert.deepEqual(app.tts, ['New']);
});

test('Gemini keeps completed batches after an error and resumes with missing lines only', async () => {
  const captions = Array.from({ length: 16 }, (_, i) => ({
    tStartMs: i * 3000, dDurationMs: 2800, segs: [{ utf8: 'Line ' + i + '.' }]
  }));
  let calls = 0;
  const app = setup({ captions, geminiReply(body) {
    if (++calls === 2) return new Response('', { status: 503 });
    const text = JSON.stringify(JSON.parse(body.contents[0].parts[0].text).lines);
    return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
  } });
  app.gemini('captions');
  await settle();
  app.video.currentTime = 18;
  app.fire(140);
  await settle();
  assert.equal(app.status().enabled, false);
  app.video.currentTime = 0;
  app.gemini('captions');
  await settle();
  assert.equal(calls, 2);
  assert.equal(app.status().translatedCount, 8);
  app.video.currentTime = 18;
  app.fire(140);
  await settle();
  assert.equal(calls, 3);
  assert.equal(JSON.parse(app.geminiCalls[2].body.contents[0].parts[0].text).lines.line0, 'Line 8.');
  assert.equal(app.status().translatedCount, 16);
});

test('Gemini audio sends one mono WAV and speaks the direct translation without Whisper or Ollama', async () => {
  const app = setup({ direct: false, translationEngine: 'ollama' });
  app.gemini('audio');
  app.pause(true);
  await settle();
  assert.equal(app.geminiCalls.length, 0);
  app.pause(false);
  app.fire(5000);
  await settle();
  await settle();
  assert.equal(app.status().geminiMode, 'audio');
  assert.equal(app.status().geminiModel, audioModel);
  assert.ok(app.geminiCalls[0].url.endsWith('/' + audioModel + ':generateContent'));
  assert.equal(app.geminiCalls.length, 1);
  const clip = app.geminiCalls[0].body.contents[0].parts[1].inlineData;
  assert.equal(clip.mimeType, 'audio/wav');
  const wav = Buffer.from(clip.data, 'base64');
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readInt16LE(44), 16384);
  assert.deepEqual(app.tts, ['Xin chào!']);
  assert.deepEqual(app.queries, []);
  assert.deepEqual(app.localCalls, []);
  app.stopGemini();
  await settle();
  assert.equal(app.tracks.at(-1).readyState, 'ended');
  assert.equal(app.geminiCalls.length, 1);
});

test('Gemini skips silent clips and ignores a late response after switching videos', async () => {
  const quiet = setup({ silent: true });
  quiet.gemini('audio');
  quiet.fire(5000);
  await settle();
  assert.equal(quiet.geminiCalls.length, 0);
  let finish;
  const app = setup({ geminiReply: () => new Promise(resolve => { finish = resolve; }) });
  app.gemini('audio');
  app.fire(5000);
  await settle();
  app.navigate('B');
  finish(Response.json({ candidates: [{ content: { parts: [
    { text: JSON.stringify({ original: 'Old', vietnamese: 'Cũ' }) }
  ] } }] }));
  await settle();
  assert.deepEqual(app.tts, []);
  assert.equal(app.status().enabled, false);
});

for (const [name, options] of [
  ['missing key', { geminiKey: '' }],
  ['quota', { geminiReply: () => new Response('sensitive error', { status: 429 }) }],
  ['partial translation', { geminiReply: () => Response.json({ candidates: [{ content: { parts: [{ text: '{}' }] } }] }) }]
]) {
  test('Gemini stops with no fallback or repeated requests on ' + name, async () => {
    const app = setup(options);
    app.gemini('captions');
    await settle();
    app.advance(60000);
    app.fire(140);
    await settle();
    assert.ok(app.status().loadError);
    assert.equal(app.status().enabled, false);
    assert.ok(!app.status().loadError.includes('sensitive'));
    assert.equal(app.geminiCalls.length, name === 'missing key' ? 0 : 1);
    assert.deepEqual(app.queries, []);
    assert.deepEqual(app.localCalls, []);
    assert.deepEqual(app.tts, []);
  });
}

const ttsAudio = () => new Response(new Uint8Array(200), { headers: { 'content-type': 'audio/mpeg' } });

test('Google TTS verification keeps Gemini captions without fallback and recovers after cooldown', async () => {
  let blocked = true;
  const app = setup({
    secondCue: true,
    ttsReply: () => blocked ? { type: 'opaqueredirect', status: 0, headers: new Headers() } : ttsAudio()
  });
  app.gemini('captions');
  await settle();
  assert.equal(app.ttsRequests.length, 1);
  assert.equal(app.ttsRequests[0].options.redirect, 'manual');
  assert.deepEqual(app.plays, []);
  assert.ok(app.status().ttsWarning);
  assert.ok(app.session.googleTtsRetryAt);
  app.video.currentTime = 6.6;
  app.fire(140);
  await settle();
  assert.deepEqual(app.plays, []);
  assert.equal(app.ttsRequests.length, 1);
  assert.equal(app.geminiCalls.length, 1);
  blocked = false;
  app.advance(300001);
  app.video.dispatchEvent(new Event('seeked'));
  await settle();
  assert.equal(app.ttsRequests.length, 2);
  assert.match(app.plays.at(-1), /^data:audio\/mpeg;base64,/);
  assert.equal(app.status().ttsWarning, '');
});

test('A Google HTML challenge leaves subtitles, no retries or ducking', async () => {
  const app = setup({
    ttsEngine: 'google',
    ttsReply: () => new Response('<html>verification</html>'.repeat(10), { headers: { 'content-type': 'text/html' } })
  });
  app.toggle();
  await settle();
  app.fire(140);
  assert.equal(app.ttsRequests.length, 1);
  assert.deepEqual(app.plays, []);
  assert.equal(app.video.volume, 0.45);
  assert.match(app.status().ttsWarning, /Google TTS/);
  assert.equal(app.overlay['vietdub-subtitle-vi'].textContent, 'Xin chào');
});

test('TTS requests are serialized and deduplicated, and 429 suspends the whole queue', async () => {
  let finish;
  const app = setup({ ttsReply: () => new Promise(resolve => { finish = resolve; }) });
  const requests = ['Một', 'Một', 'Hai'].map(app.requestAudio);
  await settle();
  assert.equal(app.ttsRequests.length, 1);
  finish(new Response('', { status: 429, headers: { 'retry-after': '600' } }));
  const results = await Promise.all(requests);
  assert.ok(results.every(result => !result.ok));
  app.advance(301000);
  assert.equal((await app.requestAudio('Ba')).ok, false);
  assert.equal(app.ttsRequests.length, 1);
});

test('English captions are translated and spoken once', async () => {
  const app = setup();
  app.toggle();
  await settle();
  app.fire(140);
  assert.deepEqual(app.queries, ['Hello']);
  assert.deepEqual(app.tts, ['Xin chào']);
  assert.equal(app.plays.length, 1);
});

test('A retired voice setting migrates to Google TTS without changing Ollama translation', async () => {
  const app = setup({ ttsEngine: 'piper', translationEngine: 'ollama' });
  assert.equal(app.ttsEngine, 'google');
  app.toggle();
  await settle();
  assert.deepEqual(app.localCalls.map(c => c.path), ['/translate']);
  assert.deepEqual(app.tts, ['Dịch Hello']);
  assert.deepEqual(app.plays, ['audio']);
});

test('Local translation uses nearby context, buffers six cues and works with Google TTS', async () => {
  const captions = Array.from({ length: 12 }, (_, i) => ({
    tStartMs: i * 3000, dDurationMs: 2800, segs: [{ utf8: 'Line ' + i + '.' }]
  }));
  const app = setup({ captions, translationEngine: 'ollama' });
  app.toggle();
  await settle();
  assert.equal(app.status().translatedCount, 6);
  assert.deepEqual(app.localCalls[0].data.context.after, ['Line 2.', 'Line 3.']);
  assert.equal(app.tts[0], 'Dịch Line 0.');
  assert.deepEqual(app.plays, ['audio']);
  app.video.currentTime = 12;
  app.fire(140);
  await settle();
  const translations = app.localCalls.filter(call => call.path === '/translate');
  assert.equal(translations.length, 3);
  assert.deepEqual(translations[2].data.context.before, ['Line 4.', 'Line 5.']);
  assert.deepEqual(app.queries, []);
});

test('No remote translation fallback when Ollama is unreachable', async () => {
  const app = setup({ offline: true, translationEngine: 'ollama' });
  app.toggle();
  await settle();
  assert.ok(app.status().loadError);
  assert.deepEqual(app.queries, []);
  assert.deepEqual(app.tts, []);
  assert.deepEqual(app.plays, []);
});

test('Whisper listens only by request and discards recordings on pause and navigation', async () => {
  const app = setup({ direct: false, translationEngine: 'ollama' });
  assert.equal(app.tracks.length, 0);
  app.whisper();
  app.pause(true);
  await settle();
  assert.equal(app.tracks[0].readyState, 'ended');
  assert.deepEqual(app.localCalls, []);
  app.pause(false);
  app.fire(5000);
  await settle();
  await settle();
  assert.deepEqual(app.localCalls.map(c => c.path), ['/listen', '/translate']);
  assert.deepEqual(app.localCalls[1].data.lines, ['Hello']);
  assert.deepEqual(app.tts, ['Dịch Hello']);
  assert.equal(app.plays.length, 1);
  app.navigate('B');
  app.fire(650);
  await settle();
  assert.equal(app.status().whisper, false);
  assert.equal(app.status().enabled, false);
  assert.equal(app.tracks[1].readyState, 'ended');
  assert.equal(app.localCalls.length, 2);
});

test('Inline music is removed before translation, display and narration', async () => {
  const app = setup({
    captions: [{ dDurationMs: 5000, segs: [
      { utf8: "You can't sleep. [mu" }, { utf8: 'sic] Your hand reaches for a phone that isn’t there.' }
    ] }],
    translate: () => 'Bạn không ngủ được. [âm nhạc] Bạn với tay tìm điện thoại.'
  });
  app.toggle();
  await settle();
  const en = "You can't sleep. Your hand reaches for a phone that isn’t there.";
  const vi = 'Bạn không ngủ được. Bạn với tay tìm điện thoại.';
  assert.deepEqual(app.queries, [en]);
  assert.deepEqual(app.tts, [vi]);
  assert.equal(app.overlay['vietdub-subtitle-en'].textContent, en);
  assert.equal(app.overlay['vietdub-subtitle-vi'].textContent, vi);
});

test('Vietnamese Google TTS keeps lyrics, spoken mentions of music and asides', async () => {
  const app = setup({
    lang: 'vi',
    captions: [{ segs: [{ utf8: '♪ Tôi yêu âm nhạc (nhất là jazz) ♫ [ÂM NHẠC và tiếng cười] (tiếng vỗ tay)!' }] }]
  });
  app.toggle();
  await settle();
  assert.deepEqual(app.queries, []);
  assert.deepEqual(app.tts, ['Tôi yêu âm nhạc (nhất là jazz)!']);
});

test('A track of sound directions alone triggers neither translation nor TTS', async () => {
  const app = setup({ captions: [{ segs: [{ utf8: '🎵 [Soft music playing] (Applause) [Laughter] ♪' }] }] });
  app.toggle();
  await settle();
  assert.equal(app.status().cueCount, 0);
  assert.deepEqual(app.queries, []);
  assert.deepEqual(app.tts, []);
  assert.equal(app.video.volume, 0.45);
});

test('Sound-only translation is silent and does not trigger translation retries', async () => {
  const app = setup({ translate: () => '[Nhạc nền]' });
  app.toggle();
  await settle();
  app.advance(6000);
  app.fire(140);
  await settle();
  assert.equal(app.status().loadError, '');
  assert.deepEqual(app.queries, ['Hello']);
  assert.deepEqual(app.tts, []);
  assert.equal(app.video.volume, 0.45);
});

test('Timed sentences start after music and continue across caption line breaks', async () => {
  const app = setup({
    lang: 'vi',
    captions: [
      { dDurationMs: 5000, segs: [
        { utf8: '[nhạc nền]' }, { utf8: ' Bạn', tOffsetMs: 1800 },
        { utf8: ' trằn trọc.', tOffsetMs: 2200 }, { utf8: ' Bạn đưa tay', tOffsetMs: 3800 }
      ] },
      { tStartMs: 5000, dDurationMs: 1600, segs: [{ utf8: 'tìm điện thoại.' }] }
    ]
  });
  app.toggle();
  await settle();
  assert.equal(app.status().cueCount, 2);
  assert.deepEqual(app.plays, []);
  app.video.currentTime = 1.8;
  app.fire(140);
  await settle();
  assert.equal(app.tts[0], 'Bạn trằn trọc.');
  assert.equal(app.plays.length, 1);
  app.video.currentTime = 4.4;
  app.fire(140);
  await settle();
  assert.deepEqual(app.tts, ['Bạn trằn trọc.', 'Bạn đưa tay tìm điện thoại.']);
  assert.equal(app.plays.length, 2);
});

test('Rolling caption display times do not split a short spoken phrase', async () => {
  const app = setup({
    lang: 'vi', captions: [
      { tStartMs: 0, dDurationMs: 7000, segs: [{ utf8: 'Bạn đưa tay' }] },
      { tStartMs: 1500, dDurationMs: 7000, segs: [{ utf8: 'tìm điện thoại.' }] },
      { tStartMs: 3100, dDurationMs: 3000, segs: [{ utf8: 'Nó biến mất rồi.' }] }
    ]
  });
  app.toggle();
  await settle();
  assert.deepEqual(app.tts, ['Bạn đưa tay tìm điện thoại.', 'Nó biến mất rồi.']);
});

test('Google TTS adjusts speed using only unplayed audio and real time left', async () => {
  const app = setup({ secondCue: true, chunks: ['first', 'second'], translate: () => 'Một\nHai' });
  app.toggle();
  await settle();
  const audio = app.audio;
  audio.duration = 3;
  audio.onloadedmetadata();
  assert.equal(audio.playbackRate, 1.05);
  app.video.currentTime = 3;
  audio.onended();
  await settle();
  assert.deepEqual(app.plays, ['first', 'second']);
  audio.onloadedmetadata();
  assert.equal(audio.playbackRate, 1.05);
  app.video.currentTime = 4.5;
  audio.currentTime = 1.5;
  app.video.playbackRate = 1.5;
  app.video.dispatchEvent(new Event('ratechange'));
  assert.ok(Math.abs(audio.playbackRate - 1.5 * 1.5 / (6 - 4.5 - 0.12)) < 0.001);
});

for (const failure of [null, '']) {
  test('Translation failure (' + (failure === null ? '503' : 'empty') + ') is reported and retryable', async () => {
    let result = failure;
    const app = setup({ translate: () => result });
    app.toggle();
    await settle();
    assert.equal(app.status().translatedCount, 0);
    assert.ok(app.status().loadError);
    assert.deepEqual(app.tts, []);
    const calls = app.queries.length;
    app.fire(140);
    await settle();
    assert.equal(app.queries.length, calls);
    result = 'Xin chào';
    app.toggle();
    app.toggle();
    await settle();
    app.fire(140);
    await settle();
    assert.equal(app.status().loadError, '');
    assert.deepEqual(app.tts, ['Xin chào']);
  });
}

test('A failed translation retries after the cooldown without toggling', async () => {
  let result = null;
  const app = setup({ translate: () => result });
  app.toggle();
  await settle();
  result = 'Xin chào';
  app.advance(5001);
  app.fire(140);
  await settle();
  app.fire(140);
  await settle();
  assert.equal(app.status().loadError, '');
  assert.deepEqual(app.tts, ['Xin chào']);
});

test('Off/on during translation ignores a late result from the old session', async () => {
  let finishOld;
  const app = setup({ translate: () => finishOld ? 'Mới' : new Promise(resolve => { finishOld = resolve; }) });
  app.toggle();
  await settle();
  app.toggle();
  app.toggle();
  await settle();
  finishOld('Cũ');
  await settle();
  app.fire(140);
  assert.equal(app.status().isLoadingSubs, false);
  assert.equal(app.status().translatedCount, 1);
  assert.deepEqual(app.tts, ['Mới']);
});

test('A failed line is retried without replacing the successful line', async () => {
  const responses = ['Xin chào\n', null, 'Tạm biệt'];
  const app = setup({ secondCue: true, translate: () => responses.shift() });
  app.toggle();
  await settle();
  assert.equal(app.status().translatedCount, 1);
  assert.ok(app.status().loadError);
  assert.deepEqual(app.tts, ['Xin chào']);
  app.advance(5001);
  app.fire(140);
  await settle();
  app.video.currentTime = 6;
  app.fire(140);
  await settle();
  assert.deepEqual(app.queries, ['Hello\nBye', 'Bye', 'Bye']);
  assert.equal(app.status().translatedCount, 2);
  assert.deepEqual(app.tts, ['Xin chào', 'Tạm biệt']);
});

test('Player button uses Google even with offline Ollama saved, including reload and navigation', async () => {
  const app = setup({ translationEngine: 'ollama', offline: true });
  app.clickPlayer();
  assert.match(app.overlay['vietdub-toast'].textContent, /Google Dịch/);
  await settle();
  assert.equal(app.status().translationEngine, 'google');
  assert.deepEqual(app.queries, ['Hello']);
  assert.match(app.overlay['vietdub-toast'].textContent, /Google Dịch/);
  assert.ok(app.reload({ videoId: 'A', from: '', engine: 'google' }).ok);
  await settle();
  app.navigate('B');
  app.fire(650);
  await settle();
  assert.equal(app.status().translatedCount, 1);
  assert.equal(app.localCalls.length, 0);
  app.clickPlayer();
  assert.equal(app.status().enabled, false);
  assert.equal(app.status().translationEngine, 'ollama');
  app.toggle();
  await settle();
  assert.equal(app.localCalls.length, 1);
});

test('Player waits for native captions when the direct request times out', async () => {
  let signal;
  const app = setup({ directCaptionReply: options => {
    signal = options.signal;
    throw new DOMException('Timed out', 'TimeoutError');
  } });
  app.clickPlayer();
  await settle();
  assert.ok(signal instanceof AbortSignal);
  app.fire(6500);
  await settle();
  assert.equal(app.status().isLoadingSubs, true);
  await app.capture('lang=en');
  assert.equal(app.status().translatedCount, 1);
});

test('A mismatched caption stays rejected after the capture timeout', async () => {
  const app = setup({ direct: false });
  await app.capture('lang=fr');
  app.toggle();
  await settle();
  app.fire(4500);
  await settle();
  assert.ok(app.status().loadError);
  assert.deepEqual(app.queries, []);
});

for (const direct of [true, false]) {
  test('Only the selected manual English track is accepted from ' + (direct ? 'cache' : 'live events'), async () => {
    const app = setup({ direct });
    if (!direct) {
      app.toggle();
      await settle();
    }
    await app.capture('lang=fr');
    await app.capture('lang=en&tlang=vi');
    await app.capture('lang=en&kind=asr');
    if (direct) app.toggle();
    else await app.capture('lang=en');
    await settle();
    assert.deepEqual(app.queries, ['Hello']);
  });
}

test('Pausing during TTS download resumes the current cue exactly once', async () => {
  const app = setup({ delayAudio: true });
  app.toggle();
  await settle();
  app.pause(true);
  app.releaseAudio();
  await settle();
  assert.equal(app.plays.length, 0);
  app.pause(false);
  await settle();
  app.fire(140);
  assert.equal(app.plays.length, 1);
  assert.equal(app.tts.length, 1);
});

for (const volume of [0, 0.03, 0.05, 0.8]) {
  test('Ducking and disabling respect initial volume ' + volume, async () => {
    const app = setup({ volume });
    app.toggle();
    await settle();
    const during = app.video.volume;
    app.toggle();
    assert.equal(app.video.volume, volume);
    assert.equal(during, Math.min(volume, 0.15));
  });
}

test('Manual disable wins over pending navigation', async () => {
  const app = setup();
  app.toggle();
  await settle();
  app.navigate('B');
  app.toggle();
  app.fire(650);
  await settle();
  assert.equal(app.status().enabled, false);
});

test('Auto-enable still follows navigation without manual cancellation', async () => {
  const app = setup({ autoEnable: true, lang: 'vi' });
  app.fire(900);
  await settle();
  app.navigate('B');
  app.fire(650);
  await settle();
  assert.equal(app.status().enabled, true);
  assert.deepEqual(app.queries, []);
  assert.equal(app.plays.length, 2);
});

test('Web Audio graph keeps video.volume intact while ducking speaker gain to 0 in live mode', async () => {
  const app = setup({
    direct: false, audioGraph: true, volume: 0.8, originalVolume: 0, autoDuck: false
  });
  app.gemini('audio');
  app.fire(5000);
  await settle();
  await settle();
  assert.equal(app.video.volume, 0.8);
  assert.equal(app.graphState.gains[0].gain.value, 0);
  app.stopGemini();
  assert.equal(app.graphState.gains[0].gain.value, 1);
  assert.equal(app.video.volume, 0.8);
});

test('Live audio queues the newest cue while current speech plays instead of cutting it off', async () => {
  const app = setup({ direct: false });
  app.gemini('audio');
  app.fire(5000);
  await settle();
  await settle();
  assert.deepEqual(app.plays, ['audio']);
  // Trigger a second clip while clip 1 is still playing (onended has not fired).
  app.fire(5000);
  await settle();
  await settle();
  assert.deepEqual(app.plays, ['audio']);
  // Finishing clip 1 automatically plays the queued clip 2.
  app.audio.onended();
  await settle();
  assert.deepEqual(app.plays, ['audio', 'audio']);
});

test('Missing subtitles cleanly disables session and restores native CC visibility', async () => {
  const app = setup({ noTracks: true });
  app.toggle();
  await settle();
  app.fire(500); await settle();
  app.fire(500); await settle();
  app.fire(500); await settle();
  app.fire(500); await settle();
  app.fire(500); await settle();
  assert.equal(app.status().enabled, false);
  assert.ok(app.status().loadError);
  assert.equal(app.player.classList.contains('vietdub-hide-native-cc'), false);
});

test('Switching ttsEngine keeps Gemini captions without re-calling API, and translationEngine ignores Gemini audio', async () => {
  const captionsApp = setup({ secondCue: true });
  captionsApp.gemini('captions');
  await settle();
  assert.equal(captionsApp.geminiCalls.length, 1);
  captionsApp.emitSyncChange({ ttsEngine: { newValue: 'gemini' } });
  await settle();
  assert.equal(captionsApp.geminiCalls.length, 1);
  assert.equal(captionsApp.status().geminiMode, 'captions');
  assert.equal(captionsApp.status().translatedCount, 2);

  const audioApp = setup({ direct: false });
  audioApp.gemini('audio');
  await settle();
  audioApp.emitSyncChange({ translationEngine: { newValue: 'ollama' } });
  await settle();
  assert.equal(audioApp.status().geminiMode, 'audio');
  assert.equal(audioApp.status().enabled, true);
});

test('translateBatch splits CJK text by URL-encoded length', async () => {
  const app = setup({ translate: () => 'Xin chào' });
  const cjkLine = 'あ'.repeat(120); // ~1080 encoded chars per line
  const res = await app.translateBatch([cjkLine, cjkLine], 'ja', 'vi');
  assert.equal(res.ok, true);
  assert.equal(app.queries.length, 2);
  for (const q of app.queries) {
    assert.ok(encodeURIComponent(q).length <= 1800);
  }
});

test('page-bridge captures fetch(new URL) and restores native CC button after intercepting', async () => {
  let pressed = 'false';
  let clicks = 0;
  const ccButton = {
    getAttribute: name => (name === 'aria-pressed' ? pressed : null),
    click() {
      clicks++;
      pressed = pressed === 'false' ? 'true' : 'false';
    }
  };
  const app = setup({ direct: false, ccButton });
  app.toggle();
  await settle();
  assert.equal(clicks, 1);
  assert.equal(pressed, 'true');
  await app.captureUrl('lang=en');
  await settle();
  assert.equal(clicks, 2);
  assert.equal(pressed, 'false');
  assert.deepEqual(app.queries, ['Hello']);
});

test('onSyncTick skips TTS playback while video is seeking', async () => {
  const app = setup();
  app.video.seeking = true;
  app.toggle();
  await settle();
  app.fire(140);
  assert.deepEqual(app.tts, []);
  app.video.seeking = false;
  app.fire(140);
  await settle();
  app.fire(140);
  assert.deepEqual(app.tts, ['Xin chào']);
});

test('FETCH_TTS returns chunkLengths and adaptive rate weights remaining chunks proportionally', async () => {
  const ttsApp = setup({ ttsReply: ttsAudio });
  const longText = 'Đây là một câu tiếng Việt rất dài '.repeat(6).trim();
  const res = await ttsApp.requestAudio(longText);
  assert.equal(res.ok, true);
  assert.equal(res.chunks.length, res.chunkLengths.length);
  assert.ok(res.chunks.length >= 2);
  assert.ok(res.chunkLengths[0] > res.chunkLengths[1]);

  const rateApp = setup({ secondCue: true, chunks: ['first', 'second'], chunkLengths: [160, 20] });
  rateApp.toggle();
  await settle();
  const audio = rateApp.audio;
  audio.duration = 4;
  audio.onloadedmetadata();
  // Remaining audio estimate: 4 * (180/160) = 4.5s inside ~5.88s window -> stays at baseRate 1.05
  assert.equal(audio.playbackRate, 1.05);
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
    nativeStart: async (...args) => { calls.push(args); return { status: 'started' }; },
    localHealth() {
      if (++checks < 3) throw new Error('Starting');
      return Response.json({ ollamaOnline: true, whisper: true, selectedModel: 'qwen' });
    }
  });
  const first = app.localMessage('START_LOCAL');
  const second = app.localMessage('START_LOCAL');
  await settle();
  const reopened = app.localMessage('LOCAL_STATUS');
  app.fire(1000);
  await settle();
  app.fire(1000);
  for (const response of await Promise.all([first, second, reopened])) {
    assert.equal(response.ok, true);
    assert.equal(response.selectedModel, 'qwen');
  }
  assert.deepEqual(calls, [['com.vietdub.launcher', 'start']]);
  assert.equal(checks, 3);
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

test('Changing subtitle size updates both lines during playback', async () => {
  const app = setup();
  app.toggle();
  await settle();
  app.emitSyncChange({ subtitleFontSize: { newValue: 48 } });
  assert.equal(app.overlay['vietdub-subtitle-vi'].style.fontSize, '48px');
  assert.equal(app.overlay['vietdub-subtitle-en'].style.fontSize, '35px');
});

test('popup debounces slider writes, switches voices, checks permissions and picks newest Flash model', async () => {
  const elements = new Map();
  const makeEl = (id, overrides = {}) => {
    const listeners = new Map();
    const classes = new Set();
    const el = {
      id, value: '', checked: false, disabled: false, hidden: false, textContent: '',
      dataset: {}, options: [], style: {},
      classList: {
        toggle(name, force) {
          const add = force === undefined ? !classes.has(name) : Boolean(force);
          if (add) classes.add(name); else classes.delete(name);
          return add;
        },
        add: name => classes.add(name),
        remove: name => classes.delete(name),
        contains: name => classes.has(name)
      },
      setAttribute() {},
      focus() {},
      addEventListener(type, fn) {
        const list = listeners.get(type) || [];
        list.push(fn);
        listeners.set(type, list);
      },
      dispatch(type, extra = {}) {
        for (const fn of listeners.get(type) || []) fn({ target: el, ...extra });
      },
      replaceChildren() {
        el.options = [];
        el.rebuilds = (el.rebuilds || 0) + 1;
      },
      add(option) {
        el.options.push(option);
      },
      ...overrides
    };
    elements.set(id, el);
    return el;
  };
  for (const id of [
    'statusCard', 'statusTitle', 'modeBadge', 'statusMeta', 'statusActions', 'toggleBtn', 'reloadBtn',
    'panelBasic', 'panelAi', 'panelAdvanced',
    'translationEngine', 'ttsEngine',
    'geminiTts', 'geminiVoice', 'applyGeminiVoice', 'stopGeminiVoice', 'geminiVoiceStatus',
    'geminiRetention', 'rememberGemini', 'keyStorageHint',
    'voiceVolume', 'voiceVolumeVal', 'originalVolume', 'originalVolumeVal', 'autoDuck',
    'subtitleFontSizeWrap', 'subtitleFontSize', 'subtitleFontSizeVal',
    'subtitleSmaller', 'subtitleLarger', 'subtitlePreview', 'subtitleOriginal', 'subtitleHiddenHint',
    'cloudProvider', 'cloudKeyLink', 'cloudHost', 'cloudflareWrap', 'cloudflareAccount', 'geminiAudioRow',
    'geminiPermBanner', 'grantGeminiPerm', 'geminiKey', 'refreshGemini',
    'geminiCaptionModel', 'geminiAudioModel', 'geminiAudioHint', 'forgetGemini', 'geminiStatus',
    'stopDub', 'shortcut', 'defaultSource', 'inputHint', 'inputOptions', 'localOptions', 'localConnection',
    'cloudOptions', 'apiCredentials', 'cloudNotice', 'cloudCaptionRow', 'actionMessage', 'modelManager', 'downloads',
    'localModel', 'downloadModels', 'downloadStatus', 'modelCount', 'modelFolder',
    'localPermBanner', 'grantLocalPerm', 'checkLocal', 'startLocal', 'ollamaBadge', 'whisperBadge', 'whisperStatus', 'checkWhisper',
    'localStatus', 'baseRate', 'baseRateVal', 'maxAutoRate', 'maxAutoRateVal',
    'autoEnable', 'dataHint'
  ]) makeEl(id);
  Object.assign(elements.get('subtitleFontSize'), { min: '14', max: '48' });

  const sourceBtns = ['google', 'ollama', 'cloud'].map(source => makeEl(source, { dataset: { source } }));
  const input = makeEl('inputMode', { value: 'captions', options: [{}, {}] });
  makeEl('modelList', { querySelectorAll: () => [], append() {} });
  const tabBtns = ['basic', 'ai', 'advanced'].map(tab => makeEl('tab_' + tab, { dataset: { tab } }));
  const segBtns = ['bilingual', 'vi', 'off'].map(value => makeEl('seg_' + value, { dataset: { value } }));
  const syncSets = [];
  const localSettings = {};
  const keyStore = {
    geminiKey: 'fake-popup-key',
    geminiModels: [
      { id: 'gemini-2.0-flash', name: '2.0', audio: 'yes' },
      { id: 'gemini-2.5-flash', name: '2.5', audio: 'yes' },
      { id: 'gemini-2.5-pro', name: '2.5 Pro', audio: 'yes' }
    ]
  };
  const sentTabMessages = [];
  const confirmations = [];
  let accepted = false;
  let permRequests = 0;
  let statusCb = null;
  let lastStatusCb = null;
  const timers = new Map();
  let tid = 0;
  const document = {
    activeElement: null,
    visibilityState: 'visible',
    getElementById: id => elements.get(id),
    createElement: () => ({ dataset: {}, append() {} }),
    querySelectorAll: sel => sel === '.tab-btn' ? tabBtns : sel === '[data-source]' ? sourceBtns :
      sel === '#subtitleSegmented .seg-btn' ? segBtns : [],
    addEventListener() {}
  };
  const chrome = {
    permissions: {
      contains: async () => true,
      request: async () => { permRequests++; return true; }
    },
    storage: {
      sync: {
        get: (defaults, cb) => cb({ ...defaults, ttsEngine: 'speech', localOnly: true }),
        set: patch => syncSets.push(patch)
      },
      local: {
        setAccessLevel: async ({ accessLevel }) => assert.equal(accessLevel, 'TRUSTED_CONTEXTS'),
        get: async () => localSettings, set: patch => Object.assign(localSettings, patch),
        remove: async key => { delete localSettings[key]; }
      },
      session: {
        get: async () => ({ ...keyStore }),
        set: async patch => Object.assign(keyStore, patch),
        remove: async keys => keys.forEach(k => delete keyStore[k])
      }
    },
    tabs: {
      query: (_q, cb) => cb ? cb([{ id: 1, url: 'https://www.youtube.com/watch?v=A' }]) : Promise.resolve([{ id: 1 }]),
      sendMessage: (_id, msg, cb) => {
        sentTabMessages.push(msg);
        if (msg.type === 'GET_STATUS') {
          lastStatusCb = cb;
          statusCb = () => cb({
            ok: true, videoId: 'A', enabled: true, retryingTranslation: true,
            loadError: 'Thử lại'
          });
          statusCb();
        } else if (cb) {
          cb({ ok: true });
        } else return Promise.resolve({ ok: true });
      }
    },
    runtime: { sendMessage: async msg => msg.type === 'LIST_CLOUD_MODELS'
      ? { ok: true, models: [{ id: msg.engine + '-first' }, { id: msg.engine + '-second' }] }
      : { ok: true, ollamaOnline: true, ollama: true, whisper: true, selectedModel: 'qwen',
          models: [{ id: 'qwen', label: 'Qwen3', installed: true }] } }
  };
  const context = vm.createContext({
    document,
    window: {
      addEventListener() {},
      confirm(prompt) { confirmations.push(prompt); return accepted; }
    },
    chrome,
    Option: function (text, value) { this.text = text; this.value = value; },
    setTimeout: (fn, ms) => { const id = ++tid; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id),
    setInterval: () => 0,
    clearInterval: () => {}
  });
  for (const file of ['gemini-key.js', 'gemini-tts.js', 'gemini-voice-picker.js', 'popup.js']) {
    vm.runInContext(readFileSync(join(__dirname, '..', file), 'utf8'), context, { filename: file });
  }
  await settle();
  await settle();

  // Newest Flash model chosen when gemini-3.1-flash-lite is absent.
  assert.equal(elements.get('geminiCaptionModel').value, 'gemini-2.5-flash');
  // Retrying translation shows warn state instead of fatal error.
  assert.equal(elements.get('statusCard').dataset.state, 'warn');
  // Already-granted permissions hide banners without calling request().
  assert.equal(elements.get('geminiPermBanner').hidden, true);
  assert.equal(permRequests, 0);
  assert.equal(elements.get('ttsEngine').value, 'google');
  assert.equal(elements.get('geminiTts').hidden, true);
  assert.equal(sourceBtns[0].disabled, false);
  assert.equal(sourceBtns[2].disabled, false);
  statusCb();

  // Slider input debounces chrome.storage.sync.set writes.
  elements.get('voiceVolume').value = '80';
  elements.get('voiceVolume').dispatch('input');
  elements.get('voiceVolume').value = '60';
  elements.get('voiceVolume').dispatch('input');
  assert.equal(syncSets.length, 0);
  for (const [id, t] of [...timers]) {
    if (t.ms === 180) { timers.delete(id); t.fn(); }
  }
  assert.equal(syncSets.length, 1);
  assert.equal(syncSets[0].voiceVolume, 0.6);

  // Inspecting a source never changes the running session or starts an audio capture.
  const main = elements.get('toggleBtn');
  const localMessages = [];
  const send = chrome.runtime.sendMessage;
  chrome.runtime.sendMessage = async msg => {
    localMessages.push(msg.type);
    if (localMessages.length === 1) return { ok: false };
    return send(msg);
  };
  sourceBtns[1].dispatch('click');
  await settle();
  const startLocal = elements.get('startLocal');
  assert.equal(startLocal.hidden, false);
  assert.deepEqual(localMessages, ['LOCAL_STATUS']);
  startLocal.dispatch('click');
  assert.equal(startLocal.disabled, true);
  await settle();
  assert.equal(startLocal.hidden, true);
  assert.deepEqual(localMessages, ['LOCAL_STATUS', 'START_LOCAL']);
  assert.equal(elements.get('whisperStatus').hidden, true);
  assert.equal(elements.get('localModel').value, 'qwen');
  assert.match(main.textContent, /Qwen3/);
  assert.equal(sentTabMessages.some(m => m.type.startsWith('START_')), false);
  assert.equal(syncSets.length, 1);
  sourceBtns[2].dispatch('click');
  lastStatusCb({
    ok: true, videoId: 'A', enabled: true, geminiMode: 'captions',
    geminiModel: 'gemini-2.5-flash'
  });
  assert.equal(main.hidden, true);
  assert.equal(elements.get('stopDub').hidden, false);
  assert.equal(elements.get('modeBadge').textContent, 'Gemini · Phụ đề');
  assert.equal(elements.get('modeBadge').hidden, false);
  const reload = elements.get('reloadBtn');
  assert.match(reload.textContent, /Google/);
  reload.dispatch('click');
  assert.match(confirmations[0], /Gemini.*Google/s);
  assert.equal(sentTabMessages.some(m => m.type === 'RELOAD_SUBS'), false);
  accepted = true;
  lastStatusCb({ ok: true, videoId: 'A', enabled: true, whisper: true });
  reload.dispatch('click');
  assert.match(confirmations[1], /Whisper.*Google/s);
  const confirmed = sentTabMessages.find(m => m.type === 'RELOAD_SUBS');
  assert.equal(confirmed.confirmed, true);
  assert.equal(confirmed.videoId, 'A');
  assert.equal(confirmed.from, 'whisper');
  assert.equal(confirmed.engine, 'google');
  assert.doesNotMatch(reload.textContent, /Google/);
  reload.dispatch('click');
  assert.equal(confirmations.length, 2);
  lastStatusCb({ ok: true, videoId: 'A', enabled: true, geminiMode: 'captions' });
  elements.get('stopDub').dispatch('click');
  const stopMsg = sentTabMessages.find(m => m.type === 'TOGGLE_DUB' && m.force === false);
  assert.ok(stopMsg);

  async function selectProvider(id) {
    const select = elements.get('cloudProvider');
    select.value = id;
    select.dispatch('change');
    await settle();
  }
  await selectProvider('groq');
  assert.equal(elements.get('geminiAudioRow').hidden, true);
  assert.equal(elements.get('cloudHost').textContent, 'api.groq.com');
  const key = elements.get('geminiKey');
  key.value = 'secret-groq';
  key.dispatch('input', { inputType: 'insertFromPaste' });
  await settle();
  assert.equal(keyStore.groqKey, 'secret-groq');
  assert.equal(key.value, '');
  const select = elements.get('geminiCaptionModel');
  assert.equal(select.disabled, false);
  assert.equal(select.value, '');
  assert.equal(main.disabled, true);
  select.value = 'groq-second';
  select.dispatch('change');
  main.dispatch('click');
  await settle();
  const start = sentTabMessages.find(m => m.type === 'START_CLOUD');
  assert.equal(start.provider, 'groq');
  assert.equal(start.model, 'groq-second');
  lastStatusCb({ ok: true, videoId: 'A', enabled: true, cloudProvider: 'groq', cloudMode: 'captions', cloudModel: start.model });
  assert.match(elements.get('modeBadge').textContent, /Groq/);
  assert.equal(main.hidden, true);
  await selectProvider('cloudflare');
  assert.equal(main.hidden, true); // Complete setup before offering a paid action.
  assert.match(elements.get('modeBadge').textContent, /Groq/);
  assert.equal(elements.get('cloudflareWrap').hidden, false);
  key.value = 'secret-workers';
  elements.get('refreshGemini').dispatch('click');
  await settle();
  assert.equal(keyStore.cloudflareKey, undefined);
  elements.get('cloudflareAccount').value = 'a'.repeat(32);
  elements.get('refreshGemini').dispatch('click');
  await settle();
  assert.equal(keyStore.cloudflareKey, 'secret-workers');
  assert.equal(main.hidden, false);
  assert.equal(main.disabled, true); // No arbitrary paid model selected.
  await selectProvider('groq');
  assert.equal(select.value, 'groq-second');
  elements.get('forgetGemini').dispatch('click');
  await settle();
  assert.equal(keyStore.groqKey, undefined);
  assert.equal(keyStore.cloudflareKey, 'secret-workers');
  assert.equal(sentTabMessages.find(m => m.type === 'STOP_CLOUD').provider, 'groq');
  assert.doesNotMatch(JSON.stringify([localSettings, syncSets, sentTabMessages]), /secret-/);
  await selectProvider('gemini');
  assert.equal(elements.get('geminiAudioRow').hidden, true);
  input.value = 'audio';
  input.dispatch('change');
  assert.equal(elements.get('geminiAudioRow').hidden, false);
  assert.equal(select.value, 'gemini-2.5-flash');
  lastStatusCb({ ok: true, videoId: 'A', enabled: false });
  sourceBtns[1].dispatch('click');
  await settle();
  assert.equal(input.value, 'captions');
  assert.equal(main.disabled, false);
  main.dispatch('click');
  await settle();
  assert.equal(syncSets.at(-1).translationEngine, 'ollama');
  assert.ok(sentTabMessages.some(m => m.type === 'RELOAD_SUBS' && m.engine === 'ollama'));
  assert.equal(sentTabMessages.some(m => m.type === 'START_WHISPER'), false);
  input.value = 'audio';
  input.dispatch('change');
  await settle();
  assert.equal(elements.get('whisperStatus').hidden, false);
  main.dispatch('click');
  await settle();
  assert.equal(sentTabMessages.filter(m => m.type === 'START_WHISPER').length, 1);

  const slider = elements.get('subtitleFontSize');
  slider.value = '47';
  slider.dispatch('input');
  elements.get('subtitleLarger').dispatch('click');
  assert.equal(slider.value, '48');
  assert.equal(elements.get('subtitleLarger').disabled, true);
  assert.equal(elements.get('subtitlePreview').style.fontSize, '48px');
  assert.equal(elements.get('subtitleOriginal').style.fontSize, '35px');
  slider.dispatch('change');
  assert.equal(syncSets.at(-1).subtitleFontSize, 48);
  segBtns[2].dispatch('click');
  assert.equal(elements.get('subtitleHiddenHint').hidden, false);
  slider.value = '15';
  slider.dispatch('input');
  elements.get('subtitleSmaller').dispatch('click');
  assert.equal(slider.value, '14');
  assert.equal(elements.get('subtitleSmaller').disabled, true);
  slider.dispatch('change');
  assert.equal(syncSets.at(-1).subtitleFontSize, 14);
  await voiceTests.checkPreferences({
    elements, keyStore, localSettings, syncSets, sentTabMessages, lastStatusCb, settle,
    confirm: value => { accepted = value; }
  });
});

test('requestTranslation uses manual redirects and rejects opaqueredirect cleanly', async () => {
  const app = setup({
    translateReply: () => ({ type: 'opaqueredirect', status: 0, headers: new Headers() })
  });
  const res = await app.translateBatch(['Hello'], 'en', 'vi');
  assert.equal(res.ok, true);
  assert.deepEqual([...res.translations], [null]);
  assert.equal(app.queryOptions[0].redirect, 'manual');
  assert.equal(app.queryOptions[0].credentials, 'omit');

  app.toggle();
  await settle();
  assert.equal(app.status().translatedCount, 0);
  assert.ok(app.status().loadError);
  assert.equal(app.status().retryingTranslation, true);
});

const captions = Array.from({ length: 40 }, (_, i) => ({
  tStartMs: i * 3000, dDurationMs: 2500, segs: [{ utf8: 'Line ' + i + '.' }]
}));

async function recordClip(app) {
  app.fire(5000);
  await settle();
  await settle();
}

function seek(app, time, seeking) {
  app.video.currentTime = time;
  app.video.seeking = seeking;
  app.video.dispatchEvent(new Event(seeking ? 'seeking' : 'seeked'));
  app.fire(140);
}

test('Scrubbing translates only the final position in Gemini', async () => {
  const app = setup({ captions });
  app.gemini('captions');
  await settle();
  for (const time of [27, 54, 81, 105]) {
    seek(app, time, true);
    await settle();
  }
  assert.equal(app.geminiCalls.length, 1);
  seek(app, 105, false);
  await settle();
  assert.equal(app.geminiCalls.length, 2);
  const input = JSON.parse(app.geminiCalls[1].body.contents[0].parts[0].text);
  assert.equal(input.lines.line0, 'Line 35.');
});

test('Starting Gemini during a seek waits for seeked', async () => {
  const app = setup({ captions });
  app.video.seeking = true;
  app.gemini('captions');
  await settle();
  assert.equal(app.geminiCalls.length, 0);
  seek(app, 33, false);
  await settle();
  assert.equal(app.geminiCalls.length, 1);
});

test('After the last caption Gemini waits until playback returns to dialogue', async () => {
  const app = setup({ captions });
  app.video.currentTime = 130;
  app.gemini('captions');
  await settle();
  app.fire(140);
  assert.equal(app.geminiCalls.length, 0);
  seek(app, 30, false);
  await settle();
  assert.equal(app.geminiCalls.length, 1);
});

test('Whisper rejects a stale activation even if the tab ID is unchanged', async () => {
  const app = setup();
  app.navigate('B');
  assert.equal(app.whisper('A').ok, false);
  await recordClip(app);
  assert.equal(app.tracks.length, 0);
  assert.equal(app.localCalls.length, 0);
  assert.equal(app.whisper('B').ok, true);
});

test('A paused seek restores speaker gain even before a new recording starts', async () => {
  const app = setup({ audioGraph: true, originalVolume: 0, volume: 0.8 });
  app.gemini('audio');
  await recordClip(app);
  const gain = app.graphState.gains[0].gain;
  assert.equal(gain.value, 0);
  app.pause(true);
  seek(app, 20, true);
  seek(app, 20, false);
  app.fire(1100);
  app.pause(false);
  assert.equal(gain.value, 1);
  assert.equal(app.video.volume, 0.8);
});

test('Delayed speech must not start during a gap after its cue', async () => {
  const app = setup({ delayAudio: true });
  app.toggle();
  await settle();
  app.video.currentTime = 10;
  app.fire(140);
  app.releaseAudio();
  await settle();
  assert.deepEqual(app.plays, []);
  assert.equal(app.video.volume, 0.45);
});

test('A queued live caption gets its own playback window when dequeued', async () => {
  const app = setup();
  app.gemini('audio');
  app.video.currentTime = 5;
  await recordClip(app);
  app.video.currentTime = 10;
  await recordClip(app);
  app.video.currentTime = 15.4;
  app.audio.onended();
  await settle();
  assert.equal(app.plays.length, 2);
  app.video.currentTime = 17;
  app.fire(140);
  assert.equal(app.plays.length, 2);
});

test('Pre-roll ads defer caption translation, playback and ducking', async () => {
  const app = setup({ captions });
  app.player.classList.add('ad-showing');
  app.gemini('captions');
  await settle();
  app.fire(140);
  assert.equal(app.geminiCalls.length, 0);
  assert.deepEqual(app.plays, []);
  assert.equal(app.video.volume, 0.45);
  app.player.classList.remove('ad-showing');
  app.fire(140);
  await settle();
  assert.equal(app.geminiCalls.length, 1);
  assert.equal(app.plays.length, 1);
});

test('Mid-roll ads stop speech and restore volume until playback resumes', async () => {
  const app = setup();
  app.toggle();
  await settle();
  app.player.classList.add('ad-showing');
  app.fire(140);
  assert.equal(app.audio.paused, true);
  assert.equal(app.video.volume, 0.45);
  app.player.classList.remove('ad-showing');
  app.fire(140);
  await settle();
  assert.equal(app.plays.length, 2);
});

for (const engine of ['gemini', 'whisper']) {
  test(engine + ' discards partial clips at ad boundaries and restarts cleanly', async () => {
    const app = setup({ audioGraph: true });
    if (engine === 'gemini') app.gemini('audio');
    else app.whisper();
    app.player.classList.add('ad-showing');
    app.fire(140);
    await recordClip(app);
    assert.equal(app.tracks[0].readyState, 'ended');
    assert.equal(app.localCalls.length + app.geminiCalls.length, 0);
    app.player.classList.remove('ad-showing');
    app.fire(140);
    await recordClip(app);
    assert.equal(app.plays.length, 1);
  });
}

test('An ad already playing when live mode starts is never recorded', async () => {
  const app = setup();
  app.player.classList.add('ad-showing');
  app.gemini('audio');
  assert.equal(app.tracks.length, 0);
  app.player.classList.remove('ad-showing');
  app.fire(140);
  await recordClip(app);
  assert.equal(app.geminiCalls.length, 1);
});

test('A short ad between ticks discards the mixed clip and respects manual stop', async () => {
  const app = setup();
  app.gemini('audio');
  app.setAd(true);
  app.setAd(false);
  await settle();
  assert.equal(app.geminiCalls.length, 0);
  assert.equal(app.tracks.length, 2);
  await recordClip(app);
  assert.equal(app.geminiCalls.length, 1);
  app.setAd(true);
  app.toggle();
  app.setAd(false);
  await recordClip(app);
  assert.equal(app.tracks.length, 2);
  assert.equal(app.status().enabled, false);
});

test('Starting paused with fixed speaker gain keeps the capture source audible on play', async () => {
  const app = setup({ audioGraph: true, volume: 0.8, originalVolume: 0, autoDuck: false });
  app.pause(true);
  app.whisper();
  app.pause(false);
  assert.equal(app.video.volume, 0.8);
  assert.equal(app.graphState.gains[0].gain.value, 0);
  await recordClip(app);
  assert.equal(app.plays.length, 1);
});

for (const mode of ['captions', 'audio', 'whisper']) {
  test('Reload from ' + mode + ' requires confirmation for the current video and provider', async () => {
    const app = setup({ translationEngine: 'ollama' });
    if (mode === 'whisper') app.whisper();
    else app.gemini(mode);
    await settle();
    const request = { videoId: 'A', from: mode, engine: 'ollama', confirmed: true };
    assert.equal(app.reload({ ...request, confirmed: false }).ok, false);
    assert.equal(app.reload({ ...request, videoId: 'B' }).ok, false);
    assert.equal(app.reload({ ...request, engine: 'google' }).ok, false);
    assert.equal(app.reload({ ...request, from: '' }).ok, false);
    assert.equal(app.localCalls.length, 0);
    assert.equal(app.reload(request).ok, true);
    await settle();
    assert.equal(app.status().geminiMode, '');
    assert.equal(app.status().whisper, false);
    assert.deepEqual(app.localCalls.map(call => call.path), ['/translate']);
    assert.deepEqual(app.queries, []);
  });
}

function narration(lines, durations = [3, 3, 5], options = {}) {
  let start = 0;
  const captions = durations.map((seconds, i) => {
    const caption = { tStartMs: start, dDurationMs: seconds * 1000, segs: [{ utf8: 'Sentence ' + i + '.' }] };
    start += seconds * 1000;
    return caption;
  });
  const app = setup({ captions, translate: () => lines.join('\n'), ...options });
  app.toggle();
  return app;
}

function loadDuration(app, duration) {
  app.audio.duration = duration;
  app.audio.currentTime = 0;
  app.audio.onloadedmetadata();
  return app.audio.playbackRate;
}

async function tickAt(app, time) {
  app.video.currentTime = time;
  app.fire(140);
  await settle();
}

test('A long line uses spare time two sentences ahead without cutting off speech', async () => {
  const app = narration(['First.', 'The next sentence is almost three seconds.', 'OK.']);
  await settle();
  assert.equal(loadDuration(app, 3.8), 1.05);
  await tickAt(app, 3.65);
  assert.equal(app.plays.length, 1);
  app.audio.onended();
  await settle();
  await tickAt(app, 3.72);
  assert.equal(app.plays.length, 1);
  await tickAt(app, 3.95);
  assert.equal(app.plays.length, 2);
  assert.equal(app.queries.length, 1);
});

test('Dense narration changes gradually and respects the selected speed ceiling', async () => {
  const app = narration(['A.', 'B.', 'C.']);
  await settle();
  app.emitSyncChange({ maxAutoRate: { newValue: 1.2 } });
  const first = loadDuration(app, 6);
  assert.ok(first > 1.05 && first <= 1.13 + 1e-6);
  await tickAt(app, 4.3);
  assert.equal(app.plays.length, 2);
  const second = loadDuration(app, 5);
  assert.ok(second > first && second <= 1.2);
  app.audio.onended();
  await settle();
  await tickAt(app, 6);
  const third = loadDuration(app, 1);
  assert.ok(third < second && second - third <= 0.08 + 1e-6);
});

test('A long recording catches up in small steps before the next line takes over', async () => {
  const app = narration(['First.', 'Second.', 'Third.']);
  await settle();
  const audio = app.audio;
  const initial = loadDuration(app, 5.3);
  assert.ok(initial <= 1.13 + 1e-6);
  for (let step = 1; step <= 31; step++) {
    const previous = audio.playbackRate;
    audio.currentTime += previous * 0.14;
    if (audio.currentTime >= audio.duration) break;
    await tickAt(app, step * 0.14);
    assert.equal(app.plays.length, 1, 'The first line was interrupted');
    assert.ok(audio.playbackRate >= previous && audio.playbackRate <= previous + 0.031);
    assert.ok(audio.playbackRate <= 1.65);
  }
  assert.ok(audio.currentTime >= audio.duration);
  audio.onended();
  await settle();
  await tickAt(app, 4.25);
  assert.equal(app.plays.length, 2);
  assert.equal(loadDuration(app, 1), 1.05, 'Temporary acceleration leaked into the next line');
});

test('A split sentence keeps its correction across MP3s and honors a lower speed setting', async () => {
  const app = narration(['First.', 'Second.', 'Third.'], [3, 3, 5], {
    chunks: ['start', 'end'], chunkLengths: [120, 60]
  });
  await settle();
  loadDuration(app, 3.6);
  for (let step = 1; step <= 20; step++) {
    app.audio.currentTime += app.audio.playbackRate * 0.14;
    await tickAt(app, step * 0.14);
  }
  const rate = app.audio.playbackRate;
  assert.ok(rate > 1.2);
  app.audio.onended();
  await settle();
  assert.equal(app.audio.playbackRate, rate);
  assert.equal(loadDuration(app, 1.8), rate);
  app.emitSyncChange({ maxAutoRate: { newValue: 1.2 } });
  assert.equal(app.audio.playbackRate, 1.2);
});

test('Pacing stays steady with spare time and stops at the selected limit under pressure', async () => {
  for (const duration of [3.8, 8]) {
    const app = narration(['First.', 'Second.', 'Third.']);
    await settle();
    app.emitSyncChange({ maxAutoRate: { newValue: 1.2 } });
    loadDuration(app, duration);
    for (let step = 1; step <= 20; step++) {
      app.audio.currentTime += app.audio.playbackRate * 0.14;
      await tickAt(app, step * 0.14);
      assert.ok(app.audio.playbackRate <= 1.2);
    }
    assert.equal(app.audio.playbackRate, duration === 8 ? 1.2 : 1.05);
  }
});

test('Changing playback speed while paused updates the same recording on resume', async () => {
  const app = narration(['First.', 'Second.', 'Third.']);
  await settle();
  loadDuration(app, 3);
  app.pause(true);
  app.video.playbackRate = 1.5;
  app.video.dispatchEvent(new Event('ratechange'));
  assert.equal(app.audio.paused, true);
  app.pause(false);
  assert.equal(app.audio.playbackRate, 1.05 * 1.5);
  assert.equal(app.tts.length, 2);
});

test('Seeking drops any pending pause and rate history', async () => {
  const app = narration(['Wait...', 'Next.', 'Last.']);
  await settle();
  loadDuration(app, 7);
  app.video.currentTime = 3;
  app.audio.onended();
  await settle();
  await tickAt(app, 3.2);
  assert.equal(app.plays.length, 1);
  seek(app, 3.2, true);
  seek(app, 3.2, false);
  await settle();
  assert.equal(app.plays.length, 2);
  assert.equal(loadDuration(app, 1), 1.05);
});

test('A brief caption cannot be swallowed by the preceding grace period', async () => {
  const app = narration(['One.', 'Stop!', 'Continue.'], [3, 0.8, 4]);
  await settle();
  assert.equal(app.status().cueCount, 3);
  await tickAt(app, 3.5);
  assert.equal(app.plays.length, 2);
});

test('Unfinished English phrases can cross the old time limit but not a long silence', async () => {
  const fragments = ['When you wake up', 'in the middle of the night', 'and realize that', 'something is wrong.', 'Later.'];
  const app = setup({
    captions: fragments.map((utf8, i) => ({
      tStartMs: [0, 2000, 4000, 6000, 12000][i], dDurationMs: i === 3 ? 3000 : 2000, segs: [{ utf8 }]
    })),
    translate: () => 'First.\nLater.'
  });
  app.toggle();
  await settle();
  assert.deepEqual(app.queries, [fragments.slice(0, 4).join(' ') + '\nLater.']);
  assert.equal(app.status().cueCount, 2);
});

test('Long silent gaps reset pacing and do not add another punctuation delay', async () => {
  const app = setup({ secondCue: true, translate: () => 'First.\nSecond.' });
  app.toggle();
  await settle();
  loadDuration(app, 9);
  app.video.currentTime = 4.9;
  app.audio.onended();
  await settle();
  await tickAt(app, 6);
  assert.equal(app.plays.length, 2);
  assert.equal(loadDuration(app, 1), 1.05);
});

test('Changing video speed does not carry a clamped audio rate into the next sentence', async () => {
  const app = narration(['One.', 'Two.', 'Three.']);
  await settle();
  app.video.playbackRate = 0.5;
  assert.equal(loadDuration(app, 1), 0.75);
  app.video.currentTime = 2.5;
  app.audio.onended();
  await settle();
  app.video.playbackRate = 1.5;
  await tickAt(app, 3);
  assert.equal(loadDuration(app, 1), 1.05 * 1.5);
});

test('Longer punctuation pauses count elapsed silence and do not shift subtitles', async () => {
  const app = narration(['Wait...', 'Go.', 'End.']);
  await settle();
  app.video.currentTime = 2.95;
  app.audio.onended();
  await settle();
  await tickAt(app, 3.15);
  assert.equal(app.overlay['vietdub-subtitle-vi'].textContent, 'Go.');
  assert.equal(app.plays.length, 1);
  await tickAt(app, 3.28);
  assert.equal(app.plays.length, 2);
});

test('Gemini captions keep their original per-cue rate and grace period', async () => {
  const app = setup({ captions: captions.slice(0, 3) });
  app.gemini('captions');
  await settle();
  assert.equal(loadDuration(app, 6), 1.65);
  await tickAt(app, 3.6);
  assert.equal(app.plays.length, 2);
});

const workersAccount = 'b'.repeat(32);
const cloudEndpoints = [
  ['groq', 'https://api.groq.com/openai/v1', 'openai/gpt-oss-20b'],
  ['openrouter', 'https://openrouter.ai/api/v1', 'vendor/example:free'],
  ['deepseek', 'https://api.deepseek.com', 'deepseek-flash'],
  ['cloudflare', 'https://api.cloudflare.com/client/v4/accounts/' + workersAccount + '/ai', '@cf/qwen/qwen3-30b-a3b-fp8']
];

function chatResponse(lines) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(lines) } }] });
}

for (const [provider, base, model] of cloudEndpoints) {
  test(provider + ' lists text models and translates aligned captions without recording audio', async () => {
    const requests = [];
    const workers = provider === 'cloudflare';
    const key = 'example-' + provider;
    const app = setup({ secondCue: true, cloudReply(url, options) {
      requests.push({ url, ...options });
      if (url.endsWith('/key')) return Response.json({ data: {} });
      if (options.body) return chatResponse({ line1: 'Second', line0: 'First' });
      if (workers) return Response.json({ success: true, result: [{ name: model }] });
      return Response.json({ data: [
        { id: model, supported_parameters: ['response_format'] },
        { id: 'whisper-large-v3' }, { id: 'hidden', active: false },
        { id: 'audio', architecture: { output_modalities: ['audio'] } }
      ] });
    } });
    const list = await app.listCloud(provider, key, workersAccount);
    assert.equal(list.ok, true);
    assert.deepEqual(Array.from(list.models, m => m.id), [model]);
    if (provider === 'openrouter') assert.equal(requests[0].url, base + '/key');
    assert.equal(requests.at(-1).url, base + (workers ? '/models/search?task=Text%20Generation&per_page=100&page=1' : '/models'));
    assert.ok(requests.every(req => !req.body));
    app.session[provider + 'Key'] = key;
    app.session[provider + 'Models'] = list.models;
    if (workers) app.session.cloudflareAccount = workersAccount;
    assert.equal(app.startCloud(provider, model, 'audio').ok, false);
    assert.equal(app.startCloud(provider, model).ok, true);
    await settle();
    assert.equal(app.status().cloudProvider, provider);
    assert.equal(app.status().cloudModel, model);
    assert.equal(app.status().geminiMode, '');
    assert.equal(app.status().translatedCount, 2);
    assert.deepEqual(app.tts, ['First', 'Second']);
    assert.equal(requests.at(-1).url, base + (workers ? '/v1' : '') + '/chat/completions');
    for (const req of requests) {
      assert.equal(req.headers.Authorization, 'Bearer ' + key);
      assert.equal(req.redirect, 'error');
      assert.equal(req.credentials, 'omit');
      assert.ok(!req.url.includes(key));
    }
    const payload = JSON.parse(requests.at(-1).body);
    assert.equal(payload.model, model);
    assert.deepEqual(JSON.parse(payload.messages[1].content).lines, { line0: 'Hello', line1: 'Bye' });
    if (provider === 'deepseek') assert.equal(payload.thinking.type, 'disabled');
    if (provider === 'groq') assert.equal(payload.reasoning_effort, 'low');
    assert.ok(!JSON.stringify([payload, app.status()]).includes(key));
    assert.equal(app.tracks.length + app.geminiCalls.length + app.queries.length + app.localCalls.length, 0);
    app.stopGemini();
    app.stopCloud('unrelated');
    assert.equal(app.status().enabled, true);
    assert.equal(app.reload({ videoId: 'A', from: 'captions', engine: 'google', confirmed: true }).ok, false);
    app.stopCloud(provider);
    assert.equal(app.status().enabled, false);
  });
}

test('Cloud permissions, invalid accounts and unknown models fail before network access', async () => {
  const calls = [];
  const cloudReply = url => calls.push(url);
  const denied = setup({ cloudPermission: false, cloudReply });
  assert.equal((await denied.listCloud('groq', 'key')).ok, false);
  const app = setup({ cloudReply });
  assert.equal((await app.listCloud('cloudflare', 'key', 'bad/id')).ok, false);
  assert.equal((await app.listCloud('constructor', 'key')).ok, false);
  assert.equal(app.startCloud('unknown', 'example').ok, false);
  app.session.groqKey = 'example';
  app.session.groqModels = [{ id: 'first' }];
  app.startCloud('groq', 'other');
  await settle();
  assert.equal(app.status().enabled, false);
  assert.deepEqual(calls, []);
  assert.deepEqual(app.queries, []);
});

test('OpenRouter rejects a bad key before accessing the public catalog', async () => {
  const calls = [];
  const app = setup({ cloudReply(url) {
    calls.push(url);
    return new Response('private-value', { status: 401 });
  } });
  const result = await app.listCloud('openrouter', 'private-value');
  assert.equal(result.ok, false);
  assert.doesNotMatch(result.error, /private-value/);
  assert.deepEqual(calls, ['https://openrouter.ai/api/v1/key']);
});

for (const reason of ['quota', 'partial', 'wrong keys']) {
  test('Cloud failure stops playback without retries or provider fallback on ' + reason, async () => {
    let calls = 0;
    const app = setup({ secondCue: true, cloudReply() {
      calls++;
      if (reason === 'quota') return new Response('private-value', { status: 429 });
      return chatResponse(reason === 'partial' ? { line0: 'First' } : { line0: 'First', line9: 'Other' });
    } });
    app.session.groqKey = 'private-value';
    app.session.groqModels = [{ id: 'example' }];
    app.startCloud('groq', 'example');
    await settle();
    app.advance(60000);
    app.fire(140);
    await settle();
    assert.equal(calls, 1);
    assert.equal(app.status().enabled, false);
    assert.ok(app.status().loadError);
    assert.doesNotMatch(app.status().loadError, /private-value/);
    assert.equal(app.tts.length + app.queries.length + app.geminiCalls.length + app.localCalls.length, 0);
  });
}

test('Switching cloud providers ignores late translations and pins the new provider to one video', async () => {
  let finish;
  const app = setup({ cloudReply(url) {
    if (url.includes('api.groq.com')) return new Promise(resolve => { finish = resolve; });
    return chatResponse({ line0: 'New' });
  } });
  for (const id of ['groq', 'deepseek']) {
    app.session[id + 'Key'] = 'example-' + id;
    app.session[id + 'Models'] = [{ id }];
    app.startCloud(id, id);
    await settle();
  }
  finish(chatResponse({ line0: 'Old' }));
  await settle();
  assert.deepEqual(app.tts, ['New']);
  assert.equal(app.status().cloudProvider, 'deepseek');
  app.navigate('B');
  app.fire(650);
  await settle();
  assert.equal(app.status().enabled, false);
  assert.deepEqual(app.queries, []);
});
