import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHueServer } from './hue-bridge.mjs';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';

async function fixture(t) {
  const calls = [];
  const server = createHueServer({ username: 'private' }, async (_, body) => {
    calls.push(body);
    return [{ success: { private: true } }];
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  return { base, calls, post: (data, origin = base) => fetch(base + '/hue/light', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: data,
  }) };
}

test('Hue serves all shell files, keeps private files out and survives malformed paths', async t => {
  const { base } = await fixture(t);
  for (const file of ['.hue-credentials.json', '.git/config', '.cache/audio.wav', 'attachments/notes.txt', 'hue-bridge.mjs']) {
    assert.equal((await fetch(base + '/' + file)).status, 403, file);
  }
  assert.equal((await fetch(base + '/%ZZ')).status, 400);
  const shell = readFileSync('service-worker.js', 'utf8').split('];')[0];
  for (const [, file] of shell.matchAll(/'\.\/([^']*)'/g)) {
    const r = await fetch(base + '/' + file);
    assert.equal(r.status, 200, file);
    assert.equal(r.headers.has('Access-Control-Allow-Origin'), false);
    await r.arrayBuffer();
  }
});

test('Hue limits JSON, checks origin, and sends only valid deliberate commands', async t => {
  const { post, calls } = await fixture(t);
  const off = '{"on":false}';
  assert.equal((await post(off, 'https://example.org')).status, 403);
  assert.equal((await post(off, 'null')).status, 403);
  assert.equal((await post(' '.repeat(16385))).status, 413);
  assert.equal((await post('invalid')).status, 400);
  assert.equal((await post('{"on":true}')).status, 400);
  assert.deepEqual(calls, []);
  assert.deepEqual(await (await post(off)).json(), { ok: true });
  assert.deepEqual(calls, [{ on: false }]);
});
