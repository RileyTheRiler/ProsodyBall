import test from 'node:test';
import assert from 'node:assert/strict';
import { startLocalApp } from './tools/local-app.mjs';

test('the local server exposes the offline app without serving the checkout', async t => {
  const server = await startLocalApp();
  t.after(() => server.close());
  const { address, port } = server.address();
  assert.equal(address, '127.0.0.1');
  const get = (path, options) => fetch('http://' + address + ':' + port + path, options);
  const home = await get('/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-security-policy'), /media-src 'self' blob:/);
  assert.match(home.headers.get('permissions-policy'), /microphone=\(self\)/);
  assert.match(await home.text(), /id="recordingReview"/);
  const worker = await get('/service-worker.js');
  assert.equal(worker.status, 200);
  const shell = (await worker.text()).split('];')[0];
  const assets = [...shell.matchAll(/'\.(\/[^']*)'/g)].map(m => m[1]);
  assert.ok(assets.includes('/recording-analysis-worker.js') && assets.includes('/phone.html'));
  for (const path of assets) {
    const file = await get(path + '?test', { method: 'HEAD' });
    assert.equal(file.status, 200, path);
    assert.ok(file.headers.get('content-type'), path);
    assert.ok(+file.headers.get('content-length') > 0, path);
  }
  for (const path of ['/.git/config', '/.env', '/.hue-credentials.json', '/.cache/', '/.cache/test.wav',
    '/fixtures/audio-eval/rainbow_passage.wav', '/package.json', '/node_modules/', '/app.js.bak',
    '/tools/local-app.mjs', '/_headers', '/vendor/', '/app.js%2f..%2f.env']) {
    const response = await get(path);
    assert.equal(response.status, 404, path);
    assert.equal(await response.text(), '', path);
  }
  assert.equal((await get('/index.html', { method: 'POST' })).status, 405);
});
