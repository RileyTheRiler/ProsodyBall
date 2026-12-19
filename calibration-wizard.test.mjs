import test from 'node:test';
import assert from 'node:assert/strict';
import { CalibrationWizard, VOWEL_SET_PROMPTS, VOWEL_MIN_WINDOWS } from './calibration-wizard.js';

class MockClassList {
  constructor() { this.set = new Set(); }
  add(c) { this.set.add(c); }
  remove(c) { this.set.delete(c); }
  contains(c) { return this.set.has(c); }
}

class MockEl {
  constructor() {
    this.textContent = '';
    this.innerHTML = '';
    this.style = {};
    this.classList = new MockClassList();
    this.listeners = new Map();
    this.nodeType = 1;
    this.children = [];
  }
  appendChild(child) {
    this.children.push(child);
  }
  getContext() {
    return {
      clearRect: () => {},
      fillRect: () => {},
      beginPath: () => {},
      arc: () => {},
      fill: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => {},
      fillStyle: ''
    };
  }
  append(...nodes) {

    if (!this.childNodes) this.childNodes = [];
    for (const n of nodes) {
      if (typeof n === 'string') {
        this.textContent += n;
      } else {
        this.children.push(n);
        this.childNodes.push(n);
        this.textContent += n.textContent || '';
      }
    }
  }
  appendChild(node) {
    this.append(node);
  }
  addEventListener(type, cb) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(cb);
  }
  removeEventListener(type, cb) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(type, list.filter((fn) => fn !== cb));
  }
  click() {
    for (const cb of this.listeners.get('click') || []) cb();
  }
}

function buildWizard() {
  const els = {
    calibrationOverlay: new MockEl(),
    calStepTitle: new MockEl(),
    calStepDesc: new MockEl(),
    calStatus: new MockEl(),
    calCloseBtn: new MockEl(),
    calProgressFill: new MockEl(),
    calNextBtn: new MockEl(),
    calSkipBtn: new MockEl()
  };
  global.Node = class MockNode {};
  global.window = {
    requestAnimationFrame: (cb) => setTimeout(cb, 16),
    getComputedStyle: () => ({ getPropertyValue: () => '#000000' })
  };
  global.document = {
    documentElement: new MockEl(),
    getElementById: (id) => els[id] || null,
    createElement: (tag) => {
      const el = new MockEl();
      if (tag === 'canvas') {
        el.getContext = () => null;
      }
      return el;
    },
    createDocumentFragment: () => {
      const frag = new MockEl();
      Object.setPrototypeOf(frag, new Proxy(MockEl.prototype, {
        getPrototypeOf() { return global.Node.prototype; }
      }));
      return frag;
    },
    createTextNode: (text) => {
      const node = new MockEl();
      node.textContent = text;
      Object.setPrototypeOf(node, new Proxy(MockEl.prototype, {
        getPrototypeOf() { return global.Node.prototype; }
      }));
      return node;
    }
  };
  Object.setPrototypeOf(els.calStepDesc, new Proxy(MockEl.prototype, {
        getPrototypeOf() { return global.Node.prototype; }
  }));
  return { wizard: new CalibrationWizard(), els };
}

// Drive the self-paced prompts as a user would. Only the sampling clock
// advances virtually, keeping coverage tests independent of machine load.
function vowelSetup({ automatic = true } = {}) {
  const { wizard, els } = buildWizard();
  const wait = wizard._waitForClick.bind(wizard);
  let time = 0;
  wizard._time = () => time;
  wizard._tick = async ms => { time += ms; };
  if (automatic) wizard._waitForClick = (...args) => {
    const pending = wait(...args);
    if (els.calNextBtn.textContent === 'Try again') queueMicrotask(() => els.calSkipBtn.click());
    else if (els.calNextBtn.textContent !== 'Start') queueMicrotask(() => els.calNextBtn.click());
    return pending;
  };
  return { wizard, els };
}

test('calibration wizard returns skipped outcome on initial skip', async () => {
  const { wizard, els } = buildWizard();
  const analyzer = { update() {}, isCalibrated: false, noiseCalibrationDuration: 0.1, metrics: { vowel: 0, energy: 0 } };

  const runPromise = wizard.run(analyzer);
  els.calSkipBtn.click();
  const result = await runPromise;

  assert.equal(result.outcome, 'skipped');
  assert.equal(result.reason, 'user-skip');
});

// A held vowel as the analyzer reports it: a confident pitch in a window above the room floor.
// metrics.energy is deliberately 0. It is relative to the speaker's recent loudness, and a steady
// held vowel drives it there within about 1.3 s, which is why the wizard must not gate on it.
function heldVowelAnalyzer() {
  return {
    noiseCalibrationDuration: 0.01,
    isCalibrated: false,
    noiseFloor: 0.01,
    metrics: { vowel: 0.5, energy: 0 },
    lastPitch: 0, pitchConfidence: 0, inputRms: 0,
    update() {
      this.isCalibrated = true;
      this.metrics.vowel = 0.5;
      this.lastPitch = 110; this.pitchConfidence = 0.95; this.inputRms = 0.08;
    }
  };
}

test('calibration wizard completes when the vowel is heard, even as relative energy reads 0', async () => {
  const { wizard, els } = buildWizard();
  const analyzer = heldVowelAnalyzer();

  const runPromise = wizard.run(analyzer);
  els.calNextBtn.click(); // start
  await waitFor(() => els.calStepTitle.textContent.includes('Room Check ✓'));
  els.calNextBtn.click(); // step 1 next
  await waitFor(() => els.calStepTitle.textContent.includes('Hold a Vowel ✓'), 4000);
  assert.equal(els.calNextBtn.textContent, 'Next');
  els.calNextBtn.click(); // step 2 next

  const result = await runPromise;
  assert.equal(result.outcome, 'completed');
});

test('pressing on before the vowel was heard is a skip, never "All Set"', async () => {
  const { wizard, els } = buildWizard();
  const analyzer = roomAnalyzer(0);
  analyzer.metrics = { vowel: 0, energy: 0 }; // nobody is making a sound
  const run = wizard.run(analyzer);
  els.calNextBtn.click(); // Calibrate
  await waitFor(() => els.calStepTitle.textContent.includes('Room Check ✓'));
  els.calNextBtn.click(); // on to the vowel
  await waitFor(() => els.calStepTitle.textContent.includes('Hold a Vowel'));
  await waitFor(() => els.calSkipBtn.style.display === 'inline-block', 4000);
  assert.equal(els.calSkipBtn.textContent, 'Skip check');
  assert.equal(els.calNextBtn.style.display, 'none', 'nothing to confirm yet');
  els.calNextBtn.click(); // even a stray click on the hidden button
  const result = await run;
  assert.notEqual(result.outcome, 'completed');
  assert.equal(result.reason, 'user-skip-vowel-step');
  assert.doesNotMatch(els.calStepTitle.textContent, /All Set/);
});

// ===== Phase 4: the guided vowel-set flow =====================================================
//
// docs/RESONANCE_REDESIGN.md §5's Phase 4 entry. What is pinned here is the ORDER and the
// INPUT SHAPE, because both were arrived at by measurement and both are silently breakable:
// the ceiling search must receive one segment PER PRODUCTION (a flat frame list rigs it — see
// VoiceAnalyzer.calibrateLpcCeiling), and the postures must be measured AFTER the ceiling is
// applied, or the span is built from readings the next frame invalidates.

// A stand-in analyzer that records the order of what happened to it. It is deliberately not a
// VoiceAnalyzer: this test is about the wizard's protocol, and the DSP is measured elsewhere
// (tools/lpc-ceiling.mjs, tools/resonance-two-scale.mjs).
function scriptedAnalyzer({ absoluteByPosture = [0.50, 0.62, 0.40], windowSize = 8, vowelExcursion = 0.145 } = {}) {
  const events = [];
  let postureIdx = -1;
  let framesInPosture = 0;
  const a = {
    isActive: true,
    lastPitch: 155, pitchConfidence: 0.9, inputRms: 0.06, noiseFloor: 0.01,
    metrics: { energy: 0.2, vowel: 0.5 },
    timeDomainData: new Float32Array(windowSize),
    resonancePresent: false,
    resonanceAbsolute: null,
    lpcCeilingHz: null,
    lpcCeilingSource: 'default',
    events,
    update() {
      framesInPosture++;
      // Only report an absolute reading once the ceiling has been chosen. If the wizard ever
      // measured postures first, every posture array would come back empty and the flow would
      // fail rather than quietly building a span on the wrong ceiling.
      if (a.lpcCeilingSource === 'calibrated' && postureIdx >= 0) {
        a.resonancePresent = true;
        a.resonanceAbsolute = absoluteByPosture[Math.min(postureIdx, absoluteByPosture.length - 1)];
      } else {
        a.resonancePresent = false;
        a.resonanceAbsolute = null;
      }
    },
    calibrateLpcCeiling(segments) {
      events.push({ kind: 'ceiling', segments: segments.map((s) => s.length) });
      a.lpcCeilingHz = 5000;
      a.lpcCeilingSource = 'calibrated';
      postureIdx = -1;
      return { selected: true, ceilingHz: 5000, scored: [] };
    },
    // The across-vowel excursion, read back from the SAME holds. Recorded as an event so the
    // order can be pinned: it has to happen after the ceiling, for the same reason the postures
    // do — measuring on a ceiling that is about to change measures the wrong analysis.
    measureVowelSetExcursion(segments) {
      events.push({ kind: 'excursion', segments: segments.map((s) => s.length) });
      return vowelExcursion == null ? null : { excursion: vowelExcursion, perVowel: [], vowels: 5 };
    },
    // Each hold's own pattern, named by the prompt it answered: the user's /æ/ is what moves
    // their /æ/ template (adaptVowelTemplates), so the label has to survive dropped segments.
    measureVowelSetPatterns(segments, vowels) {
      events.push({ kind: 'patterns', segments: segments.map((s) => s.length), vowels: vowels.slice() });
      return Object.fromEntries(vowels.map((v) => [v, [1.1, 1.2, 0.98]]));
    },
    beginPosture() { postureIdx++; framesInPosture = 0; },
    applyVowelSetCalibration(args) {
      events.push({ kind: 'apply', args });
      return {
        ok: true,
        profile: { metricVersion: 2, spanId: 'calibrated/0.3900-0.6300', span: { min: 0.39, max: 0.63 } },
        span: { min: 0.39, max: 0.63, spreadFloored: false },
        counts: { habitual: 10, brighter: 10, darker: 10 },
      };
    },
  };
  return a;
}

test('the vowel set reaches calibrateLpcCeiling as SEPARATE segments, one per production', async () => {
  const { wizard, els } = vowelSetup();
  const analyzer = scriptedAnalyzer();
  // The wizard advances each posture by driving update(); step the posture index whenever the
  // wizard moves on. It sets the step title, so hook that.
  const origSetStep = wizard._setStep.bind(wizard);
  wizard._setStep = (title, desc, pct) => {
    if (typeof title === 'string' && title.startsWith('Your range')) analyzer.beginPosture();
    return origSetStep(title, desc, pct);
  };

  const run = wizard.runVowelSetCalibration(analyzer);
  els.calNextBtn.click();                       // start
  const result = await run;

  assert.equal(result.outcome, 'completed', `outcome was ${result.outcome}/${result.reason}`);
  const ceilingEvent = analyzer.events.find((e) => e.kind === 'ceiling');
  assert.ok(ceilingEvent, 'calibrateLpcCeiling was never called');
  assert.equal(ceilingEvent.segments.length, VOWEL_SET_PROMPTS.length,
    'the five vowels must arrive as five segments, not one concatenated list');
  for (const n of ceilingEvent.segments) {
    assert.ok(n >= VOWEL_MIN_WINDOWS, `a segment carried only ${n} windows`);
  }
});

test('the postures are measured AFTER the ceiling is applied, and only the two extremes set ends', async () => {
  const { wizard, els } = vowelSetup();
  const analyzer = scriptedAnalyzer({ absoluteByPosture: [0.50, 0.62, 0.40] });
  const origSetStep = wizard._setStep.bind(wizard);
  wizard._setStep = (title, desc, pct) => {
    if (typeof title === 'string' && title.startsWith('Your range')) analyzer.beginPosture();
    return origSetStep(title, desc, pct);
  };

  const run = wizard.runVowelSetCalibration(analyzer);
  els.calNextBtn.click();
  await run;

  const order = analyzer.events.map((e) => e.kind);
  assert.deepEqual(order, ['ceiling', 'excursion', 'patterns', 'apply'], 'the ceiling must be chosen before the span is built');
  const applied = analyzer.events.find((e) => e.kind === 'apply').args;
  assert.equal(applied.ceilingHz, 5000, 'the chosen ceiling must be handed to the profile');
  // Every posture collected readings, which is only possible if they ran after the ceiling was
  // applied — the scripted analyzer reports nothing before that.
  for (const key of ['habitual', 'brighter', 'darker']) {
    assert.ok(applied.postures[key].length > 0, `${key} collected no readings`);
  }
  assert.ok(applied.postures.brighter.every((v) => v === 0.62));
  assert.ok(applied.postures.darker.every((v) => v === 0.40));
});

test('the wizard hands back a versioned profile and never writes storage itself', async () => {
  const { wizard, els } = vowelSetup();
  const analyzer = scriptedAnalyzer();
  const origSetStep = wizard._setStep.bind(wizard);
  wizard._setStep = (title, desc, pct) => {
    if (typeof title === 'string' && title.startsWith('Your range')) analyzer.beginPosture();
    return origSetStep(title, desc, pct);
  };
  let handed = null;
  const run = wizard.runVowelSetCalibration(analyzer, { onProfile: (p) => { handed = p; } });
  els.calNextBtn.click();
  const result = await run;

  assert.equal(result.outcome, 'completed');
  assert.ok(handed, 'the profile was never handed to the caller');
  assert.equal(handed.metricVersion, 2, 'the stored profile must carry the metric version');
  // There is no localStorage in this harness at all. If the wizard touched it, this test would
  // have thrown — which is the point: one place knows the storage key.
});

test('a cancelled vowel-set calibration changes nothing', async () => {
  const { wizard, els } = vowelSetup();
  const analyzer = scriptedAnalyzer();
  const run = wizard.runVowelSetCalibration(analyzer);
  els.calSkipBtn.click();
  const result = await run;
  assert.equal(result.outcome, 'cancelled');
  assert.equal(analyzer.events.length, 0, 'a cancelled run must not calibrate anything');
});

test('too few usable vowel productions declines instead of calibrating on what it got', async () => {
  const { wizard, els } = vowelSetup();
  const analyzer = scriptedAnalyzer();
  // No audio at all: every segment comes back empty, so none clears VOWEL_MIN_WINDOWS.
  analyzer.timeDomainData = new Float32Array(0);
  const run = wizard.runVowelSetCalibration(analyzer);
  els.calNextBtn.click();
  const result = await run;
  assert.equal(result.outcome, 'incomplete');
  assert.equal(result.reason, 'insufficient-vowels');
  assert.equal(analyzer.events.length, 0, 'the ceiling search must not run on too little audio');
});

// A vowel-set run, driven the way the tests above drive it. Returns the analyzer's event log.
async function runVowelSetWith(analyzer) {
  const { wizard, els } = vowelSetup();
  const origSetStep = wizard._setStep.bind(wizard);
  wizard._setStep = (title, desc, pct) => {
    if (typeof title === 'string' && title.startsWith('Your range')) analyzer.beginPosture();
    return origSetStep(title, desc, pct);
  };
  const run = wizard.runVowelSetCalibration(analyzer);
  els.calNextBtn.click();
  return run;
}

test('the measured across-vowel excursion reaches applyVowelSetCalibration', async () => {
  // The span needs this number or it rails on the speaker's own vowels — see
  // RESONANCE_ACROSS_VOWEL_HALF_EXCURSION in resonance-metric.js. It comes from the vowel-set
  // holds the wizard has already captured, so this pins that it is measured and passed through.
  const analyzer = scriptedAnalyzer({ vowelExcursion: 0.145 });
  const result = await runVowelSetWith(analyzer);
  assert.equal(result.outcome, 'completed', `outcome was ${result.outcome}/${result.reason}`);
  const apply = analyzer.events.find((e) => e.kind === 'apply');
  assert.ok(Math.abs(apply.args.vowelExcursion - 0.145) < 1e-9,
    `vowelExcursion reached calibration as ${apply.args.vowelExcursion}`);
  // Measured AFTER the ceiling: measuring on a ceiling about to change measures the wrong analysis.
  const order = analyzer.events.map((e) => e.kind).filter((k) => k === 'ceiling' || k === 'excursion');
  assert.deepEqual(order, ['ceiling', 'excursion']);
  // The same holds' patterns, measured after the ceiling, each named by its prompt, reach the
  // profile.
  const patterns = analyzer.events.find((e) => e.kind === 'patterns');
  assert.ok(patterns, 'measureVowelSetPatterns was never called');
  assert.deepEqual(patterns.vowels, ['ə', 'i', 'u', 'æ', 'ɑ']);
  assert.ok(analyzer.events.indexOf(patterns) > analyzer.events.findIndex((e) => e.kind === 'ceiling'));
  assert.deepEqual(Object.keys(apply.args.vowelPatterns), ['ə', 'i', 'u', 'æ', 'ɑ']);
});

test('an analyzer without the excursion method still calibrates, and takes the published allowance', async () => {
  // The realistic degradation path: this measurement is one extra pass over audio already
  // captured, so losing it must never cost the user their calibration. `vowelExcursion: null`
  // makes spanFromPostures fall back to the published half-excursion — the population span's
  // own construction — rather than to no allowance at all, which is the bug being fixed.
  //
  // Only ONE degradation case is exercised here: each vowel-set run costs ~34 s of wall clock
  // (the wizard holds are real durations), and the null-result and throwing variants land on the
  // same branch. The branch itself is pinned cheaply in resonance-two-scale.test.mjs.
  const analyzer = scriptedAnalyzer();
  delete analyzer.measureVowelSetExcursion;
  const result = await runVowelSetWith(analyzer);
  assert.equal(result.outcome, 'completed', 'a missing method must degrade, not abort');
  assert.equal(analyzer.events.find((e) => e.kind === 'apply').args.vowelExcursion, null);
});

test('late cancellation rolls back the provisional LPC ceiling', async () => {
  const { wizard, els } = vowelSetup();
  const analyzer = scriptedAnalyzer();
  analyzer.lpcCeilingHz = 5500;
  analyzer.lpcCeilingSource = 'background';
  wizard._captureAudioSegment = async () => Array(80).fill(new Float32Array(8));
  wizard._capturePostureReadings = async () => {
    assert.equal(analyzer.lpcCeilingHz, 5000);
    wizard.isWizardLoopActive = false;
    return [];
  };
  const run = wizard.runVowelSetCalibration(analyzer);
  els.calNextBtn.click();
  assert.equal((await run).outcome, 'cancelled');
  assert.equal(analyzer.lpcCeilingHz, 5500);
  assert.equal(analyzer.lpcCeilingSource, 'background');
});

test('a stalled worklet cannot supply duplicate calibration observations', async () => {
  const { wizard } = vowelSetup();
  const analyzer = scriptedAnalyzer();
  analyzer.capture = {};
  analyzer.captureStats = { endSample: 4096 };
  analyzer.update = () => { analyzer.captureStats.endSample = 4896; };
  wizard.isWizardLoopActive = true;
  wizard._show();
  const windows = await wizard._captureAudioSegment(analyzer, {
    title: 'Test', instruction: 'Hold', progressBase: 0, progressSpan: 10, holdSecs: 0.2,
  });
  assert.equal(windows.length, 1);
});

test('self-paced setup waits at a prompt, retries a missed vowel and can be closed from the screen', async () => {
  const { wizard, els } = vowelSetup({ automatic: false });
  const analyzer = scriptedAnalyzer();
  let polls = 0;
  analyzer.lastPitch = 0;
  analyzer.update = () => { polls++; };
  const run = wizard.runVowelSetCalibration(analyzer);
  els.calNextBtn.click();
  await waitFor(() => els.calNextBtn.textContent === 'Start vowel');
  assert.equal(polls, 0, 'the hold cannot begin before the user starts it');
  els.calNextBtn.click();
  await waitFor(() => els.calNextBtn.textContent === 'Try again');
  assert.ok(polls > 0);
  assert.match(els.calStepTitle.textContent, /1 of 5/);
  assert.equal(els.calSkipBtn.textContent, 'Skip vowel');
  analyzer.lastPitch = 180;
  els.calNextBtn.click();
  await waitFor(() => els.calStepTitle.textContent.includes('2 of 5'));
  els.calCloseBtn.click();
  assert.equal((await run).outcome, 'cancelled');
  assert.equal(analyzer.events.length, 0);
});

test('overload, silence, paused audio and pre-prompt samples cannot enter the vowel set', async () => {
  const { wizard } = vowelSetup();
  const analyzer = scriptedAnalyzer();
  wizard.isWizardLoopActive = true;
  wizard._show(true);
  analyzer.audioCtx = { currentTime: 1, sampleRate: 100, state: 'running' };
  analyzer.capture = {};
  analyzer.captureStats = { endSample: 98 };
  analyzer.update = () => {
    const frame = Math.floor(wizard._time() / 60) + 1;
    analyzer.captureStats.endSample = 98 + frame * 3;
    analyzer.timeDomainData.fill(frame);
    analyzer.inputClipped = frame === 4;
    analyzer.lastPitch = frame === 5 ? 0 : 155;
    analyzer.audioCtx.state = frame === 6 ? 'suspended' : 'running';
  };
  const frames = await wizard._captureAudioSegment(analyzer, { holdSecs: .5, progressBase: 0, progressSpan: 5 });
  assert.ok(frames.length > 5);
  assert.equal(frames[0][0], 7);
  assert.notEqual(frames[0].buffer, frames[1].buffer);
});

test('the short voice check cannot pass on a frozen audio callback even with a confident last pitch', async () => {
  const { wizard, els } = buildWizard();
  const a = heldVowelAnalyzer();
  a.capture = {};
  a.captureStats = { endSample: 4096 };
  const run = wizard.run(a);
  els.calNextBtn.click();
  await waitFor(() => els.calStepTitle.textContent.includes('Room Check ✓'));
  els.calNextBtn.click();
  await waitFor(() => /can.t hear you yet/.test(els.calStepDesc.textContent), 3500);
  assert.equal(els.calNextBtn.style.display, 'none');
  els.calSkipBtn.click();
  assert.equal((await run).outcome, 'partial');
});

// ===== The quick room check: talking during it is never accepted silently =====================

const waitFor = async (cond, ms = 8000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting for the wizard');
    await new Promise((r) => setTimeout(r, 20));
  }
};

// An analyzer whose room checks report "talking" for the first `talkingChecks` attempts.
function roomAnalyzer(talkingChecks) {
  return {
    noiseCalibrationDuration: 0.01,
    isCalibrated: false,
    noiseCalibrationSpeechSuspected: false,
    checks: 0,
    resets: 0,
    metrics: { vowel: 0.5, energy: 0.2 },
    update() {
      if (this.isCalibrated) return;
      this.isCalibrated = true;
      this.checks++;
      this.noiseCalibrationSpeechSuspected = this.checks <= talkingChecks;
    },
    resetCalibration() { this.resets++; this.isCalibrated = false; this.noiseCalibrationSpeechSuspected = false; },
  };
}

test('a room check that heard talking asks to listen again, and a quiet retry carries on', async () => {
  const { wizard, els } = buildWizard();
  const analyzer = roomAnalyzer(1);
  const run = wizard.run(analyzer);
  els.calNextBtn.click(); // Calibrate
  await waitFor(() => els.calStepTitle.textContent.includes('talking'));
  assert.equal(els.calNextBtn.textContent, 'Listen again');
  els.calNextBtn.click();
  await waitFor(() => els.calStepTitle.textContent.includes('Room Check ✓'));
  assert.equal(analyzer.resets, 1, 'a retry must start a fresh calibration');
  assert.equal(analyzer.checks, 2);
  assert.match(els.calStepDesc.textContent, /Room calibrated/);
  wizard.cancel();
  await run;
});

test('"Use it anyway" keeps the measurement but the wizard says it may include talking', async () => {
  const { wizard, els } = buildWizard();
  const analyzer = roomAnalyzer(5);
  const run = wizard.run(analyzer);
  els.calNextBtn.click();
  await waitFor(() => els.calStepTitle.textContent.includes('talking'));
  els.calSkipBtn.click(); // Use it anyway
  await waitFor(() => els.calStepTitle.textContent.includes('Room Check ✓'));
  assert.equal(analyzer.resets, 0);
  assert.match(els.calStepDesc.textContent, /may include talking/);
  wizard.cancel();
  await run;
});

test('the vowel step says when it cannot hear anyone, and does not report success', async () => {
  const { wizard, els } = buildWizard();
  const analyzer = roomAnalyzer(0);
  analyzer.metrics = { vowel: 0, energy: 0 }; // nobody is making a sound
  const run = wizard.run(analyzer);
  els.calNextBtn.click(); // Calibrate
  await waitFor(() => els.calStepTitle.textContent.includes('Room Check ✓'));
  els.calNextBtn.click(); // on to the vowel
  await waitFor(() => /can.t hear you yet/.test(els.calStepDesc.textContent), 4000);
  assert.match(els.calStepDesc.textContent, /"ahhh"/, 'the instruction stays on screen');
  await waitFor(() => /couldn.t hear a steady vowel/.test(els.calStepTitle.textContent), 15000);
  els.calNextBtn.click(); // Continue
  const result = await run;
  assert.equal(result.outcome, 'partial');
  assert.equal(result.reason, 'vowel-not-heard');
});

test('Escape settles the current calibration wait and removes both listeners', async () => {
  const { wizard, els } = buildWizard();
  const pending = wizard.run({});
  wizard.cancel();
  for (const btn of [els.calNextBtn, els.calSkipBtn]) {
    assert.equal(btn.listeners.get('click')?.length ?? 0, 0);
  }
  assert.equal((await pending).outcome, 'cancelled');
});

test('extended setup groups three rounds by vowel and drops the underlying evidence', async () => {
  const { wizard, els } = vowelSetup();
  els.extendedVowels = { checked: true };
  const analyzer = scriptedAnalyzer();
  const setStep = wizard._setStep.bind(wizard);
  wizard._setStep = (title, ...rest) => {
    if (title.startsWith('Your range')) analyzer.beginPosture();
    setStep(title, ...rest);
  };
  let evidence;
  analyzer.calibrateVowelsInSteps = async segments => {
    const ceiling = analyzer.calibrateLpcCeiling(segments);
    evidence = new Map(segments.map((seg, i) => [seg, Array(VOWEL_MIN_WINDOWS).fill(
      [300 + Math.floor(i / 5) * 10, 1200 + (i % 5) * 100, 2800, 3900])]));
    return { ceiling, evidence };
  };
  const run = wizard.runVowelSetCalibration(analyzer);
  els.calNextBtn.click();
  assert.equal((await run).outcome, 'completed');
  assert.equal(evidence.size, 0);
  const { entries } = analyzer.events.find(e => e.kind === 'apply').args.vowelBaseline;
  assert.deepEqual(Object.keys(entries), ['i', 'ɛ', 'ɑ', 'o', 'u']);
  for (const row of Object.values(entries)) {
    assert.equal(row.count, 3 * VOWEL_MIN_WINDOWS);
    assert.equal(row.logs[0], Math.log(310));
  }
  assert.equal(entries.u.logs[1], Math.log(1600));
});
