import test from 'node:test';
import assert from 'node:assert/strict';
import { phoneLink, phoneCodeFromUrl, parsePhoneCode, watchPhoneCall, describePhoneInput } from './phone-link.js';
import { SessionWakeLock } from './pwa.js';

test('a QR link and manual entry carry all audio preferences, without the page query', () => {
  for (let mask = 0; mask < 8; mask++) {
    const preferences = { echoCancellation: !!(mask & 1), noiseSuppression: !!(mask & 2), autoGainControl: !!(mask & 4) };
    const link = phoneLink('https://app.example/voice/index.html?guest=1#extra', 'sample', preferences);
    assert.equal(link.href.split('#')[0], 'https://app.example/voice/phone.html');
    const code = phoneCodeFromUrl(link);
    assert.deepEqual(parsePhoneCode(code), { room: 'SAMPLE', preferences });
    assert.deepEqual(parsePhoneCode(' ' + code.toLowerCase() + ' '), { room: 'SAMPLE', preferences });
  }
  for (const code of ['', 'abcd', 'ABCDEF-8', 'lmnopq---1', 'aa bb cc', 'abcdef?foo']) assert.equal(parsePhoneCode(code), null);
});

test('phone links from the earlier app shell still work', () => {
  const old = new URL('https://app.example/phone.html?room=abc123&ec=1&ns=0&ag=1');
  assert.equal(phoneCodeFromUrl(old), 'ABC123-5');
});

test('actual input settings and unknown processing stay distinct', () => {
  const description = describePhoneInput({ echoCancellation: true, autoGainControl: false });
  assert.match(description, /echo cancellation on/);
  assert.match(description, /didn’t report noise suppression/);
  assert.doesNotMatch(description, /automatic gain|raw/i);
});

test('one-way calls handle ICE-only browsers, repeated events and deliberate teardown', () => {
  const handlers = {};
  const call = { on: (key, handler) => { handlers[key] = handler; } };
  let connected = 0, lost = 0;
  const attach = () => watchPhoneCall(call, () => connected++, () => lost++);
  attach();
  handlers.iceStateChanged('checking');
  assert.equal(connected, 0);
  handlers.iceStateChanged('connected');
  handlers.iceStateChanged('completed');
  assert.equal(connected, 1);
  handlers.iceStateChanged('disconnected');
  handlers.close();
  handlers.error();
  assert.equal(lost, 1);
  const release = attach();
  release();
  handlers.iceStateChanged('completed');
  handlers.close();
  assert.equal(connected, 1);
  assert.equal(lost, 1);
});

test('a late screen wake lock is released without displacing a newer request', async () => {
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const pending = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    wakeLock: { request: () => new Promise(resolve => pending.push(resolve)) },
  } });
  const makeLock = () => Object.assign(new EventTarget(), {
    released: false, async release() { this.released = true; },
  });
  const wake = new SessionWakeLock();
  const first = wake.request();
  await wake.release();
  const second = wake.request();
  const old = makeLock(), current = makeLock();
  pending[1](current);
  assert.equal(await second, true);
  pending[0](old);
  assert.equal(await first, false);
  assert.equal(old.released, true);
  assert.equal(wake.lock, current);
  assert.equal(current.released, false);
  wake.destroy();
  assert.equal(current.released, true);
});
