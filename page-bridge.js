// YouTube VietDub — Page Bridge (MAIN world)
// Runs in YouTube's page context to safely read caption tracks and capture
// authenticated /api/timedtext responses (including POT-protected tracks).

(() => {
  if (window.__vietdubBridgeInstalled) return;
  window.__vietdubBridgeInstalled = true;

  // Store captured timedtext responses keyed by videoId -> array of entries
  const capturedByVideo = new Map();

  function parseQuery(urlStr) {
    try {
      const u = new URL(urlStr, window.location.origin);
      return {
        v: u.searchParams.get('v') || '',
        lang: u.searchParams.get('lang') || '',
        tlang: u.searchParams.get('tlang') || '',
        kind: u.searchParams.get('kind') || '',
        fmt: u.searchParams.get('fmt') || '',
        href: u.href
      };
    } catch (_e) {
      return null;
    }
  }

  function hasCaptionData(body) {
    if (typeof body !== 'string' || !body.trim()) return false;
    try {
      if (body.trimStart().startsWith('{')) {
        const { events } = JSON.parse(body);
        return Array.isArray(events) && events.some(event => Array.isArray(event?.segs) &&
          event.segs.some(seg => typeof seg?.utf8 === 'string' && seg.utf8.trim()));
      }
      const xml = new DOMParser().parseFromString(body, 'text/xml');
      return !xml.querySelector('parsererror') &&
        Array.from(xml.querySelectorAll('timedtext p[t], transcript text[start]')).some(n => n.textContent.trim());
    } catch {
      return false;
    }
  }

  function recordTimedText(urlStr, body) {
    if (!hasCaptionData(body)) return;
    const meta = parseQuery(urlStr);
    if (!meta || !meta.v) return;

    const entry = {
      videoId: meta.v,
      lang: meta.lang,
      tlang: meta.tlang,
      kind: meta.kind,
      fmt: meta.fmt,
      url: meta.href,
      body,
      ts: Date.now()
    };

    const list = capturedByVideo.get(meta.v) || [];
    const idx = list.findIndex(
      (item) => item.lang === entry.lang && item.tlang === entry.tlang && item.kind === entry.kind
    );
    if (idx >= 0) {
      list[idx] = entry;
    } else {
      list.push(entry);
    }
    capturedByVideo.set(meta.v, list);

    // Keep map bounded
    if (capturedByVideo.size > 15) {
      const oldest = capturedByVideo.keys().next().value;
      capturedByVideo.delete(oldest);
    }

    window.dispatchEvent(
      new CustomEvent('vietdub:timedtext-captured', {
        detail: entry
      })
    );
  }

  // Hook window.fetch for /api/timedtext
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const req = args[0];
      const urlStr = typeof req === 'string' ? req : req?.url || req?.href || '';
      const promise = origFetch.apply(this, args);

      if (urlStr && urlStr.includes('/api/timedtext')) {
        promise
          .then((res) => {
            try {
              if (!res.ok) return;
              const cloned = res.clone();
              cloned.text().then((txt) => recordTimedText(urlStr, txt)).catch(() => {});
            } catch (_e) {}
          })
          .catch(() => {});
      }
      return promise;
    };
  }

  // Hook XMLHttpRequest for /api/timedtext
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__vietdubUrl = typeof url === 'string' ? url : url?.href || String(url || '');
    return origOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    if (this.__vietdubUrl && this.__vietdubUrl.includes('/api/timedtext')) {
      this.addEventListener('load', () => {
        try {
          if (this.status !== 200) return;
          let body = '';
          if (!this.responseType || this.responseType === 'text') {
            body = typeof this.responseText === 'string' ? this.responseText : '';
          } else if (this.responseType === 'json') {
            body = this.response ? JSON.stringify(this.response) : '';
          } else if (this.responseType === 'arraybuffer' && this.response) {
            body = new TextDecoder().decode(this.response);
          }
          if (body) recordTimedText(this.__vietdubUrl, body);
        } catch (_e) {}
      });
    }
    return origSend.apply(this, args);
  };

  function isVisible(el) {
    return Boolean(el && (typeof el.getClientRects !== 'function' || el.getClientRects().length > 0));
  }

  function getPlayer() {
    const moviePlayer = document.getElementById('movie_player');
    const allPlayers = typeof document.querySelectorAll === 'function'
      ? Array.from(document.querySelectorAll('.html5-video-player'))
      : [];
    const fallbackPlayer = allPlayers[0] || document.querySelector('.html5-video-player');
    if (window.location?.pathname?.startsWith('/shorts/')) {
      const shortsPlayer = document.getElementById('shorts-player');
      if (isVisible(shortsPlayer)) return shortsPlayer;
      const visiblePlayer = allPlayers.find(isVisible);
      if (visiblePlayer) return visiblePlayer;
      return shortsPlayer || moviePlayer || fallbackPlayer;
    }
    if (isVisible(moviePlayer)) return moviePlayer;
    const visiblePlayer = allPlayers.find(isVisible);
    if (visiblePlayer) return visiblePlayer;
    return moviePlayer || fallbackPlayer;
  }

  function extractCaptionTracks(videoId) {
    let tracks = [];
    const player = getPlayer();

    // 1. Live player response (most reliable after SPA navigation)
    try {
      if (player && typeof player.getPlayerResponse === 'function') {
        const resp = player.getPlayerResponse();
        const respVideoId = resp?.videoDetails?.videoId;
        if (!videoId || !respVideoId || respVideoId === videoId) {
          const list = resp?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
          if (Array.isArray(list) && list.length > 0) {
            tracks = list;
          }
        }
      }
    } catch (_e) {}

    // 2. Fallback: player captions module tracklist
    if (tracks.length === 0) {
      try {
        if (player && typeof player.getOption === 'function') {
          const list = player.getOption('captions', 'tracklist');
          if (Array.isArray(list) && list.length > 0) {
            tracks = list.map((t) => ({
              languageCode: t.languageCode || '',
              vssId: t.vss_id || t.vssId || '',
              kind: t.kind || '',
              name: { simpleText: t.displayName || t.languageName || t.languageCode || '' },
              baseUrl: ''
            }));
          }
        }
      } catch (_e) {}
    }

    // 3. Fallback: window.ytInitialPlayerResponse
    if (tracks.length === 0) {
      try {
        const resp = window.ytInitialPlayerResponse;
        const respVideoId = resp?.videoDetails?.videoId;
        if (!videoId || !respVideoId || respVideoId === videoId) {
          const list = resp?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
          if (Array.isArray(list) && list.length > 0) {
            tracks = list;
          }
        }
      } catch (_e) {}
    }

    return tracks.map((t) => ({
      languageCode: t.languageCode || '',
      vssId: t.vssId || '',
      kind: t.kind || '',
      isTranslatable: Boolean(t.isTranslatable),
      name:
        t.name?.simpleText ||
        (Array.isArray(t.name?.runs) ? t.name.runs.map((r) => r.text).join('') : '') ||
        t.languageCode ||
        '',
      baseUrl: t.baseUrl || ''
    }));
  }

  function matchesTrack(entry, videoId, track) {
    const lang = track?.languageCode?.toLowerCase();
    return Boolean(lang && entry?.videoId === videoId && !entry.tlang &&
      entry.lang?.toLowerCase() === lang && (entry.kind || '') === (track.kind || ''));
  }

  function findCaptured(videoId, track) {
    return capturedByVideo.get(videoId)?.find(item => matchesTrack(item, videoId, track)) || null;
  }

  async function triggerPlayerCaptionsAndWait(videoId, track, timeoutMs = 4200) {
    const existing = findCaptured(videoId, track);
    if (existing) return existing;

    const player = getPlayer();
    if (!player) return null;

    return new Promise((resolve) => {
      let done = false;
      let clickedCc = false;
      let ccBtn = null;
      const finish = (val) => {
        if (done) return;
        done = true;
        window.removeEventListener('vietdub:timedtext-captured', onCaptured);
        clearTimeout(timer);
        if (clickedCc && ccBtn && ccBtn.getAttribute?.('aria-pressed') === 'true') {
          try { ccBtn.click(); } catch (_e) {}
        }
        resolve(val);
      };

      const onCaptured = (ev) => {
        const entry = ev.detail;
        if (matchesTrack(entry, videoId, track) && hasCaptionData(entry.body)) {
          finish(entry);
        }
      };

      window.addEventListener('vietdub:timedtext-captured', onCaptured);
      const timer = setTimeout(() => {
        finish(findCaptured(videoId, track));
      }, timeoutMs);

      try {
        if (typeof player.loadModule === 'function') {
          player.loadModule('captions');
        }
        if (typeof player.setOption === 'function') {
          if (track && track.languageCode) {
            const trackObj = { languageCode: track.languageCode };
            if (track.vssId) trackObj.vss_id = track.vssId;
            if (track.kind) trackObj.kind = track.kind;
            player.setOption('captions', 'track', trackObj);
          } else {
            player.setOption('captions', 'reload', true);
          }
        }
        // If captions button is currently off, toggling via player API ensures fetch runs
        ccBtn = player.querySelector?.('.ytp-subtitles-button') || document.querySelector('.ytp-subtitles-button');
        if (ccBtn && ccBtn.getAttribute?.('aria-pressed') === 'false') {
          clickedCc = true;
          ccBtn.click();
        }
      } catch (_e) {}
    });
  }

  // Handle track list request from ISOLATED content script
  window.addEventListener('vietdub:request-tracks', (ev) => {
    const { requestId, videoId } = ev.detail || {};
    const tracks = extractCaptionTracks(videoId);
    const captured = (capturedByVideo.get(videoId) || []).map((c) => ({
      lang: c.lang,
      tlang: c.tlang,
      kind: c.kind
    }));
    window.dispatchEvent(
      new CustomEvent('vietdub:tracks-response', {
        detail: { requestId, videoId, tracks, captured }
      })
    );
  });

  // Handle caption body fetch request from ISOLATED content script
  window.addEventListener('vietdub:fetch-caption', async (ev) => {
    const { requestId, videoId, track } = ev.detail || {};

    const respond = (payload) => {
      window.dispatchEvent(
        new CustomEvent('vietdub:fetch-caption-response', {
          detail: { requestId, videoId, ...payload }
        })
      );
    };

    try {
      // 1. Check already-captured timedtext for this video & lang
      const cached = findCaptured(videoId, track);
      if (cached && cached.body) {
        return respond({ ok: true, body: cached.body, lang: cached.lang, source: 'captured' });
      }

      // 2. Try direct same-origin fetch with json3 format
      if (track && track.baseUrl) {
        try {
          const url = new URL(track.baseUrl, window.location.origin);
          url.searchParams.set('fmt', 'json3');
          const res = await origFetch(url.toString(), {
            credentials: 'include', signal: AbortSignal.timeout(3000)
          });
          if (res.ok) {
            const text = await res.text();
            if (hasCaptionData(text)) {
              return respond({
                ok: true,
                body: text,
                lang: track.languageCode || '',
                source: 'direct'
              });
            }
          }
        } catch (_e) {}
      }

      // 3. Trigger YouTube player's native caption fetch (includes POT token) and intercept it
      const intercepted = await triggerPlayerCaptionsAndWait(videoId, track, 4500);
      if (intercepted && intercepted.body) {
        return respond({
          ok: true,
          body: intercepted.body,
          lang: intercepted.lang || track?.languageCode || '',
          source: 'intercepted'
        });
      }

      return respond({ ok: false, error: 'Không thể tải dữ liệu phụ đề từ YouTube.' });
    } catch (err) {
      return respond({ ok: false, error: err?.message || 'Lỗi tải phụ đề.' });
    }
  });
})();
