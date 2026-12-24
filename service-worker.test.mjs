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

test('offline navigation serves the cached page without replaying a server redirect', async () => {
  globalThis.fetch = async () => { throw new Error('offline'); };
  const redirected = new Response('redirected HTML');
  Object.defineProperty(redirected, 'redirected', { value: true });
  caches.match = async key => key === './' ? new Response('root HTML') : redirected;
  const response = await dispatchFetch({ method: 'GET', mode: 'navigate', url: self.location.origin + '/' });
  assert.equal(response.redirected, false);
  assert.match(await response.text(), /HTML/);
});

test('an offline phone deep link opens the phone page and leaves the code out of the cache key', async () => {
  globalThis.fetch = async () => { throw new Error('offline'); };
  caches.match = async key => new Response(key);
  const url = self.location.origin + '/voice/phone.html?room=ABC123';
  const response = await dispatchFetch({ method: 'GET', mode: 'navigate', url });
  assert.equal(await response.text(), './phone.html');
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

test('the installed shell covers local page assets, module imports, workers and worklets', async () => {
  let install;
  handlers.get('install')({ waitUntil: promise => { install = promise; } });
  await install;
  const root = new URL('./', import.meta.url);
  const cached = new Set(shellRequests.map(path => new URL(path, root).href));
  const pending = new Set(['index.html', 'phone.html', 'pitch-analysis-worker.js'].map(path => new URL(path, root).href));
  for (const href of pending) {
    assert.ok(cached.has(href), 'Missing offline dependency: ' + href);
    if (!/\.(html|js)$/.test(href)) continue;
    const source = readFileSync(new URL(href), 'utf8');
    const pattern = href.endsWith('.html')
      ? /<(?:script|link)\b[^>]*?\b(?:src|href)=["']([^"']+)["']/g
      : /(?:\bfrom\s*|\bimport\s*\(?\s*|new URL\(\s*)['"](\.\.?\/[^'"]+)['"]/g;
    for (const [, path] of source.matchAll(pattern)) {
      const dependency = new URL(path, href);
      if (dependency.href.startsWith(root.href)) pending.add(dependency.href);
    }
  }
  assert.ok(pending.has(new URL('capture-worklet.js', root).href));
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
