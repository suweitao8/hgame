import test from 'node:test';
import assert from 'node:assert/strict';
import { recall, remember, workspaceFor } from '../public/js/library-state.mjs';

function mockStorage(t, get) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
}

const views = new Set(['characters', 'scenes', 'audio', 'music']);

test('a valid link takes priority over the remembered workspace', t => {
  const data = new Map();
  mockStorage(t, () => ({
    getItem: key => data.get(key),
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  }));
  remember('workspace', 'music');
  assert.equal(workspaceFor('', views), 'music');
  assert.equal(workspaceFor('audio', views), 'audio');
  remember('workspace', 'obsolete');
  assert.equal(workspaceFor('', views), 'characters');
  remember('character.category', 'example');
  assert.equal(recall('character.category'), 'example');
  remember('character.category', '');
  assert.equal(recall('character.category'), '');
});

test('blocked storage keeps navigation usable', t => {
  mockStorage(t, () => { throw new Error('blocked'); });
  remember('workspace', 'audio');
  assert.equal(workspaceFor('', views), 'characters');
  assert.equal(workspaceFor('scenes', views), 'scenes');
});
