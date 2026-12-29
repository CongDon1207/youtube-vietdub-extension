// YouTube VietDub — Main Content Script (ISOLATED world)
// Orchestrates subtitle loading, smart sentence merging, progressive Vietnamese translation,
// synchronized voiceover, auto-ducking, bilingual overlay & controls.

(() => {
  if (window.__vietdubContentInitialized) return;
  window.__vietdubContentInitialized = true;

  const DEFAULT_SETTINGS = {
    enabled: false,
    translationEngine: 'google',
    ttsEngine: 'google',
    voiceVolume: 1.0,
    originalVolume: 0.15,
    autoDuck: true,
    baseRate: 1.05,
    maxAutoRate: 1.65,
    subtitleMode: 'bilingual',
    subtitleFontSize: 20,
    localSmartSync: true,
    autoEnable: false
  };

  let settings = { ...DEFAULT_SETTINGS };
  let playerGoogle = false;

  function translationEngine() {
    return playerGoogle ? 'google' : settings.translationEngine;
  }

  function usesGoogleVoice() {
    return settings.ttsEngine === 'google';
  }

  function waitingForGeminiVoice() {
    return settings.ttsEngine === 'gemini' && !geminiVoice;
  }

  // Active video session state
  let currentVideoId = null;
  const geminiCaptions = new Map();

  function selectVideo(videoId) {
    if (currentVideoId !== videoId) geminiCaptions.clear();
    currentVideoId = videoId;
  }

  function geminiCueKey(cue) {
    return JSON.stringify([cloudModel, sourceLang, cue.start, cue.end, cue.en]);
  }

  let videoEl = null;
  let buffering = false;
  let cues = []; // Array<{ id, start, end, nextStart, en, vi, translated }>
  let sourceLang = 'en';
  let isLoadingSubs = false;
  let loadError = '';
  let live = null; // Microphone-free capture is always started explicitly for one video.
  let cloudProvider = '';
  let cloudMode = ''; // 'captions' or 'audio', never inherited by another video.
  let cloudModel = ''; // Pin the chosen model until the user starts a new session.
  let sessionToken = 0; // Incremented on video change or disable to cancel stale async work
  let enableTimer = null;

  // Translation state
  const translatingChunks = new Set();
  let localBuffer = null;
  const translationError = 'Không dịch được một số đoạn. VietDub sẽ tự thử lại khi phát.';
  let retryTranslationAt = 0;

  // TTS & Audio Ducking state
  const ttsPrefetchCache = new Map(); // cueIndex -> pending audio response
  let googleTtsRetryAt = 0;
  let geminiVoice = '';
  let pendingGeminiAudio = null;
  let ttsWarning = '';
  let audioEl = null;
  let remainingAudioChunks = 0;
  let remainingChunkLengths = null;
  let abortCurrentPlay = null;
  let activeCueIndex = -1;
  let lastTriggeredCueIndex = -1;
  let isSpeaking = false;
  let speakRunId = 0;
  let narration = null;

  let savedOriginalVolume = null;
  let appliedVolume = null;
  let unduckTimer = null;
  let schedulerTimer = null;
  let adSuspended = false;
  let adObserver = null;
  const videoAudioGraphs = new WeakMap();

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

  function isElementVisible(el) {
    return Boolean(el && (typeof el.getClientRects !== 'function' || el.getClientRects().length > 0));
  }

  function getMoviePlayer() {
    const moviePlayer = document.getElementById('movie_player');
    const allPlayers = typeof document.querySelectorAll === 'function'
      ? Array.from(document.querySelectorAll('.html5-video-player'))
      : [];
    const fallbackPlayer = allPlayers[0] || document.querySelector('.html5-video-player');
    if (window.location?.pathname?.startsWith('/shorts/')) {
      const shortsPlayer = document.getElementById('shorts-player');
      if (isElementVisible(shortsPlayer)) return shortsPlayer;
      const visiblePlayer = allPlayers.find(isElementVisible);
      if (visiblePlayer) return visiblePlayer;
      return shortsPlayer || moviePlayer || fallbackPlayer;
    }
    if (isElementVisible(moviePlayer)) return moviePlayer;
    const visiblePlayer = allPlayers.find(isElementVisible);
    if (visiblePlayer) return visiblePlayer;
    return moviePlayer || fallbackPlayer;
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
    return cleanDialogue(text);
  }

  // Match sound descriptions only inside annotations. Spoken mentions of music,
  // lyrics between notes and ordinary parenthetical remarks are still dialogue.
  const soundLabels = new Set([
    'applause', 'clapping', 'cheering', 'cheers', 'laughter', 'laughing', 'laughs',
    'chuckles', 'sighs', 'gasps', 'coughs', 'silence', 'inaudible', 'sfx', 'beep',
    'noise', 'background noise', 'static',
    'sound effect', 'sound effects', 'bell rings', 'door opens', 'door closes', 'door slams',
    'âm nhạc', 'nhạc', 'nhạc nền', 'nhạc nhẹ', 'nhạc mở đầu', 'nhạc không lời',
    'nhạc du dương', 'im lặng', 'không nghe rõ', 'hiệu ứng âm thanh', 'vỗ tay',
    'cười', 'reo hò', 'thở dài', 'tiếng ho', 'tiếng chuông'
  ]);

  function isSoundLabel(label) {
    const name = label.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
    return name.split(/\s*[,;&/]\s*| and | và /).every((item) => {
      if (soundLabels.has(item) || soundLabels.has(item.replace(/^(?:audience|crowd|tiếng) /, ''))) return true;
      const music = item.replace(/^(?:(?:soft|upbeat|dramatic|background|instrumental|intro|outro|sad|gentle|ambient|piano) )+/, '');
      return /^music(?: playing| plays| starts| stops| continues| fades(?: out| in)?)?$/.test(music);
    });
  }

  function stripSoundMarkers(text) {
    return text
      .replace(/[♪♫♬♩🎵🎶]\uFE0F?/gu, ' ')
      .replace(/\[([^\[\]]*)\]|\(([^()]*)\)/g, (match, square, round) =>
        isSoundLabel(square ?? round) ? ' ' : match);
  }

  function cleanDialogue(text) {
    const dialogue = stripSoundMarkers(text)
      // Strip speaker and list markers before merging lines or requesting speech.
      .replace(/(^|[.!?…])\s*(?:>(?:\s*>)+|[»›►▶•→]+\uFE0F?|>(?=\s*\p{L}))/gmu, '$1 ')
      // A speaker change can also interrupt a sentence. Keep numeric shifts like 8 >> 1.
      .replace(/(?<!\S)>(?:\s*>)+(?=\s*(?:\p{L}|$))/gu, ' ')
      .replace(/\s+/g, ' ')
      .replace(/ +([,.;:!?…])/g, '$1')
      .trim();
    // A stand-alone square-bracket direction may describe an arbitrary sound.
    return /[\p{L}\p{N}]/u.test(dialogue.replace(/\[[^\[\]]*\]/g, '')) ? dialogue : '';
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

  function endsSentence(text) {
    return /[.!?…]["'”’)]?\s*$/.test(text) && !/\b(?:Mr|Mrs|Ms|Dr|Prof|e\.g|i\.e)\.\s*$/i.test(text);
  }

  function usesGoogleNarration() {
    return !live && !cloudMode && !sourceLang.startsWith('vi') &&
      translationEngine() === 'google';
  }

  function isTimedSound(text) {
    return /^\s*[\[(♪♫♬♩🎵🎶]/u.test(text) && !stripSoundMarkers(text).trim();
  }

  function appendTimedEvent(rawCues, ev) {
    const start = (ev.tStartMs || 0) / 1000;
    const end = start + Math.max((ev.dDurationMs || 2000) / 1000, 0.35);
    let from = start;
    let raw = '';

    function flush(until) {
      const text = cleanSubtitleText(raw);
      if (text) rawCues.push({ start: from, end: until, text });
      from = until;
      raw = '';
    }

    // ASR events can contain multiple sentences and long stretches of music.
    // Keep the original timing when the track has no word offsets.
    for (const seg of ev.segs) {
      const part = seg.utf8 || '';
      const at = start + seg.tOffsetMs / 1000;
      if (raw && at > from && at < end && part.trim() &&
          (endsSentence(raw) || isTimedSound(raw) || isTimedSound(part))) {
        flush(at);
      }
      raw += part;
    }
    flush(end);
  }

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
            appendTimedEvent(rawCues, ev);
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
          if (!text) return;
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
          if (!text) return;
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
    const balanceEnglish = usesGoogleNarration() && sourceLang.startsWith('en');
    let acc = null;

    const flush = () => {
      if (!acc) return;
      const text = acc.text.replace(/\s+/g, ' ').trim();
      if (text) {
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

    for (const [i, c] of deduped.entries()) {
      // Rolling captions can stay visible through several subsequent lines.
      // Use the next line's onset as the limit for the current spoken fragment.
      const next = deduped[i + 1];
      if (next && next.start > c.start) c.end = Math.min(c.end, next.start);
      if (!acc) {
        acc = { start: c.start, end: c.end, text: c.text };
        continue;
      }

      const gap = c.start - acc.end;
      const combinedLen = acc.text.length + 1 + c.text.length;
      const combinedDur = c.end - acc.start;
      // Allow a short continuation after a connector, but preserve a distinct short reply.
      const unfinished = balanceEnglish && gap <= 0.35 &&
        /\b(?:a|an|the|and|or|but|that|which|when|if|to|of|for|with|in|on|at|is|are|was|were)$/i.test(acc.text);
      const shouldBreak =
        gap > 0.75 ||
        (endsSentence(acc.text) && c.start - acc.start >= (balanceEnglish ? 0.6 : 1.2)) ||
        (/[,;:]$/.test(acc.text) && combinedLen > 110) ||
        combinedLen > 145 ||
        combinedDur > (unfinished ? 9.5 : 7.5);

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

  function translationBatchSize() {
    return cloudMode === 'captions' ? 8 : 12;
  }

  function requestTranslation(texts, context) {
    return sendBackgroundMessage({
      type: 'TRANSLATE_BATCH', engine: cloudMode === 'captions' ? cloudProvider : translationEngine(), texts,
      model: cloudModel,
      sl: sourceLang.startsWith('en') ? 'en' : 'auto', tl: 'vi', context
    });
  }

  async function translateRange(startIndex, count, token) {
    if (!cues.length || token !== sessionToken || Date.now() < retryTranslationAt) return;
    if (videoEl?.seeking || buffering || isAdShowing() || translatingChunks.size) return;
    if (videoEl?.paused && !cloudMode && translationEngine() === 'google') return;
    if (getVideoIdFromUrl() !== currentVideoId) return;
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
    const first = indicesToTranslate[0];
    const last = indicesToTranslate[indicesToTranslate.length - 1];
    const buffer = localBuffer;
    const started = buffer && performance.now();
    const res = await requestTranslation(texts, {
      before: cues.slice(Math.max(0, first - 2), first).map(c => c.en),
      after: cues.slice(last + 1, last + 3).map(c => c.en)
    });

    if (token !== sessionToken || buffer !== localBuffer) return;

    const translations = res?.ok && Array.isArray(res.translations) ? res.translations : [];
    if (res?.reason || (cloudMode && translations.length !== texts.length)) {
      // No automatic retries or provider changes on a metered API.
      return stopWithError(res?.error || 'Incomplete caption translation.');
    }
    let failed = false;
    for (const [k, idx] of indicesToTranslate.entries()) {
      translatingChunks.delete(idx);
      const value = translations[k];
      if (typeof value !== 'string' || !value.trim()) {
        failed = true;
        continue;
      }
      cues[idx].vi = cleanDialogue(value);
      cues[idx].translated = true;
      if (cloudProvider === 'gemini' && cloudMode === 'captions' && cues[idx].vi) {
        geminiCaptions.set(geminiCueKey(cues[idx]), cues[idx].vi);
      }
    }
    if (failed) {
      if (!retryTranslationAt) showToast(translationError, 4500, true);
      retryTranslationAt = Date.now() + 5000;
      if (buffer) onSyncTick();
    } else if (buffer) {
      buffer.translated(first, texts.length, started, res);
      // Recheck the playhead before speaking or requesting another line.
      onSyncTick();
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
    showToast(playerGoogle ? 'Google Dịch · Đang tải phụ đề…' : 'Đang tải phụ đề video...', 4000);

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
      stopWithError('Video này chưa có phụ đề để thuyết minh.');
      return false;
    }

    sourceLang = (chosen.languageCode || 'en').toLowerCase();
    const isAlreadyVi = sourceLang.startsWith('vi');

    const captionResp = await requestBridge(
      'vietdub:fetch-caption',
      'vietdub:fetch-caption-response',
      { videoId, track: chosen },
      8500 // Allow 3 seconds for direct fetch and 4.5 seconds for native captions.
    );

    if (token !== sessionToken) return false;

    if (!captionResp || !captionResp.ok || !captionResp.body) {
      stopWithError(captionResp?.error || 'Không lấy được nội dung phụ đề.');
      return false;
    }

    const rawCues = parseTimedTextBody(captionResp.body);
    cues = mergeRawCues(rawCues, isAlreadyVi);

    if (cues.length === 0) {
      stopWithError('Phụ đề trống hoặc không có lời thoại.');
      return false;
    }

    if (cloudProvider === 'gemini' && cloudMode === 'captions' && !isAlreadyVi && geminiCaptions.size) {
      for (const cue of cues) {
        const saved = geminiCaptions.get(geminiCueKey(cue));
        if (saved) {
          cue.vi = saved;
          cue.translated = true;
        }
      }
    }

    // Determine starting cue index based on current playback position
    const now = videoEl ? videoEl.currentTime : 0;
    const active = findCueIndexAtTime(now);
    const startIdx = active >= 0 ? active : cues.findIndex(c => c.start > now);

    if (!localBuffer && !isAlreadyVi && startIdx >= 0 && !cues[startIdx].translated) {
      showToast(playerGoogle ? 'Google Dịch · Đang dịch phụ đề…' : 'Đang dịch sang Tiếng Việt...', 3000);
      await translateRange(startIdx, translationBatchSize(), token);
      if (token !== sessionToken) return false;
    }

    isLoadingSubs = false;
    updatePlayerButtonUI();
    if (!retryTranslationAt) showToast(playerGoogle && !isAlreadyVi
      ? 'Đã bật thuyết minh bằng Google Dịch'
      : `Đã bật thuyết minh Tiếng Việt (${cues.length} đoạn)`, 2800);
    return true;
  }

  // =========================================================================
  // Audio Ducking & Volume Control
  // =========================================================================

  function setVideoVolumeSafely(vol) {
    if (!videoEl) return;
    const clamped = Math.max(0, Math.min(1, vol));
    try {
      appliedVolume = clamped;
      videoEl.volume = clamped;
    } catch (_e) {}
  }

  function onVolumeChange() {
    // Ignore asynchronous notifications from our own ducking writes and mute toggles.
    if (savedOriginalVolume === null || videoEl.volume === appliedVolume) return;
    savedOriginalVolume = videoEl.volume;
    appliedVolume = videoEl.volume;
    if (isSpeaking || !settings.autoDuck) applyDucking(isSpeaking);
  }

  function captureOriginalVolume() {
    if (!videoEl) return;
    if (savedOriginalVolume === null) {
      savedOriginalVolume = videoEl.volume;
      appliedVolume = videoEl.volume;
    }
  }

  function ensureVideoAudioGraph() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx || !videoEl) return null;
    if (videoAudioGraphs.has(videoEl)) {
      const existing = videoAudioGraphs.get(videoEl);
      try { existing.ctx.resume?.().catch?.(() => {}); } catch (_e) {}
      return existing;
    }
    try {
      const ctx = new AudioCtx();
      const source = ctx.createMediaElementSource(videoEl);
      const gain = ctx.createGain();
      const captureDest = ctx.createMediaStreamDestination();
      source.connect(gain);
      gain.connect(ctx.destination);
      source.connect(captureDest);
      try { ctx.resume?.().catch?.(() => {}); } catch (_e) {}
      const graph = { ctx, source, gain, captureDest };
      videoAudioGraphs.set(videoEl, graph);
      return graph;
    } catch (_e) {
      return null;
    }
  }

  function applyDucking(speakingNow) {
    if (!videoEl || !settings.enabled || adSuspended || isAdShowing()) return;
    if (waitingForGeminiVoice()) return restoreOriginalVolume();
    if (live && !live.stream && !videoAudioGraphs.has(videoEl)) return;
    captureOriginalVolume();

    if (unduckTimer) {
      clearTimeout(unduckTimer);
      unduckTimer = null;
    }

    const targetVol = Math.min(settings.originalVolume, savedOriginalVolume);
    const graph = videoAudioGraphs.get(videoEl);
    if (live && graph) {
      // Keep videoEl.volume unattenuated so captureDest always receives full audio.
      setVideoVolumeSafely(savedOriginalVolume);
      const duckGain = savedOriginalVolume > 0 ? targetVol / savedOriginalVolume : 0;
      if (speakingNow || !settings.autoDuck) {
        graph.gain.gain.value = duckGain;
      } else {
        unduckTimer = setTimeout(() => {
          if (!isSpeaking && settings.enabled && settings.autoDuck && savedOriginalVolume !== null) {
            const currentGraph = videoAudioGraphs.get(videoEl);
            if (currentGraph) currentGraph.gain.gain.value = 1;
          }
        }, 1100);
      }
      return;
    }

    if (speakingNow || !settings.autoDuck) {
      setVideoVolumeSafely(targetVol);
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
    if (videoEl) {
      const graph = videoAudioGraphs.get(videoEl);
      if (graph) graph.gain.gain.value = 1;
      if (savedOriginalVolume !== null && videoEl.volume === appliedVolume) {
        setVideoVolumeSafely(savedOriginalVolume);
      }
    }
    savedOriginalVolume = null;
    appliedVolume = null;
  }

  // =========================================================================
  // TTS Engines (Google TTS and Gemini TTS)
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

  function cancelGeminiAudio() {
    if (!pendingGeminiAudio) return;
    ttsPrefetchCache.delete(pendingGeminiAudio.index);
    pendingGeminiAudio = null;
    sendBackgroundMessage({ type: 'CANCEL_GEMINI_TTS' });
  }

  function prefetchAudio(cueIndex) {
    if (geminiVoice) {
      if (pendingGeminiAudio || ttsWarning || currentVideoId !== getVideoIdFromUrl()) return;
    } else if (!usesGoogleVoice() || Date.now() < googleTtsRetryAt) return;
    if (cueIndex < 0 || cueIndex >= cues.length) return;
    const cue = cues[cueIndex];
    if (!cue || !cue.translated || !cue.vi) return;
    if (ttsPrefetchCache.has(cueIndex)) return;

    const buffer = localBuffer;
    const started = buffer && performance.now();
    const promise = sendBackgroundMessage(geminiVoice
      ? { type: 'FETCH_GEMINI_TTS', text: cue.vi, voice: geminiVoice }
      : { type: 'FETCH_TTS', text: cue.vi, lang: 'vi' });

    ttsPrefetchCache.set(cueIndex, promise);
    if (buffer) promise.then(response => {
      if (buffer === localBuffer && response?.ok && ttsPrefetchCache.get(cueIndex) === promise) {
        buffer.speechReady(cueIndex, started);
      }
    });
    if (geminiVoice) {
      pendingGeminiAudio = { index: cueIndex, promise };
      promise.then(response => {
        if (pendingGeminiAudio?.promise !== promise) return;
        pendingGeminiAudio = null;
        if (!response?.ok || !response.chunks?.length) {
          warnAboutVoice(response?.error || 'Gemini TTS failed. Select a voice to try again.');
        }
      });
    }

    // Keep cache small
    if (ttsPrefetchCache.size > (geminiVoice ? 8 : 40)) {
      const oldest = ttsPrefetchCache.keys().next().value;
      ttsPrefetchCache.delete(oldest);
    }
  }

  function stopSpeaking(keepPacing = false) {
    if (!keepPacing) narration = null;
    speakRunId++;
    if (abortCurrentPlay) {
      const abort = abortCurrentPlay;
      abortCurrentPlay = null;
      abort();
    }
    isSpeaking = false;
    activeCueIndex = -1;
    remainingChunkLengths = null;

    if (audioEl) {
      try {
        audioEl.pause();
        audioEl.removeAttribute('src');
        audioEl.load();
      } catch (_e) {}
    }

    if (settings.enabled && settings.autoDuck) {
      applyDucking(false);
    }
  }

  function pauseSpeaking() {
    if (audioEl && !audioEl.paused) audioEl.pause();
  }

  function resumeSpeaking() {
    if (!settings.enabled || !isSpeaking) return;
    if (audioEl?.src && audioEl.paused) audioEl.play().catch(() => {});
  }

  function sentencePause(text) {
    if (/(?:…|\.{3})["'”’)]?$/.test(text)) return 0.32;
    if (endsSentence(text)) return 0.2;
    return /[,;:]$/.test(text) ? 0.12 : 0.06;
  }

  function followsClosely(index) {
    return index > 0 && Boolean(cues[index]?.vi) && cues[index].start - cues[index - 1].end <= 0.75;
  }

  function estimateSpeechDuration(text) {
    // Approximate normal-speed Vietnamese speech until audio metadata is available.
    return text.length / 13.5;
  }

  function overlapLimit(cue) {
    // Leave at least half of a short caption for its own voiceover.
    return Math.min(1.2, (cue.end - cue.start) / 2);
  }

  function handoffTime(index) {
    return cues[index].start + (followsClosely(index) ? overlapLimit(cues[index]) : 0.55);
  }

  function narrationWindow(cue, now) {
    // Work backwards through two translated neighbours. Only unused time can
    // flow to an earlier sentence. All times here are in video seconds.
    let last = cue.id;
    while (last < cue.id + 2 && followsClosely(last + 1)) last++;
    let spare = 0;
    for (let i = last; i > cue.id; i--) {
      const next = cues[i];
      const estimate = estimateSpeechDuration(next.vi) / settings.baseRate;
      const free = next.end - next.start - estimate - sentencePause(next.vi);
      spare = Math.min(overlapLimit(next), Math.max(0, free + spare));
    }
    if (last === cue.id) return Math.min(cue.end + 0.9, cue.nextStart - 0.12) - now;
    return cue.nextStart - now + spare - sentencePause(cue.vi);
  }

  function narrationPlaybackRate(videoRate) {
    const rate = Math.max(narration.rate, narration.catchUpRate);
    return Math.max(0.75, Math.min(2.1, Math.min(settings.maxAutoRate, rate) * videoRate));
  }

  function computeAdaptiveRate(audioDurationSec, cue) {
    const videoRate = videoEl ? videoEl.playbackRate || 1 : 1;
    const base = settings.baseRate * videoRate;
    const maxAllowed = Math.min(settings.maxAutoRate * Math.max(1, videoRate), 2.1);

    if (!audioDurationSec || !isFinite(audioDurationSec) || !videoEl) {
      return Math.max(0.75, Math.min(maxAllowed, base));
    }

    const now = videoEl.currentTime;
    if (narration && narration.index === cue.id) {
      const available = Math.max(0.1, narrationWindow(cue, now));
      const needed = audioDurationSec / available;
      const previous = narration.previousRate;
      const target = Math.max(previous - 0.08, Math.min(previous + 0.08, needed));
      // Store the relative rate so a change in video speed does not affect the next sentence.
      narration.rate = Math.min(settings.maxAutoRate, Math.max(settings.baseRate, target));
      return narrationPlaybackRate(videoRate);
    }
    // Cue timestamps are in video seconds, while TTS durations are in real seconds.
    const availableWindow = Math.max(
      cue.end - now,
      (cue.nextStart || cue.end + 1.2) - now - 0.12
    ) / videoRate;

    if (availableWindow <= 0.4) {
      return maxAllowed;
    }

    const neededRate = audioDurationSec / availableWindow;
    return Math.max(0.75, Math.min(maxAllowed, Math.max(base, neededRate)));
  }

  function remainingAudioDuration() {
    if (Array.isArray(remainingChunkLengths) && remainingChunkLengths.length > 0 && remainingChunkLengths[0] > 0) {
      const totalChars = remainingChunkLengths.reduce((sum, len) => sum + len, 0);
      return audioEl.duration * (totalChars / remainingChunkLengths[0]) - audioEl.currentTime;
    }
    // Only the current MP3 has metadata. Estimate the remaining chunks from it.
    return audioEl.duration * remainingAudioChunks - audioEl.currentTime;
  }

  function updateAudioRate(cue) {
    audioEl.playbackRate = computeAdaptiveRate(remainingAudioDuration(), cue);
  }

  function catchUpNarration() {
    const next = activeCueIndex + 1;
    if (narration?.index !== activeCueIndex || !cues[next]?.vi || videoEl.paused || videoEl.seeking ||
        audioEl.paused || !audioEl.currentTime || !Number.isFinite(audioEl.duration)) return;

    // Use the full grace period, leaving a short breath before the next line.
    const available = handoffTime(next) - videoEl.currentTime - 0.12;
    const needed = remainingAudioDuration() / Math.max(0.1, available);
    const videoRate = videoEl.playbackRate || 1;
    const current = audioEl.playbackRate / videoRate;
    if (needed <= current + 0.01 || current >= settings.maxAutoRate || audioEl.playbackRate >= 2.1) return;

    // Keep this correction local to the current sentence, including its remaining MP3s.
    narration.catchUpRate = Math.min(needed, current + 0.03, settings.maxAutoRate);
    audioEl.playbackRate = narrationPlaybackRate(videoRate);
  }

  function playSingleAudioUrl(url, cue, runId, chunksLeft, chunkLens = null) {
    return new Promise((resolve) => {
      if (runId !== speakRunId || !settings.enabled) return resolve(false);

      const el = ensureAudioElement();
      remainingAudioChunks = chunksLeft;
      remainingChunkLengths = Array.isArray(chunkLens) ? chunkLens : null;
      el.volume = Math.max(0, Math.min(1, settings.voiceVolume));
      el.preservesPitch = true;

      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        if (abortCurrentPlay === abortFn) abortCurrentPlay = null;
        el.onended = null;
        el.onerror = null;
        el.onloadedmetadata = null;
        resolve(ok);
      };
      const abortFn = () => done(false);
      abortCurrentPlay = abortFn;

      el.onloadedmetadata = () => {
        if (runId !== speakRunId) return done(false);
        updateAudioRate(cue);
      };

      el.onended = () => done(true);
      el.onerror = () => done(false);

      el.src = url;
      const videoRate = videoEl?.playbackRate || 1;
      el.playbackRate = narration ? narrationPlaybackRate(videoRate)
        : Math.max(0.75, Math.min(2.0, settings.baseRate * videoRate));

      if (videoEl && (videoEl.paused || buffering)) {
        // Don't start playing if video paused while fetching
        return done(false);
      }

      el.play().then(() => {
        if (runId === speakRunId) localBuffer?.playing(cue.id);
      }).catch((err) => {
        if (err?.name === 'NotAllowedError') {
          warnAboutVoice('Nhấp vào trang YouTube để trình duyệt cho phép phát giọng đọc.');
        }
        done(false);
      });
    });
  }

  function warnAboutVoice(message) {
    if (ttsWarning === message) return;
    ttsWarning = message;
    showToast(message, 4800, true);
  }

  async function speakWithAudio(cueIndex, runId) {
    const cue = cues[cueIndex];
    if (!cue || !cue.vi) return;

    prefetchAudio(cueIndex);
    const response = await ttsPrefetchCache.get(cueIndex);
    if (runId !== speakRunId || !settings.enabled || !videoEl || cue !== cues[cueIndex]) return;
    if (geminiVoice && (ttsWarning || getVideoIdFromUrl() !== currentVideoId)) return;
    if (videoEl.seeking || isAdShowing() || findCueIndexAtTime(videoEl.currentTime) !== cueIndex) return;
    if (localBuffer && getVideoIdFromUrl() !== currentVideoId) return;
    if (videoEl.paused || buffering) {
      // No audio has started yet. Reuse the downloaded chunks on the next play.
      lastTriggeredCueIndex = -1;
      return;
    }
    if (!response?.ok || !response.chunks?.length) {
      if (geminiVoice) return;
      googleTtsRetryAt = Math.max(response?.retryAt || 0, Date.now() + 15000);
      ttsPrefetchCache.clear();
      return warnAboutVoice('Google TTS is temporarily unavailable. Subtitles remain on.');
    }
    const chunks = response.chunks;
    const chunkLengths = Array.isArray(response.chunkLengths) && response.chunkLengths.length === chunks.length
      ? response.chunkLengths
      : null;
    ttsWarning = '';
    prefetchAudio(cueIndex + 1);

    isSpeaking = true;
    activeCueIndex = cueIndex;
    if (usesGoogleNarration()) {
      const previousRate = narration?.rate ?? settings.baseRate;
      narration = { index: cueIndex, previousRate, rate: previousRate, catchUpRate: 0, endedAt: null };
    }
    applyDucking(true);

    for (let i = 0; i < chunks.length; i++) {
      if (runId !== speakRunId || !settings.enabled) break;
      const played = await playSingleAudioUrl(
        chunks[i],
        cue,
        runId,
        chunks.length - i,
        chunkLengths ? chunkLengths.slice(i) : null
      );
      if (!played && geminiVoice && runId === speakRunId && !ttsWarning && !videoEl.paused && !buffering) {
        warnAboutVoice('Gemini TTS audio could not be played.');
      }
      if (played && i === chunks.length - 1 && runId === speakRunId && narration) {
        narration.endedAt = videoEl.currentTime;
      }
    }

    if (runId === speakRunId) {
      isSpeaking = false;
      activeCueIndex = -1;
      remainingChunkLengths = null;
      applyDucking(false);
      flushQueuedLiveCue();
    }
  }

  function speakCue(cueIndex) {
    if (!settings.enabled || !videoEl || videoEl.paused || buffering) return;
    const cue = cues[cueIndex];
    if (!cue || !cue.translated || !cue.vi) return;

    stopSpeaking(usesGoogleNarration() && narration?.index === cueIndex - 1 && followsClosely(cueIndex));
    const runId = ++speakRunId;
    lastTriggeredCueIndex = cueIndex;

    if (usesGoogleVoice() && Date.now() < googleTtsRetryAt) {
      return warnAboutVoice('Google TTS is temporarily unavailable. Subtitles remain on.');
    }
    speakWithAudio(cueIndex, runId);
  }

  // =========================================================================
  // Playback Sync Loop
  // =========================================================================

  function findCueIndexAtTime(timeSec, includeNext = false) {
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
    return includeNext ? candidate + 1 : -1;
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
    if (!viText && !(settings.subtitleMode === 'bilingual' && enText)) {
      subtitleOverlay.classList.remove('vietdub-visible');
      return;
    }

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

  function isAdShowing() {
    const player = getMoviePlayer();
    return Boolean(player?.classList.contains('ad-showing') || player?.classList.contains('ad-interrupting'));
  }

  function watchAds() {
    const player = getMoviePlayer();
    if (!player || typeof MutationObserver === 'undefined') return;
    adObserver?.disconnect();
    // Discard the current recording at the boundary, even between scheduler ticks.
    adObserver = new MutationObserver(() => {
      if (settings.enabled && isAdShowing() !== adSuspended) onSyncTick();
    });
    adObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
  }

  function syncAdState() {
    const showing = isAdShowing();
    if (showing === adSuspended) return showing;
    adSuspended = showing;
    if (showing) {
      localBuffer?.release(null);
      cancelGeminiAudio();
      if (live) {
        releaseCapture();
        live = { context: [] };
        cues = [];
        ttsPrefetchCache.clear();
      } else if (isLoadingSubs && !cues.length) {
        // Discard track responses from the ad player and retry after the break.
        sessionToken++;
        isLoadingSubs = false;
      }
      stopSpeaking();
      restoreOriginalVolume();
      lastTriggeredCueIndex = -1;
      renderSubtitleOverlay(null);
      return true;
    }
    if (getVideoIdFromUrl() !== currentVideoId) {
      handleVideoChange();
      return true;
    }
    if (live) startCapture();
    else if (!cues.length && !isLoadingSubs) {
      enableDubbing();
      return true;
    }
    applyDucking(false);
    return false;
  }

  function onSyncTick() {
    if (settings.enabled && syncAdState()) return;
    if (!videoEl || !settings.enabled || !cues.length) {
      renderSubtitleOverlay(null);
      return;
    }

    const now = videoEl.currentTime;
    const idx = findCueIndexAtTime(now);

    catchUpNarration();

    if (retryTranslationAt && Date.now() >= retryTranslationAt) {
      retryTranslationAt = 0;
    }

    if (localBuffer && (localBuffer.seeking || videoEl.seeking || getVideoIdFromUrl() !== currentVideoId)) return;
    renderSubtitleOverlay(cues[idx] || null);
    if (localBuffer) {
      const first = idx < 0 ? findCueIndexAtTime(now, true) : idx;
      const work = localBuffer.next(cues, first, now);
      // Silence before the next missing line needs no translation.
      const ahead = work ? cues[work.first].start - now : Infinity;
      if (!buffering || localBuffer.stats.waiting) {
        localBuffer.sync(videoEl, ahead, settings.localSmartSync && !retryTranslationAt && !buffering);
      }
      if (localBuffer.stats.waiting && usesGoogleVoice()) prefetchAudio(idx);
      if (work && !retryTranslationAt) translateRange(work.first, work.count, sessionToken);
    }
    if (idx >= 0) syncCurrentCue(idx, now);
    if (!localBuffer && idx >= 0 && !live && !retryTranslationAt) {
      const missing = cues.slice(idx, idx + 3).findIndex(c => !c.translated);
      if (missing >= 0) translateRange(idx + missing, translationBatchSize(), sessionToken);
    }
  }

  function syncCurrentCue(idx, now) {
    const cue = cues[idx];
    if (!cue.translated || videoEl.paused || videoEl.seeking || buffering) return;
    if (localBuffer && usesGoogleVoice() && activeCueIndex === idx) prefetchAudio(idx + 1);

    // Trigger voiceover for new cue
    if (idx !== lastTriggeredCueIndex) {
      // A late translation can become available while the previous line finishes.
      if (waitingForGeminiVoice() || (geminiVoice && ttsWarning)) return;
      prefetchAudio(idx);
      // While synthesis is busy, let the next tick pick the newest relevant line.
      if (geminiVoice && !ttsPrefetchCache.has(idx)) return;
      if (usesGoogleNarration() && narration?.index === idx - 1 && followsClosely(idx)) {
        const deadline = handoffTime(idx);
        if (isSpeaking && now < deadline) return;
        // Count silence already elapsed instead of adding a fixed delay at each boundary.
        if (narration.endedAt !== null) {
          const resumeAt = narration.endedAt + sentencePause(cues[idx - 1].vi);
          if (now < Math.min(deadline, resumeAt)) return;
        }
      } else if (isSpeaking && activeCueIndex === idx - 1 && now - cue.start < 0.55) {
        return;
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

  // Both audio modes capture only the video element and stop on navigation.
  function releaseCapture() {
    if (!live) return;
    clearTimeout(live.timer);
    if (live.recorder?.state === 'recording') live.recorder.stop();
    live.stream?.getTracks().forEach(track => track.stop());
    live = null;
  }

  function stopWithError(reason) {
    endSession();
    loadError = reason;
    updatePlayerButtonUI();
    showToast(reason, 5500, true);
  }

  function liveError(state, reason) {
    if (state === live) stopWithError(reason);
  }

  // Chrome records WebM/Opus. Send Gemini a mono, signed 16-bit WAV instead.
  async function decodeGeminiClip(buffer) {
    const rate = 16000;
    const decoded = await new OfflineAudioContext(1, 1, rate).decodeAudioData(buffer);
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
    const size = decoded.length * 2;
    const bytes = new Uint8Array(44 + size);
    const header = new DataView(bytes.buffer);
    const tag = (offset, text) => bytes.set(new TextEncoder().encode(text), offset);
    tag(0, 'RIFF');
    header.setUint32(4, 36 + size, true);
    tag(8, 'WAVEfmt ');
    header.setUint32(16, 16, true);
    header.setUint16(20, 1, true);
    header.setUint16(22, 1, true);
    header.setUint32(24, rate, true);
    header.setUint32(28, rate * 2, true);
    header.setUint16(32, 2, true);
    header.setUint16(34, 16, true);
    tag(36, 'data');
    header.setUint32(40, size, true);
    let peak = 0;
    for (let i = 0; i < decoded.length; i++) {
      let sample = 0;
      for (const channel of channels) sample += channel[i];
      sample = Math.min(1, Math.max(-1, sample / channels.length));
      peak = Math.max(peak, Math.abs(sample));
      header.setInt16(44 + i * 2, Math.round(sample * 32767), true);
    }
    return peak < 0.0001 ? null : bytes;
  }

  function presentLiveCue(nextCue) {
    // The five-second window starts when the previous utterance releases the player.
    const start = videoEl.currentTime;
    const end = start + 5 * videoEl.playbackRate;
    cues = [{ ...nextCue, start, end, nextStart: end }];
    ttsPrefetchCache.clear();
    lastTriggeredCueIndex = -1;
    onSyncTick();
  }

  function flushQueuedLiveCue() {
    if (!live?.queuedCue || !settings.enabled || !videoEl || videoEl.paused || buffering) return;
    const queued = live.queuedCue;
    live.queuedCue = null;
    presentLiveCue(queued);
  }

  async function transcribe(state, blob) {
    // When inference is slow keep just the newest waiting clip.
    if (state.busy) {
      state.pending = blob;
      return;
    }
    state.busy = true;
    try {
      const gemini = cloudMode === 'audio';
      const buffer = await blob.arrayBuffer();
      const bytes = gemini ? await decodeGeminiClip(buffer) : new Uint8Array(buffer);
      if (!bytes || state !== live || isAdShowing() || getVideoIdFromUrl() !== currentVideoId) return;
      const parts = [];
      for (let i = 0; i < bytes.length; i += 32768) {
        parts.push(String.fromCharCode(...bytes.subarray(i, i + 32768)));
      }
      const result = await sendBackgroundMessage({
        type: 'TRANSCRIBE', engine: gemini ? 'gemini' : 'whisper', audio: btoa(parts.join('')),
        context: state.context, model: cloudModel
      });
      if (state !== live) return;
      if (!result.ok) return liveError(state, result.error || 'Không nhận dạng được lời thoại.');
      const en = cleanDialogue(result.text || '');
      if (!en) return;
      let translated = result.vi;
      if (!gemini) {
        const translation = await requestTranslation([en], { before: state.context, after: [] });
        if (state !== live) return;
        translated = translation.translations?.[0];
        if (!translation.ok || !translated) {
          return liveError(state, translation.error || 'Không dịch được lời thoại. Kiểm tra nguồn dịch đã chọn.');
        }
      }
      const vi = cleanDialogue(translated || '');
      if (!vi) return;
      state.context = [...state.context, en].slice(-2);
      const nextCue = { en, vi, translated: true };
      if (isSpeaking) {
        // Keep only the newest waiting cue so current speech finishes naturally.
        state.queuedCue = nextCue;
      } else {
        presentLiveCue(nextCue);
      }
    } catch (_e) {
      liveError(state, cloudMode ? 'Không giải mã được tiếng video cho Gemini. Hãy thử dịch phụ đề.'
        : 'Whisper không xử lý được âm thanh. Kiểm tra VietDub AI trên máy.');
    } finally {
      state.busy = false;
      if (state === live && state.pending) {
        const next = state.pending;
        state.pending = null;
        transcribe(state, next);
      }
    }
  }

  function startCapture() {
    if (!live || live.stream || videoEl.paused || buffering || videoEl.seeking || isAdShowing()) return;
    const state = live;
    const fail = () => liveError(state, 'Không lấy được tiếng video. Hãy thử dùng phụ đề YouTube.');
    try {
      const graph = ensureVideoAudioGraph();
      let sourceTracks = [];
      if (graph?.captureDest?.stream) {
        const rawTracks = graph.captureDest.stream.getAudioTracks();
        sourceTracks = rawTracks.map(track => (typeof track.clone === 'function' ? track.clone() : track));
        if (sourceTracks.length) {
          state.stream = new MediaStream(sourceTracks);
        }
      }
      if (!sourceTracks.length) {
        state.stream = videoEl.captureStream();
        sourceTracks = state.stream.getAudioTracks();
      }
      const tracks = sourceTracks;
      if (!tracks.length) return fail();
      const recorder = new MediaRecorder(new MediaStream(tracks), { mimeType: 'audio/webm;codecs=opus' });
      state.recorder = recorder;
      recorder.onerror = fail;
      recorder.ondataavailable = ({ data }) => {
        if (live === state && data.size && !isAdShowing()) {
          transcribe(state, data);
        }
      };
      // Stop and restart to include a decodable WebM header with every clip.
      const record = () => {
        if (live !== state) return;
        if (!tracks.some(track => track.readyState === 'live')) return fail();
        try {
          recorder.start();
          state.timer = setTimeout(() => {
            if (live === state && recorder.state === 'recording') recorder.stop();
          }, 5000);
        } catch (_e) { fail(); }
      };
      recorder.onstop = record;
      record();
      if (!settings.autoDuck) applyDucking(isSpeaking);
    } catch (_e) { fail(); }
  }

  function enableAudioTranslation(model = '') {
    const vid = getVideoIdFromUrl();
    attachVideoElement();
    if (!vid || !videoEl) return;
    endSession();
    const useGemini = Boolean(model);
    cloudModel = model;
    cloudProvider = useGemini ? 'gemini' : '';
    cloudMode = useGemini ? 'audio' : '';
    selectVideo(vid);
    sourceLang = useGemini ? 'auto' : 'en';
    cues = [];
    loadError = '';
    ttsPrefetchCache.clear();
    live = { context: [] };
    settings.enabled = true;
    setNativeCaptionVisibility(settings.subtitleMode !== 'off');
    updatePlayerButtonUI();
    showToast(useGemini ? 'Gemini sẽ nghe và dịch từng đoạn 5 giây của video này.'
      : 'Whisper đang chờ tiếng Anh từ video. Giọng đọc sẽ trễ vài giây.', 4500);
    startScheduler();
    watchAds();
    if (!syncAdState()) startCapture();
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
    adObserver?.disconnect();
    adObserver = null;
    adSuspended = false;
    clearTimeout(enableTimer);
    enableTimer = null;
    sessionToken++;
    const previousBuffer = localBuffer;
    if (localBuffer) ttsPrefetchCache.clear();
    localBuffer = null;
    translatingChunks.clear();
    retryTranslationAt = 0;
    ttsWarning = '';
    cancelGeminiAudio();
    if (geminiVoice) ttsPrefetchCache.clear();
    geminiVoice = '';
    if (isLoadingSubs || live || cloudMode || translationEngine() !== settings.translationEngine) cues = [];
    playerGoogle = false;
    cloudProvider = '';
    cloudMode = '';
    cloudModel = '';
    releaseCapture();
    isLoadingSubs = false;
    settings.enabled = false;
    stopScheduler();
    stopSpeaking();
    restoreOriginalVolume();
    setNativeCaptionVisibility(false);
    renderSubtitleOverlay(null);
    lastTriggeredCueIndex = -1;
    if (previousBuffer && getVideoIdFromUrl() === currentVideoId && !isAdShowing()) {
      previousBuffer.release(videoEl);
    }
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
    localBuffer = !cloudMode && translationEngine() === 'ollama' ? new LocalCaptionBuffer() : null;
    lastTriggeredCueIndex = -1;
    watchAds();
    if (isAdShowing()) {
      if (playerGoogle) showToast('Google Dịch · Sẽ tải phụ đề sau quảng cáo.');
      if (currentVideoId !== vid) cues = [];
      selectVideo(vid);
      syncAdState();
      startScheduler();
      return;
    }

    if (currentVideoId !== vid || cues.length === 0) {
      selectVideo(vid);
      const ok = await loadSubtitlesForVideo(vid, token);
      if (!ok || token !== sessionToken) {
        return;
      }
    } else {
      showToast(playerGoogle && !sourceLang.startsWith('vi')
        ? 'Đã bật thuyết minh bằng Google Dịch' : 'Đã bật thuyết minh Tiếng Việt', 2000);
    }

    if (sourceLang.startsWith('vi')) localBuffer = null;
    localBuffer?.captionsReady();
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
    if (live) {
      releaseCapture();
      live = { context: [] };
    }
    if (settings.enabled) pauseSpeaking();
  }

  function onVideoWaiting() {
    if (buffering) return;
    buffering = true;
    onVideoPause();
  }

  function onVideoPlaying() {
    if (!buffering) return;
    buffering = false;
    onVideoPlay();
  }

  function onVideoPlay() {
    if (settings.enabled && !buffering && !videoEl.paused && !videoEl.seeking) {
      if (syncAdState()) return;
      if (live) startCapture();
      resumeSpeaking();
      onSyncTick();
    }
  }

  function onVideoSeek(event) {
    if (!settings.enabled || syncAdState()) return;
    cancelGeminiAudio();
    if (localBuffer && cues.length) {
      localBuffer = new LocalCaptionBuffer(localBuffer);
      localBuffer.seeking = event.type === 'seeking';
      translatingChunks.clear();
      retryTranslationAt = 0;
      ttsPrefetchCache.clear();
    }
    if (live) {
      releaseCapture();
      live = { context: [] };
      cues = [];
      ttsPrefetchCache.clear();
      startCapture();
    }
    stopSpeaking();
    restoreOriginalVolume();
    if (!settings.autoDuck) applyDucking(false);
    lastTriggeredCueIndex = -1;
    onSyncTick();
  }

  function onVideoRateChange() {
    if (!settings.enabled || !audioEl || activeCueIndex < 0) return;
    const cue = cues[activeCueIndex];
    if (cue) updateAudioRate(cue);
  }

  function attachVideoElement() {
    const player = getMoviePlayer();
    let found = player?.querySelector?.('video.html5-main-video') || player?.querySelector?.('video') || null;
    if (!found && typeof document.querySelectorAll === 'function') {
      found = Array.from(document.querySelectorAll('video.html5-main-video')).find(isElementVisible) || null;
    }
    if (!found) {
      found = document.querySelector('video.html5-main-video') || document.querySelector('video');
    }
    if (!found || (found === videoEl && videoEl.isConnected !== false)) return;

    if (videoEl) {
      restoreOriginalVolume();
      videoEl.removeEventListener('volumechange', onVolumeChange);
      videoEl.removeEventListener('waiting', onVideoWaiting);
      videoEl.removeEventListener('playing', onVideoPlaying);
      videoEl.removeEventListener('pause', onVideoPause);
      videoEl.removeEventListener('play', onVideoPlay);
      videoEl.removeEventListener('seeking', onVideoSeek);
      videoEl.removeEventListener('seeked', onVideoSeek);
      videoEl.removeEventListener('ratechange', onVideoRateChange);
    }

    videoEl = found;
    buffering = false;
    videoEl.addEventListener('volumechange', onVolumeChange);
    videoEl.addEventListener('waiting', onVideoWaiting);
    videoEl.addEventListener('playing', onVideoPlaying);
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
    playerBtn.title = settings.enabled ? 'Tắt thuyết minh'
      : 'Bật thuyết minh bằng Google Dịch';
    playerBtn.setAttribute('aria-label', playerBtn.title);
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
      if (settings.enabled) return disableDubbing();
      if (!getVideoIdFromUrl()) return enableDubbing();
      if (settings.translationEngine !== 'google') cues = [];
      playerGoogle = true;
      enableDubbing();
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

    const wasEnabled = settings.enabled && !live && !cloudMode;
    const continueGoogle = wasEnabled && playerGoogle;
    endSession();
    cues = [];
    ttsPrefetchCache.clear();
    loadError = '';
    selectVideo(newVid);
    injectUI();
    if (newVid && (wasEnabled || settings.autoEnable)) {
      // Keep the toggle available while the new player initializes.
      playerGoogle = continueGoogle;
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
    if (settings.ttsEngine !== 'gemini') settings.ttsEngine = DEFAULT_SETTINGS.ttsEngine;
    selectVideo(getVideoIdFromUrl());
    injectUI();
    if (settings.autoEnable && currentVideoId) {
      scheduleEnable(currentVideoId, 900);
    }
  });

  function switchVoice(voice) {
    cancelGeminiAudio();
    geminiVoice = voice;
    ttsPrefetchCache.clear();
    ttsWarning = '';
    stopSpeaking();
    lastTriggeredCueIndex = -1;
    if (settings.enabled) {
      applyDucking(false);
      onSyncTick();
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    const previousEngine = settings.ttsEngine;
    for (const [key, { newValue }] of Object.entries(changes)) {
      if (key === 'enabled' || !Object.hasOwn(DEFAULT_SETTINGS, key)) continue;
      settings[key] = newValue ?? DEFAULT_SETTINGS[key];
    }
    if (settings.ttsEngine !== 'gemini') settings.ttsEngine = DEFAULT_SETTINGS.ttsEngine;

    if (changes.translationEngine && !cloudMode && !playerGoogle) {
      const restart = settings.enabled;
      const wasLive = Boolean(live);
      if (restart) endSession();
      ttsPrefetchCache.clear();
      cues = [];
      loadError = '';
      if (restart) {
        if (wasLive) enableAudioTranslation();
        else enableDubbing();
      }
      return;
    }
    if (settings.ttsEngine !== previousEngine) {
      switchVoice('');
      return;
    }
    if (settings.enabled) {
      setNativeCaptionVisibility(settings.subtitleMode !== 'off');
      if (audioEl) {
        audioEl.volume = Math.max(0, Math.min(1, settings.voiceVolume));
        if (changes.baseRate || changes.maxAutoRate) onVideoRateChange();
      }
      applyDucking(isSpeaking);
      onSyncTick();
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;

    if (msg.type === 'GET_STATUS') {
      sendResponse({
        ok: true,
        videoId: getVideoIdFromUrl(),
        whisper: Boolean(live && !cloudMode),
        cloudProvider, cloudMode, cloudModel,
        geminiMode: cloudProvider === 'gemini' ? cloudMode : '',
        geminiModel: cloudProvider === 'gemini' ? cloudModel : '',
        ttsWarning, geminiVoice,
        enabled: settings.enabled,
        translationEngine: translationEngine(),
        isLoadingSubs,
        cueCount: cues.length,
        translatedCount: cues.filter((c) => c.translated).length,
        localPlayback: localBuffer ? { ...localBuffer.stats } : null,
        sourceLang,
        retryingTranslation: Boolean(retryTranslationAt),
        loadError: loadError || (retryTranslationAt ? translationError : '')
      });
      return false;
    }

    if (msg.type === 'SET_GEMINI_VOICE') {
      const valid = settings.ttsEngine === 'gemini' && settings.enabled && currentVideoId && msg.videoId === currentVideoId &&
        currentVideoId === getVideoIdFromUrl() && typeof msg.voice === 'string';
      if (valid) switchVoice(msg.voice);
      sendResponse({ ok: Boolean(valid) });
      return false;
    }

    if (['START_GEMINI', 'START_CLOUD', 'START_WHISPER'].includes(msg.type)) {
      if (!msg.videoId || msg.videoId !== getVideoIdFromUrl()) {
        sendResponse({ ok: false, error: 'Video đã thay đổi. Hãy thử lại.' });
        return false;
      }
    }

    if (msg.type === 'START_GEMINI' || msg.type === 'START_CLOUD') {
      const provider = msg.type === 'START_GEMINI' ? 'gemini' : msg.provider;
      const valid = ['gemini', 'openrouter', 'groq', 'deepseek', 'cloudflare'].includes(provider);
      if (!valid || !msg.model || (msg.mode !== 'captions' && !(msg.mode === 'audio' && provider === 'gemini'))) {
        sendResponse({ ok: false, error: 'Select a compatible provider and model.' });
        return false;
      }
      if (msg.mode === 'audio') {
        enableAudioTranslation(msg.model);
      } else if (msg.mode === 'captions') {
        endSession();
        cues = [];
        cloudProvider = provider;
        cloudMode = 'captions';
        cloudModel = msg.model;
        enableDubbing();
      }
      sendResponse({ ok: Boolean(cloudMode), error: loadError });
      return false;
    }

    if (msg.type === 'STOP_GEMINI' || msg.type === 'STOP_CLOUD') {
      const provider = msg.type === 'STOP_GEMINI' ? 'gemini' : msg.provider;
      if (cloudMode && cloudProvider === provider) disableDubbing();
      else if (provider === 'gemini' && geminiVoice) switchVoice('');
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'START_WHISPER') {
      enableAudioTranslation();
      sendResponse({ ok: Boolean(live), error: loadError });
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
      const from = cloudProvider === 'gemini' ? cloudMode : cloudProvider || (live ? 'whisper' : '');
      if (!vid || msg.videoId !== vid || msg.from !== from ||
          msg.engine !== translationEngine() || (from && !msg.confirmed)) {
        sendResponse({ ok: false });
        return false;
      }
      const keepGoogle = playerGoogle;
      endSession();
      playerGoogle = keepGoogle;
      cues = [];
      enableDubbing();
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });
})();
