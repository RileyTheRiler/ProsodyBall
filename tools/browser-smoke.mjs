import { readFileSync } from 'node:fs';
import { startLocalApp } from './local-app.mjs';
import { once } from 'node:events';
import puppeteer from 'puppeteer';
import { checkRecordingReview } from './review-browser-check.mjs';
import { checkSettings } from './settings-browser-check.mjs';
import { checkPhone } from './phone-browser-check.mjs';

const browserName = process.env.BROWSER || 'chrome'; // chrome | firefox
if (!['chrome', 'firefox'].includes(browserName)) {
  console.error(`Unknown BROWSER=${browserName} (expected chrome|firefox)`);
  process.exit(2);
}

const server = await startLocalApp(Number(process.env.PORT || 0));
const baseUrl = 'http://127.0.0.1:' + server.address().port + '/index.html';

async function checkStoppedWithClip(page) {
  const released = await page.evaluate(() => {
    const { analyzer: a, recordings } = window.voxGame;
    return !a.isActive && !a.stream && !a.audioCtx && !a.capture &&
      !a.timeDomainData && !a.frequencyData && !a.formantFreqData && !a.hfFrequencyData &&
      !a._rawSpectrumMag && !a._resonanceVoicingWorkspace.samples &&
      a.metrics.resonance === null && a.inputRms === 0 &&
      recordings.some(clip => clip.blob?.size > 0);
  });
  if (!released) throw new Error('Ending practice retained live input or lost the saved clip');
}

function assertRectInsideViewport(name, rect, width, height) {
  if (rect.top < -0.5 || rect.left < -0.5 || rect.right > width + 0.5 || rect.bottom > height + 0.5) {
    throw new Error(`${name} escaped ${width}x${height} viewport: ${JSON.stringify(rect)}`);
  }
}

// A light forced palette can erase CSS histograms and the backing of
// transparent canvases whose pixels have already been painted in light ink.
async function checkSystemColors(page) {
  if (browserName !== 'chrome') return;
  const session = await page.createCDPSession();
  try {
    await session.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'forced-colors', value: 'active' }],
    });
    const bad = await page.evaluate(() => {
      if (!matchMedia('(forced-colors: active)').matches) return ['color emulation'];
      const failures = [];
      const style = key => getComputedStyle(document.querySelector(key));
      const sample = document.createElement('span');
      document.getElementById('summaryBars').append(sample);
      const bar = getComputedStyle(sample);
      if (bar.forcedColorAdjust !== 'none' || bar.backgroundColor === 'rgba(0, 0, 0, 0)') {
        failures.push('distribution bars');
      }
      sample.remove();
      for (const selector of ['.metric-card-canvas', '#metricPopupCanvas', '#practiceCanvas', '#reviewCanvas']) {
        const plot = style(selector);
        if (plot.forcedColorAdjust !== 'none' || plot.backgroundColor === 'rgba(0, 0, 0, 0)') failures.push(selector);
      }
      if (style('.welcome-copy h2 span').webkitTextFillColor === 'rgba(0, 0, 0, 0)') failures.push('welcome');
      if (style('#voicePlayBtn .play-mark').forcedColorAdjust !== 'none') failures.push('play icon');
      return failures;
    });
    if (bad.length) throw new Error('Forced color check failed for ' + bad.join(', '));
    console.log('Forced-color charts, histogram, heading and playback icon passed');
  } finally {
    await session.send('Emulation.setEmulatedMedia', { features: [] });
    await session.detach();
  }
}

// Reload with a seeded localStorage and report what the span notice does.
async function readSpanNotice(page, seed) {
  await page.evaluate((entries) => {
    localStorage.clear();
    for (const [k, v] of entries) localStorage.setItem(k, v);
  }, seed);
  await page.reload({ waitUntil: 'networkidle2' });
  await new Promise((r) => setTimeout(r, 900));
  return page.evaluate(() => {
    const el = document.getElementById('resonanceSpanNotice');
    return {
      exists: !!el,
      hidden: el ? el.hidden : null,
      text: el ? el.textContent.trim() : '',
      buttons: el ? [...el.querySelectorAll('button')].map((b) => b.textContent) : [],
      status: document.getElementById('resonanceProfileLearned')?.textContent || '',
    };
  });
}

async function checkResonanceSpanNotice(page) {
  // A fresh install: nothing was reinterpreted, so nothing is said.
  let n = await readSpanNotice(page, []);
  if (!n.exists) throw new Error('#resonanceSpanNotice element is missing');
  if (n.hidden !== true) throw new Error(`first-time user was shown the span notice: "${n.text}"`);

  // A returning user (prior app settings) who never calibrated on this metric.
  n = await readSpanNotice(page, [['vox:micDeviceId', 'default'], ['vox:goalMode', 'feminization']]);
  if (n.hidden !== false) throw new Error('returning user was not told the resonance axis changed');
  if (!/typical adult range/i.test(n.text)) throw new Error(`span notice text unexpected: "${n.text}"`);
  if (!n.buttons.some((t) => /set up/i.test(t))) {
    throw new Error(`span notice must offer the remedy, got buttons ${JSON.stringify(n.buttons)}`);
  }

  // Acknowledging silences it for good — on "Not now" as well, since the user has been told.
  await page.evaluate(() => {
    [...document.querySelectorAll('#resonanceSpanNotice button')]
      .find((b) => /not now/i.test(b.textContent)).click();
  });
  await new Promise((r) => setTimeout(r, 200));
  await page.reload({ waitUntil: 'networkidle2' });
  await new Promise((r) => setTimeout(r, 900));
  if (await page.evaluate(() => document.getElementById('resonanceSpanNotice').hidden) !== true) {
    throw new Error('span notice returned after being acknowledged');
  }

  // A stored profile from another metric version is REFUSED. That used to read exactly like
  // never having calibrated; it must name what happened, in the status line and the notice.
  n = await readSpanNotice(page, [
    ['vox:micDeviceId', 'default'],
    ['vox:resonance:profile:v1', JSON.stringify({ metricVersion: 1, span: { min: 0.3, max: 0.6 } })],
  ]);
  if (!/older measurement/i.test(n.status)) {
    throw new Error(`a refused profile must say so in the status line, got "${n.status}"`);
  }
  if (n.hidden !== false || !/could not be used/i.test(n.text)) {
    throw new Error(`a refused profile must raise the notice, got "${n.text}"`);
  }
  // A VALID profile must silence both the notice and the status line's warning. This is the
  // false-positive guard that matters most: nagging a calibrated user to calibrate would be a
  // worse bug than the one this notice fixes.
  n = await readSpanNotice(page, [
    ['vox:micDeviceId', 'default'],
    ['vox:resonance:profile:v1', JSON.stringify({
      metricVersion: 2, span: { min: 0.40, max: 0.56 }, spanSource: 'calibrated',
      calibratedAt: Date.now(),
    })],
  ]);
  if (n.hidden !== false && n.hidden !== true) throw new Error('span notice element vanished');
  if (n.hidden === false) throw new Error(`a calibrated user was shown the notice: "${n.text}"`);
  if (!/your range/i.test(n.status)) {
    throw new Error(`a calibrated user's status line should name their own range, got "${n.status}"`);
  }
  await page.evaluate(() => localStorage.clear());
}

// The session top bar at a given size: no two visible controls overlap, and every control
// can actually be clicked once scrolled into view. It used to fail both ways — the groups
// shrank below their content and painted over each other (DAF under the gear, the title
// under Stop), and the toolbar's end-aligned overflow pushed Settings off the left edge,
// where no scroll reaches (at 768 and 740 px a click on it simply timed out).
async function checkHudLayout(page, width, height, mobile) {
  await page.setViewport({ width, height, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
  // Switching emulation modes reloads the page. Recreate the in-session
  // toolbar after that reload or the phone pass only exercises the menu.
  await page.waitForFunction(() => !!window.voxGame);
  await page.evaluate(async () => {
    document.getElementById('app').classList.add('playing');
    document.getElementById('welcomeOverlay').classList.add('hidden');
    for (const el of document.querySelectorAll('.hud-setting')) { el.hidden = false; el.style.display = ''; }
    document.getElementById('sessionTimer').classList.add('active');
    await document.fonts.ready;
  });
  const result = await page.evaluate(() => {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0;
    };
    const name = (el) => el.id || el.className;
    const controls = [...document.querySelectorAll('.hud .hud-title, .hud .session-timer, .hud button, .hud select')]
      .filter(visible);
    const overlaps = [];
    for (let i = 0; i < controls.length; i++) {
      for (let j = i + 1; j < controls.length; j++) {
        const a = controls[i].getBoundingClientRect();
        const b = controls[j].getBoundingClientRect();
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 2 && h > 2) overlaps.push(`${name(controls[i])} x ${name(controls[j])}`);
      }
    }
    const unreachable = [];
    for (const el of controls.filter((c) => c.matches('button, select'))) {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!hit || !(el === hit || el.contains(hit))) unreachable.push(`${name(el)} (hit ${hit ? name(hit) : 'nothing'})`);
    }
    document.querySelector('.hud-secondary').scrollLeft = 0;
    const legacyRec = document.getElementById('recBtn');
    return {
      overlaps,
      unreachable,
      legacyRecRendered: legacyRec ? legacyRec.getBoundingClientRect().width > 0 : false,
      // One line (it used to wrap to "0" over "3" on phones).
      timerHeight: document.getElementById('sessionTimer').getBoundingClientRect().height,
    };
  });
  if (result.overlaps.length || result.unreachable.length || result.legacyRecRendered || result.timerHeight > 28) {
    throw new Error(`top bar broken at ${width}x${height}: ${JSON.stringify(result)}`);
  }
  // Keep the core session controls within one tap. All other tools should be
  // reachable even when a short screen requires scrolling the disclosure.
  const errors = await page.evaluate(() => {
    const problems = [];
    const testTarget = (id, mayScroll) => {
      const el = document.getElementById(id);
      if (mayScroll) el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (r.top < -1 || r.left < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1 ||
          r.height < 43 || r.width < 43 || !hit || !el.contains(hit)) problems.push(id);
    };
    for (const id of ['startBtn', 'voiceRecBtn', 'voicePlayBtn', 'recordingsBtn', 'settingsBtn',
      'practiceBtn', 'toolsBtn', 'helpBtn']) testTarget(id, false);
    document.getElementById('toolsBtn').click();
    for (const id of ['teleprompterModeSelect', 'teleprompterCustomBtn', 'audioUploadBtn',
      'vibToggle', 'cameraBtn', 'dafBtn', 'cbToggle', 'homeBtn']) testTarget(id, true);
    document.getElementById('toolsBtn').click();
    return problems;
  });
  if (errors.length) throw new Error(`missing or undersized controls at ${width}x${height}: ${errors.join(', ')}`);
}

async function checkMeterLayout(page, width, height) {
  const problems = await page.evaluate(async () => {
    const errors = [];
    const game = window.voxGame;
    const toggle = document.getElementById('metersExpandToggle');
    const panel = document.getElementById('metersExpanded');
    const main = [...document.querySelectorAll('.meters-bar button')];
    const check = (el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!el.contains(hit) || r.width < 43 || r.height < 43 || r.x < -1 || r.right > innerWidth + 1 ||
          el.scrollWidth > el.clientWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1) {
        errors.push([el.id || el.dataset.metric, r.toJSON()]);
      }
    };
    game.resize();
    main.forEach(check);
    document.querySelectorAll('#zoomControls button').forEach(check);
    if (main.length !== 3 || Math.abs(main[0].clientWidth - main[1].clientWidth) > 1) errors.push('meter widths');
    const bars = [...document.querySelectorAll('.meters-bar .meter-bar-bg')];
    const palette = document.getElementById('paletteToggle');
    const paletteButton = document.getElementById('cbToggle');
    const colors = () => bars.map(bar => getComputedStyle(bar).backgroundImage);
    const before = colors();
    paletteButton.click();
    const after = colors();
    if (bars.length !== 2 || before[0] === 'none' || after[0] === 'none' || before[0] === after[0] ||
        before[0] !== before[1] || after[0] !== after[1] || palette.checked !== game.colorblindMode ||
        paletteButton.getAttribute('aria-pressed') !== String(palette.checked)) errors.push('meter palette');
    palette.click();
    if (colors()[0] !== before[0]) errors.push('restore meter palette');
    const thirds = getComputedStyle(document.querySelector('[data-metric="resonance"] .meter-bar-bg'), '::before');
    if (parseFloat(thirds.borderLeftWidth) < 1 || parseFloat(thirds.borderRightWidth) < 1) errors.push('resonance boundaries');
    toggle.click();
    main.forEach(check);
    const experimental = document.getElementById('showTone');
    const tone = panel.querySelector('[data-metric="weight"]');
    if (!experimental.checked && !tone.hidden) errors.push('experimental tone visible by default');
    const restore = !experimental.checked;
    if (restore) experimental.click();
    const more = panel.querySelector('.meter-options-more');
    more.open = true;
    if (panel.scrollWidth > panel.clientWidth + 1 || panel.clientHeight < 90) errors.push('chart area');
    for (const el of panel.querySelectorAll('select,summary,.metric-card')) {
      // The second hold reveals this nested control. Its hit area is
      // checked with real comparison data below.
      if (el.closest('#vowelNumbers[hidden]')) continue;
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      if (el.clientHeight < panel.clientHeight) check(el);
    }
    more.open = false;
    if (restore) experimental.click();
    panel.scrollTop = 0;
    game._sizeExpandedCanvases();
    game._updateExpandedMetrics();
    toggle.click();
    return errors;
  });
  if (problems.length) throw new Error('Meters at ' + width + 'x' + height + ' ' + JSON.stringify(problems));

  // A real keyboard activation must move focus, keep the toolbar inert
  // while the chart is open and restore focus after Escape.
  const selector = '.meter[data-metric="resonance"]';
  await page.focus(selector);
  await page.keyboard.press('Enter');
  const reached = await page.evaluate(() => {
    const close = document.getElementById('metricPopupClose');
    const rect = close.getBoundingClientRect();
    const frame = document.getElementById('metricPopup');
    return document.activeElement === close && document.getElementById('app').inert &&
      frame.scrollWidth <= frame.clientWidth + 1 && rect.bottom <= innerHeight &&
      close.contains(document.elementFromPoint(rect.x + 22, rect.y + 22)) &&
      document.getElementById('metricPopupWindow').textContent.includes('range');
  });
  if (!reached) throw new Error('Cannot reach chart close at ' + width + 'x' + height);
  const positions = await page.evaluate(() => {
    const game = window.voxGame;
    const details = document.getElementById('metricResonanceDetails');
    const value = document.getElementById('metricPopupValue');
    const numbers = document.getElementById('metricResonanceNumbers');
    if (details.hidden || details.open) return false;
    const own = Object.hasOwn(game, '_avgSummary'), previous = game._avgSummary;
    try {
      // Exercise presentation without synthesizing user measurements in the analyzer.
      game._avgSummary = () => ({ meanRes: 0, spacing: 938 });
      game._updatePopupValue('resonance');
      if (value.textContent !== 'Lower' || !numbers.textContent.includes('938 Hz') ||
          !numbers.textContent.startsWith('0%')) return false;
      details.open = true;
      const popup = document.getElementById('metricPopup');
      if (popup.scrollWidth > popup.clientWidth + 1) return false;
      game._avgSummary = () => null;
      game._updatePopupValue('resonance');
      return value.textContent === '—' && numbers.textContent === '—';
    } finally {
      if (own) game._avgSummary = previous;
      else delete game._avgSummary;
    }
  });
  if (!positions) throw new Error('Inconsistent resonance cue or measurement details at ' + width + 'x' + height);
  await page.keyboard.press('Escape');
  if (!await page.$eval(selector, el => el === document.activeElement && !document.getElementById('app').inert)) {
    throw new Error('Missing focus after closing chart');
  }
}

async function checkMobileLayout(page, width, height) {
  await page.setViewport({ width, height, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await page.evaluate(() => {
    for (const id of ['settingsPanel', 'vibPanel', 'calibrationOverlay']) {
      document.getElementById(id)?.classList.remove('show');
    }
    document.getElementById('modalBackdrop')?.classList.remove('show');
  });

  await page.click('#settingsBtn');
  const settings = await page.evaluate(() => {
    const panel = document.getElementById('settingsPanel');
    const close = document.getElementById('settingsCloseTopBtn');
    const rect = panel.getBoundingClientRect();
    const closeRect = close.getBoundingClientRect();
    return {
      rect: { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left },
      closeRect: { top: closeRect.top, right: closeRect.right, bottom: closeRect.bottom, left: closeRect.left },
      sectionCount: panel.querySelectorAll('.settings-section-toggle:not([hidden])').length,
      // Rendered, not just present: the phone rules once lost to the base rules in the
      // cascade, so the toggles stayed display:none and each section was an 18 px strip.
      renderedToggles: [...panel.querySelectorAll('.settings-section-toggle')]
        .filter((t) => t.getBoundingClientRect().height >= 40).length,
      // (groups switched off with display:none, e.g. phone-mic pairing, are not "squashed")
      squashedGroups: [...panel.querySelectorAll('.settings-group')]
        .filter((g) => getComputedStyle(g).display !== 'none' && g.getBoundingClientRect().height < 40).length,
      readiness: document.getElementById('calibrationReadiness').textContent,
    };
  });
  assertRectInsideViewport('Settings panel', settings.rect, width, height);
  assertRectInsideViewport('Settings close button', settings.closeRect, width, height);
  if (width <= 600 && settings.sectionCount < 8) {
    throw new Error(`expected mobile settings accordions, found ${settings.sectionCount}`);
  }
  if (width <= 600 && (settings.renderedToggles < 8 || settings.squashedGroups > 0)) {
    throw new Error(`mobile settings sections are not usable: ${JSON.stringify(settings)}`);
  }
  if (width <= 600) {
    const opened = await page.evaluate(() => {
      const toggle = [...document.querySelectorAll('#settingsPanel .settings-section-toggle')]
        .find((t) => t.getAttribute('aria-expanded') === 'false');
      toggle.click();
      const content = document.getElementById(toggle.getAttribute('aria-controls'));
      const shown = content.getBoundingClientRect().height > 20;
      toggle.click();
      return shown;
    });
    if (!opened) throw new Error(`a mobile settings section did not open at ${width}x${height}`);
  }
  if (!settings.readiness.includes('Start a session')) {
    throw new Error(`expected calibration prerequisite guidance, got "${settings.readiness}"`);
  }
  await page.click('#settingsCloseTopBtn');

  await page.evaluate(() => {
    const game = window.voxGame;
    game.vibration.rules = Array.from({ length: 10 }, (_, index) => ({
      id: index + 1,
      metric: 'pitch',
      direction: index % 2 ? 'above' : 'below',
      threshold: 150 + index * 5,
      enabled: true,
      cooldownTimer: 0,
      tripped: false,
    }));
    game._renderVibRules();
    document.getElementById('vibPanel').classList.add('show');
  });
  const alerts = await page.evaluate(() => {
    const panel = document.getElementById('vibPanel');
    const close = document.getElementById('vibCloseBtn');
    const rect = panel.getBoundingClientRect();
    const closeRect = close.getBoundingClientRect();
    panel.scrollTop = panel.scrollHeight;
    return {
      rect: { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left },
      closeRect: { top: closeRect.top, right: closeRect.right, bottom: closeRect.bottom, left: closeRect.left },
      clientHeight: panel.clientHeight,
      overflow: panel.scrollWidth > panel.clientWidth + 1,
      cramped: [...panel.querySelectorAll('button,select,input[type="number"]')].some(control =>
        control.getClientRects().length && control.getBoundingClientRect().height < 43),
      scrollHeight: panel.scrollHeight,
      scrollTop: panel.scrollTop,
    };
  });
  assertRectInsideViewport('Alerts panel', alerts.rect, width, height);
  assertRectInsideViewport('Alerts close button', alerts.closeRect, width, height);
  if (alerts.overflow || alerts.cramped || alerts.scrollHeight <= alerts.clientHeight || alerts.scrollTop <= 0) {
    throw new Error(`Alerts panel is not scrollable at ${width}x${height}: ${JSON.stringify(alerts)}`);
  }
  await page.click('#vibCloseBtn');
}

async function installTestMicrophone(p) {
  await p.click('body', { offset: { x: 1, y: 1 } });
  await p.evaluate(async () => {
    const ctx = new AudioContext();
    await ctx.resume();
    const source = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0;
    source.connect(gain);
    source.start();
    source.frequency.value = 180;
    window.testTone = source;
    window.testGain = gain;
    window.testDevice = 'mic-a';
    navigator.mediaDevices.getUserMedia = async () => {
      const dest = ctx.createMediaStreamDestination();
      gain.connect(dest);
      const id = window.testDevice;
      dest.stream.getAudioTracks()[0].getSettings = () => ({ deviceId: id });
      return dest.stream;
    };
  });
}

async function checkInputCancellation(browser) {
  const p = await browser.newPage();
  const errors = [];
  p.on('pageerror', err => errors.push(err.message));
  try {
    await p.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await installTestMicrophone(p);
    await p.evaluate(() => {
      const mic = navigator.mediaDevices.getUserMedia;
      navigator.mediaDevices.getUserMedia = async () => {
        navigator.mediaDevices.getUserMedia = mic;
        const stream = await mic();
        window.abandonedTrack = stream.getTracks()[0];
        return new Promise(resolve => { window.allowOldMic = () => resolve(stream); });
      };
    });
    await p.click('#playBtn');
    await p.waitForSelector('#inputDialog[open]', { timeout: 4000 });
    await p.click('#cancelInput');
    if (!await p.evaluate(() => !window.voxGame._isStarting && !window.voxGame.analyzer.audioCtx))
      throw new Error('Cancelled permission left input open');
    await p.click('#playBtn');
    await p.waitForSelector('#calibrationOverlay.show', { timeout: 4000 });
    await p.evaluate(() => window.allowOldMic());
    await p.waitForFunction(() => window.abandonedTrack.readyState === 'ended' &&
      window.voxGame.analyzer.stream?.getAudioTracks()[0].readyState === 'live', { timeout: 3000 });
    await p.click('#calSkipBtn');
    await p.waitForFunction(() => window.voxGame.isRunning, { timeout: 4000 });
    await p.click('#voiceRecBtn');
    await p.waitForFunction(() => window.voxGame.isRecording, { timeout: 4000 });
    const released = await p.evaluate(async () => {
      const game = window.voxGame;
      const track = game.analyzer.stream.getAudioTracks()[0];
      const ctx = game.analyzer.audioCtx;
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      // Track release must be synchronous. The browser finishes AudioContext.close() asynchronously.
      const snapshot = { running: game.isRunning, recording: game.isRecording,
        attached: !!game.analyzer.audioCtx, track: track.readyState };
      const start = performance.now();
      while (ctx.state !== 'closed' && performance.now() - start < 2000)
        await new Promise(resolve => setTimeout(resolve, 20));
      if (snapshot.running || snapshot.recording || snapshot.attached || snapshot.track !== 'ended' || ctx.state !== 'closed')
        throw new Error('Page exit left active input ' + JSON.stringify({ ...snapshot, context: ctx.state }));
      return true;
    });
    await p.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    if (!released || errors.length || !await p.evaluate(() =>
      !document.getElementById('app').classList.contains('playing') && !window.voxGame.recordings.length)) {
      throw new Error('Input cleanup failed ' + errors.join(', '));
    }
    console.log('Late microphone permission, cancellation, retry and page exit passed');
  } finally {
    await p.close();
  }
}

// Exercise the real session buttons and audio graph without requiring mic access.
async function checkTeleprompter(p) {
  await p.click('#helpBtn');
  await p.click('.help-tab[data-tab="rainbow"]');
  await p.click('#showRainbow');
  const line = () => p.$eval('#teleprompterOverlay', b => b.textContent);
  const first = await line();
  if (!first.startsWith('When the sunlight')) throw new Error('missing Rainbow Passage');
  await p.keyboard.press(' ');
  const second = await line();
  if (second === first) throw new Error('Space did not advance the text');
  await p.click('#promptPrevious');
  if (await line() !== first) throw new Error('previous line did not restore the text');
  await p.click('#toolsBtn');
  await p.select('#teleprompterModeSelect', 'custom');
  await p.waitForSelector('#promptEditor[open]');
  await p.keyboard.type('Retry');
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => document.activeElement.id === 'toolsBtn');
  if (!await p.evaluate(() => !window.voxGame.isRecording &&
      document.getElementById('teleprompterModeSelect').value === 'rainbow') || await line() !== first)
    throw new Error('cancel changed the passage or started a recording');

  await p.click('#toolsBtn');
  await p.click('#teleprompterCustomBtn');
  await p.keyboard.type('Read this line.\nOne more line');
  await p.click('#promptSave');
  await p.waitForFunction(() => document.activeElement.id === 'teleprompterOverlay');
  await p.keyboard.press('ArrowLeft');
  if (await line() !== 'One more line') throw new Error('custom text did not wrap to the last line');
  await p.click('#teleprompterOverlay');
  if (await line() !== 'Read this line.') throw new Error('tap did not advance to the first line');
  await p.click('#toolsBtn');
  await p.click('#teleprompterCustomBtn');
  await p.click('#promptClear');
  await p.click('#promptSave');
  await p.waitForFunction(() => document.getElementById('teleprompterStack').hidden &&
    document.activeElement.id === 'toolsBtn' && window.voxGame.teleprompter.custom === '');
}

async function checkMonitoring(p) {
  // The connected test mic is silent. Substitute only the output selector
  // so cancellation and changes of route exercise the real audio graph.
  await p.click('#toolsBtn');
  await p.click('#dafBtn');
  await p.waitForSelector('#dafPanel.show');
  await p.evaluate(async () => {
    const g = window.voxGame;
    const toggle = document.getElementById('dafEnableToggle');
    const ctx = g.analyzer.audioCtx;
    const headphones = document.getElementById('dafHeadphones');
    if (!toggle.disabled || await g.delayPanel.start()) throw new Error('monitoring without headphones');
    headphones.click();
    if (g.dafActive || toggle.checked || toggle.disabled) throw new Error('unexpected initial monitor state');
    let output = '';
    const calls = [];
    Object.defineProperty(ctx, 'sinkId', { configurable: true, get: () => output });
    let finish;
    Object.defineProperty(ctx, 'setSinkId', { configurable: true, value: async id => {
      calls.push(id);
      if (id === 'missing') throw new Error('test output unavailable');
      if (id === 'slow') await new Promise(resolve => { finish = resolve; });
      output = id;
    } });
    g.dafOutputDeviceId = 'missing';
    if (await g.delayPanel.start() || g.dafEnabled || g.dafActive || toggle.checked)
      throw new Error('a missing device let monitoring start');
    g.dafOutputDeviceId = 'slow';
    const cancelled = g.delayPanel.start();
    toggle.click();
    g.dafOutputDeviceId = '';
    const replacement = g.delayPanel.start();
    if (g.dafActive || calls.join() !== 'missing,slow') throw new Error('overlapping output switches');
    finish();
    if (await cancelled || !await replacement || output !== '' || !g.dafActive ||
        calls.join() !== 'missing,slow,') throw new Error('cancelled output still connected');
    g.currentSpeech = {};
    g._syncReviewAudio();
    if (g.dafActive || !toggle.checked) throw new Error('monitoring continued during a spoken cue');
    g.currentSpeech = null;
    g._syncReviewAudio();
    if (!g.dafActive) throw new Error('monitoring did not resume');
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    if (g.dafActive || g.dafEnabled || toggle.checked) throw new Error('monitoring continued on device change');
    if (headphones.checked || !toggle.disabled) throw new Error('unconfirmed device change');
    headphones.click();
    toggle.click();
    if (!g.dafActive) throw new Error('monitoring did not restart on request');
  });
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => document.activeElement.id === 'toolsBtn');
}

async function checkSessionTransitions(browser) {
  const p = await browser.newPage();
  try {
    await p.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await installTestMicrophone(p);
    const click = id => p.evaluate(key => document.getElementById(key).click(), id);
    const running = () => p.waitForFunction(() => window.voxGame.isRunning, { timeout: 8000 });
    // Denied and missing inputs must leave startup retryable on this same page.
    for (const [name, message] of [['NotAllowedError', 'permission denied'], ['NotFoundError', 'No microphone detected']]) {
      await p.evaluate(error => {
        const mic = navigator.mediaDevices.getUserMedia;
        navigator.mediaDevices.getUserMedia = async () => {
          navigator.mediaDevices.getUserMedia = mic;
          throw new DOMException(error, error);
        };
      }, name);
      await click('playBtn');
      await p.waitForFunction(expected => {
        const game = window.voxGame;
        return !game._isStarting && !game.isRunning && !game.analyzer.audioCtx &&
          document.querySelector('#errorBanner.show')?.textContent.includes(expected);
      }, { timeout: 5000 }, message);
    }
    await click('playBtn');
    await p.waitForSelector('#calibrationOverlay.show');
    await click('calNextBtn');
    await p.waitForFunction(() => window.voxGame.analyzer.noiseSpectralProfile &&
      window.voxGame.analyzer.isCalibrated && document.getElementById('calSkipBtn').style.display !== 'none',
      { timeout: 8000 });
    await click('calSkipBtn');
    await running();
    // Cancel *after* a second room measurement has already changed the
    // floor. The warning screen must not commit the voice as room sound.
    const before = await p.evaluate(() => {
      window.testGain.gain.value = .16;
      return window.voxGame.analyzer.pitchRoomFloor;
    });
    await click('settingsBtn');
    await click('recalibrateBtn');
    await p.waitForSelector('#calibrationOverlay.show');
    await click('calNextBtn');
    await p.waitForFunction(() => window.voxGame.analyzer.isCalibrated &&
      window.voxGame.analyzer.pitchRoomFloor > .06 &&
      document.getElementById('calSkipBtn').style.display !== 'none', { timeout: 9000 });
    await p.evaluate(() => { window.testGain.gain.value = 0; });
    await p.keyboard.press('Escape');
    await p.waitForFunction(prior => {
      const g = window.voxGame;
      return !g.calibrationWizard.isWizardLoopActive && g.analyzer.isCalibrated &&
        g.analyzer.pitchRoomFloor === prior && document.activeElement.id === 'settingsBtn';
    }, { timeout: 4000 }, before);
    // Readiness screens are untimed. Cancel before the first vowel.
    await click('settingsBtn');
    await click('guidedResonanceBtn');
    await p.waitForSelector('#calibrationOverlay.show');
    await click('calNextBtn');
    await p.waitForFunction(() => document.getElementById('calNextBtn').textContent === 'Start vowel');
    await click('calCloseBtn');
    await p.waitForFunction(() => document.activeElement.id === 'settingsBtn' &&
      !window.voxGame.calibrationWizard.isWizardLoopActive);
    await checkTeleprompter(p);
    await checkMonitoring(p);
    // Exercise both a camera in use and permission arriving after leaving.
    // Never request real camera access, even in a headed smoke test.
    await p.evaluate(() => {
      const mic = navigator.mediaDevices.getUserMedia;
      navigator.mediaDevices.getUserMedia = async options => {
        if (!options.video) return mic(options);
        const canvas = document.createElement('canvas');
        const stream = canvas.captureStream();
        const previous = window.testCamera;
        window.testCamera = stream.getVideoTracks()[0];
        if (previous) await new Promise(resolve => { window.allowCamera = resolve; });
        return stream;
      };
    });
    await p.click('#toolsBtn');
    await p.click('#cameraBtn');
    await p.waitForSelector('#cameraModal.show', { timeout: 3000 });
    await click('practiceBtn');
    await p.evaluate(() => {
      const game = window.voxGame;
      game._voiceMapPoints.push({ hz: 180, res: 0.5, w: 1 });
      game.syllableTimes = [performance.now() / 1000];
    });
    await click('homeBtn');
    await p.waitForFunction(() => !window.voxGame.isRunning);
    if (!await p.evaluate(() => window.testCamera.readyState === 'ended' &&
        !document.getElementById('cameraVideo').srcObject)) throw new Error('camera still running on Home');
    await click('playBtn');
    await running();
    await p.click('#toolsBtn');
    await p.click('#cameraBtn');
    await p.waitForFunction(() => !!window.allowCamera, { timeout: 3000 });
    const failures = await p.evaluate(() => {
      const game = window.voxGame;
      const errors = [];
      if (game.dafEnabled || game.dafActive) errors.push('Monitoring resumed without permission');
      if (!game.analyzer.noiseSpectralProfile) errors.push('Home lost measured profile');
      if (game.practice.active || document.getElementById('practicePanel').classList.contains('show'))
        errors.push('Practice remained open');
      if (game._voiceMapPoints.length || game.syllableTimes.length) errors.push('session history leaked');
      game.analyzer.noiseCalibrationSpeechSuspected = true;
      game.session.duration = 5;
      document.getElementById('startBtn').click();
      return errors;
    });
    await p.waitForSelector('#summaryOverlay.show');
    await p.evaluate(() => window.allowCamera());
    await p.waitForFunction(() => window.testCamera.readyState === 'ended' &&
      !document.querySelector('#cameraModal.show'), { timeout: 3000 });
    if (!await p.$eval('#summaryNote', el => el.textContent.includes('heard talking')))
      failures.push('lost calibration warning');
    if (failures.length) throw new Error(failures.join(', '));
    await p.evaluate(() => { window.testDevice = 'mic-b'; });
    await click('summaryAgainBtn');
    await p.waitForSelector('#calibrationOverlay.show', { timeout: 5000 });
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !window.voxGame._isStarting && !window.voxGame.isRunning &&
      !window.voxGame.analyzer.audioCtx && !document.querySelector('#calibrationOverlay.show'));
    await click('playBtn');
    await p.waitForSelector('#calibrationOverlay.show');
    await click('calSkipBtn');
    await running();
    await click('recalibrateBtn');
    await p.waitForSelector('#calibrationOverlay.show');
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => {
      const a = window.voxGame.analyzer;
      return !a.waitingForRoomCheck && a.isCalibrated && a.captureStats.frames > 0;
    }, { timeout: 5000 });

    // Stop Ball must flush and label a real MediaRecorder take even without Done.
    await click('practiceBtn');
    await p.evaluate(() => {
      if (window.voxGame.practice.stage === 'goal') {
        document.querySelector('#practiceGoalChoice [data-goal="masculinization"]').click();
      }
      window.testGain.gain.value = 0.12;
    });
    await p.evaluate(() => {
      const select = document.getElementById('avgWindowSelect');
      select.value = '0';
      select.dispatchEvent(new Event('change'));
    });
    const pitched = () => p.waitForFunction(() => window.voxGame.analyzer.currentPitch > 0 &&
      Math.abs(parseInt(document.getElementById('valPitch').textContent) - 180) < 3, { timeout: 5000 });
    await pitched();
    await p.evaluate(() => { window.testGain.gain.value = 0; });
    await p.waitForFunction(() => window.voxGame.analyzer.currentPitch === 0 &&
      document.getElementById('valPitch').textContent === '— Hz', { timeout: 3000 });
    await p.evaluate(() => { window.testGain.gain.value = 0.12; });
    await pitched();
    await click('practiceRecordBtn');
    await p.waitForFunction(() => window.voxGame._recordingAttempt?.metricSamples
      .filter(sample => sample.voiced).length >= 20, { timeout: 5000 });
    await click('startBtn');
    await p.waitForFunction(() => !window.voxGame.isRunning, { timeout: 8000 });
    const saved = await p.evaluate(() => {
      const game = window.voxGame;
      const clip = game.recordings[0];
      return game.recordings.length === 1 && clip.blob.size > 0 && clip.label?.includes(clip.phrase)
        && Math.abs(clip.metrics?.pitchAvgHz - 180) < 4 && clip.phraseScore == null
        && clip.goalMode === 'masculinization' && !game.practice.active && !game.isRecording;
    });
    if (!saved) {
      const diagnostics = await p.evaluate(() => {
        const g = window.voxGame, clip = g.recordings[0];
        return { count: g.recordings.length, bytes: clip?.blob?.size, labeled: !!clip?.label?.includes(clip?.phrase),
          pitch: clip?.metrics?.pitchAvgHz, minHz: clip?.metrics?.pitchMinHz, maxHz: clip?.metrics?.pitchMaxHz,
          samples: clip?.metrics?.sampleCount, missed: g.analyzer.captureStats?.dropped,
          practice: g.practice.active, goal: clip?.goalMode, recording: g.isRecording };
      });
      throw new Error('End did not save the expected practice take ' + JSON.stringify(diagnostics));
    }
    await p.waitForSelector('#summaryOverlay.show', { timeout: 3000 });
    await checkStoppedWithClip(p);
    if (!await p.evaluate(() => !document.querySelector('#app.playing') &&
      !document.getElementById('metersPanel').getClientRects().length && document.activeElement.id === 'summaryTitle' &&
      !document.getElementById('summaryReviewBtn').hidden && document.getElementById('summaryGrid').textContent.includes('180 Hz')))
      throw new Error('Summary lost its recording, focus or pitch, or retained live controls');
    await p.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
    });
    await p.click('#summaryAgainBtn');
    await p.waitForFunction(() => !window.voxGame._isStarting && !window.voxGame.isRunning &&
      document.querySelector('#errorBanner.show')?.textContent.includes('permission denied') &&
      document.querySelector('#welcomeOverlay:not(.hidden)') && !document.querySelector('#summaryOverlay.show') &&
      document.getElementById('reviewFileBtn').getClientRects().length > 0, { timeout: 5000 });
    await p.reload({ waitUntil: 'domcontentloaded' });
    const restored = await p.evaluate(() => window.voxGame.goalMode === 'masculinization' &&
      document.getElementById('goalModeSelect').value === 'masculinization' && !window.voxGame.recordings.length);
    if (!restored) throw new Error('Reload lost the Practice goal or retained a session clip');
  } finally {
    await p.close();
  }
}

// A local input without an ID reuses its room check for the page. New phone pairings always recheck.
async function checkUnidentifiedInput(browser) {
  const p = await browser.newPage();
  try {
    await p.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await installTestMicrophone(p);
    await p.evaluate(() => { window.testDevice = undefined; });
    const click = id => p.evaluate(key => document.getElementById(key).click(), id);
    const startedOrAsked = () => p.waitForFunction(() => window.voxGame.isRunning ||
      document.getElementById('calibrationOverlay').classList.contains('show'), { timeout: 8000 });
    await click('playBtn');
    await p.waitForSelector('#calibrationOverlay.show', { timeout: 8000 });
    await click('calNextBtn');
    await p.waitForFunction(() => window.voxGame.analyzer.noiseSpectralProfile &&
      window.voxGame.analyzer.isCalibrated && document.getElementById('calSkipBtn').style.display !== 'none',
      { timeout: 8000 });
    await click('calSkipBtn');
    await p.waitForFunction(() => window.voxGame.isRunning, { timeout: 8000 });
    await click('startBtn');
    await p.waitForFunction(() => !window.voxGame.isRunning, { timeout: 8000 });
    await click('playBtn');
    await startedOrAsked();
    const state = await p.evaluate(() => ({
      asked: document.getElementById('calibrationOverlay').classList.contains('show'),
      measured: !!window.voxGame.analyzer.noiseSpectralProfile,
    }));
    if (state.asked) throw new Error('Room check ran again for the same unidentified input');
    if (!state.measured) throw new Error('Second session lost the room measurement');
    console.log('Unidentified input: one room check per page, measurement reused');
  } finally {
    await p.close();
  }
}

// Run last. Stop the origin itself so neither browser can silently use the network.
async function checkGuestSession(browser) {
  const p = await browser.newPage();
  const errors = [];
  p.on('pageerror', error => errors.push(error.message));
  try {
    await p.setViewport({ width: 320, height: 568, isMobile: true, hasTouch: true });
    await p.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => !!window.voxGame);
    await p.evaluate(() => {
      localStorage.setItem('vox:goalMode', 'masculinization');
      window.voxGame.recordings.push({ id: 'tab-only' });
    });
    await p.click('#guestSessionBtn');
    await p.waitForSelector('#guestSessionDialog[open]');
    if (!await p.$eval('#guestWarnings', el => el.textContent.includes('1 clip'))) throw new Error('Missing clip warning');
    await p.keyboard.press('Escape');
    if (!await p.evaluate(() => window.voxGame.recordings.length === 1)) throw new Error('Cancelled guest cleared clips');
    const switchSession = async id => {
      await p.click('#guestSessionBtn');
      await p.waitForSelector('#guestSessionDialog[open]');
      await Promise.all([p.waitForNavigation({ waitUntil: 'domcontentloaded' }), p.click('#' + id)]);
      await p.waitForFunction(() => !!window.voxGame);
    };
    await switchSession('guestSessionStart');
    const clean = async () => p.evaluate(async () => {
      const { safeStorage, isGuestSession } = await import('./safe-storage.js');
      return isGuestSession && !safeStorage.persistent && safeStorage.getItem('vox:goalMode') == null &&
        !window.voxGame.analyzer.resonanceProfileV2 && !window.voxGame.recordings.length &&
        !document.getElementById('guestNotice').hidden && !window.voxGame.isRunning;
    });
    if (!await clean()) throw new Error('Guest inherited a saved value');
    await p.evaluate(async () => {
      const { safeStorage } = await import('./safe-storage.js');
      safeStorage.setItem('vox:goalMode', 'feminization');
      window.voxGame.recordings.push({ id: 'first-guest' });
    });
    await switchSession('guestSessionStart');
    if (!await clean()) throw new Error('Guest inherited an earlier session');
    await switchSession('guestSessionExit');
    if (errors.length || !await p.evaluate(() =>
      window.voxGame.goalMode === 'masculinization' && document.getElementById('guestNotice').hidden &&
      !window.voxGame.recordings.length)) throw new Error('Saved settings lost on exit ' + errors.join(', '));
    console.log('Guest session isolation, reset, cancel and exit passed');
  } finally {
    await p.close();
  }
}

async function checkOfflinePractice(browser) {
  const p = await browser.newPage();
  try {
    await p.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => !!navigator.serviceWorker?.controller, { timeout: 10000 });
    const stopped = once(server, 'close');
    server.close();
    await stopped;
    if (await fetch(baseUrl).then(() => true, () => false)) throw new Error('Smoke origin still online');
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => !!window.voxGame, { timeout: 5000 });
    await checkRecordingReview(p, { offline: true });
    await installTestMicrophone(p);
    const click = id => p.evaluate(key => document.getElementById(key).click(), id);
    await click('playBtn');
    await p.waitForSelector('#calibrationOverlay.show', { timeout: 8000 });
    await click('calSkipBtn');
    await p.waitForFunction(() => window.voxGame.isRunning);
    await click('practiceBtn');
    await p.evaluate(() => {
      if (window.voxGame.practice.stage === 'goal') {
        document.querySelector('#practiceGoalChoice [data-goal="feminization"]').click();
      }
      window.testGain.gain.value = 0.12;
    });
    await p.waitForFunction(() => window.voxGame.analyzer.captureStats.mode === 'sample-clock' &&
      window.voxGame.session.pitchCount > 5, { timeout: 5000 });
    const take = async (skipUpdates = false) => {
      await click('practiceRecordBtn');
      await p.waitForFunction(() => window.voxGame._recordingAttempt?.metricSamples
        .filter(sample => sample.voiced).length >= 20, { timeout: 5000 });
      if (skipUpdates) {
        // Drop only the live callbacks. Place a second pitch inside the
        // missing interval and look for it in the actual decoded clip.
        await p.evaluate(() => {
          const g = window.voxGame, capture = g.analyzer.capture;
          if (!g._recordingAttempt.encoded) throw new Error('Expected a separate microphone encoder');
          const receive = capture.onFrame;
          let skipped = 0;
          capture.onFrame = (data, end) => {
            if (++skipped <= 20) return;
            capture.onFrame = receive;
            receive(data, end);
          };
          const tone = window.testTone;
          tone.frequency.setValueAtTime(240, tone.context.currentTime + 0.03);
          tone.frequency.setValueAtTime(180, tone.context.currentTime + 0.22);
        });
        await p.waitForFunction(() => {
          const g = window.voxGame;
          return !g.isRecording || (g._recordingAttempt.liveAnalysisGap && g._recordingAttempt.metricSamples.length >= 27);
        }, { timeout: 5000 });
        if (!await p.evaluate(() => window.voxGame.isRecording)) throw new Error('Live lag cut off microphone recording');
      }
      await click('practiceRecordBtn');
      await p.waitForFunction(() => window.voxGame.practice.stage === 'results' &&
        window.voxGame.practiceView.result?.pitch, { timeout: 8000 });
      if (skipUpdates && !await p.evaluate(() => {
        const { clip, result } = window.voxGame.practiceView;
        return clip.liveAnalysisGap && result.pitchTrack.filter(hz => Math.abs(hz - 240) < 4).length >= 3;
      })) throw new Error('Review lost the pitch recorded during a live analysis gap');
      if (!await p.evaluate(() => {
        const g = window.voxGame;
        return g.analyzer.feedbackPaused && Math.abs(g.practiceView.result.pitch.medianHz - 180) < 4 &&
          !g.practiceView.result.resonance && document.getElementById('practiceSpacing').textContent === '—' &&
          !document.getElementById('practiceFacts').hidden && document.activeElement.id === 'practicePhrase';
      })) throw new Error('Guided practice should measure the decoded pitch and withhold unsupported spacing');
    };
    await take();
    await click('practiceReviewBtn');
    await p.waitForFunction(() => window.voxGame.review.result?.pitch, { timeout: 12000 });
    const pause = await p.evaluate(async () => {
      const game = window.voxGame;
      const { pitchCount } = game.session;
      await new Promise(resolve => setTimeout(resolve, 350));
      return game.analyzer.feedbackPaused && pitchCount === game.session.pitchCount &&
        Math.abs(game.review.result.pitch.medianHz - 180) < 4 && !game.review.result.resonance;
    });
    if (!pause) throw new Error('Review changed live measurement or treated a sine wave as a vowel');
    if (!await p.evaluate(() => window.voxGame.review.result === window.voxGame.practiceView.result))
      throw new Error('Practice Review did not use the analyzed take');
    await click('reviewClose');
    if (!await p.evaluate(() => !window.voxGame.review.active && window.voxGame.analyzer.feedbackPaused))
      throw new Error('Live feedback resumed on the Practice results screen');
    await click('practiceRetryBtn');
    await p.waitForFunction(() => !window.voxGame.analyzer.feedbackPaused && window.voxGame.analyzer.lastPitch > 0 &&
      !window.voxGame.practiceView.result, { timeout: 5000 });
    await take(true);
    const reviewed = await p.evaluate(() => {
      const game = window.voxGame;
      const retry = game.recordings[1];
      game.deleteRecording(0);
      document.getElementById('practicePlayBtn').click();
      const played = game.currentPlayback?.recordingId === retry.id;
      game.clearAllRecordings();
      return played && !game.currentPlayback && game.practice.stage === 'prompt' &&
        document.getElementById('practiceResults').hidden;
    });
    if (!reviewed) throw new Error('Offline retry playback or clip cleanup failed');
    await p.click('#practiceChooseBtn');
    await p.select('#practiceOptions', '1');
    if (!await p.evaluate(() => window.voxGame.practice.index === 1 && !window.voxGame.analyzer.feedbackPaused))
      throw new Error('Steady vowel shortcut lost live feedback');
    await p.click('#practiceChooseBtn');
    const phrase = 'Ahoj <em>dobrý den</em> مرحبا';
    await p.focus('#practiceCustom');
    for (const ch of phrase) await p.keyboard.sendCharacter(ch);
    await p.click('#practiceUseBtn');
    if (!await p.evaluate(text => {
      const prompt = document.getElementById('practicePhrase');
      return prompt.textContent === text && !prompt.childElementCount && !window.voxGame.analyzer.feedbackPaused;
    }, phrase)) throw new Error('Custom phrase was lost or treated as markup');
    await p.keyboard.press('r');
    await p.waitForFunction(() => window.voxGame._recordingAttempt?.metricSamples.length >= 20, { timeout: 5000 });
    await p.keyboard.press('r');
    await p.waitForFunction(() => !!window.voxGame.practiceView.result?.pitch, { timeout: 8000 });
    if (!await p.evaluate(text => {
      const g = window.voxGame;
      return g.practiceView.clip.phrase === text && !Object.values(localStorage).some(value => value.includes(text));
    }, phrase)) throw new Error('Custom phrase recording mislabeled or persisted');
    await p.keyboard.press('Escape');
    if (!await p.evaluate(() => !window.voxGame.practice.active && !window.voxGame.practiceView.result &&
      !document.getElementById('practiceCustom').value && document.activeElement.id === 'practiceBtn'))
      throw new Error('Escape did not leave Practice cleanly');
    await p.waitForFunction(() => window.voxGame.session.duration > 3);
    await click('startBtn');
    await p.waitForSelector('#summaryOverlay.show');
    await checkStoppedWithClip(p);
    await click('summaryBackBtn');
    await p.waitForSelector('#welcomeOverlay:not(.hidden)');
    await p.click('#recordingsBtn');
    await p.waitForSelector('#recordingsDrawer.show');
    if (!await p.evaluate(text => {
      const row = document.querySelector('.rec-item');
      return row.querySelector('.rec-phrase')?.textContent === text &&
        row.querySelector('.rec-item-metrics').textContent.includes('Median pitch') &&
        !row.querySelector('em') && document.activeElement.id === 'closeClipsBtn';
    }, phrase)) throw new Error('Clip list lost custom text, recorded numbers or focus');
    await p.click('.rec-item [data-action="review"]');
    await p.waitForFunction(() => !!window.voxGame.review.result?.pitch, { timeout: 8000 });
    await p.click('#reviewPin');
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !window.voxGame.review.active, { timeout: 3000 });
    if (!await p.evaluate(() => !!document.querySelector('#recordingsDrawer.show .clip-reference:not([hidden])')
        && document.activeElement.dataset.action === 'review'))
      throw new Error('Close Review lost clip selection or reference status');
    await p.click('.rec-item [data-action="delete"]');
    await p.waitForSelector('#deleteClipDialog[open]');
    await p.keyboard.press('Escape');
    await p.waitForSelector('#deleteClipDialog:not([open])');
    if (!await p.evaluate(() => window.voxGame.recordings.length === 1 && !!window.voxGame.review.reference))
      throw new Error('Escape deleted a clip or reference');
    await p.click('.rec-item [data-action="delete"]');
    await p.click('#deleteClipBtn');
    await p.waitForFunction(() => !window.voxGame.recordings.length && !window.voxGame.review.reference &&
      !document.getElementById('deleteClipLabel').textContent && !document.querySelector('.rec-item') &&
      document.activeElement.id === 'closeClipsBtn', { timeout: 3000 });
    await p.keyboard.press('Escape');
    if (!await p.evaluate(() => !document.querySelector('#recordingsDrawer.show') &&
        document.activeElement.id === 'recordingsBtn')) throw new Error('Clips Escape lost focus');
    console.log('Offline reload, worklet, Practice retry, playback, Menu, clip review and deletion passed');
  } finally {
    await p.close();
  }
}

let browser;
try {
  const launchArgs = browserName === 'firefox'
    ? { browser: 'firefox', headless: true,
        // Use Firefox's clocked audio backend on CI hosts without a sound card.
        extraPrefsFirefox: { 'media.autoplay.default': 0, 'media.cubeb.force_mock_context': true }, args: ['--no-sandbox', '--disable-setuid-sandbox'] }
    : { headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox'] };

  const localExecutable = process.env['PUPPETEER_' + browserName.toUpperCase() + '_EXECUTABLE_PATH'];
  if (localExecutable) launchArgs.executablePath = localExecutable;
  browser = await puppeteer.launch(launchArgs);
  await checkInputCancellation(browser);
  await checkPhone(browser, baseUrl);
  await checkSessionTransitions(browser);
  await checkUnidentifiedInput(browser);
  const page = await browser.newPage();

  page.on('console', msg => console.log('PAGE LOG:', msg.text()));
  page.on('pageerror', error => console.error('PAGE ERROR:', error.message));
  // Log every navigation with how long it took and which step asked for it, and on a timeout
  // list the requests still open. A navigation that times out in CI otherwise says only
  // "Navigation timeout of 30000 ms exceeded", and networkidle counts requests (other origins,
  // the service worker) that the page's own Performance API does not show.
  const inFlight = new Map();
  // Keep the smoke test hermetic: requests to other origins (Google Fonts) are aborted, and the
  // app falls back to system fonts. Firefox's WebDriver BiDi never reported the Outfit .woff2
  // requests as finished, so with three of them open every networkidle2 reload timed out in CI
  // (3 open > the 2 that networkidle2 allows) — and whether it hung depended on how much text in
  // that font happened to be on screen, not on anything this test checks.
  const appOrigin = new URL(baseUrl).origin;
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = req.url();
    if (/^https?:/.test(url) && new URL(url).origin !== appOrigin) req.abort().catch(() => {});
    else req.continue().catch(() => {});
  });
  page.on('request', (req) => inFlight.set(req, Date.now()));
  page.on('requestfinished', (req) => inFlight.delete(req));
  page.on('requestfailed', (req) => inFlight.delete(req));
  for (const method of ['goto', 'reload']) {
    const original = page[method].bind(page);
    page[method] = async (...args) => {
      const caller = (new Error().stack.split('\n')[2] || '').trim();
      const started = Date.now();
      let outcome = 'ok';
      try {
        return await original(...args);
      } catch (err) {
        outcome = `failed: ${err.message}`;
        const readyState = await page.evaluate(() => document.readyState).catch((e) => `unavailable (${e.message})`);
        const open = [...inFlight].map(([req, t]) => `${req.method()} ${req.url()} (open ${Date.now() - t} ms)`);
        console.error(`[smoke:${browserName}] after failed ${method}: readyState=${readyState}; ${open.length} request(s) still open:\n  ${open.join('\n  ')}`);
        throw err;
      } finally {
        console.log(`[smoke:${browserName}] ${method} ${outcome} in ${Date.now() - started} ms ${caller}`);
      }
    };
  }

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });

  // Use a real browser audio graph, without microphone privileges. No game loop
  // calls update() on this analyzer, so a polling fallback cannot pass by accident.
  await page.click('body', { offset: { x: 1, y: 1 } });
  const capture = await page.evaluate(async () => {
    const { VoiceAnalyzer } = await import('./app.js');
    const gen = new AudioContext();
    const tone = gen.createOscillator();
    const output = gen.createMediaStreamDestination();
    tone.frequency.value = 180;
    const gain = gen.createGain();
    gain.gain.value = 0.15;
    tone.connect(gain).connect(output);
    tone.start();
    const a = new VoiceAnalyzer();
    const waitFor = async condition => {
      const deadline = performance.now() + 4000;
      while (!condition()) {
        if (performance.now() > deadline) throw new Error('Capture timeout ' + JSON.stringify(a.captureStats));
        await new Promise(resolve => setTimeout(resolve, 15));
      }
    };
    // Without an audio output device Firefox never settles resume(), and the whole evaluate
    // would sit until the 180 s protocol timeout with no hint why. Fail fast and say so.
    const started = (ctx, name) => Promise.race([
      ctx.resume(),
      new Promise((_, reject) => setTimeout(() => reject(new Error(
        `${name} AudioContext did not start within 5 s (state ${ctx.state}). `
        + 'This browser may have no audio output device: CI provides a PulseAudio null sink.')), 5000)),
    ]);
    try {
      await started(gen, 'Tone');
      const result = await a.start(null, { stream: output.stream, waitForRoomCheck: true });
      if (!result.ok || !a.capture) throw new Error('No worklet: ' + result.message);
      await started(a.audioCtx, 'Analyzer');
      await new Promise(resolve => setTimeout(resolve, 200));
      if (a.noiseCalibrationSamples.length || a.captureStats.frames) throw new Error('Prompt entered calibration');
      a.finalizeNoiseCalibration();
      await waitFor(() => a.captureStats.frames >= 12 && Math.abs(a.lastPitch - 180) < 0.2);
      const hz = a.lastPitch;
      const first = { ...a.captureStats };
      for (let i = 0; i < 120; i++) a.update(1 / 120);
      if (a.captureStats.frames !== first.frames) throw new Error('UI double-counted audio');
      await waitFor(() => a.captureStats.frames >= first.frames + 12);
      const last = { ...a.captureStats };
      const hops = last.frames - first.frames + last.dropped - first.dropped;
      const err = last.endSample - first.endSample - hops * last.sampleRate / 60;
      if (Math.abs(err) > 1) throw new Error('Sample clock drift: ' + err);
      await a.audioCtx.suspend();
      await waitFor(() => a.captureStats.interruptions > 0 && a.lastPitch === 0);
      await a.audioCtx.resume();
      await waitFor(() => Math.abs(a.lastPitch - 180) < 0.2);
      tone.stop();
      await waitFor(() => a.pitchConfidence === 0 && a.lastPitch === 0);
      return { hz, hops, err, ...last };
    } finally {
      a.stop();
      await gen.close();
    }
  });
  console.log('Audio capture:', capture);

  // Basic smoke tests
  const modeCardCount = await page.$$eval('.mode-card', cards => cards.length);
  if (modeCardCount !== 0) throw new Error(`expected no .mode-card elements, found ${modeCardCount}`);

  const overlayTitle = await page.$eval('.overlay-title', el => el.textContent.trim());
  if (!overlayTitle.includes('Vox Ball')) throw new Error(`expected overlay title to mention Vox Ball, got "${overlayTitle}"`);

  const playBtn = await page.$('#playBtn');
  if (!playBtn) throw new Error('Start button (#playBtn) missing');

  await page.setViewport({ width: 1024, height: 768, deviceScaleFactor: 1 });
  await page.evaluate(() => {
    document.getElementById('app').classList.add('playing');
    const help = document.getElementById('helpBtn');
    help.removeAttribute('hidden');
    help.style.display = '';
    document.getElementById('recordingsBtn').classList.add('visible');
  });
  await page.click('#helpBtn');
  if (!await page.$eval('#helpTooltip', (el) => el.classList.contains('show'))) {
    throw new Error('Help panel did not open on the first click');
  }
  await page.click('#helpBtn');
  if (await page.$eval('#helpTooltip', (el) => el.classList.contains('show'))) {
    throw new Error('Help panel did not close on the second click');
  }
  await page.click('#recordingsBtn');
  if (!await page.$eval('#recordingsDrawer', (el) => el.classList.contains('show'))) {
    throw new Error('Recordings drawer did not open on the first click');
  }
  await page.click('#recordingsBtn');
  if (await page.$eval('#recordingsDrawer', (el) => el.classList.contains('show'))) {
    throw new Error('Recordings drawer did not close on the second click');
  }

  for (const [width, height, mobile] of [[1440, 900, false], [1366, 768, false], [1024, 768, false], [768, 1024, true], [740, 360, true], [568, 320, true], [390, 844, true], [360, 640, true], [320, 568, true], [280, 653, true]]) {
    await checkHudLayout(page, width, height, mobile);
    await checkMeterLayout(page, width, height);
  }
  // Zoomed phone or shallow split window. The surrounding stage may
  // scroll, but every control must be reachable in full.
  for (const height of [180, 256]) {
    await page.setViewport({ width: 320, height, deviceScaleFactor: 1 });
    await page.waitForFunction(() => !!window.voxGame);
    const errors = await page.evaluate(async () => {
      const app = document.getElementById('app');
      app.classList.add('playing');
      document.getElementById('welcomeOverlay').classList.add('hidden');
      await document.fonts.ready;
      const problems = [];
      const check = el => {
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
        const r = el.getBoundingClientRect();
        if (r.top < -1 || r.bottom > innerHeight + 1 || r.left < -1 || r.right > innerWidth + 1 ||
            r.height < 43 || (el.matches('select') && r.height > 50) ||
            !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) {
          problems.push(el.id || el.textContent.trim().slice(0, 20));
        }
      };
      if (document.querySelector('.game-area').clientHeight < 160) problems.push('canvas');
      for (const el of document.querySelectorAll('.meters-bar button')) check(el);
      const toggle = document.getElementById('metersExpandToggle');
      toggle.click();
      const panel = document.getElementById('metersExpanded');
      for (const el of panel.querySelectorAll('details')) el.open = true;
      for (const el of panel.querySelectorAll('summary, select, #vowelCapture')) {
        if (el.getClientRects().length) check(el);
      }
      // Exercise the same controls on a very short screen with a finished
      // result. No microphone or stored recording is needed for this view.
      const { drill, analyzer } = window.voxGame;
      const frame = {
        frameValid: true, pitchConfidence: 1, lastPitch: 160, isSpeechFrame: true,
        canonicalSteadiness: 1, resonanceControl: 0.5, resonancePresent: true,
        resonanceHeld: false, feedbackPaused: false, inputClipped: false, rhoticFrame: false,
        waitingForRoomCheck: false, lastAnalysisAt: performance.now(), canonicalAccepted: [400,1500,2700,3700],
      };
      const original = Object.fromEntries(Object.keys(frame).map(k => [k, analyzer[k]]));
      const action = document.getElementById('vowelCapture');
      const clear = document.getElementById('vowelClear');
      const numbers = document.getElementById('vowelNumbers');
      const hold = scale => {
        action.click();
        analyzer.canonicalAccepted = frame.canonicalAccepted.map(f => f * scale);
        for (let i = 0; i < 50; i++) {
          analyzer.lastAnalysisAt = performance.now();
          drill.sample(analyzer, 0.04);
        }
        drill.render();
      };
      try {
        Object.assign(analyzer, frame);
        hold(1);
        check(action);
        check(clear);
        if (clear.hidden || !action.textContent.includes('second')) problems.push('baseline');
        hold(1.06);
        analyzer.resonancePresent = false;
        drill.render();
        if (document.getElementById('vowelResult').hidden ||
            !document.getElementById('vowelSummary').textContent.includes('higher')) problems.push('hold result');
        numbers.open = true;
        check(numbers.querySelector('summary'));
        if (!numbers.textContent.includes('+101 cents')) problems.push('matched measurements');
        check(action);
        check(clear);
        if (panel.scrollWidth > panel.clientWidth + 1) problems.push('hold overflow');
        clear.focus();
        clear.click();
        if (document.activeElement !== action || !clear.hidden || !numbers.hidden ||
            document.getElementById('vowelValues').textContent) problems.push('clear hold');
      } finally {
        drill.reset();
        Object.assign(analyzer, original);
      }
      if (app.scrollWidth > innerWidth + 1 || panel.scrollWidth > panel.clientWidth + 1) problems.push('overflow');
      for (const el of panel.querySelectorAll('details')) el.open = false;
      toggle.click();
      app.scrollTop = 0;
      return problems;
    });
    if (errors.length) throw new Error('Zoomed controls at 320x' + height + ' ' + errors.join(', '));
  }
  await checkSystemColors(page);
  await page.evaluate(() => {
    document.getElementById('welcomeOverlay').classList.remove('hidden');
    document.getElementById('app').classList.remove('playing');
    for (const el of document.querySelectorAll('.hud-setting:not(#helpBtn)')) { el.setAttribute('hidden', ''); el.style.display = 'none'; }
    document.getElementById('sessionTimer').classList.remove('active');
  });
  await page.setViewport({ width: 1024, height: 768, deviceScaleFactor: 1 });

  // ---- §3.5's span re-prompt (docs/RESONANCE_REDESIGN.md) --------------------------------
  // A user reported resonance reading dark after updating. The measurement was correct; they
  // were on the population span because v1 learned a personal range automatically and v2 needs
  // a deliberate calibration, and nothing told them. This asserts the notice that now does,
  // including the half that is easy to get wrong: a FIRST-TIME user must not be nagged, because
  // nothing was reinterpreted for them.
  await checkResonanceSpanNotice(page);
  await checkSettings(page);

  // Deterministic recording-resource stress: the fake recorder emits one chunk per take,
  // while the real game code owns timers, callbacks, Blob URLs, audio elements and deletion.
  // Heap totals are intentionally avoided because browser GC timing is not a contract.
  const recordingStress = await page.evaluate(async () => {
    class MockMediaRecorder {
      static isTypeSupported(type) { return type.includes('webm'); }
      constructor(_stream, options = {}) {
        this.mimeType = options.mimeType || 'audio/webm';
        this.state = 'inactive';
        this.ondataavailable = null;
        this.onstop = null;
        this.onerror = null;
      }
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        queueMicrotask(() => {
          this.ondataavailable?.({ data: new Blob([new Uint8Array(1024)], { type: this.mimeType }) });
          this.onstop?.();
        });
      }
    }
    window.MediaRecorder = MockMediaRecorder;
    const game = window.voxGame;
    const analyzer = game.analyzer;
    analyzer.audioCtx = { sampleRate: 48000 };
    analyzer.stream = { getTracks: () => [{ readyState: 'live' }] };
    analyzer.smoothPitchHz = 180;
    analyzer.pitchConfidence = 0.9;
    analyzer.lastPitch = 180;
    analyzer.smoothResonance = 0.5;
    analyzer.syllableImpulse = 0;

    for (let i = 0; i < 40; i++) {
      if (!game.startRecording()) throw new Error(`recording ${i} did not start`);
      await new Promise((resolve) => setTimeout(resolve, 12));
      await game.stopRecording();
      if (game.recordings.length !== 1) throw new Error(`recording ${i} did not finalize`);
      game.playRecording(0);
      game.stopPlayback();
      game.deleteRecording(0);
    }

    // Export owns its URL through the asynchronous browser hand-off even if the clip is
    // deleted immediately afterward, then releases it on the tracked grace timer.
    game.recordings.push({
      id: 'export-stress', blob: new Blob([new Uint8Array(2048)], { type: 'audio/webm' }),
      duration: 1, timestamp: 'now', name: 'export-stress', mimeType: 'audio/webm',
    });
    game.updateRecordingsUI();
    game.downloadRecording(0);
    game.deleteRecording(0);
    const duringExport = game.getRecordingResourceSnapshot();
    await new Promise((resolve) => setTimeout(resolve, 1100));

    // A cancelled take invalidates the recorder token before its queued callbacks run.
    game.startRecording();
    game.cancelRecording('smoke-cancel');
    await Promise.resolve();
    analyzer.stream = null;
    analyzer.audioCtx = null;
    const final = game.getRecordingResourceSnapshot();
    return { duringExport, final };
  });
  if (recordingStress.duringExport.retainedAudioBytes !== 0 || recordingStress.duringExport.activeObjectUrls !== 1) {
    throw new Error(`export/delete ownership was wrong: ${JSON.stringify(recordingStress.duringExport)}`);
  }
  for (const key of ['retainedAudioBytes', 'retainedChunks', 'activeChunks', 'activeAudioBytes', 'activeMetricSamples',
    'activeObjectUrls', 'liveStreams', 'liveTracks', 'liveRecordingNodes', 'liveAudioElements',
    'recordingTimers', 'recordingListeners']) {
    if (recordingStress.final[key] !== 0) {
      throw new Error(`recording stress leaked ${key}: ${JSON.stringify(recordingStress.final)}`);
    }
  }

  if (browserName === 'chrome') {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.evaluate(() => {
      const game = window.voxGame;
      const el = id => document.getElementById(id);
      const change = (input, value) => {
        input.value = value;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      };
      el('welcomeOverlay').classList.add('hidden');
      el('app').classList.add('playing');
      el('vibToggle').hidden = false;
      el('toolsBtn').click();
      el('vibToggle').click();
      if (document.activeElement !== el('vibCloseBtn')) throw new Error('Target focus was lost');
      el('vibAddRule').click();
      change(document.querySelector('.vib-metric'), 'resonance');
      const threshold = document.querySelector('.vib-threshold');
      change(threshold, '57');
      change(threshold, '');
      if (threshold.value !== '57' || !el('targetResonance').hidden) throw new Error('Invalid or disabled target applied');
      document.querySelector('.vib-rule-toggle').click();
      if (el('targetResonance').hidden) throw new Error('Missing target on matching scale');
      const span = game.analyzer.resonanceSpanId;
      game.analyzer.resonanceSpanId = 'other-span';
      game.checkVibrationAlerts(1);
      if (!el('targetResonance').hidden || document.querySelector('.vib-confirm-btn').hidden) {
        throw new Error('Target was transferred to a different scale');
      }
      game.analyzer.resonanceSpanId = span;
      game.checkVibrationAlerts(1);
      const now = performance.now() / 1000;
      game._avgBuffers.pitch = Array.from({ length: 101 }, (_, i) => ({ t: now - 2 + i / 60, v: 100 + i }));
      el('vibRecent').click();
      if (el('vibLow').value !== '110' || el('vibHigh').value !== '190') throw new Error('Recent pitch sample failed');
      el('vibHigh').value = '80';
      el('vibAddRange').click();
      if (game.vibration.rules.length !== 1 || !el('vibStatus').textContent) throw new Error('Reversed limits accepted');
      el('vibHigh').value = '250';
      el('vibAddRange').click();
      el('vibRecent').click();
      el('vibAddRange').click();
      const stored = JSON.parse(localStorage.getItem('vox:vibration:v1'));
      if (stored.enabled || stored.rules.length !== 3 || stored.rules[0].threshold !== 57 ||
        el('targetPitch').hidden || !el('targetPitchText').textContent.includes('110–250 Hz')) {
        throw new Error('Target creation changed existing limits, enabled vibration or lost the meter band');
      }
      el('vibMasterToggle').click();
      el('vibLow').focus();
    });
    await page.keyboard.press('Escape');
    if (!await page.evaluate(() => document.activeElement.id === 'toolsBtn' &&
      !document.getElementById('vibPanel').classList.contains('show'))) throw new Error('Cannot leave target editor by keyboard');
    await page.reload({ waitUntil: 'domcontentloaded' });
    const restoredAlerts = await page.evaluate(() => ({
      enabled: window.voxGame.vibration.enabled,
      rules: window.voxGame.vibration.rules.length,
      targets: !document.getElementById('targetPitch').hidden && !document.getElementById('targetResonance').hidden,
    }));
    if (!restoredAlerts.enabled || restoredAlerts.rules !== 3 || !restoredAlerts.targets) {
      throw new Error(`vibration rules did not restore: ${JSON.stringify(restoredAlerts)}`);
    }

    const pwaState = await page.evaluate(async () => {
      const manifest = await fetch(document.querySelector('link[rel="manifest"]').href).then((response) => response.json());
      const registration = await navigator.serviceWorker.ready;
      return { shortName: manifest.short_name, scope: registration.scope };
    });
    if (pwaState.shortName !== 'Vox Ball' || !pwaState.scope) {
      throw new Error(`PWA registration failed: ${JSON.stringify(pwaState)}`);
    }

    const workerResult = await page.evaluate(() => new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./pitch-analysis-worker.js', document.baseURI), { type: 'module' });
      const samples = Float32Array.from({ length: 4096 }, (_, i) => Math.sin(2 * Math.PI * 180 * i / 48000));
      const timeout = setTimeout(() => reject(new Error('pitch worker timed out')), 5000);
      worker.onmessage = ({ data }) => {
        clearTimeout(timeout);
        worker.terminate();
        resolve(data);
      };
      worker.onerror = (event) => reject(new Error(event.message));
      worker.postMessage({
        id: 1,
        samples: samples.buffer,
        options: { sampleRate: 48000, minHz: 40, maxHz: 600, threshold: 0.12, confidenceFactor: 3 },
      }, [samples.buffer]);
    }));
    if (Math.abs(workerResult.hz - 180) > 2 || workerResult.confidence < 0.8) {
      throw new Error(`pitch worker result was inaccurate: ${JSON.stringify(workerResult)}`);
    }

    await page.setViewport({ width: 360, height: 640, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    const notificationState = await page.evaluate(() => {
      document.getElementById('welcomeOverlay').classList.add('hidden');
      const banner = document.getElementById('errorBanner');
      banner.textContent = 'Persistent runtime error';
      banner.classList.add('show');
      const rect = banner.getBoundingClientRect();
      const style = getComputedStyle(banner);
      const insideWelcome = Boolean(banner.closest('#welcomeOverlay'));
      const visible = style.display !== 'none' && rect.height > 0;
      banner.classList.remove('show');
      return { visible, insideWelcome };
    });
    if (!notificationState.visible || notificationState.insideWelcome) {
      throw new Error(`global notification is not session-visible: ${JSON.stringify(notificationState)}`);
    }

    // The end-of-session summary and the perf panel are shown while #welcomeOverlay is faded out
    // (opacity 0, pointer-events none). Nested inside it they were invisible and unclickable:
    // every session ended on a summary nobody could see. Check they are hit-testable.
    const overlayState = await page.evaluate(() => {
      document.getElementById('welcomeOverlay').classList.add('hidden');
      const out = {};
      for (const id of ['summaryOverlay', 'perfPanel']) {
        const el = document.getElementById(id);
        el.classList.add('show');
        if (id === 'perfPanel') el.textContent = 'fps 60';
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 10));
        out[id] = { insideWelcome: Boolean(el.closest('#welcomeOverlay')), hit: Boolean(hit && el.contains(hit)), opacity: getComputedStyle(el.parentElement).opacity };
        el.classList.remove('show');
      }
      document.getElementById('welcomeOverlay').classList.remove('hidden');
      const rules = document.getElementById('ballDetails');
      out.rulesVisible = rules.getBoundingClientRect().height > 0;
      return out;
    });
    for (const id of ['summaryOverlay', 'perfPanel']) {
      if (overlayState[id].insideWelcome || !overlayState[id].hit) {
        throw new Error(`${id} is not visible during/after a session: ${JSON.stringify(overlayState)}`);
      }
    }
    if (!overlayState.rulesVisible) {
      throw new Error('the welcome card does not show how the ball works (#ballDetails is hidden)');
    }

    await page.click('#settingsBtn');
    await page.keyboard.down('Shift');
    await page.keyboard.press('Tab');
    await page.keyboard.up('Shift');
    const trappedFocus = await page.evaluate(() => document.getElementById('settingsPanel').contains(document.activeElement));
    if (!trappedFocus) throw new Error('Settings focus escaped the modal');
    await page.keyboard.press('Escape');
    if (await page.$eval('#settingsPanel', (panel) => panel.classList.contains('show'))) {
      throw new Error('Escape did not close Settings');
    }

    for (const [width, height] of [[320, 568], [360, 640], [412, 915], [740, 360]]) {
      await checkMobileLayout(page, width, height);
    }

    await page.setViewport({ width: 360, height: 640, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    await installTestMicrophone(page);
    await page.click('#playBtn');
    await page.waitForSelector('#calibrationOverlay.show', { timeout: 5000 });
    await page.click('#calSkipBtn');
    await page.waitForFunction(() => window.voxGame.isRunning && window.voxGame.analyzer.audioCtx.state === 'running');
    await page.click('#settingsBtn');
    await page.evaluate(() => {
      const button = document.getElementById('guidedResonanceBtn');
      const toggle = button.closest('.settings-group')?.querySelector('.settings-section-toggle');
      if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
    });
    await page.click('#guidedResonanceBtn');
    await page.waitForSelector('#calibrationOverlay.show', { timeout: 5000 });
    const guidedState = await page.evaluate(() => ({
      settingsVisible: document.getElementById('settingsPanel').classList.contains('show'),
      calibrationVisible: document.getElementById('calibrationOverlay').classList.contains('show'),
      calibrationInsideHiddenWelcome: Boolean(document.getElementById('calibrationOverlay').closest('#welcomeOverlay')),
    }));
    if (guidedState.settingsVisible || !guidedState.calibrationVisible || guidedState.calibrationInsideHiddenWelcome) {
      throw new Error(`guided resonance mobile flow failed: ${JSON.stringify(guidedState)}`);
    }
    await page.evaluate(() => document.getElementById('calSkipBtn').click());
    await page.waitForFunction(() => !document.getElementById('calibrationOverlay').classList.contains('show'));
    await page.click('#startBtn');
    await page.waitForFunction(() => !window.voxGame.analyzer.audioCtx);
  }

  // Confirm the server applied the deployment policy, then exercise
  // generated file input all the way to automatic EOF.
  const filePage = await browser.newPage();
  filePage.on('pageerror', error => console.error('FILE PAGE ERROR:', error.message));
  await filePage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  const policy = readFileSync(new URL('../_headers', import.meta.url), 'utf8')
    .match(/Content-Security-Policy: (.*)/)[1].trim();
  const delivered = await filePage.evaluate(async () =>
    (await fetch(location.href, { method: 'HEAD' })).headers.get('Content-Security-Policy'));
  if (delivered !== policy) throw new Error('Missing or stale file review policy');
  await filePage.click('body', { offset: { x: 1, y: 1 } });
  await filePage.evaluate(() => {
    const game = window.voxGame;
    game.analyzer.applyResonanceProfile({ span: { min: 0.42, max: 0.6 }, spanId: 'saved-range', ceilingHz: 5000 });
    const level = game.analyzer.sustainedThreshold;
    const numbers = document.getElementById('settingsWindowSelect');
    numbers.value = '5';
    numbers.dispatchEvent(new Event('change'));
    if (game.analyzer.resonanceSpanId !== 'saved-range' || game.analyzer.sustainedThreshold !== level ||
        document.getElementById('avgWindowSelect').value !== '5') throw new Error('Display preference altered analysis or lost sync');
    const rate = 44100;
    const x = Int16Array.from({ length: rate * 2 }, (_, i) => 5000 * Math.sin(2 * Math.PI * 220 * i / rate));
    const file = new File([window.voxGame._encodeWAV([x], rate)], 'tone.wav', { type: 'audio/wav' });
    const files = new DataTransfer();
    files.items.add(file);
    const input = document.getElementById('audioUploadInput');
    input.files = files.files;
    input.dispatchEvent(new Event('change'));
  });
  await filePage.waitForFunction(() => window.voxGame.isRunning && window.voxGame.session.pitchCount > 0,
    { timeout: 8000 });
  if (!await filePage.evaluate(() => {
    document.getElementById('guidedResonanceBtn').click();
    return !document.querySelector('#calibrationOverlay.show') &&
      document.getElementById('calibrationReadiness').textContent.includes('File playback') &&
      !window.voxGame.analyzer.resonanceProfileV2 && !window.voxGame.analyzer.stream;
  })) throw new Error('Imported audio could use or overwrite the microphone profile');
  // Record the actual audio being played. The worklet provides overlapping
  // analysis windows, but each sample should occur exactly once in the WAV.
  await filePage.click('#voiceRecBtn');
  await filePage.waitForFunction(() => window.voxGame._recordingAttempt?.activeAudioBytes > 28000,
    { timeout: 3000 });
  await filePage.click('#voiceRecBtn');
  const recordedFile = await filePage.evaluate(async () => {
    const clip = window.voxGame.recordings[0];
    if (!clip || clip.mimeType !== 'audio/wav') return null;
    const samples = new Int16Array(await clip.blob.arrayBuffer(), 44);
    let crossings = 0;
    for (let i = 1; i < samples.length; i++) {
      if (samples[i - 1] < 0 && samples[i] >= 0) crossings++;
    }
    return { hz: crossings / clip.duration, duration: clip.duration, samples: samples.length };
  });
  if (!recordedFile || Math.abs(recordedFile.hz - 220) > 4 || recordedFile.samples < 14000)
    throw new Error('Recorded audio lost continuity ' + JSON.stringify(recordedFile));
  await filePage.waitForFunction(() => !window.voxGame.isRunning, { timeout: 8000 });
  await checkStoppedWithClip(filePage);
  const fileStats = await filePage.evaluate(() => {
    const { session, analyzer } = window.voxGame;
    return { hz: session.pitchSum / session.pitchCount, frames: session.pitchCount,
      released: !analyzer.audioCtx && !analyzer.audioElement && analyzer.resonanceSpanId === 'saved-range' };
  });
  if (!fileStats.released || !Number.isFinite(fileStats.hz) || Math.abs(fileStats.hz - 220) > 0.5 || fileStats.frames < 80) {
    throw new Error('File analysis failed: ' + JSON.stringify(fileStats));
  }
  console.log('File analysis:', fileStats);
  await filePage.setViewport({ width: 320, height: 568 });
  await checkRecordingReview(filePage);
  await filePage.close();

  // Blocked site storage: reading window.localStorage throws. The app used to read saved settings
  // in the game's constructor without a guard, so it never initialized at all.
  const blockedPage = await browser.newPage();
  const blockedErrors = [];
  blockedPage.on('pageerror', error => blockedErrors.push(error.message));
  await blockedPage.evaluateOnNewDocument(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() { throw new DOMException('The operation is insecure.', 'SecurityError'); },
    });
  });
  await blockedPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await blockedPage.waitForFunction(() => !!window.voxGame, { timeout: 8000 }).catch(() => {});
  const blocked = await blockedPage.evaluate(async () => {
    if (!window.voxGame) return { initialized: false };
    // A setting chosen this session sticks for the session, even though it cannot persist.
    window.voxGame._practiceChooseGoal('masculinization');
    const { safeStorage } = await import('./safe-storage.js');
    return { initialized: true, goal: window.voxGame.goalMode, stored: safeStorage.getItem('vox:goalMode'), persistent: safeStorage.persistent };
  });
  if (!blocked.initialized || blockedErrors.length || blocked.stored !== 'masculinization' || blocked.persistent) {
    throw new Error('App did not start with storage blocked: ' + JSON.stringify({ ...blocked, blockedErrors }));
  }
  console.log('Storage blocked:', blocked);
  await blockedPage.close();
  await checkGuestSession(browser);
  await checkOfflinePractice(browser);

  console.log(`[smoke:${browserName}] PASS`);
} catch (err) {
  console.error(`[smoke:${browserName}] FAIL`, err);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (server.listening) server.close();
}
