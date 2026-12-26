// Reuse the extension harness. All fetches and storage calls stay inside the mock.
const test = require('node:test');
const assert = require('node:assert/strict');

function wavResponse() {
  const wav = Buffer.alloc(92);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(24000, 24);
  wav.writeUInt32LE(48000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  const audio = { type: 'audio', mime_type: 'audio/wav', data: wav.toString('base64') };
  return Response.json({ status: 'completed', steps: [{ type: 'model_output', content: [audio] }] });
}

test('Default narration has one engine selector with exactly Google TTS and Gemini TTS', () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'popup.html'), 'utf8');
  const selectors = [...html.matchAll(/<select id="ttsEngine">([\s\S]*?)<\/select>/g)];
  assert.equal(selectors.length, 1);
  const options = [...selectors[0][1].matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)];
  assert.deepEqual(options.map(m => m.slice(1)), [['google', 'Google TTS'], ['gemini', 'Gemini TTS']]);
  assert.doesNotMatch(html, /localOnly|Local processing only|speechVoice|<details id="geminiTts"/);
});

exports.checkPreferences = async function ({
  elements, keyStore, localSettings, syncSets, sentTabMessages, lastStatusCb, settle, confirm
}) {
  const engine = elements.get('ttsEngine');
  const panel = elements.get('geminiTts');
  const voice = elements.get('geminiVoice');
  const apply = elements.get('applyGeminiVoice');
  const choices = () => sentTabMessages.filter(m => m.type === 'SET_GEMINI_VOICE');
  const originalKeys = { ...keyStore };
  const originalLocal = { ...localSettings };
  const before = syncSets.length;
  const status = { ok: true, enabled: true, videoId: 'A' };
  lastStatusCb(status);
  assert.equal(engine.value, 'google');
  assert.equal(panel.hidden, true);
  engine.value = 'gemini';
  engine.dispatch('change');
  assert.equal(panel.hidden, false);
  assert.equal(voice.options.length, 31);
  assert.equal(apply.disabled, true);
  voice.value = 'Kore';
  voice.dispatch('change');
  lastStatusCb(status);
  assert.equal(elements.get('statusTitle').textContent, 'Gemini TTS is off');
  assert.equal(voice.value, 'Kore');
  assert.equal(apply.disabled, false);
  assert.equal(choices().length, 0);
  apply.dispatch('click');
  await settle();
  assert.deepEqual({ ...choices()[0] }, { type: 'SET_GEMINI_VOICE', videoId: 'A', voice: 'Kore' });
  lastStatusCb({ ...status, geminiVoice: 'Kore' });
  assert.notEqual(elements.get('statusTitle').textContent, 'Gemini TTS is off');
  assert.equal(elements.get('stopGeminiVoice').hidden, false);
  assert.ok(!engine.disabled);
  elements.get('stopGeminiVoice').dispatch('click');
  await settle();
  assert.equal(choices()[1].voice, '');
  lastStatusCb({ ...status, videoId: 'B' });
  assert.equal(voice.value, '');
  assert.equal(apply.disabled, true);
  confirm(false);
  engine.value = 'google';
  engine.dispatch('change');
  assert.equal(engine.value, 'gemini');
  confirm(true);
  engine.value = 'google';
  engine.dispatch('change');
  assert.equal(panel.hidden, true);
  assert.deepEqual(syncSets.slice(before).map(p => ({ ...p })), [{ ttsEngine: 'gemini' }, { ttsEngine: 'google' }]);
  assert.deepEqual(keyStore, originalKeys);
  assert.deepEqual(localSettings, originalLocal);

  confirm(false);
  const button = elements.get('rememberGemini');
  button.dispatch('click');
  await settle();
  assert.equal(localSettings.rememberedGemini, undefined);
  confirm(true);
  button.dispatch('click');
  await settle();
  assert.equal(localSettings.rememberedGemini.geminiKey, 'fake-popup-key');
  assert.doesNotMatch(JSON.stringify([syncSets, sentTabMessages]), /fake-popup-key/);
  elements.get('forgetGemini').dispatch('click');
  await settle();
  assert.equal(localSettings.rememberedGemini, undefined);
  assert.equal(keyStore.geminiKey, undefined);
  assert.equal(keyStore.cloudflareKey, 'secret-workers');
};

exports.registerVoiceTests = function ({ setup, settle }) {
  test('Only an explicit choice on a running video uses Gemini speech', async () => {
    const app = setup({ geminiReply: wavResponse });
    assert.equal(app.setVoice('Kore').ok, false);
    app.toggle();
    await settle();
    assert.equal(app.setVoice('Kore').ok, false);
    assert.deepEqual(app.plays, ['audio']);
    app.emitSyncChange({ ttsEngine: { newValue: 'gemini' } });
    await settle();
    assert.equal(app.setVoice('Kore', 'B').ok, false);
    assert.equal(app.geminiCalls.length, 0);
    assert.equal(app.setVoice('Kore').ok, true);
    await settle();
    assert.equal(app.geminiCalls.length, 1);
    const { url, headers, body } = app.geminiCalls[0];
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
    assert.equal(headers['x-goog-api-key'], 'test-key');
    assert.equal(body.store, false);
    assert.equal(body.model, 'gemini-3.8-flash-lite-tts');
    assert.equal(body.input[0].content[0].text, app.tts[0]);
    assert.equal(body.generation_config.speech_config[0].voice, 'Kore');
    assert.equal(body.response_format.mime_type, 'audio/wav');
    assert.doesNotMatch(JSON.stringify([url, body, app.status()]), /test-key/);
    assert.match(app.plays.at(-1), /^data:audio\/wav;base64,UklGR/);
    app.video.dispatchEvent(new Event('seeked'));
    await settle();
    assert.equal(app.geminiCalls.length, 1);
    app.setVoice('Puck');
    await settle();
    assert.equal(app.geminiCalls.length, 2);
    assert.equal(app.geminiCalls[1].body.generation_config.speech_config[0].voice, 'Puck');
    app.setVoice('');
    await settle();
    assert.equal(app.status().geminiVoice, '');
    assert.equal(app.tts.length, 1);
    app.emitSyncChange({ ttsEngine: { newValue: 'google' } });
    await settle();
    assert.equal(app.plays.at(-1), 'audio');
    assert.equal(app.queries.length, 1);
  });

  for (const [reason, opts, expectedCalls] of [
    ['missing key', { geminiKey: '' }, 0],
    ['missing permission', { cloudPermission: false }, 0],
    ['quota', { geminiReply: () => new Response('sensitive', { status: 429 }) }, 1],
    ['invalid audio', { geminiReply: () => Response.json({ steps: [] }) }, 1],
    ['timeout', { geminiReply: () => { throw new Error('sensitive'); } }, 1]
  ]) {
    test('Gemini speech keeps captions without retries or fallback on ' + reason, async () => {
      const app = setup({ secondCue: true, ttsEngine: 'gemini', ...opts });
      app.toggle();
      await settle();
      const plays = app.plays.length;
      app.setVoice('Kore');
      await settle();
      app.video.currentTime = 6.2;
      app.fire(140);
      app.fire(1100);
      await settle();
      assert.equal(app.geminiCalls.length, expectedCalls);
      assert.equal(app.plays.length, plays);
      assert.equal(app.tts.length, 0);
      assert.equal(app.video.volume, 0.45);
      assert.equal(app.status().enabled, true);
      assert.ok(app.status().ttsWarning);
      assert.doesNotMatch(app.status().ttsWarning, /sensitive/);
      assert.ok(app.overlay['vietdub-subtitle-vi'].textContent);
    });
  }

  test('Unknown voices never reach the network', async () => {
    const app = setup({ ttsEngine: 'gemini' });
    app.toggle();
    await settle();
    app.setVoice('constructor');
    await settle();
    assert.equal(app.geminiCalls.length, 0);
    assert.ok(app.status().ttsWarning);
  });

  test('Changing voices while paused waits for play and rejects stale audio', async () => {
    let finish;
    const app = setup({ ttsEngine: 'gemini', geminiReply: () => new Promise(resolve => { finish = resolve; }) });
    app.toggle();
    await settle();
    app.pause(true);
    app.setVoice('Zephyr');
    await settle();
    assert.equal(app.geminiCalls.length, 0);
    app.pause(false);
    await settle();
    app.emitSyncChange({ ttsEngine: { newValue: 'google' } });
    assert.equal(app.geminiCalls[0].signal.aborted, true);
    finish(wavResponse());
    await settle();
    assert.deepEqual(app.plays, ['audio']);
  });

  test('Gemini speech prefetches one line and never follows automatic navigation', async () => {
    const captions = [0, 3, 6].map(i => ({
      tStartMs: i * 1000, dDurationMs: 3000, segs: [{ utf8: 'Line ' + i + '.' }]
    }));
    const app = setup({ captions, lang: 'vi', ttsEngine: 'gemini', localOnly: true, geminiReply: wavResponse });
    assert.deepEqual(app.syncWrites, []);
    app.toggle();
    await settle();
    assert.equal(app.geminiCalls.length + app.tts.length + app.plays.length, 0);
    assert.ok(app.overlay['vietdub-subtitle-vi'].textContent);
    app.setVoice('Sulafat');
    await settle();
    assert.equal(app.geminiCalls.length, 2);
    assert.equal(app.status().geminiVoice, 'Sulafat');
    app.navigate('B');
    app.fire(650);
    await settle();
    assert.equal(app.status().geminiVoice, '');
    assert.equal(app.geminiCalls.length, 2);
    assert.equal(app.tts.length, 0);
    assert.equal(app.plays.length, 1);
    assert.equal(app.status().enabled, true);
  });

  test('A failed prefetch stops new requests until the user explicitly retries', async () => {
    let calls = 0;
    const app = setup({
      secondCue: true, lang: 'vi', ttsEngine: 'gemini',
      geminiReply: () => ++calls === 2 ? new Response('', { status: 429 }) : wavResponse()
    });
    app.toggle();
    await settle();
    app.setVoice('Puck');
    await settle();
    assert.match(app.status().ttsWarning, /429/);
    app.video.currentTime = 6.4;
    app.fire(140);
    await settle();
    assert.equal(calls, 2);
    app.setVoice('Puck');
    await settle();
    assert.equal(calls, 3);
    assert.equal(app.status().ttsWarning, '');
    assert.match(app.plays.at(-1), /^data:audio\/wav/);
    app.toggle();
    app.toggle();
    await settle();
    assert.equal(app.status().geminiVoice, '');
    assert.equal(calls, 3);
  });

  test('Removing Gemini access clears the voice without restarting translation', async () => {
    const app = setup({ ttsEngine: 'gemini', geminiReply: wavResponse });
    app.toggle();
    await settle();
    app.setVoice('Kore');
    await settle();
    app.stopCloud('gemini');
    await settle();
    assert.equal(app.status().geminiVoice, '');
    assert.equal(app.status().enabled, true);
    assert.equal(app.queries.length, 1);
    assert.equal(app.geminiCalls.length, 1);
    assert.equal(app.tts.length, 0);
    assert.equal(app.plays.length, 1);
  });
};
