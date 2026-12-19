// Run with node --test (Node 22+). No network or browser profile is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const settle = () => new Promise(resolve => setImmediate(resolve));

function setup({ volume = 0.45, autoEnable = false, direct = true, lang = 'en', secondCue = false,
  translate = () => 'Xin chào', delayAudio = false } = {}) {
  const window = Object.assign(new EventTarget(), {
    location: new URL('https://www.youtube.com/watch?v=A')
  });
  const video = Object.assign(new EventTarget(), {
    volume, currentTime: 0, paused: false, playbackRate: 1
  });
  const element = () => ({
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    style: {}, appendChild() {}, contains: () => true,
    set innerHTML(value) { this.value = value; }
  });
  const player = element();
  player.getPlayerResponse = () => {
    const videoId = window.location.searchParams.get('v');
    const baseUrl = direct ? 'https://www.youtube.com/api/timedtext?v=' + videoId + '&lang=' + lang : '';
    return {
      videoDetails: { videoId },
      captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: lang, baseUrl }] } }
    };
  };
  const document = Object.assign(new EventTarget(), {
    getElementById: () => player,
    querySelector: q => q.startsWith('video') ? video : null,
    createElement: element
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

  const queries = [], tts = [], plays = [];
  let releaseAudio, background, content;
  async function fetch(url) {
    const params = new URL(url).searchParams;
    if (url.includes('/api/timedtext')) {
      const utf8 = params.get('tlang') || params.get('kind') ||
        ({ fr: 'Bonjour', vi: 'Xin chào', en: 'Hello' })[params.get('lang')];
      const events = [{ tStartMs: 0, dDurationMs: 5000, segs: [{ utf8 }] }];
      if (secondCue) events.push({ tStartMs: 6000, dDurationMs: 2000, segs: [{ utf8: 'Bye' }] });
      return Response.json({ events });
    }
    queries.push(params.get('q'));
    const value = await translate();
    return value === null ? new Response('', { status: 503 }) : Response.json([[[value]]]);
  }
  window.fetch = fetch;
  const chrome = {
    storage: {
      sync: { get: (defaults, cb) => cb({ ...defaults, autoEnable }) },
      onChanged: { addListener() {} }
    },
    runtime: {
      onInstalled: { addListener() {} },
      onMessage: { addListener(fn) { background = fn; } },
      sendMessage(msg, cb) {
        if (msg.type !== 'FETCH_TTS') return background(msg, {}, cb);
        tts.push(msg.text);
        releaseAudio = () => cb({ ok: true, chunks: ['audio'] });
        if (!delayAudio) releaseAudio();
      }
    }
  };
  let now = Date.now();
  const context = vm.createContext({
    Date: { now: () => now },
    window, document, fetch, chrome, URL, CustomEvent, AbortSignal,
    XMLHttpRequest: class {},
    Audio: class {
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
  chrome.runtime.onMessage.addListener = fn => { content = fn; };
  run('page-bridge.js');
  run('content.js');
  function message(type) {
    let result;
    content({ type }, {}, res => { result = res; });
    return result;
  }
  return {
    video, queries, tts, plays, fire,
    advance(ms) { now += ms; },
    status: () => message('GET_STATUS'),
    toggle: () => message('TOGGLE_DUB'),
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
    }
  };
}

test('English captions are translated and spoken once', async () => {
  const app = setup();
  app.toggle();
  await settle();
  app.fire(140);
  assert.deepEqual(app.queries, ['Hello']);
  assert.deepEqual(app.tts, ['Xin chào']);
  assert.equal(app.plays.length, 1);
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
