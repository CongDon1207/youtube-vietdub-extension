// Only the popup persists an explicitly approved Gemini key. API calls use session storage.
const GeminiKeyStore = (() => {
  const local = chrome.storage.local;
  const session = chrome.storage.session;
  const name = 'rememberedGemini';
  let remembered = false;

  async function protect() {
    await local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  }

  async function restore() {
    await protect();
    const saved = (await local.get(name))[name];
    if (!saved?.geminiKey) return;
    const current = (await session.get('geminiKey')).geminiKey;
    if (current && current !== saved.geminiKey) return clearLocal();
    if (!current) {
      await session.set({ geminiKey: saved.geminiKey, geminiModels: saved.geminiModels || [] });
    }
    remembered = true;
  }

  async function clearLocal() {
    await local.remove(name);
    remembered = false;
  }

  async function saveLocal() {
    await protect();
    const { geminiKey, geminiModels } = await session.get(['geminiKey', 'geminiModels']);
    if (!geminiKey) throw new Error('No session key.');
    await local.set({ [name]: { geminiKey, geminiModels } });
    remembered = true;
  }

  async function replace(patch) {
    const previous = (await session.get('geminiKey')).geminiKey;
    if (previous !== patch.geminiKey) await clearLocal();
    await session.set(patch);
    if (remembered) await saveLocal();
  }

  async function forget() {
    await clearLocal();
    await session.remove(['geminiKey', 'geminiModels']);
  }

  return { restore, clearLocal, saveLocal, replace, forget, get remembered() { return remembered; } };
})();

async function changeGeminiRetention() {
  if (cloudBusy || selectedProvider !== 'gemini' || !hasCloudKey) return;
  if (!GeminiKeyStore.remembered && !window.confirm(
    'Save the current Gemini key on this device? The extension does not encrypt it. ' +
    'Anyone with access to this browser profile may be able to use it and incur charges. Avoid shared devices.'
  )) return;
  cloudBusy = true;
  updateCloudControls();
  try {
    if (GeminiKeyStore.remembered) await GeminiKeyStore.clearLocal();
    else await GeminiKeyStore.saveLocal();
    els.geminiStatus.textContent = GeminiKeyStore.remembered ? 'Saved on this device.' : 'Session only.';
  } catch {
    els.geminiStatus.textContent = 'Could not change key storage. Check your browser settings.';
  } finally {
    cloudBusy = false;
    updateCloudControls();
  }
}
