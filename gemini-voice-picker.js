// This override belongs to the running video. Never save it in sync storage.
function createGeminiVoicePicker() {
  const select = document.getElementById('geminiVoice');
  const apply = document.getElementById('applyGeminiVoice');
  const stop = document.getElementById('stopGeminiVoice');
  const hint = document.getElementById('geminiVoiceStatus');
  let active = '';
  let failed = false;
  let videoId = null;
  let busy = false;

  select.add(new Option('Choose a voice', ''));
  for (const [name, style] of Object.entries(GeminiTts.voices)) {
    select.add(new Option(name + ' · ' + style, name));
  }

  function render() {
    apply.disabled = busy || !videoId || !select.value || (!failed && select.value === active);
    apply.textContent = failed ? 'Retry' : active ? 'Change voice' : 'Enable for this video';
    stop.hidden = !active;
    stop.disabled = select.disabled = busy;
  }

  function update(status) {
    const nextVideo = status?.enabled ? status.videoId : null;
    const voice = status?.geminiVoice || '';
    const warning = Boolean(voice && status.ttsWarning);
    if (videoId !== nextVideo || active !== voice || failed !== warning || !videoId) {
      if (videoId !== nextVideo || active !== voice) select.value = voice;
      videoId = nextVideo;
      active = voice;
      failed = warning;
      hint.textContent = !videoId ? 'Start dubbing first.' : failed ? 'Speech stopped. Subtitles remain on.'
        : active ? active + ' is active for this video.' : '';
    }
    render();
  }

  async function change(voice) {
    if (!videoId || busy || currentSettings.ttsEngine !== 'gemini') return;
    const tab = activeTabId;
    const video = videoId;
    busy = true;
    render();
    try {
      if (voice && (!(await hasOriginPermission(['https://generativelanguage.googleapis.com/*'])) ||
          !(await chrome.storage.session.get('geminiKey')).geminiKey)) {
        hint.textContent = 'Allow Gemini and enter a key in the translation tab first.';
        return;
      }
      const response = await chrome.tabs.sendMessage(tab, { type: 'SET_GEMINI_VOICE', videoId: video, voice });
      if (!response?.ok) throw new Error();
      queryActiveTabStatus();
    } catch {
      hint.textContent = 'Check the video and reload the YouTube tab.';
    } finally {
      busy = false;
      render();
    }
  }

  select.addEventListener('change', render);
  apply.addEventListener('click', () => change(select.value));
  stop.addEventListener('click', () => change(''));
  return update;
}
