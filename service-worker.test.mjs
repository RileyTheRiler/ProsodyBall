import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const handlers = new Map();
const cachedWrites = [];

globalThis.self = {
  location: { origin: 'https://prosodyball.test' },
  clients: { claim: async () => {} },
  skipWaiting: () => {},
  addEventListener: (type, handler) => handlers.set(type, handler),
};

const shellRequests = [];

globalThis.caches = {
  open: async () => ({
    addAll: async (urls) => { shellRequests.push(...urls); },
    put: async (request, response) => { cachedWrites.push({ request, response }); },
  }),
  keys: async () => [],
  delete: async () => true,
  match: async () => null,
};

await import('./service-worker.js');

function dispatchFetch(request) {
  let responsePromise;
  handlers.get('fetch')({
    request,
    respondWith: (promise) => { responsePromise = promise; },
  });
  return responsePromise;
}

test('service worker prefers fresh same-origin assets and refreshes the cache', async () => {
  cachedWrites.length = 0;
  globalThis.fetch = async () => new Response('fresh');
  caches.match = async () => new Response('stale');
  const request = { method: 'GET', mode: 'cors', url: 'https://prosodyball.test/app.js' };

  const response = await dispatchFetch(request);

  assert.equal(await response.text(), 'fresh');
  assert.equal(cachedWrites.length, 1);
  assert.equal(cachedWrites[0].request, request);
});

test('service worker falls back to a cached asset while offline', async () => {
  globalThis.fetch = async () => { throw new Error('offline'); };
  caches.match = async () => new Response('cached');
  const request = { method: 'GET', mode: 'cors', url: 'https://prosodyball.test/app.js' };

  const response = await dispatchFetch(request);

  assert.equal(await response.text(), 'cached');
});

test('every app-shell file the worker precaches exists (a missing one fails the whole install)', async () => {
  shellRequests.length = 0;
  let installed;
  handlers.get('install')({ waitUntil: (p) => { installed = p; } });
  await installed;
  assert.ok(shellRequests.length > 10);
  for (const url of shellRequests) {
    if (url === './') continue;
    assert.ok(existsSync(new URL(url, import.meta.url)), `precached file missing: ${url}`);
  }
});

test('manifest icons exist, are listed in the shell, and PNGs match their declared size', () => {
  const manifest = JSON.parse(readFileSync(new URL('./manifest.webmanifest', import.meta.url), 'utf8'));
  const png = manifest.icons.filter((icon) => icon.type === 'image/png');
  // Chromium's install check wants raster icons at 192 and 512; the SVG alone was reported
  // as "not a valid image" for the manifest icon.
  for (const size of ['192x192', '512x512']) {
    assert.ok(png.some((icon) => icon.sizes === size && icon.purpose.split(' ').includes('any')), `no ${size} PNG icon`);
  }
  assert.ok(png.some((icon) => icon.purpose.split(' ').includes('maskable')), 'no maskable PNG icon');
  for (const icon of manifest.icons) {
    const file = readFileSync(new URL(icon.src, new URL('./manifest.webmanifest', import.meta.url)));
    assert.ok(shellRequests.includes(icon.src), `${icon.src} not precached`);
    if (icon.type !== 'image/png') continue;
    assert.equal(file.subarray(1, 4).toString('latin1'), 'PNG', `${icon.src} is not a PNG`);
    const width = file.readUInt32BE(16);
    const height = file.readUInt32BE(20);
    assert.equal(`${width}x${height}`, icon.sizes, `${icon.src} size`);
  }
});

// Other pages on the same origin (a Vercel preview, another tool on the same host) keep their own
// caches. Activation may only retire this app's earlier shell caches, never everything else.
test('service worker activation deletes only its own older shell caches', async () => {
  const deleted = [];
  const current = readFileSync(new URL('./service-worker.js', import.meta.url), 'utf8')
    .match(/CACHE_PREFIX = '([^']+)'[\s\S]*?CACHE_NAME = `\$\{CACHE_PREFIX\}([^`]+)`/).slice(1).join('');
  caches.keys = async () => [current, 'prosodyball-shell-v1', 'prosodyball-shell-v7', 'other-app-cache', 'workbox-precache-v2'];
  caches.delete = async (key) => { deleted.push(key); return true; };
  let done;
  handlers.get('activate')({ waitUntil: (p) => { done = p; } });
  await done;
  assert.deepEqual(deleted.sort(), ['prosodyball-shell-v1', 'prosodyball-shell-v7']);
});
