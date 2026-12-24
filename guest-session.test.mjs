import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionURL } from './guest-session.js';

test('guest links preserve app subpaths and unrelated options without changing the host', () => {
  const normal = 'https://example.test/vox/?lang=en';
  assert.equal(sessionURL(normal + '#old', true), normal + '&guest=1');
  assert.equal(sessionURL(normal + '&guest=1&guest=0', true), normal + '&guest=1');
  assert.equal(sessionURL(normal + '&guest=1', false), normal);
});

test('guest never opens the persistent store, even to probe it', async () => {
  globalThis.location = { search: '?guest=1' };
  let reads = 0;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { reads++; return { getItem() { return 'saved'; } }; },
  });
  const first = await import('./safe-storage.js?first');
  assert.equal(first.isGuestSession, true);
  assert.equal(first.safeStorage.persistent, false);
  assert.equal(first.safeStorage.getItem('vox:goalMode'), null);
  first.safeStorage.setItem('vox:goalMode', 'masculinization');
  assert.equal(first.safeStorage.getItem('vox:goalMode'), 'masculinization');
  const second = await import('./safe-storage.js?second');
  assert.equal(second.safeStorage.length, 0);
  assert.equal(reads, 0);
  delete globalThis.localStorage;
  delete globalThis.location;
});
