// YouTube VietDub — Main Content Script (ISOLATED world)
// Orchestrates subtitle loading, smart sentence merging, progressive Vietnamese translation,
// synchronized voiceover (Google TTS + Web Speech API), auto-ducking, bilingual overlay & controls.

(() => {
  if (window.__vietdubContentInitialized) return;
  window.__vietdubContentInitialized = true;

  const DEFAULT_SETTINGS = {
    enabled: false,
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

  let settings = { ...DEFAULT_SETTINGS };

  // Active video session state
  let currentVideoId = null;
  let videoEl = null;
  let cues = []; // Array<{ id, start, end, nextStart, en, vi, translated }>
  let sourceLang = 'en';
  let isLoadingSubs = false;
  let loadError = '';
  let sessionToken = 0; // Incremented on video change or disable to cancel stale async work
  let enableTimer = null;

  // Translation state
  const translatingChunks = new Set();
  const translationError = 'Không dịch được một số đoạn. VietDub sẽ tự thử lại khi phát.';
  let retryTranslationAt = 0;

  // TTS & Audio Ducking state
  const ttsPrefetchCache = new Map(); // cueIndex -> Promise<string[]>
  let audioEl = null;
  let activeCueIndex = -1;
  let lastTriggeredCueIndex = -1;
  let isSpeaking = false;
  let speakRunId = 0;

  let savedOriginalVolume = null;
  let unduckTimer = null;
  let schedulerTimer = null;

  // UI elements
  let playerBtn = null;
  let subtitleOverlay = null;
  let subtitleViEl = null;
  let subtitleEnEl = null;
  let toastEl = null;
  let toastTimer = null;

  // =========================================================================
  // Utilities & Bridge Communication
  // =========================================================================

  function getVideoIdFromUrl() {
    try {
      const url = new URL(window.location.href);
      if (url.pathname === '/watch') {
        return url.searchParams.get('v');
      }
      if (url.pathname.startsWith('/shorts/')) {
        return url.pathname.split('/')[2] || null;
      }
      if (url.pathname.startsWith('/live/')) {
        return url.pathname.split('/')[2] || null;
      }
    } catch (_e) {}
    return null;
  }

  function getMoviePlayer() {
    return document.getElementById('movie_player') || document.querySelector('.html5-video-player');
  }

  function decodeHtmlEntities(str) {
    if (!str) return '';
    const el = document.createElement('textarea');
    el.innerHTML = str;
    return el.value;
  }

  function cleanSubtitleText(raw) {
    if (!raw) return '';
    let text = decodeHtmlEntities(raw);
    text = text.replace(/<[^>]+>/g, ' ');
    text = text.replace(/\u200B/g, '');
    text = text.replace(/\s+/g, ' ').trim();
    return text;
  }

  function isNoiseOnlyCue(text) {
    if (!text) return true;
    // Skip pure music/sound markers like [Music], (Applause), ♪ ♪
    const stripped = text
      .replace(/\[[^\]]*\]/g, '')
      .replace(/\([^)]*\)/g, '')
      .replace(/[♪♫♬♩•\-\s.,!?]+/g, '');
    return stripped.length === 0;
  }

  function requestBridge(eventName, responseEventName, payload, timeoutMs = 6000) {
    return new Promise((resolve) => {
      const requestId = `vd_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      let settled = false;

      const onResponse = (ev) => {
        if (ev.detail && ev.detail.requestId === requestId) {
          settled = true;
          window.removeEventListener(responseEventName, onResponse);
          clearTimeout(timer);
          resolve(ev.detail);
        }
      };

      window.addEventListener(responseEventName, onResponse);
      const timer = setTimeout(() => {
        if (!settled) {
          window.removeEventListener(responseEventName, onResponse);
          resolve({ ok: false, error: 'Bridge timeout' });
        }
      }, timeoutMs);

      window.dispatchEvent(
        new CustomEvent(eventName, {
          detail: { ...payload, requestId }
        })
      );
    });
  }

  function sendBackgroundMessage(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
          } else {
            resolve(res || { ok: false, error: 'Empty response' });
          }
        });
      } catch (err) {
        resolve({ ok: false, error: err.message });
      }
    });
  }

  // =========================================================================
  // Subtitle Parsing & Smart Sentence Merging
  // =========================================================================

  function parseTimedTextBody(body) {
    if (!body) return [];
    const trimmed = body.trim();

    // 1. JSON3 format
    if (trimmed.startsWith('{')) {
      try {
        const json = JSON.parse(trimmed);
        if (Array.isArray(json.events)) {
          const rawCues = [];
          for (const ev of json.events) {
            if (!Array.isArray(ev.segs)) continue;
            const start = (ev.tStartMs || 0) / 1000;
            const dur = (ev.dDurationMs || 2000) / 1000;
            const text = cleanSubtitleText(ev.segs.map((s) => s.utf8 || '').join(''));
            if (!text || isNoiseOnlyCue(text)) continue;
            rawCues.push({
              start,
              end: start + Math.max(dur, 0.35),
              text
            });
          }
          return rawCues;
        }
      } catch (_e) {}
    }

    // 2. XML format (<p t="..." d="..."> or <text start="..." dur="...">)
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(trimmed, 'text/xml');
      const rawCues = [];

      const pNodes = doc.querySelectorAll('p');
      if (pNodes.length > 0) {
        pNodes.forEach((node) => {
          const tMs = parseFloat(node.getAttribute('t') || '0');
          const dMs = parseFloat(node.getAttribute('d') || '2000');
          const text = cleanSubtitleText(node.textContent || '');
          if (!text || isNoiseOnlyCue(text)) return;
          const start = tMs / 1000;
          const end = start + Math.max(dMs / 1000, 0.35);
          rawCues.push({ start, end, text });
        });
        return rawCues;
      }

      const textNodes = doc.querySelectorAll('text');
      if (textNodes.length > 0) {
        textNodes.forEach((node) => {
          const start = parseFloat(node.getAttribute('start') || '0');
          const dur = parseFloat(node.getAttribute('dur') || '2');
          const text = cleanSubtitleText(node.textContent || '');
          if (!text || isNoiseOnlyCue(text)) return;
          rawCues.push({ start, end: start + Math.max(dur, 0.35), text });
        });
        return rawCues;
      }
    } catch (_e) {}

    return [];
  }

  function mergeRawCues(rawCues, alreadyVietnamese = false) {
    if (!rawCues || rawCues.length === 0) return [];

    // Sort by start time and remove duplicates
    const sorted = [...rawCues].sort((a, b) => a.start - b.start);
    const deduped = [];
    for (const c of sorted) {
      const prev = deduped[deduped.length - 1];
      if (prev && Math.abs(prev.start - c.start) < 0.08 && prev.text === c.text) {
        prev.end = Math.max(prev.end, c.end);
        continue;
      }
      deduped.push({ ...c });
    }

    // Merge short ASR fragments into natural speakable sentences
    const merged = [];
    let acc = null;

    const flush = () => {
      if (!acc) return;
      const text = acc.text.replace(/\s+/g, ' ').trim();
      if (text && !isNoiseOnlyCue(text)) {
        merged.push({
          id: merged.length,
          start: acc.start,
          end: Math.max(acc.end, acc.start + 0.6),
          nextStart: null,
          en: alreadyVietnamese ? '' : text,
          vi: alreadyVietnamese ? text : '',
          translated: alreadyVietnamese
        });
      }
      acc = null;
    };

    for (const c of deduped) {
      if (!acc) {
        acc = { start: c.start, end: c.end, text: c.text };
        continue;
      }

      const gap = c.start - acc.end;
      const combinedLen = acc.text.length + 1 + c.text.length;
      const combinedDur = c.end - acc.start;
      const endsWithSentence = /[.!?…]["']?$/.test(acc.text.trim());

      const shouldBreak =
        gap > 0.75 ||
        (endsWithSentence && acc.text.length >= 28) ||
        combinedLen > 145 ||
        combinedDur > 7.5;

      if (shouldBreak) {
        flush();
        acc = { start: c.start, end: c.end, text: c.text };
      } else {
        acc.text = `${acc.text} ${c.text}`;
        acc.end = Math.max(acc.end, c.end);
      }
    }
    flush();

    // Link nextStart and prevent overlapping end > nextStart
    for (let i = 0; i < merged.length; i++) {
      if (i + 1 < merged.length) {
        merged[i].nextStart = merged[i + 1].start;
        if (merged[i].end > merged[i + 1].start) {
          merged[i].end = Math.max(merged[i].start + 0.4, merged[i + 1].start - 0.05);
        }
      } else {
        merged[i].nextStart = merged[i].end + 3.0;
      }
    }

    return merged;
  }

  function chooseBestTrack(tracks) {
    if (!Array.isArray(tracks) || tracks.length === 0) return null;

    // Priority 1: Manual English track (en, en-US, en-GB...)
    const manualEn = tracks.find(
      (t) => t.languageCode && t.languageCode.toLowerCase().startsWith('en') && t.kind !== 'asr'
    );
    if (manualEn) return manualEn;

    // Priority 2: Auto-generated English track
    const autoEn = tracks.find(
      (t) => t.languageCode && t.languageCode.toLowerCase().startsWith('en')
    );
    if (autoEn) return autoEn;

    // Priority 3: Vietnamese track directly (if non-English video has Vietnamese CC)
    const viTrack = tracks.find(
      (t) => t.languageCode && t.languageCode.toLowerCase().startsWith('vi')
    );
    if (viTrack) return viTrack;

    // Priority 4: Any manual track (Google Translate auto-detects source language!)
    const anyManual = tracks.find((t) => t.kind !== 'asr');
    if (anyManual) return anyManual;

    // Priority 5: First available track
    return tracks[0];
  }

  // =========================================================================
  // Progressive Translation
  // =========================================================================

  async function translateRange(startIndex, count, token) {
    if (!cues.length || token !== sessionToken || Date.now() < retryTranslationAt) return;
    const endIndex = Math.min(cues.length, startIndex + count);
    const indicesToTranslate = [];

    for (let i = startIndex; i < endIndex; i++) {
      if (!cues[i].translated && !translatingChunks.has(i) && cues[i].en) {
        indicesToTranslate.push(i);
        translatingChunks.add(i);
      }
    }

    if (indicesToTranslate.length === 0) return;

    const texts = indicesToTranslate.map((i) => cues[i].en);
    const sl = sourceLang && sourceLang.startsWith('en') ? 'en' : 'auto';
    const res = await sendBackgroundMessage({
      type: 'TRANSLATE_BATCH',
      texts,
      sl,
      tl: 'vi'
    });

    if (token !== sessionToken) return;

    const translations = res?.ok && Array.isArray(res.translations) ? res.translations : [];
    let failed = false;
    for (const [k, idx] of indicesToTranslate.entries()) {
      translatingChunks.delete(idx);
      const value = translations[k];
      if (typeof value !== 'string' || !value.trim()) {
        failed = true;
        continue;
      }
      cues[idx].vi = value.trim();
      cues[idx].translated = true;
    }
    if (failed) {
      if (!retryTranslationAt) showToast(translationError, 4500, true);
      retryTranslationAt = Date.now() + 5000;
    }
  }

  async function translateAllInBackground(startAroundIndex, token) {
    const batchSize = 20;
    // First translate forward from current position
    for (let i = startAroundIndex; i < cues.length; i += batchSize) {
      if (token !== sessionToken || !settings.enabled || retryTranslationAt) return;
      await translateRange(i, batchSize, token);
    }
    // Then translate earlier segments (in case user started mid-video and seeks back)
    for (let i = 0; i < startAroundIndex; i += batchSize) {
      if (token !== sessionToken || !settings.enabled || retryTranslationAt) return;
      await translateRange(i, batchSize, token);
    }
  }

  // =========================================================================
  // Loading Subtitles for Current Video
  // =========================================================================

  async function loadSubtitlesForVideo(videoId, token) {
    isLoadingSubs = true;
    loadError = '';
    cues = [];
    ttsPrefetchCache.clear();
    translatingChunks.clear();
    updatePlayerButtonUI();
    showToast('Đang tải phụ đề video...', 4000);

    // Retry briefly if YouTube player hasn't populated tracks right after SPA navigation
    let tracksResp = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (token !== sessionToken) return false;
      tracksResp = await requestBridge('vietdub:request-tracks', 'vietdub:tracks-response', {
        videoId
      });
      if (tracksResp && Array.isArray(tracksResp.tracks) && tracksResp.tracks.length > 0) {
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }

    if (token !== sessionToken) return false;

    const tracks = tracksResp?.tracks || [];
    const chosen = chooseBestTrack(tracks);

    if (!chosen) {
      isLoadingSubs = false;
      loadError = 'Video này chưa có phụ đề để thuyết minh.';
      updatePlayerButtonUI();
      showToast(loadError, 4500, true);
      return false;
    }

    sourceLang = (chosen.languageCode || 'en').toLowerCase();
    const isAlreadyVi = sourceLang.startsWith('vi');

    const captionResp = await requestBridge(
      'vietdub:fetch-caption',
      'vietdub:fetch-caption-response',
      { videoId, track: chosen },
      6500
    );

    if (token !== sessionToken) return false;

    if (!captionResp || !captionResp.ok || !captionResp.body) {
      isLoadingSubs = false;
      loadError = captionResp?.error || 'Không lấy được nội dung phụ đề.';
      updatePlayerButtonUI();
      showToast(loadError, 4500, true);
      return false;
    }

    const rawCues = parseTimedTextBody(captionResp.body);
    cues = mergeRawCues(rawCues, isAlreadyVi);

    if (cues.length === 0) {
      isLoadingSubs = false;
      loadError = 'Phụ đề trống hoặc không có lời thoại.';
      updatePlayerButtonUI();
      showToast(loadError, 4000, true);
      return false;
    }

    // Determine starting cue index based on current playback position
    const now = videoEl ? videoEl.currentTime : 0;
    const startIdx = Math.max(0, findCueIndexAtTime(now));

    if (!isAlreadyVi) {
      showToast('Đang dịch sang Tiếng Việt...', 3000);
      await translateRange(startIdx, 16, token);
      if (token !== sessionToken) return false;
      // Continue translating remaining cues asynchronously
      translateAllInBackground(startIdx + 16, token);
    }

    isLoadingSubs = false;
    updatePlayerButtonUI();
    if (!retryTranslationAt) showToast(`Đã bật thuyết minh Tiếng Việt (${cues.length} đoạn)`, 2800);
    return true;
  }

  // =========================================================================
  // Audio Ducking & Volume Control
  // =========================================================================

  function setVideoVolumeSafely(vol) {
    if (!videoEl) return;
    const clamped = Math.max(0, Math.min(1, vol));
    try {
      videoEl.volume = clamped;
    } catch (_e) {}
  }

  function captureOriginalVolume() {
    if (!videoEl) return;
    if (savedOriginalVolume === null) {
      savedOriginalVolume = videoEl.volume;
    }
  }

  function applyDucking(speakingNow) {
    if (!videoEl || !settings.enabled) return;
    captureOriginalVolume();

    if (unduckTimer) {
      clearTimeout(unduckTimer);
      unduckTimer = null;
    }

    if (speakingNow || !settings.autoDuck) {
      setVideoVolumeSafely(settings.autoDuck
        ? Math.min(settings.originalVolume, savedOriginalVolume)
        : settings.originalVolume);
    } else {
      // Wait briefly before smoothly restoring original audio during silent gaps
      unduckTimer = setTimeout(() => {
        if (!isSpeaking && settings.enabled && settings.autoDuck && savedOriginalVolume !== null) {
          setVideoVolumeSafely(savedOriginalVolume);
        }
      }, 1100);
    }
  }

  function restoreOriginalVolume() {
    if (unduckTimer) {
      clearTimeout(unduckTimer);
      unduckTimer = null;
    }
    if (videoEl && savedOriginalVolume !== null) {
      setVideoVolumeSafely(savedOriginalVolume);
    }
    savedOriginalVolume = null;
  }

  // =========================================================================
  // TTS Engines (Google TTS MP3 + Web Speech API)
  // =========================================================================

  function ensureAudioElement() {
    if (!audioEl) {
      audioEl = new Audio();
      audioEl.preload = 'auto';
      audioEl.preservesPitch = true;
      audioEl.mozPreservesPitch = true;
      audioEl.webkitPreservesPitch = true;
    }
    return audioEl;
  }

  function prefetchGoogleTts(cueIndex) {
    if (settings.ttsEngine !== 'google') return;
    if (cueIndex < 0 || cueIndex >= cues.length) return;
    const cue = cues[cueIndex];
    if (!cue || !cue.translated || !cue.vi) return;
    if (ttsPrefetchCache.has(cueIndex)) return;

    const promise = sendBackgroundMessage({
      type: 'FETCH_TTS',
      text: cue.vi,
      lang: 'vi'
    }).then((res) => (res && res.ok && Array.isArray(res.chunks) ? res.chunks : []));

    ttsPrefetchCache.set(cueIndex, promise);

    // Keep cache small
    if (ttsPrefetchCache.size > 40) {
      const oldest = ttsPrefetchCache.keys().next().value;
      ttsPrefetchCache.delete(oldest);
    }
  }

  function stopSpeaking() {
    speakRunId++;
    isSpeaking = false;
    activeCueIndex = -1;

    if (audioEl) {
      try {
        audioEl.pause();
        audioEl.removeAttribute('src');
        audioEl.load();
      } catch (_e) {}
    }

    try {
      if (window.speechSynthesis && (window.speechSynthesis.speaking || window.speechSynthesis.pending)) {
        window.speechSynthesis.cancel();
      }
    } catch (_e) {}

    if (settings.enabled && settings.autoDuck) {
      applyDucking(false);
    }
  }

  function pauseSpeaking() {
    if (settings.ttsEngine === 'google' && audioEl && !audioEl.paused) {
      try {
        audioEl.pause();
      } catch (_e) {}
    } else if (settings.ttsEngine === 'speech') {
      try {
        if (window.speechSynthesis && window.speechSynthesis.speaking) {
          window.speechSynthesis.pause();
        }
      } catch (_e) {}
    }
  }

  function resumeSpeaking() {
    if (!settings.enabled || !isSpeaking) return;
    if (settings.ttsEngine === 'google' && audioEl && audioEl.src && audioEl.paused) {
      audioEl.play().catch(() => {});
    } else if (settings.ttsEngine === 'speech') {
      try {
        if (window.speechSynthesis && window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
        }
      } catch (_e) {}
    }
  }

  function computeAdaptiveRate(audioDurationSec, cue) {
    const videoRate = videoEl ? videoEl.playbackRate || 1 : 1;
    const base = settings.baseRate * videoRate;
    const maxAllowed = Math.min(settings.maxAutoRate * Math.max(1, videoRate), 2.1);

    if (!audioDurationSec || !isFinite(audioDurationSec) || !videoEl) {
      return Math.max(0.75, Math.min(maxAllowed, base));
    }

    const now = videoEl.currentTime;
    const availableWindow = Math.max(
      cue.end - now,
      (cue.nextStart || cue.end + 1.2) - now - 0.12
    );

    if (availableWindow <= 0.4) {
      return maxAllowed;
    }

    const neededRate = audioDurationSec / availableWindow;
    return Math.max(0.75, Math.min(maxAllowed, Math.max(base, neededRate)));
  }

  function playSingleAudioUrl(url, cue, runId, totalChunks) {
    return new Promise((resolve) => {
      if (runId !== speakRunId || !settings.enabled) return resolve(false);

      const el = ensureAudioElement();
      el.volume = Math.max(0, Math.min(1, settings.voiceVolume));
      el.preservesPitch = true;

      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        el.onended = null;
        el.onerror = null;
        el.onloadedmetadata = null;
        resolve(ok);
      };

      el.onloadedmetadata = () => {
        if (runId !== speakRunId) return done(false);
        const estTotalDur = (el.duration || 0) * totalChunks;
        el.playbackRate = computeAdaptiveRate(estTotalDur, cue);
      };

      el.onended = () => done(true);
      el.onerror = () => done(false);

      el.src = url;
      el.playbackRate = Math.max(
        0.75,
        Math.min(2.0, settings.baseRate * (videoEl ? videoEl.playbackRate || 1 : 1))
      );

      if (videoEl && videoEl.paused) {
        // Don't start playing if video paused while fetching
        return done(false);
      }

      el.play().catch(() => done(false));
    });
  }

  async function speakWithGoogleTts(cueIndex, runId) {
    const cue = cues[cueIndex];
    if (!cue || !cue.vi) return;

    // Prefetch next 2 cues right away
    prefetchGoogleTts(cueIndex + 1);
    prefetchGoogleTts(cueIndex + 2);

    let chunksPromise = ttsPrefetchCache.get(cueIndex);
    if (!chunksPromise) {
      prefetchGoogleTts(cueIndex);
      chunksPromise = ttsPrefetchCache.get(cueIndex);
    }

    const chunks = await chunksPromise;
    if (runId !== speakRunId || !settings.enabled || !videoEl) return;
    if (videoEl.paused) {
      // No audio has started yet. Reuse the downloaded chunks on the next play.
      lastTriggeredCueIndex = -1;
      return;
    }
    if (!chunks || chunks.length === 0) return;

    isSpeaking = true;
    activeCueIndex = cueIndex;
    applyDucking(true);

    for (let i = 0; i < chunks.length; i++) {
      if (runId !== speakRunId || !settings.enabled) break;
      await playSingleAudioUrl(chunks[i], cue, runId, chunks.length);
    }

    if (runId === speakRunId) {
      isSpeaking = false;
      activeCueIndex = -1;
      applyDucking(false);
    }
  }

  function pickVietnameseSpeechVoice() {
    if (!window.speechSynthesis) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    if (settings.speechVoiceUri) {
      const exact = voices.find((v) => v.voiceURI === settings.speechVoiceUri);
      if (exact) return exact;
    }
    const viVoices = voices.filter(
      (v) => v.lang && (v.lang.toLowerCase().startsWith('vi') || /viet/i.test(v.name))
    );
    if (viVoices.length === 0) return null;

    // Prefer Neural / Online / Natural / Google voices
    const preferred = viVoices.find((v) => /natural|online|hoaimy|namminh|google/i.test(v.name));
    return preferred || viVoices[0];
  }

  function speakWithWebSpeech(cueIndex, runId) {
    const cue = cues[cueIndex];
    if (!cue || !cue.vi || !window.speechSynthesis) return;

    const voice = pickVietnameseSpeechVoice();
    if (!voice) {
      // Chrome on Windows often lacks Vietnamese system voices -> auto-fallback to Google TTS!
      showToast('Chrome chưa có giọng tiếng Việt hệ thống — tự chuyển sang Google TTS.', 3800);
      settings.ttsEngine = 'google';
      chrome.storage.sync.set({ ttsEngine: 'google' });
      speakWithGoogleTts(cueIndex, runId);
      return;
    }

    try {
      window.speechSynthesis.cancel();
    } catch (_e) {}

    const utter = new SpeechSynthesisUtterance(cue.vi);
    utter.lang = voice.lang || 'vi-VN';
    utter.voice = voice;
    utter.volume = Math.max(0, Math.min(1, settings.voiceVolume));

    // Estimate speaking duration (~14 Vietnamese chars/sec at 1.0x)
    const estDur = cue.vi.length / 13.5;
    utter.rate = computeAdaptiveRate(estDur, cue);

    utter.onstart = () => {
      if (runId !== speakRunId) return;
      isSpeaking = true;
      activeCueIndex = cueIndex;
      applyDucking(true);
    };

    utter.onend = () => {
      if (runId !== speakRunId) return;
      isSpeaking = false;
      activeCueIndex = -1;
      applyDucking(false);
    };

    utter.onerror = () => {
      if (runId !== speakRunId) return;
      isSpeaking = false;
      activeCueIndex = -1;
      applyDucking(false);
    };

    window.speechSynthesis.speak(utter);
  }

  function speakCue(cueIndex) {
    if (!settings.enabled || !videoEl || videoEl.paused) return;
    const cue = cues[cueIndex];
    if (!cue || !cue.translated || !cue.vi) return;

    stopSpeaking();
    const runId = ++speakRunId;
    lastTriggeredCueIndex = cueIndex;

    if (settings.ttsEngine === 'speech') {
      speakWithWebSpeech(cueIndex, runId);
    } else {
      speakWithGoogleTts(cueIndex, runId);
    }
  }

  // =========================================================================
  // Playback Sync Loop
  // =========================================================================

  function findCueIndexAtTime(timeSec) {
    if (!cues.length) return -1;
    // Binary search for cue covering timeSec
    let lo = 0;
    let hi = cues.length - 1;
    let candidate = -1;

    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= timeSec + 0.15) {
        candidate = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    if (candidate >= 0 && timeSec <= cues[candidate].end + 0.25) {
      return candidate;
    }
    return -1;
  }

  function renderSubtitleOverlay(cue) {
    if (!subtitleOverlay) return;

    const player = getMoviePlayer();
    if (player) {
      const controlsVisible = !player.classList.contains('ytp-autohide');
      subtitleOverlay.classList.toggle('vietdub-controls-visible', controlsVisible);
    }

    if (!settings.enabled || settings.subtitleMode === 'off' || !cue) {
      subtitleOverlay.classList.remove('vietdub-visible');
      return;
    }

    const viText = cue.translated ? cue.vi : (retryTranslationAt ? 'Chưa dịch được' : '...');
    const enText = cue.en || '';

    subtitleViEl.textContent = viText;
    subtitleViEl.style.fontSize = `${settings.subtitleFontSize}px`;

    if (settings.subtitleMode === 'bilingual' && enText) {
      subtitleEnEl.textContent = enText;
      subtitleEnEl.style.fontSize = `${Math.max(12, Math.round(settings.subtitleFontSize * 0.72))}px`;
      subtitleEnEl.style.display = 'block';
    } else {
      subtitleEnEl.style.display = 'none';
    }

    subtitleOverlay.classList.add('vietdub-visible');
  }

  function onSyncTick() {
    if (!videoEl || !settings.enabled || !cues.length) {
      renderSubtitleOverlay(null);
      return;
    }

    const now = videoEl.currentTime;
    const idx = findCueIndexAtTime(now);

    if (retryTranslationAt && Date.now() >= retryTranslationAt) {
      retryTranslationAt = 0;
      translateAllInBackground(Math.max(0, idx), sessionToken);
    }

    if (idx < 0) {
      renderSubtitleOverlay(null);
      return;
    }

    const cue = cues[idx];
    renderSubtitleOverlay(cue);

    // If user jumped to an untranslated section, prioritize translating it now
    if (!cue.translated) {
      if (!retryTranslationAt && !translatingChunks.has(idx)) translateRange(idx, 14, sessionToken);
      return;
    }

    // Prefetch upcoming TTS audio ahead of time
    if (settings.ttsEngine === 'google') {
      prefetchGoogleTts(idx);
      prefetchGoogleTts(idx + 1);
    }

    if (videoEl.paused) return;

    // Trigger voiceover for new cue
    if (idx !== lastTriggeredCueIndex) {
      // If previous cue is still speaking, give a brief 0.55s grace window if it just started overlapping
      if (isSpeaking && activeCueIndex >= 0 && activeCueIndex === idx - 1) {
        const elapsedInNewCue = now - cue.start;
        if (elapsedInNewCue < 0.55) {
          return;
        }
      }
      speakCue(idx);
    }
  }

  function startScheduler() {
    if (schedulerTimer) clearInterval(schedulerTimer);
    schedulerTimer = setInterval(onSyncTick, 140);
  }

  function stopScheduler() {
    if (schedulerTimer) {
      clearInterval(schedulerTimer);
      schedulerTimer = null;
    }
  }

  // =========================================================================
  // Enable / Disable Dubbing
  // =========================================================================

  function setNativeCaptionVisibility(hide) {
    const player = getMoviePlayer();
    if (player) {
      player.classList.toggle('vietdub-hide-native-cc', Boolean(hide));
    }
  }

  function scheduleEnable(videoId, delay) {
    clearTimeout(enableTimer);
    const token = sessionToken;
    enableTimer = setTimeout(() => {
      enableTimer = null;
      if (token === sessionToken && videoId === getVideoIdFromUrl()) enableDubbing();
    }, delay);
  }

  function endSession() {
    clearTimeout(enableTimer);
    enableTimer = null;
    sessionToken++;
    translatingChunks.clear();
    retryTranslationAt = 0;
    if (isLoadingSubs) cues = [];
    isLoadingSubs = false;
    settings.enabled = false;
    stopScheduler();
    stopSpeaking();
    restoreOriginalVolume();
    setNativeCaptionVisibility(false);
    renderSubtitleOverlay(null);
    lastTriggeredCueIndex = -1;
  }

  async function enableDubbing() {
    const vid = getVideoIdFromUrl();
    if (!vid) {
      showToast('Hãy mở một video YouTube để bật thuyết minh.', 3000);
      return;
    }

    clearTimeout(enableTimer);
    enableTimer = null;
    attachVideoElement();
    settings.enabled = true;
    setNativeCaptionVisibility(settings.subtitleMode !== 'off');
    updatePlayerButtonUI();

    const token = ++sessionToken;
    lastTriggeredCueIndex = -1;

    if (currentVideoId !== vid || cues.length === 0) {
      currentVideoId = vid;
      const ok = await loadSubtitlesForVideo(vid, token);
      if (!ok || token !== sessionToken) {
        return;
      }
    } else {
      showToast('Đã bật thuyết minh Tiếng Việt', 2000);
      const start = Math.max(0, findCueIndexAtTime(videoEl?.currentTime || 0));
      translateAllInBackground(start, token);
    }

    applyDucking(false);
    startScheduler();
    onSyncTick();
  }

  function disableDubbing() {
    endSession();
    updatePlayerButtonUI();
    showToast('Đã tắt thuyết minh Tiếng Việt', 1800);
  }

  function toggleDubbing() {
    if (settings.enabled) {
      disableDubbing();
    } else {
      enableDubbing();
    }
  }

  // =========================================================================
  // Video Element Binding
  // =========================================================================

  function onVideoPause() {
    if (settings.enabled) pauseSpeaking();
  }

  function onVideoPlay() {
    if (settings.enabled) {
      resumeSpeaking();
      onSyncTick();
    }
  }

  function onVideoSeek() {
    if (!settings.enabled) return;
    stopSpeaking();
    lastTriggeredCueIndex = -1;
    onSyncTick();
  }

  function onVideoRateChange() {
    if (!settings.enabled || !audioEl || audioEl.paused || activeCueIndex < 0) return;
    const cue = cues[activeCueIndex];
    if (cue) {
      audioEl.playbackRate = computeAdaptiveRate(audioEl.duration, cue);
    }
  }

  function attachVideoElement() {
    const found = document.querySelector('video.html5-main-video') || document.querySelector('video');
    if (!found || found === videoEl) return;

    if (videoEl) {
      videoEl.removeEventListener('pause', onVideoPause);
      videoEl.removeEventListener('play', onVideoPlay);
      videoEl.removeEventListener('seeking', onVideoSeek);
      videoEl.removeEventListener('seeked', onVideoSeek);
      videoEl.removeEventListener('ratechange', onVideoRateChange);
    }

    videoEl = found;
    videoEl.addEventListener('pause', onVideoPause);
    videoEl.addEventListener('play', onVideoPlay);
    videoEl.addEventListener('seeking', onVideoSeek);
    videoEl.addEventListener('seeked', onVideoSeek);
    videoEl.addEventListener('ratechange', onVideoRateChange);
  }

  // =========================================================================
  // Player UI Injection (Button, Bilingual Subtitle Overlay, Toast)
  // =========================================================================

  function showToast(text, durationMs = 2600, isError = false) {
    const player = getMoviePlayer();
    if (!player) return;

    if (!toastEl || !player.contains(toastEl)) {
      toastEl = document.createElement('div');
      toastEl.id = 'vietdub-toast';
      player.appendChild(toastEl);
    }

    toastEl.textContent = text;
    toastEl.classList.toggle('vietdub-toast-error', Boolean(isError));
    toastEl.classList.add('vietdub-toast-show');

    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (toastEl) toastEl.classList.remove('vietdub-toast-show');
    }, durationMs);
  }

  function ensureSubtitleOverlay() {
    const player = getMoviePlayer();
    if (!player) return;

    if (subtitleOverlay && player.contains(subtitleOverlay)) return;

    subtitleOverlay = document.createElement('div');
    subtitleOverlay.id = 'vietdub-subtitle-overlay';

    const box = document.createElement('div');
    box.className = 'vietdub-subtitle-box';

    subtitleViEl = document.createElement('div');
    subtitleViEl.className = 'vietdub-subtitle-vi';

    subtitleEnEl = document.createElement('div');
    subtitleEnEl.className = 'vietdub-subtitle-en';

    box.appendChild(subtitleViEl);
    box.appendChild(subtitleEnEl);
    subtitleOverlay.appendChild(box);
    player.appendChild(subtitleOverlay);
  }

  function updatePlayerButtonUI() {
    if (!playerBtn) return;
    playerBtn.classList.toggle('vietdub-active', Boolean(settings.enabled));
    playerBtn.classList.toggle('vietdub-loading', Boolean(isLoadingSubs));
    playerBtn.setAttribute('aria-pressed', settings.enabled ? 'true' : 'false');
    playerBtn.title = settings.enabled
      ? 'Tắt thuyết minh Tiếng Việt (Alt+V)'
      : 'Bật thuyết minh Tiếng Việt (Alt+V)';
  }

  function ensurePlayerButton() {
    const controls = document.querySelector('.ytp-right-controls');
    if (!controls) return;

    const existing = controls.querySelector('.ytp-vietdub-btn');
    if (existing) {
      playerBtn = existing;
      updatePlayerButtonUI();
      return;
    }

    playerBtn = document.createElement('button');
    playerBtn.type = 'button';
    playerBtn.className = 'ytp-button ytp-vietdub-btn';
    playerBtn.setAttribute('aria-label', 'Thuyết minh Tiếng Việt');
    playerBtn.innerHTML = `
      <span class="vietdub-btn-inner">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/>
          <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
          <line x1="12" y1="19" x2="12" y2="22"/>
        </svg>
        <span class="vietdub-btn-badge">VN</span>
      </span>
    `;
    playerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleDubbing();
    });

    controls.insertBefore(playerBtn, controls.firstChild);
    updatePlayerButtonUI();
  }

  function injectUI() {
    attachVideoElement();
    ensurePlayerButton();
    ensureSubtitleOverlay();
  }

  // =========================================================================
  // SPA Navigation & Keyboard Shortcut
  // =========================================================================

  function handleVideoChange() {
    const newVid = getVideoIdFromUrl();
    if (newVid === currentVideoId) {
      injectUI();
      return;
    }

    const wasEnabled = settings.enabled;
    endSession();
    cues = [];
    ttsPrefetchCache.clear();
    loadError = '';
    currentVideoId = newVid;
    injectUI();
    if (newVid && (wasEnabled || settings.autoEnable)) {
      // Keep the toggle available while the new player initializes.
      settings.enabled = true;
      updatePlayerButtonUI();
      scheduleEnable(newVid, 650);
    }
  }

  // Observe YouTube SPA events & DOM updates
  window.addEventListener('yt-navigate-finish', handleVideoChange);
  window.addEventListener('popstate', handleVideoChange);

  let lastUrl = window.location.href;
  setInterval(() => {
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      handleVideoChange();
    } else if (getVideoIdFromUrl() && !document.querySelector('.ytp-vietdub-btn')) {
      injectUI();
    }
  }, 1000);

  // Keyboard shortcut: Alt+V
  document.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key.toLowerCase() !== 'v') return;
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || document.activeElement?.isContentEditable) return;
    if (!getVideoIdFromUrl()) return;

    e.preventDefault();
    toggleDubbing();
  });

  // =========================================================================
  // Settings Sync & Popup Messaging
  // =========================================================================

  chrome.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
    settings = { ...DEFAULT_SETTINGS, ...stored, enabled: false };
    currentVideoId = getVideoIdFromUrl();
    injectUI();
    if (settings.autoEnable && currentVideoId) {
      scheduleEnable(currentVideoId, 900);
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const [key, { newValue }] of Object.entries(changes)) {
      if (key === 'enabled') continue; // Per-tab toggle controlled explicitly
      settings[key] = newValue;
    }

    if (settings.enabled) {
      setNativeCaptionVisibility(settings.subtitleMode !== 'off');
      if (audioEl) {
        audioEl.volume = Math.max(0, Math.min(1, settings.voiceVolume));
      }
      applyDucking(isSpeaking);
      onSyncTick();
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;

    if (msg.type === 'GET_STATUS') {
      const voices = (window.speechSynthesis ? window.speechSynthesis.getVoices() : [])
        .filter((v) => v.lang && (v.lang.toLowerCase().startsWith('vi') || /viet/i.test(v.name)))
        .map((v) => ({ name: v.name, lang: v.lang, voiceURI: v.voiceURI }));

      sendResponse({
        ok: true,
        videoId: getVideoIdFromUrl(),
        enabled: settings.enabled,
        isLoadingSubs,
        cueCount: cues.length,
        translatedCount: cues.filter((c) => c.translated).length,
        sourceLang,
        loadError: loadError || (retryTranslationAt ? translationError : ''),
        viVoices: voices
      });
      return false;
    }

    if (msg.type === 'TOGGLE_DUB') {
      if (msg.force === false) disableDubbing();
      else if (msg.force !== true || !settings.enabled) toggleDubbing();
      sendResponse({ ok: true, enabled: settings.enabled });
      return false;
    }

    if (msg.type === 'RELOAD_SUBS') {
      const vid = getVideoIdFromUrl();
      if (vid) {
        endSession();
        currentVideoId = null;
        cues = [];
        enableDubbing();
      }
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  // Trigger speechSynthesis voice list loading early
  if (window.speechSynthesis) {
    window.speechSynthesis.getVoices();
  }
})();
