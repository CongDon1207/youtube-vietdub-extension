const test = require('node:test');
const assert = require('node:assert/strict');

module.exports = function registerLocalPlaybackTests({ setup, settle }) {
  const captions = Array.from({ length: 60 }, (_, i) => ({
    tStartMs: i * 3000, dDurationMs: 2800, segs: [{ utf8: 'Line ' + i + '.' }]
  }));
  const local = options => setup({ captions, translationEngine: 'ollama', localSmartSync: false, ...options });
  const reply = (lines, extra) => Response.json({ translations: lines.map(line => 'Translation ' + line), ...extra });

  async function slowPlayer(paused = false, clips = captions) {
    const pending = [];
    const localTask = (_, { lines }) => new Promise(resolve => pending.push({ resolve, lines }));
    const app = local({ localSmartSync: true, captions: clips, localTask });
    app.finish = async failed => {
      const { resolve, lines } = pending.shift();
      resolve(failed ? new Response(null, { status: 503 }) : reply(lines, { cached: true }));
      await settle();
    };
    if (paused) app.pause(true);
    app.toggle();
    await settle();
    return app;
  }

  test('Smart sync waits for six seconds, prefetches speech and refills below two', async () => {
    const app = await slowPlayer();
    assert.equal(app.video.paused, true);
    await app.finish();
    assert.equal(app.status().localPlayback.waiting, true);
    assert.equal(app.status().localPlayback.cached, true);
    assert.equal(app.tts.length, 1);
    assert.equal(app.plays.length, 0);
    await app.finish();
    assert.equal(app.video.paused, false);
    assert.equal(app.plays.length, 1);
    assert.equal(app.localCalls.length, 3);
    app.video.currentTime = 4;
    app.fire(140);
    assert.equal(app.video.paused, false);
    app.video.currentTime = 4.1;
    app.fire(140);
    assert.equal(app.video.paused, true);
    await app.finish();
    assert.equal(app.video.paused, true);
    await app.finish();
    assert.equal(app.video.paused, false);
    assert.equal(app.tts.filter(line => line.endsWith('Line 0.')).length, 1);
  });

  test('Smart sync respects manual pause, manual play, silence and the final cue', async () => {
    const paused = await slowPlayer(true);
    await paused.finish();
    await paused.finish();
    assert.equal(paused.video.paused, true);
    assert.equal(paused.plays.length, 0);
    const manual = await slowPlayer();
    manual.pause(false);
    manual.fire(140);
    assert.equal(manual.video.paused, false);
    const gap = await slowPlayer(false, captions.slice(4));
    assert.equal(gap.video.paused, false);
    const last = await slowPlayer(false, captions.slice(0, 1));
    await last.finish();
    assert.equal(last.video.paused, false);
  });

  test('Smart sync releases only its own pause on timeout, error, disable or stop', async () => {
    for (const release of [app => app.advance(15000), app => app.finish(true),
      app => app.emitSyncChange({ localSmartSync: { newValue: false } }), app => app.toggle()]) {
      const app = await slowPlayer();
      await release(app);
      app.fire(140);
      app.fire(140);
      assert.equal(app.video.paused, false);
    }
    const app = await slowPlayer();
    app.navigate('B');
    await app.finish();
    assert.equal(app.video.paused, true);
    assert.equal(app.plays.length, 0);
  });

  test('A seek during a hold resumes only after the destination is ready', async () => {
    const app = await slowPlayer();
    app.video.currentTime = 42;
    app.video.dispatchEvent(new Event('seeking'));
    app.video.dispatchEvent(new Event('seeked'));
    await settle();
    await app.finish();
    assert.equal(app.tts.length, 0);
    await app.finish();
    assert.equal(app.video.paused, true);
    await app.finish();
    assert.equal(app.video.paused, false);
    assert.match(app.tts[0], /Line 14/);
    assert.equal(app.plays.length, 1);
  });

  test('Local captions fill a moving 25-second window with nearby context', async () => {
    const app = local();
    app.toggle();
    await settle();
    assert.equal(app.status().translatedCount, 9);
    assert.equal(app.status().localPlayback.bufferedSeconds, 26.8);
    assert.deepEqual(app.localCalls[0].data.lines, ['Line 0.']);
    assert.deepEqual(app.localCalls[0].data.context.after, ['Line 1.', 'Line 2.']);
    assert.deepEqual(app.localCalls[6].data.context.before, ['Line 4.', 'Line 5.']);
    assert.ok(app.localCalls.every(c => c.data.lines.length === 1));
    assert.match(app.tts[0], /Line 0/);
    assert.deepEqual(app.plays, ['audio']);
    app.video.currentTime = 12;
    app.fire(140);
    await settle();
    assert.equal(app.localCalls.length, 13);
    assert.deepEqual(app.localCalls.at(-1).data.lines, ['Line 12.']);
    assert.deepEqual(app.queries, []);
  });

  test('Speech starts before the second request finishes and records stage timings', async () => {
    let finishFirst;
    const app = local({
      delayAudio: true,
      localTask: (_, { lines }) => new Promise(resolve => {
        if (lines[0] === 'Line 0.') finishFirst = () => resolve(reply(lines, {
          timings: { loadMs: 400, promptMs: 50, generationMs: 150 }, batchSize: 4
        }));
      })
    });
    app.toggle();
    await settle();
    assert.deepEqual(app.localCalls[0].data.lines, ['Line 0.']);
    app.advance(650);
    finishFirst();
    await settle();
    assert.equal(app.localCalls[1].data.lines.length, 4);
    assert.equal(app.tts.length, 1);
    app.advance(120);
    app.releaseAudio();
    await settle();
    assert.equal(app.plays.length, 1);
    const stats = app.status().localPlayback;
    assert.equal(stats.captionsMs, 0);
    assert.equal(stats.firstTranslationMs, 650);
    assert.equal(stats.translationMs, 650);
    assert.equal(stats.loadMs, 400);
    assert.equal(stats.promptMs, 50);
    assert.equal(stats.generationMs, 150);
    assert.equal(stats.ttsMs, 120);
    assert.equal(stats.firstAudioMs, 770);
    assert.doesNotMatch(JSON.stringify(stats), /Line|Translation /);
  });

  test('Qwen batches stop at the time horizon, including across silent gaps', async () => {
    const app = local({
      captions: captions.filter(c => c.tStartMs >= 9000),
      localTask: (_, { lines }) => reply(lines, { batchSize: 4 })
    });
    app.toggle();
    await settle();
    assert.deepEqual(app.localCalls.map(c => c.data.lines.length), [1, 4, 1]);
    assert.deepEqual(app.localCalls.at(-1).data.lines, ['Line 8.']);
    assert.equal(app.plays.length, 0);
    app.video.currentTime = 9;
    app.fire(140);
    await settle();
    assert.equal(app.plays.length, 1);
    assert.deepEqual(app.localCalls.at(-1).data.lines, ['Line 9.', 'Line 10.', 'Line 11.']);
  });

  test('A seek prioritizes the destination and ignores late source failures', async () => {
    const pending = [];
    const app = local({ localTask: () => new Promise(resolve => pending.push(resolve)) });
    app.toggle();
    await settle();
    app.video.seeking = true;
    app.video.currentTime = 42;
    app.video.dispatchEvent(new Event('seeking'));
    app.fire(140);
    assert.equal(app.localCalls.length, 1);
    app.video.seeking = false;
    app.video.dispatchEvent(new Event('seeked'));
    await settle();
    assert.deepEqual(app.localCalls[1].data.lines, ['Line 14.']);
    pending[0](new Response(null, { status: 503 }));
    await settle();
    assert.equal(app.status().retryingTranslation, false);
    assert.equal(app.tts.length, 0);
    pending[1](reply(['Line 14.']));
    await settle();
    app.fire(140);
    assert.deepEqual(app.tts, ['Translation Line 14.']);
    assert.equal(app.plays.length, 1);
    assert.equal(app.localCalls.length, 3);
  });

  test('A late first translation cannot speak over a later cue', async () => {
    let finish;
    const app = local({ localTask: (_, { lines }) => new Promise(resolve => {
      finish = () => resolve(reply(lines));
    }) });
    app.toggle();
    await settle();
    app.video.currentTime = 6.5;
    finish();
    await settle();
    assert.equal(app.tts.length, 0);
    assert.deepEqual(app.localCalls[1].data.lines, ['Line 2.']);
    finish();
    await settle();
    assert.deepEqual(app.tts, ['Translation Line 2.']);
    assert.equal(app.plays.length, 1);
  });

  test('Pause during TTS keeps a bounded buffer and resumes the current cue once', async () => {
    const app = local({ delayAudio: true });
    app.toggle();
    await settle();
    app.pause(true);
    app.releaseAudio();
    await settle();
    app.fire(140);
    assert.equal(app.localCalls.length, 9);
    assert.equal(app.plays.length, 0);
    app.pause(false);
    await settle();
    app.fire(140);
    assert.equal(app.plays.length, 1);
    assert.equal(app.tts.filter(line => line.endsWith('Line 0.')).length, 1);
  });

  test('A paused seek discards pending speech and only plays the destination on resume', async () => {
    const app = local({ delayAudio: true });
    app.toggle();
    await settle();
    const releaseOld = app.releaseAudio;
    app.pause(true);
    app.video.currentTime = 60;
    app.video.dispatchEvent(new Event('seeking'));
    app.fire(140);
    releaseOld();
    await settle();
    assert.equal(app.localCalls.length, 9);
    app.video.dispatchEvent(new Event('seeked'));
    await settle();
    assert.equal(app.localCalls.length, 18);
    assert.equal(app.tts.length, 1);
    assert.equal(app.plays.length, 0);
    assert.equal(app.status().localPlayback.ttsMs, undefined);
    app.pause(false);
    assert.match(app.tts[1], /Line 20\./);
    app.releaseAudio();
    await settle();
    app.fire(140);
    assert.equal(app.plays.length, 1);
  });

  test('A paused transition keeps the next cue silent until playback resumes', async () => {
    const app = local();
    app.toggle();
    await settle();
    app.audio.onended();
    await settle();
    app.pause(true);
    app.video.currentTime = 3;
    app.fire(140);
    assert.equal(app.plays.length, 1);
    app.pause(false);
    app.fire(140);
    await settle();
    assert.equal(app.plays.length, 2);
    assert.equal(app.tts.filter(line => line.endsWith('Line 1.')).length, 1);
  });

  test('Stopping and reloading isolate old responses and clear measurements', async () => {
    const pending = [];
    const app = local({ localTask: () => new Promise(resolve => pending.push(resolve)) });
    app.toggle();
    await settle();
    app.toggle();
    assert.equal(app.status().localPlayback, null);
    app.reload({ videoId: 'A', from: '', engine: 'ollama' });
    await settle();
    pending[0](reply(['obsolete']));
    await settle();
    assert.equal(app.status().translatedCount, 0);
    assert.equal(app.tts.length, 0);
    pending[1](reply(['current']));
    await settle();
    assert.deepEqual(app.tts, ['Translation current']);
    app.navigate('B');
    pending[2](reply(['obsolete']));
    await settle();
    assert.equal(app.status().localPlayback, null);
    assert.equal(app.plays.length, 1);
  });
};
