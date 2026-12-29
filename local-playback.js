// One instance per local caption session or seek. All positions are video seconds.
class LocalCaptionBuffer {
  constructor(previous) {
    this.started = performance.now();
    this.batchSize = 1;
    this.initial = true;
    // A seek invalidates pending work, but the same player may still be paused by us.
    this.held = previous?.held;
    this.stats = { bufferedSeconds: 0, waiting: Boolean(this.held) };
  }

  captionsReady() {
    this.stats.captionsMs = Math.round(performance.now() - this.started);
  }

  release(video) {
    const held = this.held;
    this.held = null;
    this.stats.waiting = false;
    if (held && held.video === video && video.paused && !video.ended && !video.seeking) {
      video.play().catch(() => {}); // The browser may require a user gesture.
    }
  }

  sync(video, secondsToMissing, enabled) {
    const ready = secondsToMissing >= 6;
    if (this.held && (!video.paused || this.held.video !== video)) {
      // Manual play takes precedence until the buffer recovers.
      this.release(null);
      this.bypass = true;
    }
    if (ready || !enabled || video.ended) {
      this.initial = false;
      // After an error or a disabled wait, let the queue recover before pausing again.
      this.bypass = !ready;
      this.release(video);
      return;
    }
    if (this.held) {
      if (performance.now() - this.held.since >= 15000) {
        this.bypass = true;
        this.release(video);
      }
      return;
    }
    if (video.paused || this.bypass || (!this.initial && secondsToMissing >= 2)) return;
    this.held = { video, since: performance.now() };
    this.stats.waiting = true;
    video.pause();
  }

  next(cues, index, now) {
    const horizon = now + 25;
    let first = index;
    let end = now;
    while (first < cues.length && cues[first].start < horizon && cues[first].translated) {
      end = cues[first].end;
      first++;
    }
    this.stats.bufferedSeconds = Math.max(0, Math.round((end - now) * 10) / 10);
    if (first >= cues.length || cues[first].start >= horizon) {
      if (this.filling) console.debug('[VietDub local] buffer', { bufferedSeconds: this.stats.bufferedSeconds });
      this.filling = false;
      return null;
    }
    this.filling = true;

    // Always prioritize a missing current line, even on a batch-capable model.
    const limit = first === index ? 1 : this.batchSize;
    let count = 1;
    while (count < limit && cues[first + count]?.start < horizon && !cues[first + count].translated) {
      count++;
    }
    return { first, count };
  }

  translated(first, count, started, response) {
    this.batchSize = response.batchSize === 4 ? 4 : 1;
    const now = performance.now();
    this.stats.firstTranslationMs ??= Math.round(now - this.started);
    this.stats.translationMs = Math.round(now - started);
    const { loadMs, promptMs, generationMs } = response.timings || {};
    Object.assign(this.stats, { loadMs, promptMs, generationMs, cached: response.cached === true });
    console.debug('[VietDub local] translation', {
      first, count, cached: this.stats.cached, translationMs: this.stats.translationMs, loadMs, promptMs, generationMs,
      captionsMs: this.stats.captionsMs, firstTranslationMs: this.stats.firstTranslationMs
    });
  }

  speechReady(index, started) {
    this.stats.ttsMs = Math.round(performance.now() - started);
    console.debug('[VietDub local] TTS', { index, ttsMs: this.stats.ttsMs });
  }

  playing(index) {
    if (this.stats.firstAudioMs != null) return;
    this.stats.firstAudioMs = Math.round(performance.now() - this.started);
    console.debug('[VietDub local] first audio', { index, firstAudioMs: this.stats.firstAudioMs });
  }
}
