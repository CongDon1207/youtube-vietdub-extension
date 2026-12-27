const test = require('node:test');
const assert = require('node:assert/strict');

module.exports = function registerPlaybackTests({ setup, settle }) {
  const captions = Array.from({ length: 600 }, (_, i) => ({
    tStartMs: i * 3000, dDurationMs: 2800, segs: [{ utf8: 'Line ' + i + '.' }]
  }));

  test('YouTube speaker markers stay out of Gemini captions and narration', async () => {
    const app = setup({
      captions: [{ segs: [{ utf8: '>' }, { utf8: '> My name is Alex [music] >> Hi!' }] }],
      geminiReply() {
        const text = JSON.stringify({ line0: '>> Alex. > > Hi!' });
        return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
      }
    });
    app.gemini('captions');
    await settle();
    const input = JSON.parse(app.geminiCalls[0].body.contents[0].parts[0].text);
    assert.equal(input.lines.line0, 'My name is Alex Hi!');
    assert.equal(app.overlay['vietdub-subtitle-en'].textContent, input.lines.line0);
    assert.equal(app.overlay['vietdub-subtitle-vi'].textContent, 'Alex. Hi!');
    assert.deepEqual(app.tts, ['Alex. Hi!']);
  });

  test('Narration skips caption decorations and noise but keeps meaningful symbols', async () => {
    const app = setup({
      lang: 'vi',
      captions: [{ segs: [{ utf8: '» [background noise] C++:\n> Is 5 > 3?\n• 50%\n▶ 8 >> 1' }] }]
    });
    app.toggle();
    await settle();
    assert.deepEqual(app.tts, ['C++: Is 5 > 3? 50% 8 >> 1']);
  });

  test('Speaker markers and music alone stay silent while comparisons remain intact', async () => {
    const app = setup({ captions: [
      { segs: [{ utf8: '>> [music]' }] },
      { tStartMs: 3000, segs: [{ utf8: '>> Is 5 > 3?' }] }
    ] });
    app.gemini('captions');
    await settle();
    assert.equal(app.status().cueCount, 1);
    assert.deepEqual(app.tts, []);
    const input = JSON.parse(app.geminiCalls[0].body.contents[0].parts[0].text);
    assert.deepEqual(input.lines, { line0: 'Is 5 > 3?' });
  });

  test('Google waits while paused and only translates a small window near playback', async () => {
    const app = setup({ captions, translateReply: line => Response.json([[[line]]]) });
    app.pause(true);
    app.toggle();
    await settle();
    assert.equal(app.queries.length, 0);
    app.pause(false);
    await settle();
    app.fire(140);
    await settle();
    assert.equal(app.status().translatedCount, 12);
    assert.equal(app.queries.length, 1);
    app.video.currentTime = 900;
    app.video.dispatchEvent(new Event('seeked'));
    await settle();
    assert.equal(app.status().translatedCount, 24);
    assert.match(app.queries.at(-1), /^Line 300\./);
  });

  test('Legacy browser voice and local-only settings cannot block Google TTS or change Ollama', async () => {
    const app = setup({ translationEngine: 'ollama', ttsEngine: 'speech', localOnly: true });
    assert.deepEqual(app.syncWrites, [{ ttsEngine: 'google' }]);
    app.toggle();
    await settle();
    assert.equal(app.status().translationEngine, 'ollama');
    assert.equal(app.localCalls[0].path, '/translate');
    assert.deepEqual(app.plays, ['audio']);
    assert.equal(app.tts.length, 1);
    app.emitSyncChange({ localOnly: { newValue: true }, speechVoiceUri: { newValue: 'retired' } });
    await settle();
    assert.equal(app.status().enabled, true);
    assert.equal(app.tts.length, 1);
  });

  test('Old local-only preferences do not override the player or block cloud translation', async () => {
    const app = setup({ localOnly: true, translationEngine: 'ollama' });
    assert.deepEqual(app.syncWrites, []);
    app.clickPlayer();
    await settle();
    assert.equal(app.status().translationEngine, 'google');
    assert.equal(app.tts.length, 1);
    assert.equal(app.gemini('captions').ok, true);
    await settle();
    assert.equal(app.geminiCalls.length, 1);
  });

  test('A pending Google response cannot play after selecting Gemini', async () => {
    const app = setup({ delayAudio: true, autoDuck: false });
    app.toggle();
    await settle();
    assert.equal(app.tts.length, 1);
    app.emitSyncChange({ ttsEngine: { newValue: 'gemini' } });
    app.releaseAudio();
    await settle();
    assert.deepEqual(app.plays, []);
    assert.equal(app.geminiCalls.length, 0);
    assert.equal(app.video.volume, 0.45);
    assert.ok(app.overlay['vietdub-subtitle-vi'].textContent);
  });

  test('Buffering pauses narration and playing resumes it exactly once', async () => {
    const app = setup();
    app.toggle();
    await settle();
    app.video.dispatchEvent(new Event('waiting'));
    app.fire(140);
    assert.equal(app.audio.paused, true);
    app.video.dispatchEvent(new Event('playing'));
    app.video.dispatchEvent(new Event('playing'));
    assert.equal(app.audio.paused, false);
    assert.equal(app.plays.length, 2);
    assert.equal(app.tts.length, 1);
  });

  test('A download finishing during buffering waits for the video', async () => {
    const app = setup({ delayAudio: true });
    app.toggle();
    await settle();
    app.video.dispatchEvent(new Event('waiting'));
    app.releaseAudio();
    await settle();
    assert.equal(app.plays.length, 0);
    app.video.dispatchEvent(new Event('playing'));
    await settle();
    assert.equal(app.plays.length, 1);
    assert.equal(app.tts.length, 1);
  });

  test('Ducking remembers user changes and ignores extension-originated volume events', async () => {
    const app = setup({ volume: 0.8 });
    app.toggle();
    await settle();
    app.video.dispatchEvent(new Event('volumechange'));
    app.video.volume = 0.3;
    app.video.dispatchEvent(new Event('volumechange'));
    app.video.dispatchEvent(new Event('volumechange'));
    assert.equal(app.video.volume, 0.15);
    app.toggle();
    assert.equal(app.video.volume, 0.3);
  });

  for (const invalid of ['<html>not a subtitle file</html>', '{"events":[{"segs":[]}]}', '{"events": [']) {
    test('Invalid direct captions fall back to native capture: ' + invalid, async () => {
      const app = setup({ directCaptionReply: () => new Response(invalid) });
      app.toggle();
      await settle();
      assert.equal(app.status().isLoadingSubs, true);
      await app.capture('lang=en');
      await settle();
      assert.equal(app.status().translatedCount, 1);
    });
  }

  test('A Gemini speech-only model list is valid without exposing it as a translator', async () => {
    const app = setup({ listReply: () => Response.json({ models: [{ name: 'models/gemini-3.8-flash-lite-tts' }] }) });
    const result = await app.listModels();
    assert.equal(result.ok, true);
    assert.equal(result.models.length, 0);
    assert.equal(app.geminiCalls.length, 0);
  });

  test('A slow Gemini request skips stale lines and cancels on seek and stop', async () => {
    let finish;
    const app = setup({ captions, lang: 'vi', ttsEngine: 'gemini', geminiReply: () => new Promise(resolve => { finish = resolve; }) });
    app.toggle();
    await settle();
    app.setVoice('Kore');
    await settle();
    for (const time of [3, 6, 9, 12, 15]) {
      app.video.currentTime = time;
      app.fire(140);
      await settle();
    }
    assert.equal(app.geminiCalls.length, 1);
    const old = finish;
    app.video.currentTime = 30;
    app.video.dispatchEvent(new Event('seeked'));
    await settle();
    assert.equal(app.geminiCalls[0].signal.aborted, true);
    assert.equal(app.geminiCalls.length, 2);
    assert.equal(app.geminiCalls[1].body.input[0].content[0].text, 'Line 10.');
    old(new Response('', { status: 429 }));
    await settle();
    assert.equal(app.status().ttsWarning, '');
    app.toggle();
    assert.equal(app.geminiCalls[1].signal.aborted, true);
  });
};
