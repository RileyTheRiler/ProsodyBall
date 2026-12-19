import test from 'node:test';
import assert from 'node:assert/strict';
import { ReferencePlayer } from './review-listening.js';
import { RecordingObjectUrlPool } from './recording-lifecycle.js';

function setup(start = () => Promise.resolve()) {
  const events = [], revoked = [], elements = [];
  let counter = 0;
  const urls = new RecordingObjectUrlPool({
    createObjectURL: () => 'blob:' + (++counter),
    revokeObjectURL: url => revoked.push(url),
  });
  const player = new ReferencePlayer(urls, message => events.push(message), () => {
    const audio = {
      paused: true, src: '',
      play() { this.paused = false; return start(); },
      pause() { this.paused = true; this.onpause?.(); },
      removeAttribute(key) { delete this[key]; },
      load() { this.loaded = true; },
    };
    elements.push(audio);
    return audio;
  });
  return { player, events, revoked, elements, count: () => urls.snapshot().activeObjectUrls };
}

test('reference playback releases its URL on end, interruption, decode error and repeated stop', async () => {
  const { player, events, revoked, elements, count } = setup();
  for (const event of ['onended', 'pause', 'onerror', 'stop']) {
    await player.play(new Blob(['test']));
    assert.equal(count(), 1);
    const a = elements.at(-1);
    if (event === 'stop') player.stop();
    else a[event]();
    player.stop();
    assert.equal(count(), 0);
    assert.ok(!player.active && !a.src && a.paused && a.loaded);
    assert.ok(!a.onpause && !a.onerror && !a.onended);
    assert.equal(revoked.length, elements.length);
    assert.equal(!!events.at(-1), event === 'onerror');
  }
});

test('stale reference events cannot interrupt a replacement or revive cleared audio', async () => {
  const reject = [];
  const { player, revoked, count, events } = setup(() => new Promise((resolve, fail) => reject.push(fail)));
  const first = player.play(new Blob(['first']));
  const oldEnd = player.active.audio.onended;
  const second = player.play(new Blob(['second']));
  reject[0](new Error('late error'));
  await first;
  oldEnd();
  assert.equal(count(), 1);
  assert.equal(events.at(-1), '');
  assert.equal(player.active.audio.src, 'blob:2');
  player.clear();
  reject[1](new Error('late error after closing'));
  await second;
  assert.equal(count(), 0);
  assert.deepEqual(revoked, ['blob:1', 'blob:2']);
  assert.equal(events.at(-1), '');
});

test('a browser playback rejection releases the reference player and offers a retry', async () => {
  const { player, events, count } = setup(() => Promise.reject(new DOMException('Tap again', 'NotAllowedError')));
  await player.play(new Blob(['test']));
  assert.equal(count(), 0);
  assert.match(events.at(-1), /again/);
});
