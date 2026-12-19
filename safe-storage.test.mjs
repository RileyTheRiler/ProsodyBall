import test from 'node:test';
import assert from 'node:assert/strict';
import { createSafeStorage } from './safe-storage.js';
import { exportPortableSettings } from './settings-transfer.js';

function memoryStore() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
    m,
  };
}

test('blocked storage: reading localStorage throws, settings still work for the session', () => {
  const s = createSafeStorage(() => { throw new DOMException('The operation is insecure.', 'SecurityError'); });
  assert.equal(s.persistent, false);
  assert.equal(s.getItem('vox:goalMode'), null);
  s.setItem('vox:goalMode', 'feminization');
  assert.equal(s.getItem('vox:goalMode'), 'feminization');
  assert.equal(s.length, 1);
  assert.equal(s.key(0), 'vox:goalMode');
  s.removeItem('vox:goalMode');
  assert.equal(s.getItem('vox:goalMode'), null);
});

test('a store whose every access throws is treated as blocked', () => {
  const hostile = new Proxy({}, { get() { throw new Error('denied'); } });
  const s = createSafeStorage(() => hostile);
  assert.equal(s.persistent, false);
  s.setItem('a', 1);
  assert.equal(s.getItem('a'), '1');
});

test('working storage persists, and a full store keeps the value for this session', () => {
  const backing = memoryStore();
  const s = createSafeStorage(() => backing);
  assert.equal(s.persistent, true);
  s.setItem('vox:x', 'one');
  assert.equal(backing.getItem('vox:x'), 'one');
  assert.equal(s.isStored('vox:x'), true);
  assert.equal(s.unsaved, false);

  backing.setItem = () => { throw new DOMException('quota', 'QuotaExceededError'); };
  s.setItem('vox:y', 'two');
  assert.equal(s.isStored('vox:y'), false);
  assert.equal(s.unsaved, true);
  assert.equal(s.getItem('vox:y'), 'two');
  assert.equal(s.getItem('vox:x'), 'one');
  assert.deepEqual([0, 1].map((i) => s.key(i)).sort(), ['vox:x', 'vox:y']);
});

test('failed removal is reported and a stale value stays hidden until reload', () => {
  const backing = memoryStore();
  const s = createSafeStorage(() => backing);
  s.setItem('vox:goalMode', 'explore');
  backing.removeItem = () => { throw new Error('blocked'); };
  assert.equal(s.removeItem('vox:goalMode'), false);
  assert.equal(s.unsaved, true);
  assert.equal(s.getItem('vox:goalMode'), null);
  assert.equal(s.isStored('vox:goalMode'), false);
  assert.deepEqual(exportPortableSettings(s).settings, {});
});

test('settings export works on the wrapper, blocked or not', () => {
  const s = createSafeStorage(() => null);
  s.setItem('vox:goalMode', 'masculinization');
  assert.doesNotThrow(() => exportPortableSettings(s));
});
