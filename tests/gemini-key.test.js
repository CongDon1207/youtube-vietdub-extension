// These tests run the popup storage helper with isolated, in-memory stores.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const script = readFileSync(join(__dirname, '..', 'gemini-key.js'), 'utf8');
const fake = { geminiKey: 'fake-key-one', geminiModels: [{ id: 'test-model' }] };

function popup(localData = {}, sessionData = {}) {
  const prompts = [];
  let protectedStore = false;
  const area = data => ({
    async get(keys) {
      return Object.fromEntries([keys].flat().map(k => [k, data[k]]));
    },
    async set(patch) {
      if (data === localData) assert.equal(protectedStore, true);
      Object.assign(data, structuredClone(patch));
    },
    async remove(keys) {
      for (const key of [keys].flat()) delete data[key];
    }
  });
  const local = area(localData);
  local.setAccessLevel = async ({ accessLevel }) => {
    assert.equal(accessLevel, 'TRUSTED_CONTEXTS');
    protectedStore = true;
  };
  const context = vm.createContext({
    chrome: { storage: { local, session: area(sessionData) } },
    els: { geminiStatus: {} }, cloudBusy: false, hasCloudKey: true, selectedProvider: 'gemini',
    updateCloudControls() {}, window: {}
  });
  const store = vm.runInContext(script + '\nGeminiKeyStore', context);
  const toggle = accepted => {
    context.window.confirm = prompt => { prompts.push(prompt); return accepted; };
    return context.changeGeminiRetention();
  };
  return { store, local, toggle, prompts, localData, sessionData, context };
}

test('A fresh key stays in the session unless the warning is explicitly accepted', async () => {
  const app = popup();
  await app.store.restore();
  await app.store.replace(fake);
  assert.deepEqual(app.sessionData, fake);
  assert.deepEqual(app.localData, {});
  await app.toggle(false);
  assert.match(app.prompts[0], /does not encrypt/);
  assert.doesNotMatch(app.prompts[0], /fake-key/);
  assert.equal(app.store.remembered, false);
  assert.deepEqual(app.localData, {});
  await app.toggle(true);
  assert.equal(app.store.remembered, true);
  assert.deepEqual(app.localData.rememberedGemini, fake);
});

test('A new popup restores an opted-in key without a network call and can revert to session only', async () => {
  const app = popup({ rememberedGemini: fake });
  await app.store.restore();
  assert.deepEqual(app.sessionData, fake);
  assert.equal(app.store.remembered, true);
  await app.toggle(false);
  assert.deepEqual(app.localData, {});
  assert.deepEqual(app.sessionData, fake);
  const reopened = popup(app.localData);
  await reopened.store.restore();
  assert.deepEqual(reopened.sessionData, {});
});

test('Changing credentials does not copy consent to the new key', async () => {
  const app = popup({ rememberedGemini: fake });
  await app.store.restore();
  await app.store.replace({ geminiKey: 'fake-key-two', geminiModels: [] });
  assert.equal(app.store.remembered, false);
  assert.deepEqual(app.localData, {});
  assert.equal(app.sessionData.geminiKey, 'fake-key-two');
});

test('Forget removes both Gemini copies without touching another provider', async () => {
  const app = popup({ rememberedGemini: fake, otherSetting: 1 }, { groqKey: 'fake-other' });
  await app.store.restore();
  await app.store.forget();
  assert.deepEqual(app.localData, { otherSetting: 1 });
  assert.deepEqual(app.sessionData, { groqKey: 'fake-other' });
  assert.equal(app.store.remembered, false);
});

test('Persistent writes fail closed if trusted-only access cannot be set', async () => {
  const app = popup({}, { ...fake });
  app.local.setAccessLevel = async () => { throw new Error('denied'); };
  await app.toggle(true);
  assert.deepEqual(app.localData, {});
  assert.deepEqual(app.sessionData, fake);
  assert.match(app.context.els.geminiStatus.textContent, /Could not/);
});
