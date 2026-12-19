const CACHE_PREFIX = 'prosodyball-shell-';
const CACHE_NAME = `${CACHE_PREFIX}v58`;
const APP_SHELL = [
  './',
  './index.html',
  './phone.html',
  './phone-mic.js',
  './phone.css',
  './phone-link.js',
  './phone-pairing.js',
  './vendor/qrcode-generator.js',
  './practice.css',
  './meters.css',
  './utilities.css',
  './teleprompter.css',
  './teleprompter.js',
  './delay-panel.js',
  './calibration.css',
  './settings.css',
  './settings-view.js',
  './practice-targets.css',
  './practice-targets.js',
  './session-summary.css',
  './clips.js',
  './clips.css',
  './session-summary.js',
  './meter-charts.js',
  './icons/practice-orbit.svg',
  './fonts/outfit.woff2',
  './fonts/space-mono.woff2',
  './fonts/space-mono-bold.woff2',
  './app.js',
  './stage.css',
  './session-controller.js',
  './voice-analyzer.js',
  './vowel-drill.js',
  './hold-comparison.js',
  './resonance-display.js',
  './live-feedback.js',
  './voice-scene.js',
  './voice-color.js',
  './formant-estimator.js',
  './pulse-weighting.js',
  './audio-capture.js',
  './audio-spectrum.js',
  './mains-rejection.js',
  './capture-worklet.js',
  './recording-lifecycle.js',
  './recording-analysis.js',
  './recording-analysis-worker.js',
  './recording-review-client.js',
  './recording-review.js',
  './review-listening.js',
  './recording-review.css',
  './dsp-utils.js',
  './dsp-constants.generated.js',
  './speech-gate.js',
  './phrase-coach.js',
  './guided-practice.js',
  './guided-practice.css',
  './speech-feedback.js',
  './performance-monitor.js',
  './calibration-wizard.js',
  './calibration-runner.js',
  './analysis-clock.js',
  './ble-write.js',
  './bulb-controller.js',
  './vendor/peerjs.min.js',
  './necklace-controller.js',
  './vibration-preferences.js',
  './ui-dialog-manager.js',
  './settings-transfer.js',
  './resonance-metric.js',
  './daf-engine.js',
  './pitch-estimator.js',
  './pitch-analysis-worker.js',
  './pwa.js',
  './safe-storage.js',
  './guest-session.js',
  './manifest.webmanifest',
  './icons/app-icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      // Retire only this app's older shells. Other caches on the origin belong to someone else.
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== self.location.origin) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(async () => {
      // Hosts commonly redirect index.html to the directory URL. A navigation in
      // manual redirect mode rejects a cached response that followed a redirect.
      const phone = new URL(event.request.url).pathname.endsWith('/phone.html');
      const page = phone ? await caches.match('./phone.html')
        : await caches.match('./index.html') || await caches.match('./');
      if (!page?.redirected) return page;
      return new Response(page.body, { status: page.status, statusText: page.statusText, headers: page.headers });
    }));
    return;
  }
  event.respondWith(
    fetch(event.request).then(async (response) => {
      if (response.ok) {
        const copy = response.clone();
        try {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(event.request, copy);
        } catch {
          // A quota/cache write failure must not discard a valid network response.
        }
      }
      return response;
    }).catch(() => caches.match(event.request))
  );
});
