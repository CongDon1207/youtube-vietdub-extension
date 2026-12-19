// YouTube VietDub — Background Service Worker
// Handles batch Google Translation and Google TTS MP3 fetching with in-memory LRU caching.

const DEFAULT_SETTINGS = {
  enabled: false,
  ttsEngine: 'google',       // 'google' | 'speech'
  speechVoiceUri: '',        // Selected Web Speech API voice URI (if ttsEngine === 'speech')
  voiceVolume: 1.0,          // 0.1 - 1.0
  originalVolume: 0.15,      // 0.0 - 1.0 (YouTube video volume while dubbing is active)
  autoDuck: true,            // Duck original video volume during speech, restore in long pauses
  baseRate: 1.05,            // Base speech rate (0.7 - 1.6)
  maxAutoRate: 1.65,         // Max adaptive rate to keep up with video
  subtitleMode: 'bilingual', // 'bilingual' | 'vi' | 'off'
  subtitleFontSize: 20,      // px (14 - 32)
  autoEnable: false          // Automatically enable when opening English YouTube videos
};

const MAX_TRANSLATE_CACHE = 2000;
const MAX_TTS_CACHE = 150;

const translateCache = new Map();
const ttsCache = new Map();

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.sync.get(null, (existing) => {
    const merged = { ...DEFAULT_SETTINGS, ...existing };
    chrome.storage.sync.set(merged);
  });
});

function setLru(map, key, value, maxSize) {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    map.delete(oldestKey);
  }
  map.set(key, value);
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode.apply(null, sub));
  }
  return btoa(parts.join(''));
}

async function requestTranslation(text, sl, tl) {
  const url =
    `https://translate.googleapis.com/translate_a/single?client=gtx` +
    `&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&dt=t` +
    `&q=${encodeURIComponent(text)}`;

  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) {
    throw new Error(`Translate HTTP ${res.status}`);
  }
  const data = await res.json();
  let translated = '';
  if (Array.isArray(data) && Array.isArray(data[0])) {
    for (const part of data[0]) {
      if (part && typeof part[0] === 'string') {
        translated += part[0];
      }
    }
  }
  if (!translated.trim()) throw new Error('Empty translation');
  return translated;
}

async function translateBatch(texts, sl = 'auto', tl = 'vi') {
  // null marks a failed item. Never substitute the source text for a translation.
  const results = new Array(texts.length).fill(null);
  const pending = [];

  for (let i = 0; i < texts.length; i++) {
    const clean = (texts[i] || '').replace(/\s+/g, ' ').trim();
    if (!clean) {
      results[i] = '';
      continue;
    }
    const cacheKey = `${sl}:${tl}:${clean}`;
    if (translateCache.has(cacheKey)) {
      results[i] = translateCache.get(cacheKey);
    } else {
      pending.push({ index: i, text: clean, cacheKey });
    }
  }

  if (pending.length === 0) {
    return results;
  }

  // Group into safe batches (<= 1400 chars & <= 12 lines per request)
  const batches = [];
  let currentBatch = [];
  let currentLen = 0;

  for (const item of pending) {
    if (
      currentBatch.length > 0 &&
      (currentLen + item.text.length + 1 > 1400 || currentBatch.length >= 12)
    ) {
      batches.push(currentBatch);
      currentBatch = [];
      currentLen = 0;
    }
    currentBatch.push(item);
    currentLen += item.text.length + 1;
  }
  if (currentBatch.length > 0) {
    batches.push(currentBatch);
  }

  // Run batches with modest concurrency (3)
  const concurrency = 3;
  let cursor = 0;

  async function worker() {
    while (cursor < batches.length) {
      const batch = batches[cursor++];
      const joined = batch.map((b) => b.text).join('\n');

      let lines;
      try {
        const translated = await requestTranslation(joined, sl, tl);
        lines = translated.split('\n').map(s => s.trim());
      } catch (_err) {
        // Avoid multiplying requests when the service is unavailable.
        continue;
      }
      for (const [i, item] of batch.entries()) {
        let value = lines.length === batch.length ? lines[i] : '';
        if (!value) {
          // Recover missing or misaligned lines individually.
          try {
            value = (await requestTranslation(item.text, sl, tl)).trim();
          } catch (_err) {
            continue;
          }
        }
        results[item.index] = value;
        setLru(translateCache, item.cacheKey, value, MAX_TRANSLATE_CACHE);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, worker));
  return results;
}

function splitTextForTts(text, maxLen = 175) {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const chunks = [];
  let remaining = clean;

  while (remaining.length > maxLen) {
    const slice = remaining.slice(0, maxLen);
    // Prefer splitting at sentence end, then comma/semicolon, then space
    let splitIdx = Math.max(
      slice.lastIndexOf('. '),
      slice.lastIndexOf('! '),
      slice.lastIndexOf('? '),
      slice.lastIndexOf('; ')
    );
    if (splitIdx < maxLen * 0.4) {
      splitIdx = slice.lastIndexOf(', ');
    }
    if (splitIdx < maxLen * 0.3) {
      splitIdx = slice.lastIndexOf(' ');
    }
    if (splitIdx <= 0) {
      splitIdx = maxLen;
    } else {
      splitIdx += 1;
    }
    chunks.push(remaining.slice(0, splitIdx).trim());
    remaining = remaining.slice(splitIdx).trim();
  }

  if (remaining) {
    chunks.push(remaining);
  }
  return chunks.filter(Boolean);
}

async function fetchGoogleTtsChunk(chunk, lang = 'vi') {
  const clients = ['tw-ob', 'gtx'];
  let lastError = null;

  for (const client of clients) {
    try {
      const url =
        `https://translate.google.com/translate_tts?ie=UTF-8` +
        `&tl=${encodeURIComponent(lang)}&client=${client}` +
        `&q=${encodeURIComponent(chunk)}`;

      const res = await fetch(url);
      if (!res.ok) {
        lastError = new Error(`TTS HTTP ${res.status} (${client})`);
        continue;
      }
      const buf = await res.arrayBuffer();
      if (!buf || buf.byteLength < 100) {
        lastError = new Error(`TTS empty audio (${client})`);
        continue;
      }
      const b64 = arrayBufferToBase64(buf);
      return `data:audio/mpeg;base64,${b64}`;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('Failed to fetch TTS audio');
}

async function fetchGoogleTts(text, lang = 'vi') {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];

  const cacheKey = `${lang}:${clean}`;
  if (ttsCache.has(cacheKey)) {
    return ttsCache.get(cacheKey);
  }

  const parts = splitTextForTts(clean, 175);
  const dataUrls = [];
  for (const part of parts) {
    const url = await fetchGoogleTtsChunk(part, lang);
    dataUrls.push(url);
  }

  setLru(ttsCache, cacheKey, dataUrls, MAX_TTS_CACHE);
  return dataUrls;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'TRANSLATE_BATCH') {
    translateBatch(message.texts || [], message.sl || 'auto', message.tl || 'vi')
      .then((translations) => sendResponse({ ok: true, translations }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'FETCH_TTS') {
    fetchGoogleTts(message.text || '', message.lang || 'vi')
      .then((chunks) => sendResponse({ ok: true, chunks }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'GET_DEFAULTS') {
    sendResponse({ ok: true, defaults: DEFAULT_SETTINGS });
    return false;
  }

  return false;
});
