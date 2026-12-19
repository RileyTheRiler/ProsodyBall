import test from 'node:test';
import assert from 'node:assert/strict';
import {
  exportPortableSettings,
  importPortableSettings,
  resetPortableSettings,
} from './settings-transfer.js';

class MemoryStorage {
  constructor(entries = {}) {
    this.values = new Map(Object.entries(entries));
  }
  get length() { return this.values.size; }
  key(index) { return [...this.values.keys()][index] ?? null; }
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

test('exports portable preferences without credentials or unrelated storage', () => {
  const storage = new MemoryStorage({
    'vox:colorMode': 'gender',
    'vox:bulb:enabled': '1',
    'vox:speechGate': 'true',
    'vox:daf:enabled': 'true',
    'vox:bulb:hueUser': 'secret-user',
    'vox:bulb:webhookUrl': 'https://example.invalid/private',
    unrelated: 'keep-me',
  });
  const bundle = exportPortableSettings(storage);
  assert.deepEqual(bundle.settings, {
    'vox:colorMode': 'gender',
    'vox:bulb:enabled': 'true',
    'vox:speechGate': 'true',
  });
});

test('each live color choice survives a local settings transfer', () => {
  for (const mode of ['pitch', 'resonance', 'blend']) {
    const bundle = exportPortableSettings(new MemoryStorage({ 'vox:colorMode': mode }));
    const target = new MemoryStorage();
    assert.equal(importPortableSettings(target, bundle), 1);
    assert.equal(target.getItem('vox:colorMode'), mode);
  }
});

test('imports only supported string preferences', () => {
  const storage = new MemoryStorage();
  const count = importPortableSettings(storage, {
    app: 'ProsodyBall',
    schemaVersion: 1,
    settings: {
      'vox:goalMode': 'masculinization',
      'vox:daf:delayMs': '9999',
      'vox:daf:enabled': 'true',
      'vox:colorMode': 'rainbow',
      'vox:speechGate': '1',
      'vox:vibration:v1': '{broken',
      'vox:bulb:httpUrl': 'https://example.invalid/private',
      unrelated: 'no',
      'vox:motionPreference': 12,
    },
  });
  assert.equal(count, 2);
  assert.equal(storage.getItem('vox:goalMode'), 'masculinization');
  assert.equal(storage.getItem('vox:speechGate'), 'true');
  assert.equal(storage.getItem('vox:daf:delayMs'), null);
  assert.equal(storage.getItem('vox:daf:enabled'), null);
  assert.equal(storage.getItem('vox:colorMode'), null);
  assert.equal(storage.getItem('vox:vibration:v1'), null);
  assert.equal(storage.getItem('vox:bulb:httpUrl'), null);
});

test('reset removes all app-owned storage but preserves other applications', () => {
  const storage = new MemoryStorage({ 'vox:goalMode': 'x', 'vox:future:key': 'y', unrelated: 'z' });
  assert.equal(resetPortableSettings(storage), 2);
  assert.equal(storage.getItem('unrelated'), 'z');
  assert.equal(storage.length, 1);
});

test('an open-ended practice preference survives export and import', () => {
  const source = new MemoryStorage({ 'vox:goalMode': 'explore' });
  const target = new MemoryStorage();
  importPortableSettings(target, exportPortableSettings(source));
  assert.equal(target.getItem('vox:goalMode'), 'explore');
});

test('device IDs and obsolete cues stay local and oversized maps fail atomically', () => {
  const storage = new MemoryStorage({
    'vox:micDeviceId': 'private-device', 'vox:genderCue:example': 'true',
    'vox:bulb:hueLightId': '1/other', 'vox:bulb:bleServiceUuid': 'invalid',
    'vox:bulb:bleWriteUuid': 'FEED',
  });
  const bundle = exportPortableSettings(storage);
  assert.deepEqual(bundle.settings, { 'vox:bulb:bleWriteUuid': 'feed' });
  bundle.settings['vox:bulb:hueLightId'] = '125';
  assert.equal(importPortableSettings(storage, bundle), 2);
  for (let i = 0; i < 60; i++) bundle.settings['vox:genderCue:' + i] = 'true';
  assert.throws(() => importPortableSettings(storage, bundle), /Too many/);
});
