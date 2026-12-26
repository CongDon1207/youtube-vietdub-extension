// Shared by the popup and service worker. Only the worker requests speech.
const GeminiTts = (() => {
  const model = 'gemini-3.8-flash-lite-tts';
  const active = new Map();
  const voices = {
    Achernar: 'Soft', Achird: 'Friendly', Algenib: 'Gravelly', Algieba: 'Smooth',
    Alnilam: 'Firm', Aoede: 'Breezy', Autonoe: 'Bright', Callirrhoe: 'Easy-going',
    Charon: 'Informative', Despina: 'Smooth', Enceladus: 'Breathy', Erinome: 'Clear',
    Fenrir: 'Excitable', Gacrux: 'Mature', Iapetus: 'Clear', Kore: 'Firm',
    Laomedeia: 'Upbeat', Leda: 'Youthful', Orus: 'Firm', Puck: 'Upbeat',
    Pulcherrima: 'Forward', Rasalgethi: 'Informative', Sadachbia: 'Lively',
    Sadaltager: 'Knowledgeable', Schedar: 'Even', Sulafat: 'Warm', Umbriel: 'Easy-going',
    Vindemiatrix: 'Gentle', Zephyr: 'Bright', Zubenelgenubi: 'Casual'
  };

  async function request({ text, voice }, signal) {
    if (!Object.hasOwn(voices, voice) || typeof text !== 'string' || !text.trim()) {
      return { ok: false, error: 'Invalid Gemini TTS voice or text.' };
    }
    const allowed = await chrome.permissions.contains({
      origins: ['https://generativelanguage.googleapis.com/*']
    });
    if (!allowed) return { ok: false, error: 'Grant Gemini access first.' };
    const { geminiKey } = await chrome.storage.session.get('geminiKey');
    if (!geminiKey) return { ok: false, error: 'Set up a Gemini key in the translation tab.' };

    const response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST', credentials: 'omit', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
      body: JSON.stringify({
        model,
        store: false,
        input: [{ type: 'user_input', content: [{
          type: 'text', text,
          annotations: [{ type: 'speech_metadata', style: 'Natural Vietnamese video narration.' }]
        }] }],
        response_format: { type: 'audio', mime_type: 'audio/wav' },
        generation_config: { speech_config: [{ voice }] }
      })
    });
    if (!response.ok) {
      const reason = response.status === 429 ? 'Check your quota.' : 'Check your key and model access.';
      return { ok: false, error: `Gemini TTS (HTTP ${response.status}). ${reason}` };
    }

    const result = await response.json();
    const audio = result.steps?.filter(step => step.type === 'model_output')
      .flatMap(step => step.content || []).find(part => part.type === 'audio');
    const data = audio?.data;
    const header = typeof data === 'string' && data.length > 60 ? atob(data.slice(0, 16)) : '';
    if ((result.status && result.status !== 'completed') ||
        !header.startsWith('RIFF') || !header.endsWith('WAVE')) {
      return { ok: false, error: 'Gemini TTS returned no usable WAV audio.' };
    }
    return { ok: true, chunks: ['data:audio/wav;base64,' + data] };
  }

  function cancel(tabId) {
    active.get(tabId)?.abort();
  }

  async function synthesize(message, tabId) {
    cancel(tabId);
    const controller = new AbortController();
    active.set(tabId, controller);
    try {
      return await request(message, AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]));
    } finally {
      if (active.get(tabId) === controller) active.delete(tabId);
    }
  }

  return { model, voices, synthesize, cancel };
})();
