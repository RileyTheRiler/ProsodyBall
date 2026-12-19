import { bindVowelDrill, drawEnvelope } from './vowel-drill.js';
import { positionWord } from './resonance-display.js';
import { colorMode, meterColor, updateBallColor } from './voice-color.js';
import { ClipList } from './clips.js';
import { PitchDistribution, renderSummary } from './session-summary.js';
import { drawHistory, pitchAxis, sizeChart } from './meter-charts.js';
import {
  approach, baseRadius, canvasScale, drawGround,
  drawOrb, drawSky, frameBall, groundHeight,
  makeSky,
} from './voice-scene.js';
import { alertValue, measuredPitch, measuredResonance, LiveGuidance, roomCheckMessage, spokenReadings } from './live-feedback.js';
import { captureSuffix } from './audio-capture.js';
import { RecordingReview } from './recording-review.js';
import { isGuestSession, safeStorage } from './safe-storage.js';
import { setupGuestSession } from './guest-session.js';
import {
  getMicDiagnostics, ensureAudioContextRunning, clamp01, snrTier,
  pitchHzToLogPosition, summarizeVoiceCloud, voiceMapZoneFromRules, summarizeClipMetrics,
  LPC_DEFAULT_CEILING_HZ,
} from './dsp-utils.js';
import {
  RESONANCE_METRIC_VERSION, RESONANCE_POPULATION_SPAN, RESONANCE_PROFILE_KEY, resonanceControl,
  serializeResonanceProfile, parseResonanceProfile, migrateResonanceRules, resonanceSpanNotice,
  isReturningUser, RESONANCE_NOTICE_KEY,
} from './resonance-metric.js';
import { PRACTICE_PHRASES, practiceGoal, practicePrompt } from './phrase-coach.js';
import { GuidedPracticeView } from './guided-practice.js';
import { localFeedbackVoice } from './speech-feedback.js';
import { PerformanceMonitor } from './performance-monitor.js';
import { CalibrationWizard } from './calibration-wizard.js';
import { AnalysisClock } from './analysis-clock.js';
import { runCalibrationWithTimeout } from './calibration-runner.js';
import { BulbController } from './bulb-controller.js';
import { NecklaceController, HapticSrc } from './necklace-controller.js';
import { onCurrentScale, resetAlert, sustainedAlert, PracticeTargets } from './practice-targets.js';
import { VIBRATION_STORAGE_KEY, parseVibrationPreferences, serializeVibrationPreferences } from './vibration-preferences.js';
import { ModalFocusManager } from './ui-dialog-manager.js';
import { SettingsView, bindDisplaySettings, bindSettingsTransfer } from './settings-view.js';
import { SessionWakeLock, registerPwa } from './pwa.js';
import {
  RECORDING_LIMITS, RecordingAttempt, RecordingObjectUrlPool, startEncoding,
  fileRecordingStream, monoWav, recordingCapacity, retainedAudioBytes,
  retainedMetricSamples,
} from './recording-lifecycle.js';
import { DafEngine } from './daf-engine.js';
import { receivePhone } from './phone-link.js';
import { PhonePairing } from './phone-pairing.js';
import { Teleprompter } from './teleprompter.js';
import { DelayPanel } from './delay-panel.js';
import { VoiceAnalyzer } from './voice-analyzer.js';
import { SessionController } from './session-controller.js';
export { VoiceAnalyzer };

const CALIBRATION_HANG_GUARD_MS = 120000; // see the runCalibrationWithTimeout call in startGame
// Presentation ramps for the "no reading" state (§5 Phase 4). Both in SECONDS, integrated
// against the real frame interval. The fade-out is deliberately shorter than the shortest
// measured suppression run on the Rainbow Passage (3 frames = 100 ms at the live rate), so
// every real decline completes the transition; the fade-in is faster still, so a reading that
// comes back is not held behind an animation.
const RESONANCE_FADE_OUT_SEC = 0.09;
const RESONANCE_FADE_IN_SEC = 0.06;
const MAX_SPARKLES = 100;                // Maximum sparkle particles in ball mode


function escapeHtml(text) {
  if (!text) return text;
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// ============================================================
// PARTICLE — uses RGB for proper alpha rendering
// ============================================================
class Particle {
  constructor(x, y, r, g, b, vx, vy, life, size) {
    this.x = x; this.y = y;
    this.r = r; this.g = g; this.b = b;
    this.vx = vx; this.vy = vy;
    this.life = life; this.maxLife = life;
    this.size = size;
  }
  update(dt) {
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.vy += 120 * dt;
    this.life -= dt;
  }
  draw(ctx) {
    const alpha = Math.max(0, this.life / this.maxLife) * 0.8;
    ctx.fillStyle = `rgba(${this.r},${this.g},${this.b},${alpha})`;
    ctx.beginPath();
    ctx.arc(this.x, this.y, this.size * (this.life / this.maxLife), 0, Math.PI * 2);
    ctx.fill();
  }
}

// ============================================================
// MAIN GAME
// ============================================================
export class VoxBallGame extends SessionController {
  constructor() {
    super();
    this.canvas = document.getElementById('gameCanvas');
    this.ctx = this.canvas.getContext('2d');
    this.analyzer = new VoiceAnalyzer();
    this.analyzer.onMeasurement = (dt, end) => this._accumulateMeasurement(dt, end);
    this.analysisClock = new AnalysisClock();
    this.isRunning = false;
    this._isStarting = false; // guard for startGame/stopGame race
    this.lastTime = 0;
    this._disposables = []; // cleanup callbacks for listeners/observers
    this._pendingTimeouts = []; // track setTimeout IDs for cleanup
    this.dialogManager = new ModalFocusManager({ root: document.getElementById('app') });
    this.wakeLock = new SessionWakeLock();
    this._disposables.push(() => this.wakeLock.destroy());

    // FIX: Store ball color as HSL components for proper HSLA compositing
    this.ballHue = 275;
    this.ballSat = 70;
    this.ballLit = 55;

    this.ball = {
      x: 0, y: 0, vy: 0,
      radius: 22, baseRadius: 22, targetRadius: 22,
      squash: 1, onGround: true
    };

    this.groundY = 0;
    this.scrollX = 0;
    this.scrollSpeed = 120;
    this.targetScrollSpeed = 120;
    this.cameraY = 0;
    this.cameraZoom = 1.4;  // current zoom level
    this.targetZoom = 1.4;
    this.userZoomMultiplier = 1; // manual zoom in/out, applied on top of the dynamic zoom
    this.prosodyScore = 0;  // smoothed composite prosody signal (0=monotone, 1=expressive)
    this.particles = [];
    this.trailPoints = [];
    this.sparkles = [];
    this.colorblindMode = false;
    this.colorMode = colorMode(safeStorage.getItem('vox:colorMode'));
    // Outputs can change between sessions. Always start monitoring muted.
    this.dafEnabled = false;
    const delay = Number(safeStorage.getItem('vox:daf:delayMs') ?? 75);
    this.dafDelayMs = Number.isFinite(delay) ? Math.max(0, Math.min(200, Math.round(delay / 5) * 5)) : 75;
    // Default OFF so DAF plays back the full raw voice band instead of cutting bass.
    this.dafBassFilter = safeStorage.getItem('vox:daf:bassFilter') === 'true';
    // Optional voice-only measurement gate; see speech-gate.js. Default off.
    this.speechGateEnabled = safeStorage.getItem('vox:speechGate') === 'true';
    // '' means system default. Only honoured where setSinkId exists.
    this.dafOutputDeviceId = safeStorage.getItem('vox:daf:outputDeviceId') || '';
    // Native Web Audio delay line; see daf-engine.js for why it is not a JS buffer loop.
    this.daf = new DafEngine({ delayMs: this.dafDelayMs, bassFilter: this.dafBassFilter });
    this.goalMode = practiceGoal(safeStorage.getItem('vox:goalMode'));
    this.gameMode = 'ball';

    // Recording
    this.isRecording = false;
    this._recInterval = null;
    this._recSampleRate = 48000;
    this._mediaRecorder = null;
    this._recordingGeneration = 0;
    this._recordingAttempt = null;
    this._recordingFinalizePromise = null;
    this._recStopTimer = null;
    this._recDurationTimer = null;
    this._recordingLimitStopRequested = false;
    this._recordingUrls = new RecordingObjectUrlPool();
    this._playbackGeneration = 0;
    this._recordingListenerCount = 0;
    this.recordings = []; // bounded, memory-only { id, blob, duration, timestamp, name, ... }
    this.recordingStartTime = 0;
    this.currentPlayback = null;
    this.currentSpeech = null; // in-flight SpeechSynthesisUtterance for the practice results "Hear feedback" button

    // Guided phrase practice flow state; stage: 'prompt' (read & record) | 'results' (review take)
    this.practice = { active: false, index: 0, stage: 'prompt', takeId: null };

    this.stars = [];

    // Restore the active calibration before matching saved alert coordinates.
    // Otherwise a reload compares personal limits to the default range.
    const profile = parseResonanceProfile(safeStorage.getItem(RESONANCE_PROFILE_KEY));
    this.resonanceProfileStatus = profile.reason;
    if (profile.profile) this.analyzer.applyResonanceProfile(profile.profile);

    // ====== VIBRATION ALERT STATE ======
    this.vibration = {
      enabled: false,
      rules: [],
      nextId: 1,
      shakeTimer: 0,
      hasHaptic: typeof navigator !== 'undefined' && 'vibrate' in navigator,
      globalCooldown: 0,
      flashAlpha: 0,       // on-canvas alert flash opacity
      flashMetric: '',     // which metric tripped (for display)
    };
    try {
      const savedVibration = parseVibrationPreferences(safeStorage.getItem(VIBRATION_STORAGE_KEY));
      this.vibration.enabled = savedVibration.enabled;
      // §3.5's migration, run on the way in rather than at the fire path, so a rule is never in
      // memory in a state where a later code path might read it as current. Every resonance
      // rule that predates the metric split comes back SUSPENDED with its threshold intact;
      // `resonanceRulesNeedingReprompt` is what the settings panel shows the user.
      const migration = migrateResonanceRules(savedVibration.rules, { spanId: this.analyzer.resonanceSpanId });
      this.vibration.rules = migration.rules;
      this.vibration.nextId = savedVibration.nextId;
      this.resonanceRulesNeedingReprompt = migration.needsReprompt;
      // Persist the migration immediately. Leaving it in memory only would re-run it on every
      // load, which is harmless, but it would also mean the exported settings bundle still
      // carried unversioned rules — and that bundle is how a rule reaches a second device.
      if (migration.migrated > 0) {
        safeStorage.setItem(VIBRATION_STORAGE_KEY, serializeVibrationPreferences(this.vibration));
      }
    } catch {
      // Storage can be unavailable in private/embedded contexts; defaults remain usable.
    }

    // §3.5's re-prompt, for the SPAN. `migrateResonanceRules` above already does this for
    // haptic thresholds; the span itself had no such path, and a user found the hole: v1 learned
    // a personal range AUTOMATICALLY after ~6 s of voicing, every session, with nothing to opt
    // into. Phase 4 replaced that with a calibration that must be run deliberately and offered
    // no migration, so anyone who simply updated landed on the population span — which squeezes
    // a mid-transition voice into its bottom third and reads 0 below it — and was told only by a
    // passive status line. The measurement is right in that state; nobody had said it changed.
    //
    // v1's learned range was never persisted (it lived in memory and died with the tab), so
    // there is nothing to convert. The remedy is a one-time calibration, and this asks for it.
    this.resonanceSpanNotice = null;
    this.resonanceSpanNoticeDismissed = false;
    try {
      const keys = [];
      for (let i = 0; i < safeStorage.length; i++) keys.push(safeStorage.key(i));
      this.resonanceSpanNotice = resonanceSpanNotice({
        profileStatus: this.resonanceProfileStatus,
        returningUser: isReturningUser(keys),
        acknowledged: safeStorage.getItem(RESONANCE_NOTICE_KEY) === '1',
      });
    } catch {
      // No storage means no evidence the app was used before, so no notice. A first run in a
      // private window is exactly the case that must not be nagged.
    }

    // ====== ACCESSIBILITY ======
    this.userMotionPreference = safeStorage.getItem('vox:motionPreference') || 'auto';
    this.micInputPreferences = {
      deviceId: safeStorage.getItem('vox:micDeviceId') || 'default',
      // Default OFF: phones route echo cancellation / noise suppression / AGC through a
      // telephony-style voice processing pipeline that band-limits the signal (cutting
      // both low and high frequencies), which is what makes captured/played-back voice
      // sound duller and "deeper" than the raw mic input.
      echoCancellation: safeStorage.getItem('vox:echoCancellation') === 'true',
      noiseSuppression: safeStorage.getItem('vox:noiseSuppression') === 'true',
      autoGainControl: safeStorage.getItem('vox:autoGainControl') === 'true',
    };
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.baseParticleScale = 1;
    this.particleScale = 1;
    this.dynamicQualityScale = 1;
    this._applyMotionPreferences();
    const motionMql = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onMotionChange = (e) => {
      this.reducedMotion = e.matches;
      this._applyMotionPreferences();
    };
    motionMql.addEventListener('change', onMotionChange);
    this._disposables.push(() => motionMql.removeEventListener('change', onMotionChange));

    // ====== RUNTIME TOOLS ======
    this.perfMonitor = new PerformanceMonitor({ panelId: 'perfPanel' });
    this.calibrationWizard = new CalibrationWizard({ focusManager: this.dialogManager });
    this.bulbController = new BulbController({ swatchId: 'bulbSimSwatch', statusId: 'bulbStatus' });
    this.necklaceController = new NecklaceController({ onStatus: (s) => this._onNecklaceStatus(s) });
    this._skippedRoomKey = null;
    this._roomCalibration = null; // { key, snap }: the last measured room, per input
    this.liveGuidance = new LiveGuidance();
    // Reliability presentation (Layer B; see docs/DSP_CONTRACT.md): a render-side EMA of
    // the analyzer's snrConfidence drives ball vividness so the user can tell whether
    // they're changing their voice or just their room. Starts trusted so nothing flashes.
    this.trustVividness = 1;
    this._lowTrustSecs = 0; // sustained red-tier time; gates the calm text nudge
    this.pitchGridStrength = 'strong';
    this.metricHighlightTimers = { bounce: 0, tempo: 0, vowel: 0, articulation: 0, syllable: 0 };
    this.metricExtremeLatch = { bounce: false, tempo: false, vowel: false, articulation: false, syllable: false };

    // ====== EXPANDED METRICS STATE ======
    this.metersExpanded = false;
    this.metricPopupOpen = null; // null or metric key string
    this._metricHistory = []; // last ten seconds, sampled on the analysis clock
    this._lastChartPaint = -Infinity;
    this._vowelPlotPoints = []; // {x, y} for F1/F2 scatter
    this._vowelPlotMax = 80;

    // ====== VOICE MAP (pitch × resonance constellation) ======
    // Recent paired measurements. Color follows resonance position only.
    this._voiceMapPoints = [];
    this._voiceMapMax = 900;      // ≈90 s of confident voicing at 10 samples/s
    this._voiceMapLastPush = 0;
    this._voiceMapStats = null;   // throttled summarizeVoiceCloud output
    this._voiceMapStatsAt = 0;

    // ====== WHAT THE USER SEES WHEN THERE IS NO READING (§5 Phase 4, §6) ======
    //
    // v1 always had a number, because it was an EMA that could not be absent. v2 can be, and
    // 11.4% of clean read speech is suppressed at the app's live rate. The brief in front of
    // this phase called that "a ring that blinks out for one frame in nine". MEASURED, IT IS
    // NOT: on the Rainbow Passage those 21 frames are THREE runs, of 3, 4 and 14 frames
    // (100 ms, 133 ms, 467 ms), and not one is a singleton. At 60 fps it is two runs, of 1 and
    // 13 frames. The app does not flicker — it declines in contiguous stretches, which is what
    // pool warm-up and the pauses between phrases actually are.
    //
    // That measurement is what sets the design. A stretch of 100 ms or more is long enough to
    // be read as a state, so the ring gets a state: it relaxes into a NEUTRAL LISTENING RING
    // that encodes nothing — fixed radius, no hue travel, no width travel — and comes back when
    // there is something to show.
    //
    // Two rules make this honest rather than a cover-up:
    //   - Live numbers blank on a missing measurement. Timed averages retain valid
    //     readings only for the selected window.
    //   - The RING cross-fades, over a ramp SHORTER THAN THE SHORTEST MEASURED DECLINE, so
    //     every real one completes the transition. For at most RESONANCE_FADE_OUT_SEC the ring
    //     is still partly where the last reading put it. That is stated rather than hidden: it
    //     is the difference between a ring that relaxes and a ring that cuts out, and a cut
    //     reads as a fault in the app rather than as an absence of signal.
    //
    // The ramps are in SECONDS and integrated against the real frame interval, not per-frame
    // coefficients — the frame-rate fidelity defect DSP_CONTRACT documents and Phase 3
    // reproduced once already.
    this._resPresence = 0;        // 0 = neutral listening ring, 1 = a reading
    this._resDisplayValue = null; // last CONTROL value; null until the first ever reading
    this._lastBulbResonance = null;

    // ====== WINDOWED-AVERAGE READOUTS ======
    // Numeric readouts for pitch/resonance/attack/weight show a rolling time-window average
    // (calmer + more useful for voice training) instead of a jittery per-frame value. The live
    // bars/orbs/graphs stay instantaneous. Buffers are TIME-stamped and fed every frame.
    this._avgWindowSecs = 3.0;        // selectable window length; 0 ⇒ "Live" (instantaneous)
    this._avgWindowMaxSecs = 10;      // retain up to this much history so window switches are instant
    this._avgRefreshSecs = 0.25;       // throttle: only recompute the displayed number this often
    this._avgBuffers = { pitch: [], resonance: [], attack: [], weight: [] };
    this._avgCache = {};              // last computed summary per metric (or null)
    this._avgLastRefresh = -Infinity;         // performance.now()/1000 of last cache recompute
    this._avgFrame = 0;             // analysis sequence, independent of display refresh
    this._avgLastFrameId = -1;
    // Per-metric display modes (mirrors the Resonance method selector the user likes)
    this.pitchDisplayMode = 'hz';     // 'hz' | 'note' | 'range'
    this.weightMode = 'tilt';         // 'tilt' | 'h1h2'
    this.attackMode = 'combined';     // 'combined' | 'rise' | 'abrupt'

    this.resize();
    const onResize = () => this.resize();
    window.addEventListener('resize', onResize);
    this._disposables.push(() => window.removeEventListener('resize', onResize));
    // The actual stage also changes when the header wraps or meters
    // expand, with no corresponding window resize on many phones.
    if (typeof ResizeObserver === 'function') {
      const stageObserver = new ResizeObserver(([{ contentRect }]) => {
        if (contentRect.width !== this.width || contentRect.height !== this.height) this.resize();
      });
      stageObserver.observe(this.canvas.parentElement);
      this._disposables.push(() => stageObserver.disconnect());
    }
    this.setupUI();
    setupGuestSession(this);
    this._setupInfoPopups();
  }



  /** Show/hide info-popup tooltips via JS (CSS-only approach was unreliable) */
  _setupInfoPopups() {
    document.querySelectorAll('.info-wrapper').forEach(wrapper => {
      const popup = wrapper.querySelector('.info-popup');
      const trigger = wrapper.querySelector('.info-trigger');
      if (!popup || !trigger) return;

      const show = () => {
        popup.removeAttribute('hidden');
        popup.style.display = '';
        popup.style.opacity = '1';
        popup.style.visibility = 'visible';
        popup.style.pointerEvents = 'auto';
      };
      const hide = () => {
        popup.style.display = 'none';
        popup.style.opacity = '0';
        popup.style.visibility = 'hidden';
        popup.style.pointerEvents = 'none';
        popup.setAttribute('hidden', '');
      };

      wrapper.addEventListener('mouseenter', show);
      wrapper.addEventListener('mouseleave', hide);
      trigger.addEventListener('focus', show);
      trigger.addEventListener('blur', hide);
    });
  }

  _applyMotionPreferences() {
    const lowMotion = this.userMotionPreference === 'low' || (this.userMotionPreference === 'auto' && this.reducedMotion);
    this.lowMotion = lowMotion;
    this.baseParticleScale = lowMotion ? 0 : 1;
    if (lowMotion) {
      this.particles.length = this.sparkles.length = this.trailPoints.length = 0;
      this._gameArea?.classList.remove('vib-shake');
    }
    this.particleScale = this.baseParticleScale * this.dynamicQualityScale;
    document.body.classList.toggle('low-motion', lowMotion);
  }

  resize() {
    const { width, height } = this.canvas.parentElement.getBoundingClientRect();
    const dpr = canvasScale(width, height, window.devicePixelRatio);
    if (this.width === width && this.height === height && this._scale === dpr) return;
    const oldHeight = this.height;
    const altitude = oldHeight && this.isRunning
      ? Math.max(0, (this.getGroundHeight(this.scrollX + this.ball.x) - this.ball.y - this.ball.radius) / oldHeight)
      : 0;
    this.width = width;
    this.height = height;
    this._scale = dpr;
    this.canvas.parentElement.classList?.toggle('short-stage', height < 116);
    this.canvas.parentElement.classList?.toggle('tiny-stage', height < 54);
    this.canvas.width = Math.max(1, Math.round(width * dpr));
    this.canvas.height = Math.max(1, Math.round(height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.groundY = height * 0.73;
    this.ball.x = width * 0.45;
    const radius = baseRadius(width, height);
    this.ball.radius *= radius / this.ball.baseRadius;
    this.ball.baseRadius = radius;
    this.ball.y = this.getGroundHeight(this.scrollX + this.ball.x) - this.ball.radius - altitude * height;
    if (oldHeight) {
      this.cameraY *= height / oldHeight;
      this.ball.vy *= height / oldHeight;
    }
    this.stars = makeSky(width, height);
    this.trailPoints.length = 0;
    this.sparkles.length = 0;
    this.particles.length = 0;
    this._frameCamera(0);
    if (this.metersExpanded) this._sizeExpandedCanvases();
    if (this.metricPopupOpen) this._sizePopupCanvas();
  }

  _frameCamera(dt) {
    const view = frameBall(this, dt);
    this.cameraZoom = view.zoom;
    this.cameraY = view.cameraY;
  }

  getGroundHeight(worldX) {
    return groundHeight(worldX, this.height);
  }

  getMeterColor(value) { return meterColor(value, this.colorblindMode); }

  getBallColor(alpha = 1, shade = 0) {
    const strength = this._colorStrength ?? 0;
    const modulation = this.stageMode === 'bounce' && !this.colorblindMode ? .6 + .4*this.prosodyScore : 1;
    return meterColor(this._colorPosition ?? .5, this.colorblindMode, alpha, strength * modulation, shade);
  }

  // ============================================
  // RECORDING
  // The browser encoder or the capture worklet owns the audio clock.
  // A display-timed analyzer can contribute metrics, never waveform samples.
  startRecording() {
    const a = this.analyzer;
    if (!a.audioCtx || this.isRecording || this._recordingFinalizePromise
        || this.review?.active || this.calibrationWizard?.isWizardLoopActive) return false;
    this.stopPlayback();
    const capacity = recordingCapacity(this.recordings);
    if (!capacity.ok) {
      const message = capacity.reason === 'clip-count'
        ? `Recording limit reached (${RECORDING_LIMITS.maxSavedRecordings} clips). Download and delete a clip before recording again.`
        : `Recording memory limit reached (${Math.round(RECORDING_LIMITS.maxRetainedAudioBytes / 1024 / 1024)} MB). Download and delete a clip before recording again.`;
      this._notifyRecording(message);
      return false;
    }

    const token = ++this._recordingGeneration;
    const startedAtMs = performance.now();
    const attempt = new RecordingAttempt({
      id: token,
      startedAtMs,
      retainedBytes: capacity.bytes,
    });
    // Done, Stop, Home, shortcuts and capture limits all finalize this same take.
    attempt.phraseDef = this.practice?.active && this.practice.stage === 'prompt'
      ? practicePrompt(this.practice) : null;
    attempt.goalMode = this.goalMode;
    // A later calibration must not silently reinterpret a saved take.
    attempt.reviewSettings = {
      ceilingHz: a.lpcCeilingHz || LPC_DEFAULT_CEILING_HZ,
      span: {
        ...(a.resonanceSpan || RESONANCE_POPULATION_SPAN),
        spanId: a.resonanceSpanId || RESONANCE_POPULATION_SPAN.spanId,
      },
    };
    this._recordingAttempt = attempt;
    this._recordingLimitStopRequested = false;
    try {
      this._recSampleRate = a.audioCtx.sampleRate;
      if (!a.stream && !a.capture && a.audioElement) {
        attempt.fileOutput = fileRecordingStream(a.source, a.audioCtx);
      }
      this._mediaRecorder = startEncoding(a.stream || attempt.fileOutput?.stream, {
        chunk: event => {
          if (!attempt.accepts(token)) return;
          if (attempt.addEncodedChunk(token, event.data)) this._requestRecordingLimitStop('memory', token);
        },
        end: () => {
          if (!attempt.accepts(token) || !this.isRecording) return;
          // The last track can end before the input's ended listener runs.
          attempt.encoderEnded = true;
          this._requestRecordingLimitStop('gap', token);
        },
        error: () => {
          if (!attempt.accepts(token)) return;
          this.cancelRecording('recorder-error');
          this._notifyRecording('Recording stopped because the browser recorder failed. No clip was saved.');
        },
      });
      attempt.encoded = !!this._mediaRecorder;
      if (!attempt.encoded && !a.capture) {
        this.cancelRecording('no-capture');
        this._notifyRecording('This browser can’t capture a continuous recording here. You can still use live feedback or review a file.');
        return false;
      }
      this.recordingStartTime = startedAtMs;
      this.isRecording = true;

      const sampleStart = Math.round(a.audioCtx.currentTime * this._recSampleRate);
      let previousEnd = sampleStart;
      const interrupted = () => {
        if (!attempt.accepts(token)) return;
        // Keep the usable prefix. Never join material across missing samples.
        this._requestRecordingLimitStop('gap', token);
      };
      const collect = (data, nowMs, measured = true) => {
        if (!this.isRecording || !attempt.accepts(token)) return;
        if (!attempt.encoded) {
          // Preserve the raw waveform like MediaRecorder. Speech gating belongs to metrics.
          if (attempt.addPcmFrame(token, data)) this._requestRecordingLimitStop('memory', token);
        }

        // Snapshot live analysis so the clip can carry review metrics. The attempt owns
        // and rate-limits this array independently of the audio sample rate.
        if (measured) attempt.addMetric(token, nowMs, {
          hz: measuredPitch(a),
          conf: a.pitchConfidence,
          voiced: measuredPitch(a) != null,
          res: measuredResonance(a),
          resMetricVersion: RESONANCE_METRIC_VERSION,
          prosody: this.prosodyScore,
        });
        if (attempt.durationLimitReached(nowMs)) this._requestRecordingLimitStop('duration', token);
      };
      if (a.capture) {
        const capture = a.capture;
        capture.onGap = interrupted;
        capture.onFrame = (window, end, measured = true) => {
          if (!attempt.accepts(token) || !this.isRecording) return;
          const data = captureSuffix(window, previousEnd, end);
          if (data === null) {
            // A busy main thread can miss analysis packets while the
            // browser still records the microphone on a separate path.
            // A PCM recording depends on these packets and must stop.
            const recording = attempt.encoded && this._mediaRecorder?.state === 'recording' &&
              a.audioCtx?.state === 'running' && a.stream?.active &&
              a.stream.getAudioTracks?.().some(t => t.readyState === 'live' && t.enabled && !t.muted);
            if (!recording) { interrupted(); return; }
          } else if (!data.length) return;
          if (!measured || !data || data.length > 4096) attempt.liveAnalysisGap = true;
          previousEnd = end;
          collect(data, startedAtMs + 1000 * (end - sampleStart) / this._recSampleRate, measured);
        };
        this._detachCapture = () => {
          capture.onFrame = capture.onGap = null;
          if (!attempt.encoded) capture.setPcmRecording?.(null);
          this._detachCapture = null;
        };
        if (!attempt.encoded) capture.setPcmRecording?.(token);
      } else {
        this._recInterval = setInterval(() => collect(null, performance.now()),
          1000 / RECORDING_LIMITS.metricSamplesPerSecond);
      }
      this._recDurationTimer = setTimeout(
        () => this._requestRecordingLimitStop('duration', token),
        RECORDING_LIMITS.maxDurationMs,
      );

      a.resetResonanceEvidence?.();
      return true;
    } catch (e) {
      console.error('Recording failed:', e);
      this.cancelRecording('start-failure');
      this._notifyRecording('Recording could not start. No clip was saved.');
      return false;
    }
  }

  _notifyRecording(message, tone = 'error') {
    if (this._showRecordingStatus) {
      this._showRecordingStatus(message, { tone, autoHideMs: tone === 'info' ? 7000 : 0 });
    } else {
      console.warn(message);
    }
  }

  _requestRecordingLimitStop(reason, token) {
    if (this._recordingLimitStopRequested || !this._recordingAttempt?.accepts(token)) return;
    this._recordingLimitStopRequested = true;
    if (reason === 'gap') this._recordingAttempt.interrupted = true;
    queueMicrotask(async () => {
      if (!this._recordingAttempt?.accepts(token)) return;
      const practice = this.practice?.active && this._recordingAttempt.phraseDef;
      const saved = practice ? await this._practiceRecordToggle() : await this.stopRecording();
      if (!saved) {
        this._notifyRecording('Recording stopped. No clip was saved.');
        return;
      }
      if (reason === 'gap') {
        this._notifyRecording('Capture was interrupted. Recording stopped at the gap. Check Clips before retrying.');
        return;
      }
      const message = reason === 'duration'
        ? 'Recording reached the 10-minute limit and was saved.'
        : 'Recording reached its memory limit and was saved.';
      this._notifyRecording(message, 'info');
    });
  }

  stopRecording() {
    if (!this.isRecording) return this._recordingFinalizePromise || Promise.resolve(null);
    const attempt = this._recordingAttempt;
    if (!attempt) return Promise.resolve(null);
    const token = attempt.id;
    const stoppedAtMs = performance.now();
    this.isRecording = false;

    this._detachCapture?.();
    if (this._recInterval) {
      clearInterval(this._recInterval);
      this._recInterval = null;
    }
    if (this._recDurationTimer) clearTimeout(this._recDurationTimer);
    this._recDurationTimer = null;

    const finalizePromise = new Promise((resolve) => {
      let settled = false;
      const settle = (clip = null) => {
        if (settled) return;
        settled = true;
        if (this._recStopTimer) clearTimeout(this._recStopTimer);
        this._recStopTimer = null;
        const recorder = this._mediaRecorder;
        if (recorder) {
          recorder.ondataavailable = null;
          recorder.onstop = null;
          recorder.onerror = null;
        }
        attempt.fileOutput?.release();
        this._mediaRecorder = null;
        this._abortRecordingFinalize = null;
        if (this._recordingAttempt === attempt) this._recordingAttempt = null;
        this._recordingLimitStopRequested = false;
        this._updateVoiceRecBtn();
        resolve(clip);
      };

      const abort = () => {
        attempt.clear();
        settle();
      };
      // pagehide or an interrupted session can cancel during the recorder
      // flush. Removing event listeners alone would strand every awaiter.
      this._abortRecordingFinalize = abort;

      const finalize = (audioBlob, mimeType, resources) => {
        try {
          if (token !== this._recordingGeneration || !resources || !(audioBlob?.size > 0)) {
            abort();
            return;
          }
          const metricSamples = resources.metricSamples;
          // Summarize the metric snapshots into per-clip review stats (null = no usable voice)
          const metrics = summarizeClipMetrics(metricSamples);
          const { phraseDef, goalMode } = attempt;
          const phrase = phraseDef?.text ?? null;
          const label = phrase ? `Practice: “${phrase}”` : null;
          resources.metricSamples = [];

          const duration = !attempt.encoded
            ? resources.pcmChunks.reduce((n, chunk) => n + chunk.length, 0) / this._recSampleRate
            : (stoppedAtMs - attempt.startedAtMs) / 1000;
          const now = new Date();
          const ts = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
          const fileTs = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);

          // The Blob is the sole retained audio copy. Playback/export create short-lived
          // object URLs and release them when that consumer finishes.
          const clip = {
            id: `clip-${token}`,
            sessionId: this.session?.startTimeId,
            blob: audioBlob,
            duration,
            timestamp: ts,
            name: `vox-ball-${fileTs}`,
            mimeType,
            metrics,
            liveAnalysisGap: !!attempt.liveAnalysisGap,
            interrupted: !!attempt.interrupted,
            label,
            phrase,
            goalMode,
            reviewSettings: attempt.reviewSettings,
          };
          this.recordings.push(clip);
          this.updateRecordingsUI();
          settle(clip);
        } catch (e) {
          const msg = e && e.message ? e.message : String(e);
          console.error(`Recording save error (${e && e.name || 'Error'}): ${msg}`, e);
          abort();
        }
      };

      try {
        if (attempt.encoded && this._mediaRecorder) {
          const mr = this._mediaRecorder;
          mr.onstop = () => {
            const resources = attempt.detach(token);
            if (!resources || !resources.encodedChunks.length) { abort(); return; }
            const mimeType = resources.encodedChunks[0].type || mr.mimeType || 'audio/webm';
            finalize(new Blob(resources.encodedChunks, { type: mimeType }), mimeType, resources);
          };
          mr.onerror = (e) => {
            console.error('MediaRecorder error:', e && e.error ? e.error : e);
            abort();
            this._notifyRecording('Recording stopped because the browser recorder failed. No clip was saved.');
          };
          if (attempt.encoderEnded) mr.onstop();
          else {
            // Inactive can also mean the final data and stop events are queued.
            if (mr.state !== 'inactive') mr.stop();
            if (!settled) this._recStopTimer = setTimeout(abort, RECORDING_LIMITS.recorderStopTimeoutMs);
          }
        } else {
          const resources = attempt.detach(token);
          if (!resources || resources.pcmChunks.length === 0) { abort(); return; }
          finalize(this._encodeWAV(resources.pcmChunks, this._recSampleRate), 'audio/wav', resources);
        }
      } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        console.error(`Recording save error (${e && e.name || 'Error'}): ${msg}`, e);
        abort();
      }
    });
    this._recordingFinalizePromise = finalizePromise;
    return finalizePromise.finally(() => {
      if (this._recordingFinalizePromise === finalizePromise) {
        this._recordingFinalizePromise = null;
        this.clips?.update();
      }
    });
  }

  cancelRecording(reason = 'cancelled') {
    const attempt = this._recordingAttempt;
    ++this._recordingGeneration;
    this.isRecording = false;
    this._detachCapture?.();
    if (this._recInterval) clearInterval(this._recInterval);
    this._recInterval = null;
    if (this._recStopTimer) clearTimeout(this._recStopTimer);
    this._recStopTimer = null;
    if (this._recDurationTimer) clearTimeout(this._recDurationTimer);
    this._recDurationTimer = null;
    const recorder = this._mediaRecorder;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      try { if (recorder.state !== 'inactive') recorder.stop(); } catch (_) { /* already failed */ }
    }
    attempt?.fileOutput?.release();
    this._mediaRecorder = null;
    this._abortRecordingFinalize?.();
    attempt?.clear();
    this._recordingAttempt = null;
    this._recordingFinalizePromise = null;
    this._recordingLimitStopRequested = false;
    this._updateVoiceRecBtn();
    return reason;
  }

  // DAF (Delayed Auditory Feedback) is a native Web Audio delay line living in
  // daf-engine.js — see that file for why it is a DelayNode and not a JS
  // buffer loop. These wrappers just bind it to the analyzer's live graph.
  startDAF() { return this.delayPanel.start(); }
  stopDAF() { this.delayPanel.stop(); }
  get dafActive() { return this.daf.active; }

  _encodeWAV(chunks, sampleRate) {
    let sampleCount = 0;
    for (const chunk of chunks) sampleCount += chunk.length;
    const buffer = new ArrayBuffer(sampleCount * 2);
    const view = new DataView(buffer);

    // Copy the already-quantized frames directly. Keeping Int16 during capture halves
    // fallback retention and avoids a full merged Float32 allocation at stop.
    let p = 0;
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.length; i++) {
        view.setInt16(p, chunk[i], true);
        p += 2;
      }
    }

    return monoWav(buffer, sampleRate);
  }

  // Playback through speakers can generate a very convincing second
  // "performance" at the microphone. Keep it out of the session and
  // calibration, and pause delayed feedback for the whole review.
  _syncReviewAudio() {
    const a = this.analyzer;
    const pause = !!(this.review?.active || this.currentPlayback || this.currentSpeech ||
      (this.practice?.active && this.practice.stage !== 'prompt'));
    if (!this.isRunning || !a || pause === !!a.feedbackPaused) return;
    a.feedbackPaused = pause;
    document.getElementById('app')?.classList.toggle('listening-back', pause);
    if (pause) {
      this._feedbackPausedAt = performance.now();
      this._resumeDAF = this.dafEnabled;
      if (this._resumeDAF) this.stopDAF();
      this._pausedSource = a.audioElement && !a.audioElement.paused ? a.audioElement : null;
      this._pausedSource?.pause();
      this.drill?.cancel();
      a._invalidateInput('playback');
      a.speechGate.reset();
      for (const series of Object.values(this._avgBuffers)) series.length = 0;
      this._avgCache = {};
      this._avgLastRefresh = -Infinity;
      this._resDisplayValue = null;
      this._resPresence = 0;
      this.updateMeters();
      this._updateLiveGuidance(performance.now(), true);
      this.checkVibrationAlerts(0);
      this._updateVibLiveUI?.();
    } else {
      this.session.startTime += Math.max(0, performance.now() - this._feedbackPausedAt);
      if (this._resumeDAF && this.dafEnabled) this.startDAF();
      if (this._pausedSource && this._pausedSource === a.audioElement) {
        this._pausedSource.play().catch(() => this._notifyRecording('Couldn’t resume the audio file.'));
      }
      this._pausedSource = null;
      this.lastTime = performance.now();
      this.analysisClock.reset();
    }
  }

  _reviewClip(clip) {
    if (clip) this.review?.open({
      prepared: this.practiceView?.clip === clip ? this.practiceView.result : null,
      ...clip, name: 'Take ' + (this.recordings.indexOf(clip) + 1) + ' · ' + clip.timestamp,
    });
  }

  playRecording(index) {
    const rec = this.recordings[index];
    if (!rec || this.review?.active || this.isRecording || this.calibrationWizard?.isWizardLoopActive) return;
    this.stopPlayback();

    const audio = new Audio();
    audio.volume = 1.0;
    const url = this._recordingUrls.create(rec.blob, `playback:${rec.id}`);
    const playback = {
      token: ++this._playbackGeneration,
      audio,
      url,
      recordingId: rec.id,
      listeners: [],
    };
    this.currentPlayback = playback;
    this._syncReviewAudio();
    this._updateVoiceRecBtn();

    const on = (type, listener, options) => {
      audio.addEventListener(type, listener, options);
      playback.listeners.push([type, listener, options]);
      this._recordingListenerCount++;
    };
    on('timeupdate', () => {
      if (this.currentPlayback !== playback) return;
      const duration = Number.isFinite(audio.duration) ? audio.duration : rec.duration;
      const progress = duration > 0 ? Math.min(100, audio.currentTime / duration * 100) : 0;
      const currentIndex = this.recordings.findIndex((item) => item.id === playback.recordingId);
      const el = document.getElementById(`rec-progress-${currentIndex}`);
      if (el) el.style.width = progress + '%';
      if (this.practiceView?.clip === rec) this.practiceView.playback(audio.currentTime);
    });

    on('ended', () => {
      if (this.currentPlayback === playback) this._cleanupPlayback(playback);
    });

    on('error', (e) => {
      if (this.currentPlayback !== playback) return;
      const detail = audio.error ? `${audio.error.code}: ${audio.error.message}` : String(e);
      console.error(`Audio playback error: ${detail}`);
      this._cleanupPlayback(playback);
      this._notifyRecording('This browser couldn’t play that clip. You can still download it.');
    });

    // Initiate play during the user gesture, including on mobile Safari.
    audio.src = url;
    audio.play().catch(() => {
      if (this.currentPlayback !== playback) return;
      this._cleanupPlayback(playback);
      this._notifyRecording('Couldn’t start playback. Try playing the clip again.');
    });
  }

  stopPlayback() {
    this.stopSpeech(); // only one audio source (recorded clip or spoken feedback) plays at a time
    if (this.currentPlayback) this._cleanupPlayback(this.currentPlayback);
  }

  _cleanupPlayback(playback) {
    if (!playback) return;
    const { audio } = playback;
    for (const [type, listener, options] of playback.listeners.splice(0)) {
      audio.removeEventListener(type, listener, options);
      this._recordingListenerCount--;
    }
    audio.pause();
    audio.removeAttribute('src');
    audio.load(); // releases the browser's decoded/media pipeline before URL revocation
    this._recordingUrls.release(playback.url);
    const currentIndex = this.recordings.findIndex((item) => item.id === playback.recordingId);
    const oldProgress = document.getElementById(`rec-progress-${currentIndex}`);
    if (oldProgress) oldProgress.style.width = '0%';
    if (this.currentPlayback === playback) this.currentPlayback = null;
    if (this.practiceView?.clip?.id === playback.recordingId) this.practiceView.playback(null);
    this._syncReviewAudio();
    this._updateVoiceRecBtn();
  }

  // Speak a short summary of the practice results via the browser's built-in TTS.
  // Returns false (and does nothing) when speechSynthesis isn't available.
  speakPhraseSummary(text) {
    const voice = localFeedbackVoice(window.speechSynthesis);
    if (!voice || !window.SpeechSynthesisUtterance || this.isRecording || this.review?.active || !text) return false;
    this.stopPlayback(); // mutual exclusion with recorded-clip playback (also cancels prior speech)
    const utter = new SpeechSynthesisUtterance(text);
    utter.voice = voice;
    utter.lang = voice.lang;
    utter.onend = utter.onerror = () => {
      if (this.currentSpeech !== utter) return;
      this.currentSpeech = null;
      this._syncReviewAudio();
      this.practiceView?.updateSpeech();
    };
    this.currentSpeech = utter;
    this._syncReviewAudio();
    try { window.speechSynthesis.speak(utter); }
    catch { utter.onerror(); return false; }
    this.practiceView?.updateSpeech();
    return true;
  }

  stopSpeech() {
    if (this.currentSpeech) {
      this.currentSpeech = null;
      window.speechSynthesis.cancel();
      this._syncReviewAudio();
      this.practiceView?.updateSpeech();
    }
  }

  // Keep the always-visible top-bar Record/Play buttons in sync with recording + playback state.
  _updateVoiceRecBtn() {
    this.clips?.update();
    const legacyRecBtn = document.getElementById('recBtn');
    if (legacyRecBtn) {
      legacyRecBtn.classList.toggle('recording', !!this.isRecording);
      legacyRecBtn.setAttribute('aria-pressed', String(!!this.isRecording));
      const legacyLabel = legacyRecBtn.querySelector('.rec-label');
      if (legacyLabel) legacyLabel.textContent = this.isRecording ? 'Stop' : 'Rec';
    }
    const recBtn = document.getElementById('voiceRecBtn');
    if (recBtn) {
      recBtn.classList.toggle('recording', !!this.isRecording);
      recBtn.setAttribute('aria-pressed', String(!!this.isRecording));
      const label = recBtn.querySelector('.voice-rec-label');
      if (label) label.textContent = this.isRecording ? 'Done' : 'Record';
      recBtn.setAttribute('aria-label', this.isRecording ? 'Done recording' : 'Record your voice');
      recBtn.title = this.isRecording ? 'Done recording (R)' : 'Record your voice (R)';
    }
    const playBtn = document.getElementById('voicePlayBtn');
    if (playBtn) {
      const lastIdx = this.recordings.length - 1;
      const lastId = this.recordings[lastIdx]?.id;
      const playingLast = !!(this.currentPlayback && this.currentPlayback.recordingId === lastId);
      playBtn.disabled = lastIdx < 0 || this.isRecording;
      playBtn.classList.toggle('playing', playingLast);
      // Keep the practice panel's Record/Done button in sync however recording was toggled.
      if (this.practice?.active) this._renderPractice();
      const plabel = playBtn.querySelector('.voice-play-label');
      if (plabel) plabel.textContent = playingLast ? 'Stop' : 'Play';
      playBtn.title = playingLast ? 'Stop playback' : 'Play your last clip';
      playBtn.setAttribute('aria-label', playBtn.title);
    }
  }

  // Guided practice owns the prompt only until Done. The result always
  // comes from the recorded bytes, including when live tracking was quiet.
  startPractice() {
    if (this.isRecording || this._recordingFinalizePromise) {
      this._notifyRecording('Finish this recording before opening guided practice.', 'info');
      return;
    }
    if (this.analyzer.audioElement) {
      this._notifyRecording('Start with a microphone to record a guided exercise.', 'info');
      return;
    }
    this.stopPlayback();
    if (this.metersExpanded) document.getElementById('metersExpandToggle').click();
    this.practice = {
      active: true, index: 0, stage: VoxBallGame.hasChosenGoal() ? 'prompt' : 'goal',
      notice: null, takeId: null, custom: '', saving: false,
    };
    this._renderPractice();
  }

  async endPractice(openDrawer) {
    Object.assign(this.practice, { active: false, index: 0, stage: 'prompt', notice: null, takeId: null, custom: '' });
    this.practiceView?.close();
    this.stopPlayback();
    this._syncReviewAudio();
    if (this.isRecording && this._recordingAttempt?.phraseDef) await this.stopRecording();
    if (openDrawer && this.recordings.length > 0 && this.isRunning) {
      // Let the last practice click finish before the outside-click
      // handler sees a newly opened drawer.
      this._pendingTimeouts.push(setTimeout(() => {
        if (this.isRunning && !this.practice.active) document.getElementById('recordingsBtn')?.click();
      }, 0));
    }
  }

  // A new pairing can be a different device, room or processing path.
  // Anonymous local microphones share one calibration within the page.
  _roomCalibrationKey() {
    const a = this.analyzer;
    if (a.audioElement || a.isPhoneMic || !a.audioCtx) return null;
    return a.roomCalibrationInputKey() ?? `unidentified-input|${a.audioCtx.sampleRate}`;
  }

  static hasChosenGoal() {
    try {
      return safeStorage.getItem('vox:goalMode') != null;
    } catch {
      return true; // no storage: don't ask on every open
    }
  }

  _practiceChooseGoal(goal) {
    this.goalMode = practiceGoal(goal);
    safeStorage.setItem('vox:goalMode', this.goalMode);
    const select = document.getElementById('goalModeSelect');
    if (select) select.value = this.goalMode;
    if (this.practice.stage === 'goal') {
      Object.assign(this.practice, { stage: 'prompt', index: 0, custom: '', notice: null });
    }
    this._renderPractice();
  }

  async _practiceRecordToggle() {
    const state = this.practice;
    if (!state.active || state.stage !== 'prompt' || state.saving) return;
    let saved = null;
    if (this.isRecording) {
      state.saving = true;
      this._renderPractice();
      const rec = await this.stopRecording();
      state.saving = false;
      saved = rec;
      if (state !== this.practice || !state.active) return rec;
      if (rec?.phrase === practicePrompt(state).text && this.recordings.includes(rec)) {
        state.stage = 'results';
        state.notice = null;
        state.takeId = rec.id;
      } else {
        state.notice = !rec ? 'Take could not be saved. Please try again.'
          : 'Clip saved. Press Record to start this exercise.';
      }
    } else {
      state.notice = null;
      this.startRecording();
      this._updateVoiceRecBtn();
    }
    this._renderPractice();
    return saved;
  }

  _practiceRetry() {
    if (!this.practice.active || this.practice.stage !== 'results') return;
    this.stopPlayback();
    Object.assign(this.practice, { stage: 'prompt', takeId: null, notice: null });
    this._renderPractice();
  }

  async _practiceNext() {
    if (!this.practice.active || this.practice.stage !== 'results') return;
    if (this.practice.custom || this.practice.index + 1 >= PRACTICE_PHRASES.length) {
      await this.endPractice(true);
      return;
    }
    this.practice.index++;
    this._practiceRetry();
  }

  _practiceSkip() {
    const state = this.practice;
    if (!state.active || this.isRecording || state.saving || state.stage !== 'prompt') return;
    state.notice = null;
    if (state.index + 1 >= PRACTICE_PHRASES.length) {
      this.endPractice(true);
      return;
    }
    state.index++;
    this._renderPractice();
  }

  _renderPractice() {
    this.practiceView?.render();
    this._syncReviewAudio();
  }

  downloadRecording(index) {
    const rec = this.recordings[index];
    if (!rec) return;
    if (this._recordingUrls.snapshot().objectUrlTimers >= RECORDING_LIMITS.maxPendingDownloads) {
      this._notifyRecording('Several downloads are still starting. Wait a moment, then try again.', 'info');
      return;
    }
    const url = this._recordingUrls.create(rec.blob, `download:${rec.id}`);
    const a = document.createElement('a');
    try {
      a.href = url;
      a.download = `${rec.name}${this._extensionForMimeType(rec.mimeType)}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      // Revoking inside the click task races Safari/Firefox download hand-off. A short,
      // tracked grace period keeps the Blob alive for that consumer and remains bounded.
      this._recordingUrls.releaseAfter(url, RECORDING_LIMITS.downloadUrlReleaseMs);
    } catch (error) {
      a.remove();
      this._recordingUrls.release(url);
      throw error;
    }
  }

  _extensionForMimeType(mimeType) {
    if (!mimeType) return '.wav';
    if (mimeType.includes('webm')) return '.webm';
    if (mimeType.includes('mp4')) return '.m4a';
    if (mimeType.includes('ogg')) return '.ogg';
    return '.wav';
  }

  deleteRecording(index) {
    const recording = this.recordings[index];
    if (!recording) return;
    this.review?.remove(recording.id);
    if (this.currentPlayback && this.currentPlayback.recordingId === recording.id) {
      this.stopPlayback();
    }
    this.recordings.splice(index, 1);
    if (this.practice?.takeId === recording.id) this._practiceRetry();
    this.updateRecordingsUI();
  }

  clearAllRecordings() {
    this.stopPlayback();
    this.review?.remove();
    this.recordings = [];
    if (this.practice?.takeId) this._practiceRetry();
    this.updateRecordingsUI();
  }

  getRecordingResourceSnapshot() {
    const attempt = this._recordingAttempt?.snapshot() || {
      activeChunks: 0,
      activeAudioBytes: 0,
      activeMetricSamples: 0,
      audioByteLimit: 0,
    };
    const urlState = this._recordingUrls.snapshot();
    const streamTracks = this.analyzer.stream?.getTracks?.() || [];
    const liveTracks = streamTracks.filter((track) => track.readyState !== 'ended').length;
    return {
      retainedAudioBytes: retainedAudioBytes(this.recordings),
      retainedChunks: this.recordings.length,
      retainedMetricSamples: retainedMetricSamples(this.recordings),
      activeChunks: attempt.activeChunks,
      activeAudioBytes: attempt.activeAudioBytes,
      activeMetricSamples: attempt.activeMetricSamples,
      activeObjectUrls: urlState.activeObjectUrls,
      liveStreams: liveTracks > 0 ? 1 : 0,
      liveTracks,
      liveRecordingNodes: this._recordingAttempt?.fileOutput ? 1 : 0,
      liveAudioElements: Number(!!this.currentPlayback) + Number(!!this.review?.url)
        + Number(!!this.review?.referencePlayer?.active?.audio),
      reviewReferenceBytes: (this.review?.retainedAudio?.size || 0)
        + (this.review?.referencePlayer?.preview?.blob.size || 0),
      recordingTimers: Number(this._recInterval != null) + Number(this._recDurationTimer != null)
        + Number(this._recStopTimer != null) + urlState.objectUrlTimers,
      recordingListeners: this._recordingListenerCount,
      limits: {
        durationMs: RECORDING_LIMITS.maxDurationMs,
        savedRecordings: RECORDING_LIMITS.maxSavedRecordings,
        retainedAudioBytes: RECORDING_LIMITS.maxRetainedAudioBytes,
        activeAudioBytes: RECORDING_LIMITS.maxActiveAudioBytes,
        metricSamples: Math.ceil(RECORDING_LIMITS.maxDurationMs / 1000 * RECORDING_LIMITS.metricSamplesPerSecond) + 1,
      },
    };
  }

  formatDuration(seconds) {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  updateRecordingsUI() {
    this.clips?.render();
    this._updateVoiceRecBtn();
  }

  // Wire the Smart Bulb section of the settings panel to the BulbController.
  // All transport/config state lives in the controller (persisted to localStorage);
  // this just binds the DOM controls and shows/hides transport-specific fields.
  _setupBulbUI() {
    const ctrl = this.bulbController;
    if (!ctrl) return;
    const enable = document.getElementById('bulbEnableToggle');
    const transportSel = document.getElementById('bulbTransportSelect');
    const testBtn = document.getElementById('bulbTestBtn');
    const connectBtn = document.getElementById('bulbConnectBtn');
    const autoReconnect = document.getElementById('bulbAutoReconnect');
    const fields = {
      hueBridge: document.getElementById('bulbHueBridge'),
      hueUser: document.getElementById('bulbHueUser'),
      hueLightId: document.getElementById('bulbHueLightId'),
      webhookUrl: document.getElementById('bulbWebhookUrl'),
      httpUrl: document.getElementById('bulbHttpUrl'),
      bleNamePrefix: document.getElementById('bulbBleNamePrefix'),
      bleServiceUuid: document.getElementById('bulbBleServiceUuid'),
      bleWriteUuid: document.getElementById('bulbBleWriteUuid'),
    };
    const groups = {
      hue: document.getElementById('bulbHueFields'),
      homeassistant: document.getElementById('bulbHaFields'),
      http: document.getElementById('bulbHttpFields'),
      genericble: document.getElementById('bulbGenericbleFields'),
    };
    // The Connect button (Bluetooth pairing) is shared by all BLE transports.
    const btFields = document.getElementById('bulbBtFields');
    const btTransports = new Set(['webbluetooth', 'genericble', 'esp32']);

    const syncVisibility = () => {
      const t = ctrl.config.transport;
      for (const [key, el] of Object.entries(groups)) {
        if (el) el.style.display = key === t ? '' : 'none';
      }
      if (btFields) btFields.style.display = btTransports.has(t) ? '' : 'none';
    };

    // Reflect controller config into the DOM controls. Runs initially and again
    // whenever the controller changes config itself (e.g. failure auto-disable).
    const hydrate = () => {
      if (enable) enable.checked = ctrl.config.enabled;
      if (transportSel) transportSel.value = ctrl.config.transport;
      if (autoReconnect) autoReconnect.checked = ctrl.config.autoReconnect;
      for (const [key, el] of Object.entries(fields)) {
        if (el) el.value = ctrl.config[key] ?? '';
      }
      syncVisibility();
    };
    hydrate();
    ctrl.onChange = hydrate;

    // Clinic convenience: silently re-link the saved BLE device on load so staff
    // don't re-pick it each session. No-op for non-BLE transports or when off.
    ctrl.restore?.();

    enable?.addEventListener('change', () => ctrl.setEnabled(enable.checked));
    autoReconnect?.addEventListener('change', () => ctrl.set('autoReconnect', autoReconnect.checked));
    transportSel?.addEventListener('change', () => {
      ctrl.set('transport', transportSel.value);
      syncVisibility();
    });
    for (const [key, el] of Object.entries(fields)) {
      el?.addEventListener('change', () => ctrl.set(key, el.value.trim()));
    }
    testBtn?.addEventListener('click', () => ctrl.test());
    // Bluetooth needs an explicit connect from a user gesture (this click).
    connectBtn?.addEventListener('click', () => ctrl.connect());
  }

  // Wire the Necklace section of the settings panel to the NecklaceController.
  // Unlike the Smart Bulb section, the necklace decides on its own when to buzz —
  // this UI only pushes a one-time calibration packet and shows the live status
  // notifications the necklace sends back (~1 Hz) while connected.
  _setupNecklaceUI() {
    const ctrl = this.necklaceController;
    if (!ctrl) return;
    const connectBtn = document.getElementById('necklaceConnectBtn');
    const pushBtn = document.getElementById('necklacePushBtn');
    const hapticSrcSel = document.getElementById('necklaceHapticSrcSelect');
    const loInput = document.getElementById('necklaceTargetLoHz');
    const hiInput = document.getElementById('necklaceTargetHiHz');
    const thrInput = document.getElementById('necklaceHapticThr');
    const pitchFields = document.getElementById('necklacePitchFields');
    const thrFields = document.getElementById('necklaceThrFields');
    const statusEl = document.getElementById('necklaceStatus');
    const liveEl = document.getElementById('necklaceLive');

    if (loInput && !loInput.value) loInput.value = 145;
    if (hiInput && !hiInput.value) hiInput.value = 175;
    if (thrInput && !thrInput.value) thrInput.value = 50;

    const setStatus = (text, kind) => {
      if (!statusEl) return;
      statusEl.textContent = text;
      statusEl.dataset.kind = kind || '';
    };

    const syncFieldVisibility = () => {
      const isPitch = hapticSrcSel?.value === String(HapticSrc.PITCH);
      if (pitchFields) pitchFields.style.display = isPitch ? '' : 'none';
      if (thrFields) thrFields.style.display = isPitch ? 'none' : '';
    };
    syncFieldVisibility();
    hapticSrcSel?.addEventListener('change', syncFieldVisibility);

    connectBtn?.addEventListener('click', async () => {
      setStatus('Opening device picker…', '');
      try {
        await ctrl.connect();
        setStatus('Necklace connected.', 'ok');
      } catch (err) {
        setStatus(`Connect failed: ${err && err.message ? err.message : err}`, 'err');
      }
    });

    pushBtn?.addEventListener('click', async () => {
      try {
        const pitch = hapticSrcSel.value === String(HapticSrc.PITCH);
        const lower = document.getElementById('necklaceLowPct');
        const fields = pitch ? [loInput, hiInput] : [lower, thrInput];
        if (fields.some(field => !field.value || !field.checkValidity()) ||
            (pitch ? +loInput.value + 10 > +hiInput.value : +lower.value > +thrInput.value)) {
          setStatus(pitch ? 'Choose limits from 80 to 300 Hz at least 10 Hz apart.' : 'Choose a lower and upper limit from 0 to 100%.', 'err');
          return;
        }
        await ctrl.sendCalibration({
          lowerPct: pitch ? 0 : Number(lower.value),
          hapticSrc: Number(hapticSrcSel?.value ?? HapticSrc.PITCH),
          hapticThrPct: Number(thrInput?.value ?? 50),
          targetLoHz: Number(loInput?.value ?? 145),
          targetHiHz: Number(hiInput?.value ?? 175),
        });
        setStatus('Limits sent. Check that the necklace responds as expected.', 'ok');
      } catch (err) {
        setStatus(`Push failed: ${err && err.message ? err.message : err}`, 'err');
      }
    });

    if (liveEl) liveEl.textContent = '';
  }

  // Live readout from the necklace's ~1 Hz status notification (see
  // NecklaceController._onStatusPacket). Purely informational — the necklace has
  // already decided on its own whether to buzz by the time this arrives.
  _onNecklaceStatus(status) {
    const liveEl = document.getElementById('necklaceLive');
    if (!liveEl) return;
    const mins = Math.floor(status.voicedSeconds / 60);
    const secs = status.voicedSeconds % 60;
    const time = `${mins}:${String(secs).padStart(2, '0')}`;
    const battery = status.batteryPct == null ? '' : ` · battery ${status.batteryPct}%`;
    liveEl.textContent = status.calibrating
      ? 'Calibrating…'
      : `On target ${status.onTargetPct}% · ${time} voiced${battery}`;
  }

  setupUI() {
    const startBtn = document.getElementById('startBtn');
    const playBtn = document.getElementById('playBtn');
    const helpBtn = document.getElementById('helpBtn');
    const recalibrateBtn = document.getElementById('recalibrateBtn');
    const homeBtn = document.getElementById('homeBtn');
    const welcomeOverlay = document.getElementById('welcomeOverlay');
    const helpTooltip = document.getElementById('helpTooltip');
    const helpTabs = Array.from(helpTooltip?.querySelectorAll('.help-tab') || []);
    const helpPanels = Array.from(helpTooltip?.querySelectorAll('.help-panel') || []);

    this.teleprompter = new Teleprompter();
    const micDeviceSelect = document.getElementById('micDeviceSelect');
    const colorModeSelect = document.getElementById('colorModeSelect');
    const goalModeSelect = document.getElementById('goalModeSelect');
    const echoCancelToggle = document.getElementById('echoCancelToggle');
    const noiseSuppressToggle = document.getElementById('noiseSuppressToggle');
    const autoGainToggle = document.getElementById('autoGainToggle');
    const speechGateToggle = document.getElementById('speechGateToggle');
    const cameraBtn = document.getElementById('cameraBtn');
    const cameraModal = document.getElementById('cameraModal');
    const cameraClose = document.getElementById('cameraClose');
    const cameraVideo = document.getElementById('cameraVideo');
    const cameraZoom = document.getElementById('cameraZoom');
    const recBtn = document.getElementById('recBtn');
    this.timerEl = document.getElementById('sessionTimer');
    this.drillPanel = document.getElementById('vowelDrill');
    this.drill = bindVowelDrill(this.drillPanel, this.analyzer);
    const warmUp = document.getElementById('warmUp');
    const warmGuide = document.getElementById('warmUpGuide');
    warmUp.addEventListener('click', () => {
      this.warmStep = 0;
      this.warmStart = this.warmStart == null ? this.session.duration : null;
      warmUp.textContent = this.warmStart == null ? 'Start a two-minute warm-up' : 'End warm-up';
      warmGuide.textContent = this.warmStart == null ? '' : 'Start with easy breathing. Close Help to see the live feedback.';
    });
    const cameraHeader = document.getElementById('cameraHeader');

    const recordingsBtn = document.getElementById('recordingsBtn');
    const recordingsDrawer = document.getElementById('recordingsDrawer');
    const perfBtn = document.getElementById('perfBtn');
    const diagPanel = document.getElementById('diagPanel');

    const errorBanner = document.getElementById('errorBanner');
    const statusLiveRegion = document.getElementById('statusLiveRegion');
    const iframeNotice = document.getElementById('iframeNotice');
    const isInIframe = window.self !== window.top;

    // Detect iframe on load and show helpful notice
    if (isInIframe && iframeNotice) {
      // Build direct URL — HF Spaces has multiple URL patterns
      let directUrl = window.location.href;
      try {
        // Try to build the *.hf.space direct URL from the current location
        const url = new URL(window.location.href);
        // If we're already on a .hf.space domain, just use it directly
        if (!url.hostname.endsWith('.hf.space')) {
          directUrl = window.location.href;
        }
      } catch (e) { }
      iframeNotice.textContent = '';
      iframeNotice.appendChild(document.createTextNode('This app needs microphone access, which may be blocked when embedded.'));
      iframeNotice.appendChild(document.createElement('br'));
      const link = document.createElement('a');
      link.href = directUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Open in new tab for full access ↗';
      iframeNotice.appendChild(link);
      iframeNotice.classList.add('show');
    }

    // Banner messages. Real errors stay up until something clears them, but
    // status notes ({ autoHideMs }) dismiss themselves — a "✅ Calibration
    // complete" note that sits on screen forever reads like a stuck dialog.
    // Every banner also gets a close button, so anything can be tapped away.
    let errorHideTimer = null;
    this._disposables.push(() => clearTimeout(errorHideTimer));
    const showError = (msg, { autoHideMs = 0, tone = 'error' } = {}) => {
      errorBanner.setAttribute('role', tone === 'info' ? 'status' : 'alert');
      if (msg instanceof Node) {
        errorBanner.textContent = '';
        errorBanner.appendChild(msg);
      } else {
        errorBanner.textContent = msg;
      }
      const dismissBtn = Object.assign(document.createElement('button'), {
        className: 'error-banner-close',
        type: 'button',
        textContent: '×',
      });
      dismissBtn.setAttribute('aria-label', 'Dismiss message');
      dismissBtn.addEventListener('click', () => clearError());
      errorBanner.appendChild(dismissBtn);
      errorBanner.classList.toggle('info', tone === 'info');
      errorBanner.classList.add('show');
      clearTimeout(errorHideTimer);
      errorHideTimer = autoHideMs > 0 ? setTimeout(() => clearError(), autoHideMs) : null;
    };
    const clearError = () => {
      clearTimeout(errorHideTimer);
      errorHideTimer = null;
      errorBanner.classList.remove('show');
      errorBanner.classList.remove('info');
      if (statusLiveRegion) statusLiveRegion.textContent = '';
    };
    // Recording limit/failure paths route through the shared accessible banner; the
    // lifecycle code owns resources, not a parallel notification element.
    this._showRecordingStatus = showError;
    this.review = new RecordingReview({
      urls: this._recordingUrls,
      clipAudio: id => this.recordings.find(clip => clip.id === id)?.blob,
      // An imported recording could be from a different speaker.
      fileSettings: () => ({ span: RESONANCE_POPULATION_SPAN, ceilingHz: LPC_DEFAULT_CEILING_HZ }),
      canOpen: () => {
        if (!this.isRecording && !this._recordingFinalizePromise && !this._isStarting
            && !this.calibrationWizard?.isWizardLoopActive) return true;
        showError('Finish the recording or microphone check before reviewing audio.', { tone: 'info', autoHideMs: 4500 });
        return false;
      },
      onResult: (id, result) => {
        const view = this.practiceView;
        if (view?.clip && view.clip.id === id && result.channelChoice && view.result !== result) {
          view.analyze(view.clip, undefined, result);
        } else this.clips?.reviewed(id, result);
      },
      onActiveChange: active => {
        if (active) {
          clearError();
          this.stopPlayback();
        }
        this._syncReviewAudio();
        this.clips?.update();
      },
    });
    this.clips = new ClipList(this);
    document.getElementById('practiceReviewBtn').addEventListener('click', () =>
      this._reviewClip(this.recordings.find(clip => clip.id === this.practice.takeId)));
    document.getElementById('summaryReviewBtn').addEventListener('click', () =>
      this._reviewClip(this.recordings.filter(clip => clip.sessionId === this.session.startTimeId).at(-1)));

    const updateAdaptiveProfileStatus = () => {
      this._renderResonanceSpanNotice();
      this._paintInputStatus();
    };

    const syncMicSettingsUi = () => {
      if (echoCancelToggle) echoCancelToggle.checked = this.micInputPreferences.echoCancellation;
      if (noiseSuppressToggle) noiseSuppressToggle.checked = this.micInputPreferences.noiseSuppression;
      if (autoGainToggle) autoGainToggle.checked = this.micInputPreferences.autoGainControl;
      if (speechGateToggle) speechGateToggle.checked = this.speechGateEnabled;
      if (micDeviceSelect) micDeviceSelect.value = this.micInputPreferences.deviceId || 'default';
      const phoneMicPanel = document.getElementById('phoneMicPanel');
      if (phoneMicPanel) phoneMicPanel.style.display = this.micInputPreferences.deviceId === 'phone-mic' ? '' : 'none';
      if (colorModeSelect) colorModeSelect.value = this.colorMode || 'pitch';
      if (goalModeSelect) goalModeSelect.value = practiceGoal(this.goalMode);
    };

    // Browsers can withhold labels and IDs until permission is granted.
    // A missing enumeration is not proof that a saved device has gone away.
    let enumeration = 0;
    const populateMicDevices = async () => {
      const request = ++enumeration;
      let devices = [];
      try { devices = await navigator.mediaDevices?.enumerateDevices?.() || []; }
      catch { /* privacy settings may block device enumeration */ }
      if (request !== enumeration || !micDeviceSelect) return;
      const options = new Map([['default', 'System microphone'], ['phone-mic', 'Phone microphone']]);
      for (const d of devices) {
        if (d.kind !== 'audioinput' || !d.deviceId || options.has(d.deviceId)) continue;
        options.set(d.deviceId, d.label || 'Microphone ' + (options.size - 1));
      }
      const current = this.micInputPreferences.deviceId;
      if (!options.has(current)) options.set(current, 'Saved microphone · check at start');
      micDeviceSelect.replaceChildren(...[...options].map(([id, name]) => new Option(name, id)));
      micDeviceSelect.value = current;
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', populateMicDevices);
    this._disposables.push(() => navigator.mediaDevices?.removeEventListener?.('devicechange', populateMicDevices));

    const showCalibrationOutcome = result => {
      this.liveGuidance.note(roomCheckMessage(result, this.analyzer));
    };
    document.getElementById('resumeInput').addEventListener('click', async () => {
      const ctx = this.analyzer.audioCtx;
      const resumed = await ensureAudioContextRunning(ctx);
      if (ctx !== this.analyzer.audioCtx || !this.isRunning) return;
      if (!resumed.ok) showError('Could not resume the input. End this session and restart when ready.');
      else document.getElementById('liveStatus').focus({ preventScroll: true });
    });

    // A permission prompt can outlive the session that requested the camera.
    let cameraStream = null;
    let cameraRequest = 0;
    const stopCamera = () => {
      ++cameraRequest;
      cameraStream?.getTracks().forEach(track => track.stop());
      cameraStream = null;
      if (cameraVideo) cameraVideo.srcObject = null;
      cameraModal?.classList.remove('show');
      cameraBtn?.setAttribute('aria-expanded', 'false');
      cameraBtn?.classList.remove('active');
      if (cameraBtn) cameraBtn.disabled = false;
      if (cameraModal?.contains(document.activeElement) && this.isRunning) cameraBtn?.focus();
    };

    const toggleCamera = async () => {
      if (!this.isRunning || cameraStream) {
        stopCamera();
        return;
      }
      const request = ++cameraRequest;
      cameraBtn.disabled = true;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }
        });
        if (request !== cameraRequest || !this.isRunning) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        cameraStream = stream;
        for (const track of stream.getTracks()) {
          track.addEventListener('ended', () => {
            if (stream === cameraStream) stopCamera();
          }, { once: true });
        }
        cameraVideo.srcObject = stream;
        cameraModal.classList.add('show');
        cameraClose?.focus({preventScroll:true});
        cameraBtn.setAttribute('aria-expanded', 'true');
        cameraBtn.classList.add('active');
      } catch {
        if (request === cameraRequest) {
          stopCamera();
          showError('Camera access is unavailable. Check your browser permissions.');
        }
      } finally {
        if (request === cameraRequest) cameraBtn.disabled = false;
      }
    };

    cameraBtn?.addEventListener('click', toggleCamera);
    cameraClose?.addEventListener('click', stopCamera);
    window.addEventListener('pagehide', stopCamera);
    this._disposables.push(() => {
      window.removeEventListener('pagehide', stopCamera);
      stopCamera();
    });

    // Zoom Logic
    cameraZoom?.addEventListener('input', (e) => {
      if (cameraVideo) {
        cameraVideo.style.transform = `scale(${e.target.value})`;
      }
    });

    // Draggable Window Logic
    let isDraggingCamera = false;
    let cameraDragStartX = 0;
    let cameraDragStartY = 0;
    let cameraModalStartX = 0;
    let cameraModalStartY = 0;

    cameraHeader?.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button') || !e.isPrimary) return;
      isDraggingCamera = true;
      cameraDragStartX = e.clientX;
      cameraDragStartY = e.clientY;

      const rect = cameraModal.getBoundingClientRect();
      cameraModalStartX = rect.left;
      cameraModalStartY = rect.top;

      cameraHeader.setPointerCapture(e.pointerId);
      e.preventDefault();
    });

    cameraHeader?.addEventListener('pointermove', (e) => {
      if (!isDraggingCamera || !cameraModal) return;

      const dx = e.clientX - cameraDragStartX;
      const dy = e.clientY - cameraDragStartY;

      // Keep it within window bounds approximately
      const newLeft = Math.max(0, Math.min(window.innerWidth - cameraModal.offsetWidth, cameraModalStartX + dx));
      const newTop = Math.max(0, Math.min(window.innerHeight - 40, cameraModalStartY + dy));

      cameraModal.style.left = `${newLeft}px`;
      cameraModal.style.top = `${newTop}px`;
      cameraModal.style.right = 'auto'; // overriding initial right positioning
    });

    cameraHeader?.addEventListener('pointercancel', () => { isDraggingCamera = false; });
    cameraHeader?.addEventListener('lostpointercapture', () => { isDraggingCamera = false; });
    cameraHeader?.addEventListener('pointerup', (e) => {
      if (!isDraggingCamera) return;
      isDraggingCamera = false;
      cameraHeader.releasePointerCapture(e.pointerId);
    });

    // Audio file upload handling
    const audioUploadInput = document.getElementById('audioUploadInput');
    for (const buttonId of ['audioUploadBtn', 'playFileBtn']) {
      document.getElementById(buttonId)?.addEventListener('click', () => audioUploadInput?.click());
    }
    audioUploadInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file || this._isStarting || this._stopping) return;
      if (this.isRunning) await stopGame(false);
      await startGame(file);
    });

    const toolsBtn = document.getElementById('toolsBtn');
    const sessionTools = document.getElementById('sessionTools');
    const toggleTools = (open, returnFocus = false) => {
      sessionTools.hidden = !open;
      sessionTools.parentElement.classList.toggle('tools-open', open);
      toolsBtn.setAttribute('aria-expanded', String(open));
      if (open) sessionTools.scrollTop = 0;
      if (returnFocus) toolsBtn.focus({ preventScroll: true });
    };
    toolsBtn.addEventListener('click', () => toggleTools(sessionTools.hidden));
    const dismissTools = (event) => {
      if (!sessionTools.hidden && !sessionTools.contains(event.target) && !toolsBtn.contains(event.target)) {
        toggleTools(false);
      }
    };
    document.addEventListener('pointerdown', dismissTools);
    document.addEventListener('focusin', dismissTools);
    sessionTools.addEventListener('click', (event) => {
      const action = event.target.closest('button');
      if (action && action.id !== 'cbToggle') toggleTools(false, true);
    }, true);
    sessionTools.addEventListener('change', event => {
      toggleTools(false, event.target.id !== 'teleprompterModeSelect');
    });
    this._disposables.push(() => {
      document.removeEventListener('pointerdown', dismissTools);
      document.removeEventListener('focusin', dismissTools);
    });

    // Show/hide HUD secondary controls (hidden on main menu, visible during play)
    const setHudSettingsVisible = (visible) => {
      document.querySelectorAll('.hud-setting').forEach(el => {
        if (visible) {
          el.removeAttribute('hidden');
          el.style.display = '';
        } else {
          el.setAttribute('hidden', '');
          el.style.display = 'none';
        }
      });
    };

    const pairing = new PhonePairing();
    const cleanupPhoneMic = () => {
      if (this._phoneMicCleanup) {
        try { this._phoneMicCleanup(); } catch (err) { console.warn('Phone mic cleanup failed:', err); }
        this._phoneMicCleanup = null;
      }
      pairing.clear();
    };

    // During setup the analyzer keeps running. The user's practice timer,
    // the scene, and delayed playback pause until the same input returns.
    const duringSetup = async run => {
      this.drill.reset();
      if (!this.isRunning) return run();
      const source = this.analyzer.source;
      const began = performance.now();
      const delayed = this.dafEnabled;
      if (delayed) this.stopDAF();
      try {
        return await run();
      } finally {
        if (this.isRunning && source === this.analyzer.source) {
          this.lastTime = performance.now();
          this.session.startTime += this.lastTime - began;
          this.analysisClock.reset();
          this.analyzer._invalidateInput('calibration');
          this.analyzer.speechGate.reset();
          this._resDisplayValue = null;
          this._resPresence = 0;
          for (const series of Object.values(this._avgBuffers)) series.length = 0;
          this._avgCache = {};
          this._avgLastRefresh = -Infinity;
          this._syncSessionSpan();
          settingsBtn?.focus({ preventScroll: true });
          if (delayed && this.dafEnabled) this.startDAF();
        }
      }
    };
    const runRoomCheck = async () => {
      try {
        return await runCalibrationWithTimeout(this.calibrationWizard, this.analyzer, CALIBRATION_HANG_GUARD_MS);
      } catch (err) {
        console.error('Calibration flow failed:', err);
        return { outcome: 'incomplete', skipped: true, reason: 'wizard-exception' };
      }
    };

    const inputDialog = document.getElementById('inputDialog');
    const inputStatus = document.getElementById('inputStatus');
    let opening = null;
    let away = false;
    const abortOpening = () => {
      if (!opening) return;
      opening.abort();
      opening = null;
      this.isRunning = false;
      this.drill.reset();
      cancelAnimationFrame(this._gameFrame);
      document.getElementById('app').classList.remove('playing');
      setHudSettingsVisible(false);
      this._isStarting = false;
      this.calibrationWizard?.cancel();
      inputDialog.close();
      this.analyzer.stop();
      cleanupPhoneMic();
      welcomeOverlay.classList.remove('hidden');
      clearError();
    };
    inputDialog.addEventListener('cancel', event => { event.preventDefault(); abortOpening(); });
    document.getElementById('cancelInput').addEventListener('click', abortOpening);

    const startGame = async (selectedAudioFile = null) => {
      if (away || opening || this.isRunning || this._stopping || this.review?.active) return;
      const request = opening = new AbortController();
      const { signal } = request;
      this._isStarting = true;
      const phone = !selectedAudioFile && this.micInputPreferences.deviceId === 'phone-mic';
      inputStatus.textContent = selectedAudioFile ? 'Opening the audio file…' :
        phone ? 'Connecting to phone audio…' : 'Allow microphone access in your browser to start live practice.';
      const pending = setTimeout(() => {
        if (opening === request && !inputDialog.open && !this.calibrationWizard.isWizardLoopActive) inputDialog.showModal();
      }, 400);
      try {
      // A new session owns a fresh analyzer graph. Finish any prior take and release
      // playback before creating that graph so late callbacks cannot cross sessions.
      if (this.isRecording) await this.stopRecording();
      else if (this._recordingFinalizePromise) await this._recordingFinalizePromise;
      if (signal.aborted) return;
      this.stopPlayback();
      this.teleprompter.reset();
      clearError();
      if (diagPanel) diagPanel.textContent = 'Opening audio input…';
      this._lastCaptureSecond = -1;
      this._lastGuidancePaint = -Infinity;
      this.liveGuidance = new LiveGuidance();
      this._lowTrustSecs = 0;
      this.trustVividness = 1;
      this._colorMode = null;
      if (!selectedAudioFile && !phone && !navigator.mediaDevices?.getUserMedia) {
        showError('Microphone access needs a secure page and a supported browser. You can still review a recording here.');
        return;
      }

      const buildInputOptions = () => ({
        waitForRoomCheck: !selectedAudioFile,
        deviceId: this.micInputPreferences.deviceId !== 'default' && this.micInputPreferences.deviceId !== 'phone-mic'
          ? this.micInputPreferences.deviceId : undefined,
        echoCancellation: this.micInputPreferences.echoCancellation,
        noiseSuppression: this.micInputPreferences.noiseSuppression,
        autoGainControl: this.micInputPreferences.autoGainControl,
      });

      let result;
      if (phone) {
        try {
          let proceed;
          const consent = new Promise(resolve => { proceed = () => resolve(); });
          pairing.ask('Get pairing code', 'Use your phone as a mic',
            'Pairing uses 0.peerjs.com for signaling and Google STUN (stun.l.google.com) to find a route. These services see connection details. Encrypted audio may pass through PeerJS TURN relays. Only continue if you want to connect over the network.',
            proceed);
          inputDialog.showModal();
          signal.addEventListener('abort', proceed, { once: true });
          await consent;
          signal.removeEventListener('abort', proceed);
          if (signal.aborted) return;
          const { stream, cleanup } = await receivePhone({
            signal,
            ready: code => pairing.show(code, this.micInputPreferences),
            approve: (accept, digits) => pairing.ask('Accept phone mic', 'Accept this connection?',
              'Check ' + digits + ' on your phone. Accept only if both numbers match. Otherwise choose Cancel.', accept),
            lost: () => {
              if (signal.aborted || this._stopping || away) return;
              if (opening === request) abortOpening();
              else if (this.isRunning && this.analyzer.isPhoneMic) {
                if (this.isRecording) this._recordingAttempt.interrupted = true;
                void stopGame();
              }
              else return;
              showError('Phone mic disconnected. Start again to get a new code.');
            },
          });
          if (signal.aborted) {
            stream.getTracks().forEach(track => track.stop());
            cleanup();
            return;
          }
          pairing.clear();
          inputStatus.textContent = 'Phone connected. Opening audio…';
          this._phoneMicCleanup = cleanup;
          result = await this.analyzer.start(null, { stream, phoneMic: true, waitForRoomCheck: true });
          if (signal.aborted) return;
          if (!result.ok) cleanupPhoneMic();
        } catch (err) {
          if (signal.aborted) return;
          cleanupPhoneMic();
          showError(err.message || 'Phone mic connection failed. Try again.');
          return;
        }
      } else {
        result = await this.analyzer.start(selectedAudioFile, buildInputOptions());
        if (signal.aborted) return;
        // Fall back only after a real input error. Preserve the saved choice
        // for the next session if an external microphone was unplugged.
        if (!selectedAudioFile && !result.ok && ['NotFoundError', 'OverconstrainedError'].includes(result.error) && this.micInputPreferences.deviceId !== 'default') {
          result = await this.analyzer.start(null, { ...buildInputOptions(), deviceId: undefined });
          if (result.ok && !signal.aborted) showError('Saved microphone unavailable. Using the system microphone this session.');
        }
      }

      if (signal.aborted) return;
      if (!result.ok) {
        if (selectedAudioFile) {
          showError('Could not play this audio file. Try a WAV file or use Review a recording.');
          return;
        }
        let msg = '';
        if (result.error === 'NotAllowedError') {
          if (isInIframe) {
            msg = document.createElement('div');
            msg.appendChild(document.createTextNode('🎙 Microphone blocked by browser — this usually happens inside iframes.'));
            msg.appendChild(document.createElement('br'));
            const link = document.createElement('a');
            link.href = window.location.href;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = 'Open in a new tab for full mic access ↗';
            msg.appendChild(link);
          } else {
            msg = document.createElement('div');
            msg.append(
              '🎙 Microphone permission denied.',
              document.createElement('br'),
              'Click the lock/camera icon in your address bar → Allow microphone → then try again.'
            );
          }
        } else if (result.error === 'NotFoundError') {
          msg = '🎙 No microphone detected. Please connect a microphone and try again.';
        } else if (result.error === 'NotReadableError') {
          msg = '🎙 Microphone is in use by another app. Close other apps using the mic and try again.';
        } else {
          msg = document.createElement('div');
          msg.textContent = '🎙 Could not access microphone: ' + (result.message || result.error);
        }
        showError(msg);
        return;
      }

      const resumed = await ensureAudioContextRunning(this.analyzer.audioCtx);
      if (signal.aborted) return;
      if (!resumed.ok) {
        abortOpening();
        showError('Audio didn’t start. Tap Start to try again or review a recording.');
        return;
      }

      const activeSource = this.analyzer.source;
      const finishInput = (interrupted = false) => {
        if (this.analyzer.source !== activeSource) return;
        if (interrupted && this.isRecording) this._recordingAttempt.interrupted = true;
        if (this.isRunning) void stopGame();
        else if (opening === request) abortOpening();
      };
      if (result.audioElement) {
        result.audioElement.onended = () => finishInput();
        result.audioElement.onerror = () => {
          if (this.analyzer.source !== activeSource) return;
          finishInput(true);
          showError('Playback was interrupted. Try another file or use Review a recording.');
        };
      }
      const audioTracks = this.analyzer.stream?.getAudioTracks?.() || [];
      audioTracks.forEach((track) => {
        if (phone) return; // receivePhone owns disconnection during setup and practice
        track.onended = () => {
          if (this.analyzer.source !== activeSource) return;
          finishInput(true);
          showError('🎙 Microphone stream ended unexpectedly. Press Start to resume.');
        };
      });

      const activeDiag = result.audioElement || phone ? null : await getMicDiagnostics(this.analyzer.audioCtx);
      if (signal.aborted) return;
      clearTimeout(pending);
      inputDialog.close();
      if (diagPanel && activeDiag) {
        diagPanel.textContent = '';
        diagPanel.append(
          'Mic permission: ', Object.assign(document.createElement('b'), { textContent: activeDiag.permission }),
          ' · Audio: ', Object.assign(document.createElement('b'), { textContent: activeDiag.audioState }),
          ' · API: ', Object.assign(document.createElement('b'), { textContent: activeDiag.mediaDevices ? 'ok' : 'missing' })
        );
      }
      const stats = this.analyzer.captureStats;
      if (diagPanel && stats) {
        if (result.audioElement) diagPanel.textContent = 'Audio file';
        if (phone) diagPanel.textContent = 'Phone mic · Network audio';
        diagPanel.append(' · ' + (stats.mode === 'sample-clock' ? 'Audio timing' : 'Display timing') + ' · ' + stats.sampleRate + ' Hz');
        if (stats.inputRate && stats.inputRate !== stats.sampleRate) diagPanel.append(' (input ' + stats.inputRate + ' Hz)');
        if (stats.channels) diagPanel.append(' · ' + stats.channels + ' input channel(s)');
        if (stats.unknown.length) diagPanel.append(' · Unreported: ' + stats.unknown.join(', '));
        if (stats.processing.length) diagPanel.append(' · Processing active: ' + stats.processing.join(', '));
      }
      populateMicDevices();

      // A deliberate skip applies only to the same identifiable input.
      const roomKey = this._roomCalibrationKey();
      const restored = roomKey && this._roomCalibration?.key === roomKey &&
        this.analyzer.restoreRoomCalibration(this._roomCalibration.snap);
      let calResult;
      if (!result.audioElement && !restored && !(roomKey && roomKey === this._skippedRoomKey)) {
        calResult = await runRoomCheck();
        if (signal.aborted) return;
        if (calResult.outcome === 'cancelled') { abortOpening(); return; }
        this._skippedRoomKey = calResult.reason === 'user-skip' ? roomKey : null;
      }

      // If the wizard was skipped/timed out, don't leave the analyzer in the
      // pre-calibration state where update() early-returns forever. finalizeNoiseCalibration()
      // owns this: it averages (or discards) whatever partial per-bin noise profile the
      // cancelled room-check accumulated, so the session can't start with a profile that is
      // N frames too loud — which used to pin SNR red and grey the ball for the whole session.
      if (!this.analyzer.isCalibrated) {
        this.analyzer.finalizeNoiseCalibration();
      }

      showCalibrationOutcome(calResult);
      this._voiceMapPoints.length = 0;
      this._voiceMapStats = null;
      this._voiceMapStatsAt = this._voiceMapLastPush = 0;
      this._vowelPlotPoints.length = 0;
      this._metricHistory.length = 0;
      this._resPresence = 0;
      this._resDisplayValue = this._lastBulbResonance = null;
      this.syllableTimes = [];
      this._hadSyllableTrigger = false;
      this.scrollSpeed = 120;
      this.scrollX = 0;
      this.cameraY = 0;
      this.cameraZoom = 1.4;
      this.targetZoom = 1.4;
      this.prosodyScore = 0;
      this.particles = [];
      this.trailPoints = [];
      this.sparkles = [];
      this.ball.vy = 0;
      this.ball.onGround = true;
      this.ball.squash = 1;
      this.ball.radius = this.ball.baseRadius;
      this.ball.x = this.width * 0.45;
      this.ball.y = this.getGroundHeight(this.scrollX + this.ball.x) - this.ball.radius;

      // Clear vibration alert tripped highlights
      this.vibration.rules.forEach(resetAlert);
      this.vibration.globalCooldown = 0;
      this.vibration.flashAlpha = 0;
      if (this._renderVibRules) this._renderVibRules();

      // Clear windowed-average readout buffers so a quick restart doesn't average in
      // the previous session's history.
      this._avgBuffers = { pitch: [], resonance: [], attack: [], weight: [] };
      this._avgCache = {};
      this._avgLastRefresh = -Infinity;
      this._avgLastFrameId = -1;

      // Initialize session stats
      this.session.startTime = performance.now();
      this.session.startTimeId = (this.session.startTimeId || 0) + 1;
      this.session.duration = 0;
      this.session.pitchSum = 0;
      this.session.pitchCount = 0;
      this.session.pitches = new PitchDistribution();
      this.session.spacingSum = this.session.spacingWeight = 0;
      this.session.fromFile = !!result.audioElement;
      this.session.spanChanged = false;
      this.session.pitchMin = Infinity;
      this.session.pitchMax = 0;
      this.session.resonanceSum = 0;
      this.session.resonanceWeight = 0;
      this.session.resonanceCount = 0;
      this.session.absoluteSum = 0;
      this.session.absoluteCount = 0;
      this.session.resonanceSuppressedCount = 0;
      this.session.resonanceSpanId = this.analyzer.resonanceSpanId;
      this.session.prosodyIntegral = this.session.prosodySeconds = 0;
      this.session.prosodyHistory = [];
      this.session.prosodySampleTimer = 0;
      this.session.scrollAtStart = this.scrollX;
      // Phase 2 (§5): "Session statistics use speech mode; the ball keeps exercise mode."
      // The v2 aggregators are session-scoped, so a new session starts them over. They carry
      // ABSOLUTE (§4). The card uses the confidence-weighted mean of CONTROL and
      // physical spacing on the current range, matching the live resonance readout.
      this.analyzer.v2Aggregator.reset();
      this.analyzer.f2PositionAggregator.reset();

      // Show session timer
      const timerEl = this.timerEl;
      timerEl.textContent = '0:00';
      this._lastCaptureSecond = -1;
      this.warmStart = null;
      warmUp.textContent = 'Start a two-minute warm-up';
      warmGuide.textContent = '';
      timerEl.classList.add('active');

      // Hide summary if visible
      document.getElementById('summaryOverlay').classList.remove('show');

      welcomeOverlay.classList.add('hidden');
      document.getElementById('app').classList.add('playing');
      setHudSettingsVisible(true);
      if (iframeNotice) iframeNotice.classList.remove('show');
      helpTooltip.classList.remove('show');
      vibPanel.classList.remove('show');
      recordingsDrawer.classList.remove('show');
      document.getElementById('liveStatus').focus({ preventScroll: true });
      recBtn.classList.add('visible');
      this.isRunning = true;
      this.resize();
      this._frameCamera(0);
      if (result.audioElement?.ended || audioTracks.some(track => track.readyState === 'ended')) {
        await stopGame();
        return;
      }
      // Push the speech-gate preference onto the freshly built analyzer, and
      // clear any gate state left over from the previous session.
      this.analyzer.speechGateEnabled = this.speechGateEnabled;
      this.analyzer.speechGate.reset();
      this.wakeLock.request();
      this.lastTime = performance.now();
      this.analysisClock.reset();
      this.loop();
      } catch (err) {
        if (!signal.aborted) {
          console.error('Could not start voice feedback', err);
          abortOpening();
          showError('Unable to start audio. Try again or review a recording.');
        }
      } finally {
        clearTimeout(pending);
        if (opening === request) {
          opening = null;
          this._isStarting = false;
          inputDialog.close();
        }
      }
    };

    const finishGame = async (showSummary) => {
      this.calibrationWizard?.cancel();
      stopCamera();
      if (this.metricPopupOpen) this._closeMetricPopup();
      if (this.metersExpanded) document.getElementById('metersExpandToggle').click();
      toggleTools(false);
      this.delayPanel.end();
      this.review?.close();
      // Clear any pending timeouts from the game session
      for (const id of this._pendingTimeouts) clearTimeout(id);
      this._pendingTimeouts = [];
      // Flush the final chunk before releasing the microphone, including a pending Done.
      if (this.isRecording || this._recordingFinalizePromise) await this.stopRecording();
      if (this.practice.active) await this.endPractice(false);
      this.stopPlayback();
      document.getElementById('dafPanel')?.classList.remove('show');
      document.getElementById('dafBtn')?.setAttribute('aria-expanded', 'false');
      this.isRunning = false;
      this.drill.reset();
      cancelAnimationFrame(this._gameFrame);
      this.wakeLock.release();
      // Keep this input's room calibration for the next session (stop() resets the analyzer).
      const roomSnap = this.analyzer.exportRoomCalibration();
      const roomKey = this._roomCalibrationKey();
      if (roomKey) this._roomCalibration = roomSnap ? { key: roomKey, snap: roomSnap } : null;
      this.session.roomSpeechSuspected = this.analyzer.noiseCalibrationSpeechSuspected;
      this.session.roomHasLowTone = this.analyzer.roomHasLowTone;
      this.analyzer.stop();
      cleanupPhoneMic();
      recBtn.classList.remove('visible');

      // Hide session timer
      this.timerEl.classList.remove('active');

      // Clear vibration alert tripped highlights on stop
      this.vibration.rules.forEach(resetAlert);
      this.vibration.globalCooldown = 0;
      this.vibration.flashAlpha = 0;
      if (this._renderVibRules) this._renderVibRules();
      if (this._gameArea) this._gameArea.classList.remove('vib-shake');

      // Close any open panels so they don't block the menu or summary overlay
      // (panels have higher z-index than the welcome overlay, so they must be
      // explicitly closed here — setHudSettingsVisible only hides .hud-setting
      // buttons, not the panel contents themselves).
      toggleSettings(false);
      document.getElementById('vibPanel')?.classList.remove('show');
      document.getElementById('vibToggle')?.setAttribute('aria-expanded', 'false');
      document.getElementById('helpTooltip')?.classList.remove('show');
      document.getElementById('helpBtn')?.setAttribute('aria-expanded', 'false');
      document.getElementById('recordingsDrawer')?.classList.remove('show');
      document.getElementById('recordingsBtn')?.setAttribute('aria-expanded', 'false');

      document.getElementById('app').classList.remove('playing', 'listening-back');
      setHudSettingsVisible(false);
      // Even a short recording should have a direct path to review.
      const savedTake = this.recordings.some(clip => clip.sessionId === this.session.startTimeId);
      if (showSummary && (this.session.duration > 3 || savedTake)) {
        this._showSessionSummary();
      } else {
        welcomeOverlay.classList.remove('hidden');
        playBtn.focus({ preventScroll: true });
      }
    };

    const stopGame = (showSummary = true) => {
      if (this._stopping) return this._stopping;
      if (!this.isRunning) return Promise.resolve();
      this._stopping = finishGame(showSummary).finally(() => { this._stopping = null; });
      return this._stopping;
    };

    // Navigating away cannot wait for a recorder flush. Shut down the
    // graph synchronously and discard late events, even in the page cache.
    this._stopForExit = () => {
      if (this.clips.dialog.open) this.clips.dialog.close();
      away = true;
      this.timerEl.classList.remove('active');
      abortOpening();
      this.isRunning = false;
      this.drill.reset();
      cancelAnimationFrame(this._gameFrame);
      this.cancelRecording('pagehide');
      this.review?.remove();
      this.stopPlayback();
      this.stopSpeech();
      this.delayPanel.end();
      this.calibrationWizard?.cancel();
      this.analyzer.stop();
      cleanupPhoneMic();
      this.wakeLock.release();
      this._recordingUrls.releaseAll();
    };
    const onPageHide = (event) => {
      if (event.persisted) this._stopForExit();
      else this.dispose();
    };
    const onPageShow = (event) => {
      away = false;
      if (!event.persisted) return;
      if (isGuestSession) { window.location.reload(); return; }
      if (this.metricPopupOpen) this._closeMetricPopup();
      if (this.practice.active) void this.endPractice(false);
      if (this.metersExpanded) document.getElementById('metersExpandToggle').click();
      document.getElementById('summaryBackBtn').click();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    this._disposables.push(() => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
    });

    startBtn?.addEventListener('click', () => {
      if (this.isRunning) stopGame(); else startGame();
    });

    playBtn?.addEventListener('click', () => startGame());

    perfBtn?.addEventListener('click', () => {
      this.perfMonitor.toggle();
      perfBtn.classList.toggle('active', this.perfMonitor.enabled);
    });

    homeBtn?.addEventListener('click', () => {
      if (this.isRunning) void stopGame(false);
      else document.getElementById('summaryBackBtn')?.click();
    });

    document.getElementById('summaryBackBtn')?.addEventListener('click', () => {
      this.timerEl.classList.remove('active');
      document.getElementById('summaryOverlay').classList.remove('show');
      welcomeOverlay.classList.remove('hidden');
      document.getElementById('app').classList.remove('playing');
      setHudSettingsVisible(false);
      // Close any open panels before showing the menu
      toggleSettings(false);
      document.getElementById('vibPanel')?.classList.remove('show');
      document.getElementById('vibToggle')?.setAttribute('aria-expanded', 'false');
      document.getElementById('helpTooltip')?.classList.remove('show');
      document.getElementById('helpBtn')?.setAttribute('aria-expanded', 'false');
      document.getElementById('recordingsDrawer')?.classList.remove('show');
      document.getElementById('recordingsBtn')?.setAttribute('aria-expanded', 'false');
      document.getElementById('dafPanel')?.classList.remove('show');
      document.getElementById('dafBtn')?.setAttribute('aria-expanded', 'false');
      playBtn.focus({ preventScroll: true });
    });
    document.getElementById('summaryAgainBtn')?.addEventListener('click', () => {
      // A cancelled or denied request should return to a usable menu.
      document.getElementById('summaryBackBtn').click();
      startGame();
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || document.querySelector('dialog[open]') || this.review?.active || this.metricPopupOpen || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'Escape' && helpTooltip.classList.contains('show')) {
        e.preventDefault();
        closeHelp();
        return;
      }
      if (e.key === 'Escape' && dafPanel.classList.contains('show')) {
        e.preventDefault();
        closeDelay();
        return;
      }
      if (e.key === 'Escape' && cameraStream && !this.dialogManager.active) {
        e.preventDefault();
        stopCamera();
        cameraBtn?.focus();
        return;
      }
      if (e.key === 'Escape' && vibPanel.classList.contains('show')) {
        e.preventDefault();
        vibCloseBtn.click();
        return;
      }
      if (e.key === 'Escape' && recordingsDrawer.classList.contains('show')) {
        e.preventDefault();
        this.clips.close();
        return;
      }
      if (e.code === 'Escape' && !sessionTools.hidden) {
        e.preventDefault();
        toggleTools(false, true);
        return;
      }
      if (e.key === 'Escape' && this.practice.active && !this.dialogManager.active) {
        e.preventDefault();
        if (this.practice.stage === 'choose') document.getElementById('practiceChooseBtn').click();
        else void this.endPractice(false);
        return;
      }
      // Don't capture when typing in inputs
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      if (e.code === 'Space' && (tag === 'button' || tag === 'summary' || e.target.isContentEditable)) return;

      if (this.practice.active || this.dialogManager.active) {
        if (this.practice.active && !this.dialogManager.active && e.code === 'KeyR' && !e.repeat) {
          e.preventDefault();
          void this._practiceRecordToggle();
        }
        return;
      }
      if (e.repeat) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (this.isRunning && this.teleprompter.mode !== 'off') {
          this.teleprompter.advance();
          return;
        }
        if (document.getElementById('summaryOverlay').classList.contains('show')) {
          document.getElementById('summaryAgainBtn').click();
        } else {
          if (!this.isRunning) startBtn.click();
        }
      }
      if (e.code === 'KeyP') {
        e.preventDefault();
        this.perfMonitor.toggle();
        perfBtn?.classList.toggle('active', this.perfMonitor.enabled);
      }
      if (e.code === 'KeyR' && this.isRunning) {
        e.preventDefault();
        // The visible top-bar Record button. (This used to click the legacy #recBtn,
        // which rendered at opacity 0 — see the note on it in index.html.)
        document.getElementById('voiceRecBtn')?.click();
      }
      if (e.code === 'Escape') {
        setSimplePanelVisibility(helpTooltip, helpBtn, false);
        setSimplePanelVisibility(vibPanel, vibBtn, false);
        setSimplePanelVisibility(recordingsDrawer, recordingsBtn, false);
        setSimplePanelVisibility(dafPanel, dafBtn, false);
        if (settingsPanel?.classList.contains('show')) toggleSettings(false);
        // If summary is showing, go to menu
        if (document.getElementById('summaryOverlay').classList.contains('show')) {
          document.getElementById('summaryBackBtn').click();
        }
      }
    });

    // Single-mode (Vox Ball) setup — runs once during init.
    document.querySelectorAll('.ball-only').forEach(el => el.classList.add('show'));

    micDeviceSelect?.addEventListener('change', (e) => {
      this.micInputPreferences.deviceId = e.target.value || 'default';
      safeStorage.setItem('vox:micDeviceId', this.micInputPreferences.deviceId);
      const phoneMicPanel = document.getElementById('phoneMicPanel');
      if (phoneMicPanel) phoneMicPanel.style.display = this.micInputPreferences.deviceId === 'phone-mic' ? '' : 'none';
    });

    colorModeSelect?.addEventListener('change', (e) => {
      this.colorMode = colorMode(e.target.value);
      safeStorage.setItem('vox:colorMode', this.colorMode);
    });

    goalModeSelect?.addEventListener('change', (e) => {
      this.goalMode = practiceGoal(e.target.value);
      safeStorage.setItem('vox:goalMode', this.goalMode);
    });

    echoCancelToggle?.addEventListener('change', (e) => {
      this.micInputPreferences.echoCancellation = !!e.target.checked;
      safeStorage.setItem('vox:echoCancellation', String(this.micInputPreferences.echoCancellation));
    });

    noiseSuppressToggle?.addEventListener('change', (e) => {
      this.micInputPreferences.noiseSuppression = !!e.target.checked;
      safeStorage.setItem('vox:noiseSuppression', String(this.micInputPreferences.noiseSuppression));
    });

    autoGainToggle?.addEventListener('change', (e) => {
      this.micInputPreferences.autoGainControl = !!e.target.checked;
      safeStorage.setItem('vox:autoGainControl', String(this.micInputPreferences.autoGainControl));
    });

    speechGateToggle?.addEventListener('change', (e) => {
      this.speechGateEnabled = !!e.target.checked;
      safeStorage.setItem('vox:speechGate', String(this.speechGateEnabled));
      // Applies live — no restart needed. Reset so a stale open/closed state
      // from earlier in the session doesn't carry over.
      if (this.analyzer) {
        this.analyzer.speechGateEnabled = this.speechGateEnabled;
        this.analyzer.speechGate.reset();
      }
    });

    // This selector controls the vowel plot. The spacing estimate is independent.
    document.getElementById('resMethodSelect')?.addEventListener('change', (event) => {
      const value = event.target.value;
      this._vowelPlotPoints.length = 0;
      this.analyzer.resonanceMethod = value;
      // Reset smoothed values when switching methods for clean comparison
      this.analyzer.smoothF1 = 500;
      this.analyzer.smoothF2 = 1500;
      this.analyzer.smoothF3 = 2700;
      // v1's live state, still reset for the same reason it always was: it is still computed,
      // it is just no longer displayed. The canonical v2 stream is deliberately NOT reset here
      // — `resonanceMethod` does not reach it (§5 Phase 3), so there is nothing for a method
      // change to invalidate.
      this.analyzer.smoothResonance = 0.5;
      this.analyzer.formantConfidence = 0;
      this.analyzer.formantSteadiness = 1;
      this.analyzer._prevResF1 = 0;
      this.analyzer._prevResF2 = 0;
    });

    bindDisplaySettings(this, safeStorage);

    // ---- Voice recorder: always-available Record + Play-last controls in the top bar ----
    // Record and Clips use the same take. Play replays the most recent one.
    const voiceRecBtn = document.getElementById('voiceRecBtn');
    if (voiceRecBtn) {
      voiceRecBtn.addEventListener('click', async () => {
        if (this.practice.active) return this._practiceRecordToggle();
        if (this.isRecording) {
          const clip = await this.stopRecording();
          if (!clip && this.isRunning) this._notifyRecording('Couldn’t save this take. Try recording a longer phrase.');
          this._updateVoiceRecBtn();
        } else if (!this.isRunning) {
          showError('🎙 Press Start to begin a session, then Record.');
        } else {
          this.startRecording();
          this._updateVoiceRecBtn();
        }
      });
    }
    // ---- Guided phrase practice: read short phrases, save labeled takes for review ----
    this.practiceView = new GuidedPracticeView(this);
    const practiceBtn = document.getElementById('practiceBtn');
    if (practiceBtn) {
      practiceBtn.addEventListener('click', () => {
        if (this.practice.active) { this.endPractice(false); return; }
        if (!this.isRunning) { showError('🎙 Press Start to begin a session, then Practice.'); return; }
        this.startPractice();
      });
    }
    document.getElementById('practiceRecordBtn')?.addEventListener('click', () => {
      if (!this.isRecording && !this.isRunning) {
        showError('🎙 Session ended — press Start to continue practicing.');
        return;
      }
      this._practiceRecordToggle();
    });
    document.getElementById('practiceSkipBtn')?.addEventListener('click', () => this._practiceSkip());
    for (const btn of document.querySelectorAll('#practiceGoalChoice [data-goal]')) {
      btn.addEventListener('click', () => this._practiceChooseGoal(btn.dataset.goal));
    }
    document.getElementById('practiceExitBtn')?.addEventListener('click', () => this.endPractice(false));
    document.getElementById('practiceRetryBtn')?.addEventListener('click', () => this._practiceRetry());
    document.getElementById('practiceNextBtn')?.addEventListener('click', () => this._practiceNext());
    document.getElementById('practicePlayBtn')?.addEventListener('click', () => {
      const idx = this.recordings.findIndex(clip => clip.id === this.practice.takeId);
      if (idx < 0) return;
      if (this.currentPlayback && this.currentPlayback.recordingId === this.recordings[idx]?.id) this.stopPlayback();
      else this.playRecording(idx);
    });
    const voicePlayBtn = document.getElementById('voicePlayBtn');
    if (voicePlayBtn) {
      voicePlayBtn.addEventListener('click', () => {
        const lastIdx = this.recordings.length - 1;
        if (lastIdx < 0) return;
        if (this.currentPlayback && this.currentPlayback.recordingId === this.recordings[lastIdx]?.id) {
          this.stopPlayback();
        } else {
          this.playRecording(lastIdx);
        }
      });
    }

    // ====== EXPANDABLE METRICS PANEL ======
    const metersPanel = document.getElementById('metersPanel');
    const metersExpandToggle = document.getElementById('metersExpandToggle');
    const metersExpanded = document.getElementById('metersExpanded');
    const appEl = document.getElementById('app');
    metersExpandToggle?.addEventListener('click', () => {
      this.metersExpanded = !this.metersExpanded;
      metersPanel.classList.toggle('expanded', this.metersExpanded);
      appEl.classList.toggle('meters-open', this.metersExpanded);
      metersExpandToggle.setAttribute('aria-expanded', this.metersExpanded ? 'true' : 'false');
      document.getElementById('meterToggleTitle').textContent = this.metersExpanded ? 'Hide' : 'Charts';
      if (this.metersExpanded) metersExpanded.scrollTop = 0;
      else this.drill.cancel();
      requestAnimationFrame(() => {
        this.resize();
        if (this.metersExpanded) this._sizeExpandedCanvases();
      });
    });

    // ====== BALL CAMERA ZOOM CONTROLS ======
    const zoomInBtn = document.getElementById('zoomInBtn');
    const zoomOutBtn = document.getElementById('zoomOutBtn');
    const ZOOM_STEP = 0.15;
    const ZOOM_MIN = 0.55;
    const ZOOM_MAX = 2.2;
    const adjustZoom = step => {
      this.userZoomMultiplier = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, this.userZoomMultiplier + step));
      zoomInBtn.disabled = this.userZoomMultiplier >= ZOOM_MAX;
      zoomOutBtn.disabled = this.userZoomMultiplier <= ZOOM_MIN;
    };
    zoomInBtn.addEventListener('click', () => adjustZoom(ZOOM_STEP));
    zoomOutBtn.addEventListener('click', () => adjustZoom(-ZOOM_STEP));

    // Metric card click → open popup
    metersPanel?.querySelectorAll('button[data-metric]').forEach(card => {
      card.addEventListener('click', () => {
        const metric = card.dataset.metric;
        this._openMetricPopup(metric);
      });
    });

    // Popup close
    const popupBackdrop = document.getElementById('metricPopupBackdrop');
    const popupClose = document.getElementById('metricPopupClose');
    popupClose?.addEventListener('click', () => this._closeMetricPopup());
    popupBackdrop?.addEventListener('click', (e) => {
      if (e.target === popupBackdrop) this._closeMetricPopup();
    });
    const voiceMapResetBtn = document.getElementById('voiceMapResetBtn');
    voiceMapResetBtn?.addEventListener('click', () => this._clearVoiceMap(voiceMapResetBtn));

    syncMicSettingsUi();
    updateAdaptiveProfileStatus();
    populateMicDevices();

    // ---- Smart Bulb UI ----
    this._setupBulbUI();
    this._setupNecklaceUI();


    // ---- Vibration alert UI ----
    const vibBtn = document.getElementById('vibToggle');
    const vibPanel = document.getElementById('vibPanel');
    const vibCloseBtn = document.getElementById('vibCloseBtn');
    const gameArea = document.querySelector('.game-area');
    const dafBtn = document.getElementById('dafBtn');
    const dafPanel = document.getElementById('dafPanel');

    // ---- Settings Panel UI ----
    const settingsBtn = document.getElementById('settingsBtn');
    const settingsPanel = document.getElementById('settingsPanel');
    const modalBackdrop = document.getElementById('modalBackdrop');
    const settingsCloseTopBtn = document.getElementById('settingsCloseTopBtn');
    const calibrationReadiness = document.getElementById('calibrationReadiness');
    const guidedResonanceBtn = document.getElementById('guidedResonanceBtn');

    const setSimplePanelVisibility = (panel, button, visible) => {
      panel?.classList.toggle('show', visible);
      button?.setAttribute('aria-expanded', visible ? 'true' : 'false');
    };

    const calibrationIssue = () => {
      if (!this.analyzer.isActive || !this.isRunning) return 'Start a session first so calibration can hear your voice.';
      if (this.analyzer.audioElement) return 'File playback uses the default range. Start live practice to calibrate your microphone.';
      if (this.isRecording || this._recordingFinalizePromise) return 'Finish recording before calibration.';
      if (this.analyzer.feedbackPaused) return 'Stop playback before calibration.';
      if (this.analyzer.audioCtx?.state !== 'running') return 'Resume audio before calibration.';
      return '';
    };
    const updateCalibrationReadiness = () => {
      const issue = calibrationIssue();
      if (calibrationReadiness) {
        calibrationReadiness.textContent = issue || (this.analyzer.roomHasLowTone
          ? 'Microphone active. A steady low tone may affect pitch. If readings jump, try a quieter spot and check the room sound again.'
          : 'Microphone active. Calibration is ready.');
        calibrationReadiness.classList.toggle('ready', !issue);
      }
      if (recalibrateBtn) {
        recalibrateBtn.textContent = 'Check room sound';
        recalibrateBtn.removeAttribute('aria-label');
      }
      if (guidedResonanceBtn) {
        guidedResonanceBtn.textContent = 'Guided resonance setup';
        guidedResonanceBtn.removeAttribute('aria-label');
      }
      for (const button of [recalibrateBtn, guidedResonanceBtn]) {
        if (button) {
          button.setAttribute('aria-describedby', 'calibrationReadiness');
          button.setAttribute('aria-disabled', String(!!issue));
        }
      }
    };

    const settingsView = new SettingsView();
    this._disposables.push(() => settingsView.dispose());

    const toggleSettings = (show) => {
      const isVisible = show !== undefined ? show : !settingsPanel.classList.contains('show');
      settingsPanel.classList.toggle('show', isVisible);
      settingsBtn?.setAttribute('aria-expanded', isVisible ? 'true' : 'false');
      modalBackdrop.classList.toggle('show', isVisible);

      settingsPanel.hidden = !isVisible;
      if (isVisible) {
        settingsView.open(safeStorage, isGuestSession);
        syncMicSettingsUi();
        updateAdaptiveProfileStatus();
        updateCalibrationReadiness();
        populateMicDevices();
        setSimplePanelVisibility(helpTooltip, helpBtn, false);
        setSimplePanelVisibility(recordingsDrawer, recordingsBtn, false);
        setSimplePanelVisibility(vibPanel, vibBtn, false);
        setSimplePanelVisibility(dafPanel, dafBtn, false);
        this.dialogManager.activate(settingsPanel, {
          initialFocus: settingsCloseTopBtn,
          onEscape: () => toggleSettings(false),
          exempt: [modalBackdrop],
        });
      } else {
        this.dialogManager.deactivate(settingsPanel);
      }
    };

    settingsBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSettings();
    });

    settingsCloseTopBtn?.addEventListener('click', () => {
      toggleSettings(false);
      settingsBtn?.focus({ preventScroll: true });
    });
    modalBackdrop?.addEventListener('click', () => toggleSettings(false));

    bindSettingsTransfer(this, safeStorage);
    const clearRange = document.getElementById('clearRangeBtn');
    clearRange.addEventListener('click', () => {
      const feedback = document.getElementById('clearRangeStatus');
      if (this.isRecording || this._recordingFinalizePromise) {
        feedback.textContent = 'Finish recording before removing a calibration.';
        return;
      }
      if (!window.confirm('Remove your saved resonance calibration? The default range will apply. Resonance limits will pause until you review them.')) return;
      const removed = safeStorage.removeItem(RESONANCE_PROFILE_KEY);
      this.analyzer.clearResonanceProfile();
      this.resonanceProfileStatus = 'absent';
      this._acknowledgeResonanceSpanNotice();
      this._suspendResonanceRulesForNewSpan({ spanId: this.analyzer.resonanceSpanId });
      updateAdaptiveProfileStatus();
      feedback.textContent = removed ? 'Using the default range.' :
        'Using the default range for this tab. Browser storage blocked removal of your saved calibration.';
      guidedResonanceBtn.focus();
    });

    // One outside-click path keeps every auxiliary panel and aria state in sync.
    document.addEventListener('click', (e) => {
      if (settingsPanel && !settingsPanel.contains(e.target) && !settingsBtn?.contains(e.target)) {
        if (settingsPanel.classList.contains('show')) toggleSettings(false);
      }
      const dismissiblePanels = [
        [vibPanel, vibBtn],
        [dafPanel, dafBtn],
        [helpTooltip, helpBtn],
        [recordingsDrawer, recordingsBtn],
      ];
      for (const [panel, button] of dismissiblePanels) {
        if (panel && !e.composedPath().includes(panel) && !button?.contains(e.target)) {
          setSimplePanelVisibility(panel, button, false);
        }
      }
    });

    if (vibBtn) {
      vibBtn.addEventListener('click', (e) => {
        e.stopPropagation();

        if (vibPanel) {
          const isVisible = vibPanel.classList.toggle('show');
          vibBtn.setAttribute('aria-expanded', isVisible ? 'true' : 'false');
          if (isVisible) {
            vibPanel.scrollTop = 0;
            this.targets.update();
            vibCloseBtn.focus({ preventScroll: true });
          }
        }
        setSimplePanelVisibility(helpTooltip, helpBtn, false);
        setSimplePanelVisibility(recordingsDrawer, recordingsBtn, false);
        setSimplePanelVisibility(dafPanel, dafBtn, false);
        if (settingsPanel?.classList.contains('show')) toggleSettings(false);
      });
    }

    vibCloseBtn?.addEventListener('click', () => {
      setSimplePanelVisibility(vibPanel, vibBtn, false);
      toolsBtn.focus({ preventScroll: true });
    });

    const persistVibrationPreferences = () => {
      try {
        safeStorage.setItem(VIBRATION_STORAGE_KEY, serializeVibrationPreferences(this.vibration));
      } catch {
        // Alerts still work for this session when storage is unavailable.
      }
    };

    this._gameArea = gameArea;
    this.targets = new PracticeTargets(this, persistVibrationPreferences);
    this._renderVibRules = () => this.targets.render();
    this._updateVibLiveUI = () => this.targets.update();

    this.delayPanel = new DelayPanel(this, safeStorage);
    const closeDelay = () => {
      setSimplePanelVisibility(dafPanel, dafBtn, false);
      this.delayPanel.close();
      toolsBtn.focus({ preventScroll: true });
    };
    document.getElementById('dafCloseBtn').addEventListener('click', closeDelay);
    dafBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (dafPanel.classList.contains('show')) return closeDelay();
      setSimplePanelVisibility(dafPanel, dafBtn, true);
      setSimplePanelVisibility(vibPanel, vibBtn, false);
      setSimplePanelVisibility(helpTooltip, helpBtn, false);
      setSimplePanelVisibility(recordingsDrawer, recordingsBtn, false);
      if (settingsPanel?.classList.contains('show')) toggleSettings(false);
      this.delayPanel.open();
    });

    recalibrateBtn?.addEventListener('click', async () => {
      if (calibrationIssue()) {
        updateCalibrationReadiness();
        calibrationReadiness?.scrollIntoView({ block: 'nearest' });
        return;
      }
      toggleSettings(false);
      // Clear stale calibration data so fresh samples are collected
      const source = this.analyzer.source;
      const previous = this.analyzer.exportRoomCalibration({ includeFallback: true });
      this.analyzer.waitingForRoomCheck = true;
      this.analyzer.resetCalibration();
      const calResult = await duringSetup(runRoomCheck);
      if (!this.isRunning || this.analyzer.source !== source) return;
      if (calResult.outcome === 'cancelled' || calResult.outcome === 'incomplete' || calResult.reason === 'user-skip') {
        // Escape can come after the noise floor was computed, including
        // during the warning about talking. Discard that attempt first.
        this.analyzer.resetCalibration();
        this.analyzer.restoreRoomCalibration(previous, { includeFallback: true });
      }
      if (!this.analyzer.isCalibrated) this.analyzer.finalizeNoiseCalibration();
      if (this.analyzer.noiseSpectralProfile) this._skippedRoomKey = null;
      showCalibrationOutcome(calResult);
      updateCalibrationReadiness();
    });

    guidedResonanceBtn?.addEventListener('click', async () => {
      // Close the sheet before reporting prerequisites or opening calibration.
      // Otherwise the feedback/overlay is visually hidden behind Settings on phones.
      if (calibrationIssue()) {
        updateCalibrationReadiness();
        calibrationReadiness?.scrollIntoView({ block: 'nearest' });
        return;
      }
      toggleSettings(false);
      // Phase 4's flow: a vowel set (which sizes the ANALYSIS, via calibrateLpcCeiling) then
      // three postures on the standard phrase (which size the DISPLAY, via the personal span).
      // The wizard never touches storage itself — it hands back a versioned profile and this
      // callback writes it, so there is one place that knows the storage key and the schema.
      const result = await duringSetup(() => this.calibrationWizard.runVowelSetCalibration(this.analyzer, {
        onProfile: (profile) => {
          try {
            safeStorage.setItem(RESONANCE_PROFILE_KEY, serializeResonanceProfile(profile));
            this.resonanceProfileStatus = safeStorage.isStored(RESONANCE_PROFILE_KEY) ? 'ok' : 'unwritable';
            document.getElementById('clearRangeStatus').textContent = '';
            // They are on their own range now, so the notice has nothing left to say.
            this.resonanceSpanNotice = null;
            this._acknowledgeResonanceSpanNotice();
          } catch {
            // An unwritable store means the span is live for this session and gone on reload.
            // That is the pre-Phase-4 behaviour, so it degrades to what the app already did.
            this.resonanceProfileStatus = 'unwritable';
          }
        },
      }));
      if (result?.outcome === 'completed') {
        updateAdaptiveProfileStatus();
        updateCalibrationReadiness();
        // The span moved, so any resonance threshold set against the OLD span is now pointing
        // at a different vocal target. §3.5's rule applies to a span change exactly as it does
        // to a version change: re-prompt, never silently reinterpret.
        this._suspendResonanceRulesForNewSpan(result.profile);
      }
    });

    const closeHelp = () => {
      setSimplePanelVisibility(helpTooltip, helpBtn, false);
      helpBtn.focus({ preventScroll: true });
    };
    document.getElementById('helpCloseBtn').addEventListener('click', closeHelp);
    helpBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (helpTooltip.classList.contains('show')) return closeHelp();
      setSimplePanelVisibility(helpTooltip, helpBtn, true);
      setSimplePanelVisibility(recordingsDrawer, recordingsBtn, false);
      setSimplePanelVisibility(vibPanel, vibBtn, false);
      setSimplePanelVisibility(dafPanel, dafBtn, false);
      if (settingsPanel?.classList.contains('show')) toggleSettings(false);
      helpTooltip.scrollTop = 0;
      document.getElementById('helpCloseBtn').focus({ preventScroll: true });
    });
    helpTabs.forEach(tab => tab.addEventListener('click', () => {
      helpTabs.forEach(btn => btn.setAttribute('aria-pressed', String(btn === tab)));
      helpPanels.forEach(panel => { panel.hidden = panel.dataset.panel !== tab.dataset.tab; });
      helpTooltip.scrollTop = 0;
    }));
    document.getElementById('showRainbow').addEventListener('click', () => {
      closeHelp();
      this.teleprompter.setMode('rainbow', true);
    });

    // Recording controls
    if (typeof recBtn !== 'undefined' && recBtn) {
      recBtn.addEventListener('click', () => {
        if (this.isRecording) {
          this.stopRecording();
          recBtn.classList.remove('recording');
          recBtn.querySelector('.rec-label').textContent = 'Rec';
        } else {
          if (this.startRecording()) this._updateVoiceRecBtn();
        }
      });
    }


    document.addEventListener('visibilitychange', async () => {
      if (document.visibilityState !== 'visible' || !this.isRunning) return;
      // Resume AudioContext if it was suspended while tab was hidden
      try {
        if (this.analyzer.audioCtx && this.analyzer.audioCtx.state === 'suspended') {
          await this.analyzer.audioCtx.resume();
        }
      } catch (_) { /* non-blocking */ }
      try {
        if (!this.analyzer.isPhoneMic && !this.analyzer.audioElement && navigator.permissions?.query) {
          const mic = await navigator.permissions.query({ name: 'microphone' });
          if (mic.state === 'denied' && this.isRunning && !this.analyzer.audioElement && !this.analyzer.isPhoneMic) {
            await stopGame();
            showError('🎙 Microphone permission changed to denied. Re-enable browser mic permission, then press Start.');
          }
        }
      } catch (e) {
        // non-blocking permissions probe
      }
    });

    recordingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (recordingsDrawer.classList.contains('show')) {
        this.clips.close();
        return;
      }
      toggleTools(false);
      setSimplePanelVisibility(helpTooltip, helpBtn, false);
      setSimplePanelVisibility(vibPanel, vibBtn, false);
      setSimplePanelVisibility(dafPanel, dafBtn, false);
      if (settingsPanel?.classList.contains('show')) toggleSettings(false);
      this.clips.open();
    });

  }

  // A recalibration moves the span, and every `resonanceControl` threshold is a position inside
  // it — so a rule set against the old span now means a different vocal target. Suspending it is
  // the same remedy as a metric-version change and for the same reason: the app cannot know
  // whether the user wants the same NUMBER or the same VOICE, and guessing is the silent
  // reinterpretation §3.5 forbids. A rule already set against this exact span (a recalibration
  // that landed in the same place) is left alone — spanIdFor is derived from the span's own
  // numbers precisely so that re-prompting for a no-op does not happen.
  _suspendResonanceRulesForNewSpan(profile) {
    const newSpanId = profile && profile.spanId;
    if (!newSpanId) return;
    if (this.isRunning) this._syncSessionSpan();
    this.targets?.refreshTargets();
    const affected = [];
    for (const rule of this.vibration.rules) {
      if (rule.metric !== 'resonance') continue;
      if (rule.spanId === newSpanId) continue;
      rule.suspended = true;
      rule.suspendedReason = 'span-changed';
      rule.spanId = newSpanId;
      affected.push(rule);
    }
    if (!affected.length) return;
    this.resonanceRulesNeedingReprompt = affected;
    try {
      safeStorage.setItem(VIBRATION_STORAGE_KEY, serializeVibrationPreferences(this.vibration));
    } catch { /* storage may be unavailable */ }
    this._renderVibRules?.();
  }

  // The presentation ramp described in the constructor. Pure presentation: it never produces
  // a resonance value, it only decides how much of the ring is a reading.
  _updateResonanceDisplay(dt) {
    const a = this.analyzer;
    const present = measuredResonance(a) != null && !this.calibrationWizard?.isWizardLoopActive;
    const step = Math.max(0, Math.min(0.25, dt));   // a long stall must not jump the ramp
    if (present) {
      this._resDisplayValue = a.resonanceControl;
      this._resPresence = Math.min(1, this._resPresence + step / RESONANCE_FADE_IN_SEC);
    } else {
      this._resPresence = Math.max(0, this._resPresence - step / RESONANCE_FADE_OUT_SEC);
      // Only once the ring has fully reached neutral is the last value forgotten. Dropping it
      // on the first suppressed frame would make the ramp jump to the origin instead of
      // relaxing from where it was.
      if (this._resPresence === 0) this._resDisplayValue = null;
    }
  }

  // Permanent exit only. A page kept in the back/forward cache still needs
  // its observers and pageshow handler to bring the controls back.
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._stopForExit();
    this.analyzer.onMeasurement = null;
    for (const id of this._pendingTimeouts.splice(0)) clearTimeout(id);
    for (const release of this._disposables.splice(0).reverse()) {
      try { release(); } catch (error) { console.warn('Cleanup failed', error); }
    }
  }

  _practiceCues(previous, second) {
    const banner = document.getElementById('errorBanner');
    const alertVisible = banner.classList.contains('show') && banner.getAttribute('role') === 'alert';
    const paused = this.analyzer.feedbackPaused || this.analyzer.waitingForRoomCheck ||
      this.calibrationWizard?.isWizardLoopActive || document.hidden;
    const restDue = !this.session.fromFile && previous >= 0 && Math.floor(second / 900) > Math.floor(previous / 900);
    if (this.warmStart != null) {
      const step = Math.floor((this.session.duration - this.warmStart)/30);
      if (step > (this.warmStep ?? 0)) {
        this.warmStep = step;
        const text = ['','Try a gentle hum, then pause.', 'Try an easy vowel with rests.', 'Say a short phrase at a comfortable pitch.', 'Warm-up complete. Continue only if it feels easy.'][Math.min(4,step)];
        document.getElementById('warmUpGuide').textContent = text;
        if (!alertVisible) this._showRecordingStatus(text, {tone:'info', autoHideMs:10000});
        if (step >= 4) {
          this.warmStart = null;
          document.getElementById('warmUp').textContent = 'Start a two-minute warm-up';
        }
      }
    }
    // The warm-up and rest banner already has a live region. Don't
    // replace an alert or speak the meter update over its message.
    if (!paused && !banner.classList.contains('show')) {
      if (restDue) {
        this._showRecordingStatus('Check how your voice feels. Rest if it feels tired or strained.', {tone:'info', autoHideMs:12000});
      } else if (this.spokenSummary && second > 0 && second % 10 === 0) {
        const pitch = this._avgSummary('pitch');
        document.getElementById('statusLiveRegion').textContent = spokenReadings({
          pitch, mode: this.pitchDisplayMode, seconds: this._avgWindowSecs,
          note: pitch && this._pitchHzToNoteLabel(pitch.medianHz), position: this._resonancePosition(),
        });
      }
    }
  }

  loop() {
    if (!this.isRunning) return;
    const now = performance.now();
    const elapsed = (now - this.lastTime) / 1000;
    const dt = Math.min(0.05, elapsed);
    this.lastTime = now;
    if (this.analyzer.feedbackPaused || this.calibrationWizard?.isWizardLoopActive) {
      this._gameFrame = requestAnimationFrame(() => this.loop());
      return;
    }

    this._stepFallbackAnalysis(elapsed);

    // The worklet owns capture independently of the visibility of the canvas.
    if (document.hidden) {
      this._gameFrame = requestAnimationFrame(() => this.loop());
      return;
    }

    this.perfMonitor.sample(dt);

    const targetQualityScale = this.perfMonitor.fps > 0 && this.perfMonitor.fps < 30 ? 0.55 : this.perfMonitor.fps > 0 && this.perfMonitor.fps < 42 ? 0.75 : 1;
    this.dynamicQualityScale += (targetQualityScale - this.dynamicQualityScale) * 0.08;
    this.particleScale = this.baseParticleScale * this.dynamicQualityScale;

    this._updateResonanceDisplay(dt);
    this.update(dt);
    this.drawSceneInternal(this.prosodyScore);
    // Mirror the live ball color onto a smart bulb (throttled internally).
    // Driven from the central loop so it tracks every mode that updates the color.
    // The bulb is a presentation surface, so it reads CONTROL like the ball. On a frame with
    // no reading it holds the last colour it was given rather than being driven to 0 — a lamp
    // snapping to "darkest" because the room got noisy is the substitute D1 forbids.
    const currentResonance = this._resDisplayValue != null
      ? this._resDisplayValue
      : (this._lastBulbResonance != null ? this._lastBulbResonance : 0.5);
    this._lastBulbResonance = currentResonance;
    const currentWeight = this.analyzer ? this.analyzer.weightSmoothed : 0.5;
    this.bulbController?.update(this.ballHue, this.ballSat, this.ballLit, currentResonance, dt, currentWeight);
    this.updateMeters();
    this._updateLiveGuidance(now);
    this._updateExpandedMetrics();
    this.checkVibrationAlerts(dt);
    this.perfMonitor.render(`Particles: ${this.particles.length} · Trail: ${this.trailPoints.length}`);

    // ---- Session stats accumulation ----
    const sess = this.session;
    sess.duration = Math.max(0, (now - sess.startTime) / 1000);

    // Update HUD timer
    const mins = Math.floor(sess.duration / 60);
    const secs = Math.floor(sess.duration % 60);
    if (this._lastCaptureSecond !== Math.floor(sess.duration)) {
      if (this.timerEl) this.timerEl.textContent = `${mins}:${secs < 10 ? '0' : ''}${secs}`;
      const previous = this._lastCaptureSecond;
      const second = this._lastCaptureSecond = Math.floor(sess.duration);
      this._practiceCues(previous, second);
      const health = document.getElementById('captureHealth');
      const stats = this.analyzer.captureStats;
      if (health && stats) health.textContent =
        `Windows measured ${stats.frames} · Dropped ${stats.dropped} · Clipped ${stats.clipped} · Interruptions ${stats.interruptions}`;
    }

    // Vibration alert flash overlay
    if (this.vibration.flashAlpha > 0.01) {
      const vib = this.vibration;
      const fa = vib.flashAlpha;
      const ctx = this.ctx;
      ctx.save();

      // Edge flash — orange border glow
      const edgeW = 4 + fa * 4;
      const grad = ctx.createLinearGradient(0, 0, edgeW * 3, 0);
      grad.addColorStop(0, `rgba(121,236,212,${fa * 0.22})`);
      grad.addColorStop(1, 'rgba(121,236,212,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, edgeW * 3, this.height); // left edge
      const grad2 = ctx.createLinearGradient(this.width, 0, this.width - edgeW * 3, 0);
      grad2.addColorStop(0, `rgba(121,236,212,${fa * 0.22})`);
      grad2.addColorStop(1, 'rgba(121,236,212,0)');
      ctx.fillStyle = grad2;
      ctx.fillRect(this.width - edgeW * 3, 0, edgeW * 3, this.height); // right edge

      // Metric label badge at top center
      if (vib.flashMetric && fa > 0.3) {
        const badgeAlpha = Math.min(1, (fa - 0.3) * 2);
        ctx.font = '600 12px "Outfit", sans-serif';
        ctx.textAlign = 'center';
        const text = `Check ${vib.flashMetric}`;
        const tw = ctx.measureText(text).width;
        const bx = this.width / 2 - tw / 2 - 10;
        const by = 32;
        const bw = tw + 20;
        const bh = 22;
        const br = 6;
        ctx.fillStyle = `rgba(50,30,10,${badgeAlpha * 0.7})`;
        ctx.beginPath();
        ctx.moveTo(bx + br, by);
        ctx.lineTo(bx + bw - br, by);
        ctx.arcTo(bx + bw, by, bx + bw, by + br, br);
        ctx.lineTo(bx + bw, by + bh - br);
        ctx.arcTo(bx + bw, by + bh, bx + bw - br, by + bh, br);
        ctx.lineTo(bx + br, by + bh);
        ctx.arcTo(bx, by + bh, bx, by + bh - br, br);
        ctx.lineTo(bx, by + br);
        ctx.arcTo(bx, by, bx + br, by, br);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = `rgba(255,160,60,${badgeAlpha})`;
        ctx.fillText(text, this.width / 2, by + 15);
      }

      ctx.restore();
    }

    this._gameFrame = requestAnimationFrame(() => this.loop());
  }

  update(dt) {
    const m = this.analyzer.metrics;
    const gravity = Math.max(440, 2.7 * this.height);
    const now = performance.now();
    const voiced = measuredPitch(this.analyzer, now) != null;
    const active = voiced || now - this.analyzer.lastVoicedAt < 180;
    const ps = active ? this.prosodyScore : 0;

    // ==========================================================
    // SCROLL SPEED — prosody + rolling syllable frequency drives movement
    // Monotone: sluggish crawl (20 px/s). High rate: >300 px/s.
    // ==========================================================
    const nowSec = now / 1000;
    this.syllableTimes = this.syllableTimes || [];
    const currentImpulse = active ? this.analyzer.syllableImpulse : 0;
    const newSyllable = currentImpulse > 0.5 && !this._hadSyllableTrigger;
    if (newSyllable) {
      this.syllableTimes.push(nowSec);
      this._hadSyllableTrigger = true;
    } else if (currentImpulse <= 0.35) {
      this._hadSyllableTrigger = false;
    }
    this.syllableTimes = this.syllableTimes.filter(t => nowSec - t <= 3.0);
    const syllableFreq = this.syllableTimes.length / 3.0;
    const speedFactor = Math.min(1.0, syllableFreq / 3.0);
    this.syllableSpeedFactor = speedFactor;

    this.targetScrollSpeed = (active ? 45 : 0) + ps * 145 + speedFactor * 180;
    this.scrollSpeed = approach(this.scrollSpeed, this.targetScrollSpeed, 4, dt);
    if (!this.lowMotion) this.scrollX += this.scrollSpeed * dt;

    this.ball.x = this.width * 0.45;
    const localGround = this.getGroundHeight(this.scrollX + this.ball.x);

    // ==========================================================
    // One impulse per syllable. Scale the ballistic arc to the stage so
    // landscape phones need less travel than a large desktop canvas.
    if (!this.lowMotion && newSyllable) {
      const rise = this.height * (0.08 + 0.61 * ps);
      const bouncePower = Math.sqrt(2 * gravity * rise);
      if (this.ball.vy > -bouncePower * 0.5) {
        this.ball.vy = -bouncePower * currentImpulse;
        this.ball.onGround = false;
        this.ball.squash = 0.7 - ps * 0.15;
        if (ps > 0.15) {
          const pY = Math.min(this.ball.y + this.ball.radius, localGround);
          const n = Math.floor((2 + ps * 6) * this.particleScale);
          for (let i = 0; i < n; i++) {
            const angle = Math.PI + Math.random() * Math.PI;
            const pr = this.colorblindMode ? 240 : 255;
            const pg = this.colorblindMode ? 200 + Math.floor(Math.random() * 55) : 120 + Math.floor(Math.random() * 100);
            const pb = this.colorblindMode ? 60 : 100;
            this.particles.push(new Particle(
              this.ball.x, pY,
              pr, pg, pb,
              Math.cos(angle) * (30 + ps * 60 + Math.random() * 50),
              Math.sin(angle) * (30 + ps * 70 + Math.random() * 60),
              0.4 + ps * 0.4,
              1.5 + ps * 3
            ));
          }
        }
      }
    }

    // ==========================================================
    // Pitch changes can give a held sound a smaller bounce on their own.
    if (voiced && m.bounce > 0.2 && !this.lowMotion) {
      if (this.ball.onGround && m.bounce > 0.38) {
        this.ball.vy = -Math.sqrt(2 * gravity * this.height * 0.17 * m.bounce);
        this.ball.onGround = false;
      }
      this.ball.vy -= m.bounce * ps * 0.58 * gravity * dt;
    }
    if (this.lowMotion) {
      this.ball.onGround = true;
      this.ball.y = localGround - this.ball.radius;
      this.ball.vy = 0;
      this.ball.squash = 1;
    }
    if (!this.ball.onGround) {
      this.ball.y += this.ball.vy * dt + 0.5 * gravity * dt * dt;
      this.ball.vy += gravity * dt;
    }
    // A flurry of syllables must not send the ball out of reach.
    if (this.ball.y < -this.height * 0.35) {
      this.ball.y = -this.height * 0.35;
      this.ball.vy = Math.max(0, this.ball.vy);
    }

    // Ground collision
    const groundContact = localGround - this.ball.radius;
    if (this.ball.y >= groundContact) {
      this.ball.y = groundContact;
      if (Math.abs(this.ball.vy) > 30 && ps > 0.1) {
        this.ball.squash = 0.7;
        const gParts = Math.max(1, Math.floor(3 * this.particleScale));
        for (let i = 0; i < gParts; i++) {
          this.particles.push(new Particle(
            this.ball.x + (Math.random() - 0.5) * 20, localGround,
            200, 200, 220,
            (Math.random() - 0.5) * 50, -Math.random() * 40,
            0.3, 1.5
          ));
        }
      }
      this.ball.vy *= -0.3;
      if (Math.abs(this.ball.vy) < 15) {
        this.ball.vy = 0;
        this.ball.onGround = true;
      }
    } else {
      this.ball.onGround = false;
    }

    this.ball.squash = approach(this.ball.squash, 1, 7, dt);
    if (this.stageMode === 'pitch') {
      const pitch = measuredPitch(this.analyzer, now);
      const pos = pitch == null ? null : pitchHzToLogPosition(pitch, 50, 600);
      const margin = Math.min(this.height/2, this.ball.radius * 1.6 + 12);
      const target = pos == null ? localGround - this.ball.radius : margin + (1 - pos)*(this.height - 2*margin);
      this.ball.y = approach(this.ball.y, target, 15, dt);
      this.ball.squash = 1;
      this.ball.vy = 0;
    }

    const altitude = Math.max(0, localGround - this.ball.radius - this.ball.y);
    const heightRatio = Math.min(1, altitude / Math.max(1, this.height * 0.5));
    const vowel = voiced ? m.vowel : 0;
    const base = this.ball.baseRadius;
    this.ball.targetRadius = base * (this.lowMotion || this.stageMode === 'pitch' ? 1 : 0.88 + 0.25 * ps + 0.44 * vowel);
    this.ball.radius = approach(this.ball.radius, this.ball.targetRadius, 7, dt);
    this.targetZoom = (this.stageMode === 'pitch' ? 1 : this.lowMotion ? 1.45 : 1.42 - heightRatio * 0.2) * this.userZoomMultiplier;
    this.cameraZoom = approach(this.cameraZoom, this.targetZoom, 6, dt);
    this._frameCamera(dt);

    // The vowel trail is independent of the session's prosody score.
    if (!this.lowMotion && vowel > 0.2) {
      this.trailPoints.push({
        wx: this.ball.x + this.scrollX,
        sy: this.ball.y,
        size: this.ball.radius * 0.6 * vowel,
        life: 1.0,
        color: this.getBallColor()
      });
    }

    for (let i = this.trailPoints.length - 1; i >= 0; i--) {
      this.trailPoints[i].life -= dt * 1.5;
      if (this.trailPoints[i].life <= 0) this.trailPoints.splice(i, 1);
    }
    if (this.trailPoints.length > 60) this.trailPoints.splice(0, this.trailPoints.length - 60);

    // ==========================================================
    // SPARKLES — gated by prosody
    // ==========================================================
    if (!this.lowMotion && active && m.articulation > 0.3 && ps > 0.1) {
      const sparkleCount = Math.floor(m.articulation * ps * 6 * this.particleScale);
      for (let i = 0; i < sparkleCount; i++) {
        const angle = Math.random() * Math.PI * 2;
        const dist = this.ball.radius + Math.random() * 20;
        this.sparkles.push({
          x: this.ball.x + Math.cos(angle) * dist,
          y: this.ball.y + this.ball.radius * 0.5 + Math.sin(angle) * dist,
          life: 0.4 + Math.random() * 0.3,
          maxLife: 0.5,
          size: 1 + ps * 3
        });
      }
    }

    for (let i = this.sparkles.length - 1; i >= 0; i--) {
      this.sparkles[i].life -= dt;
      if (this.sparkles[i].life <= 0) this.sparkles.splice(i, 1);
    }
    if (this.sparkles.length > MAX_SPARKLES) this.sparkles.splice(0, this.sparkles.length - MAX_SPARKLES);

    for (let i = this.particles.length - 1; i >= 0; i--) {
      this.particles[i].update(dt);
      if (this.particles[i].life <= 0) this.particles.splice(i, 1);
    }
    if (this.particles.length > 80) this.particles.splice(0, this.particles.length - 80);

    // ==========================================================
    // BALL COLOR — use the same readings as the meter markers.
    // ==========================================================
    updateBallColor(this, dt, now);

    // --- Reliability vividness ---
    // In noise (low SNR trust) desaturate + gently dim the ball, so it visibly reads as
    // "uncertain" rather than as a confident voice change. We smooth snrConfidence again
    // here (it is already smoothed in the analyzer) so the ball eases, never strobes, and
    // we drive saturation + luminance (not hue) so the cue survives colorblind mode.
    //
    // This is a TOP-UP, not the whole cue: snrConfidence already multiplies into
    // confidenceGate (dsp-utils computeFrameReliability), which gates bounce and
    // articulation — 70% of the prosody score that set ballSat above. A full 0.30..1.0
    // multiply here applied SNR a third time, so a merely-marginal room (~14 dB) collapsed
    // the ball to ~29% saturation and read as "you were monotone" rather than "I can't hear
    // you well". The gentler ramp still desaturates visibly (≈63% → ≈30% across the tiers)
    // without double-charging the same measurement.
    const snrConf = this.analyzer.metrics.snrConfidence;
    this.trustVividness += (snrConf - this.trustVividness) * Math.min(1, dt * 4); // ~250ms
    const trust = this.trustVividness;
    this.ballSat *= 0.70 + 0.30 * trust;
    this.ballLit *= 0.70 + 0.30 * trust;
    this._lowTrustSecs = active && this.analyzer.metrics.snrTier === 'red'
      ? Math.min(6, this._lowTrustSecs + dt)
      : Math.max(0, this._lowTrustSecs - dt * 2);
  }

  drawSceneInternal(prosodyGlow) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    if (!w || !h) return;

    drawSky(ctx, this, performance.now() / 1000);

    // === Camera transform — zoom + vertical follow ===
    ctx.save();
    const zoomPivotX = this.ball.x;
    const zoomPivotY = this.groundY;
    ctx.translate(zoomPivotX, zoomPivotY);
    ctx.scale(this.cameraZoom, this.cameraZoom);
    ctx.translate(-zoomPivotX, -zoomPivotY);
    ctx.translate(0, -this.cameraY);

    if (!this.lowMotion) drawGround(ctx, this);

    // Trail
    for (const tp of this.trailPoints) {
      const screenX = tp.wx - this.scrollX;
      if (screenX < -50 || screenX > w + 50) continue;
      ctx.globalAlpha = tp.life * 0.4;
      ctx.fillStyle = tp.color;
      ctx.beginPath();
      ctx.arc(screenX, tp.sy, tp.size * tp.life, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Speed lines — horizontal streaks when moving fast
    if (!this.lowMotion && this.scrollSpeed > 150) {
      const speedIntensity = Math.min(1, (this.scrollSpeed - 150) / 200); // 0→1 from 150→350 px/s
      const lineCount = Math.floor(3 + speedIntensity * 8);
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.04 + speedIntensity * 0.12})`;
      ctx.lineWidth = 1 + speedIntensity;
      for (let i = 0; i < lineCount; i++) {
        // Distribute lines around the ball with some randomness
        const seed = (i * 7919 + Math.floor(this.scrollX * 0.1)) % 1000 / 1000; // deterministic per frame
        const yOffset = (seed - 0.5) * this.height * 0.6;
        const lineY = this.ball.y + yOffset;
        const lineLen = 30 + speedIntensity * 80 + seed * 40;
        const lineX = this.ball.x - this.ball.radius * 2 - 20 - seed * 60;
        ctx.globalAlpha = (0.08 + speedIntensity * 0.2) * (1 - Math.abs(yOffset) / (this.height * 0.35));
        if (ctx.globalAlpha > 0.02) {
          ctx.beginPath();
          ctx.moveTo(lineX, lineY);
          ctx.lineTo(lineX - lineLen, lineY);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    }

    // Particles
    for (const p of this.particles) p.draw(ctx);

    // Shadow
    const groundAtBall = this.getGroundHeight(this.scrollX + this.ball.x);
    const shadowDist = groundAtBall - (this.ball.y + this.ball.radius);
    const shadowAlpha = Math.max(0, 0.3 - shadowDist * 0.002);
    const shadowScale = Math.max(0.3, 1 - shadowDist * 0.003);
    if (!this.lowMotion && shadowAlpha > 0.01) {
      ctx.globalAlpha = shadowAlpha;
      ctx.fillStyle = '#000';
      ctx.beginPath();
      ctx.ellipse(this.ball.x, groundAtBall, this.ball.radius * shadowScale * 1.2, 4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    drawOrb(ctx, this, this.lowMotion ? 0 : prosodyGlow);

    // Sparkles
    for (const s of this.sparkles) {
      const alpha = s.life / s.maxLife;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = '#fff';
      const cx = s.x, cy = s.y, sz = s.size * alpha;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const angle = (i / 8) * Math.PI * 2;
        const r = i % 2 === 0 ? sz : sz * 0.3;
        ctx.lineTo(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r);
      }
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // === End camera transform ===
    ctx.restore();
  }

  _pitchHzToNoteLabel(hz) {
    if (!hz || !Number.isFinite(hz)) return '—';
    const midi = Math.round(69 + 12 * Math.log2(hz / 440));
    const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const note = names[(midi + 1200) % 12];
    const octave = Math.floor(midi / 12) - 1;
    return `${note}${octave}`;
  }

  _triggerMetricHighlight(metric, threshold = 0.75) {
    const val = this.analyzer.metrics[metric] || 0;
    const isExtreme = val >= threshold;
    if (isExtreme && !this.metricExtremeLatch[metric]) {
      this.metricHighlightTimers[metric] = 0.35;
    }
    this.metricExtremeLatch[metric] = isExtreme;
  }
  // ============================================================
  // VIBRATION ALERT ENGINE
  // ============================================================
  // Targets follow the meter's personal scale. When a span changes,
  // old resonance limits stay paused until explicitly confirmed.
  _ruleOnCurrentScale(rule) {
    return onCurrentScale(rule, this.analyzer.resonanceSpanId) && !this._targetConflicts?.has(rule.metric);
  }

  checkVibrationAlerts(dt) {
    const vib = this.vibration;

    // Decay flash alpha always (even when disabled, to fade out)
    vib.flashAlpha = Math.max(0, vib.flashAlpha - dt * 3);

    if (this.targets && this.targets.lastSpanId !== this.analyzer.resonanceSpanId) this.targets.render();
    vib.globalCooldown = Math.max(0, vib.globalCooldown - dt);

    if (vib.shakeTimer > 0) {
      vib.shakeTimer -= dt;
      if (vib.shakeTimer <= 0 && this._gameArea) {
        this._gameArea.classList.remove('vib-shake');
      }
    }

    const now = performance.now();
    for (const rule of vib.rules) {
      if (!vib.enabled || !this._ruleOnCurrentScale(rule)) {
        resetAlert(rule);
        continue;
      }

      const value = this.calibrationWizard?.isWizardLoopActive
        ? null : alertValue(this.analyzer, rule.metric, now);
      if (sustainedAlert(rule, value, dt)) {
        const metricLabels = {
          pitch: 'Pitch', resonance: 'Resonance', energy: 'Energy',
          bounce: 'Pitch Var.', tempo: 'Tempo', vowel: 'Vowels', articulation: 'Articulation'
        };
        const trippedLabel = metricLabels[rule.metric] || rule.metric;

        if (rule.cooldownTimer <= 0 && vib.globalCooldown <= 0) {
          this._triggerVibration(trippedLabel);
          rule.cooldownTimer = 1.5;
          vib.globalCooldown = 0.75;
        }
      }
    }

    // Update live values when vib panel is visible (throttled to ~10fps)
    if (this._updateVibLiveUI) {
      vib._liveUpdateTimer = (vib._liveUpdateTimer || 0) + dt;
      if (vib._liveUpdateTimer > 0.1) {
        vib._liveUpdateTimer = 0;
        this._updateVibLiveUI();
      }
    }
  }

  _triggerVibration(metricLabel) {
    const vib = this.vibration;

    let vibrated = false;
    if (vib.hasHaptic) {
      try { vibrated = navigator.vibrate([40, 30, 40]); } catch (e) { }
    }

    // Screen shake (skip if reduced motion)
    if (this._gameArea && !this.lowMotion) {
      this._gameArea.classList.remove('vib-shake');
      void this._gameArea.offsetWidth;
      this._gameArea.classList.add('vib-shake');
      vib.shakeTimer = 0.15;
    }

    // On-canvas flash (always show — it's a brief opacity change, not motion)
    vib.flashAlpha = 1;
    vib.flashMetric = metricLabel || '';
    return vibrated;
  }

  // ============================================================
  // SESSION SUMMARY
  // ============================================================
  _showSessionSummary() {
    const hasClip = this.recordings?.some(clip => clip.sessionId === this.session.startTimeId);
    document.getElementById('summaryAgainBtn').textContent = this.session.fromFile ? 'Start live practice' : 'Practice again';
    renderSummary(this.session, hasClip);
  }

  _updateLiveGuidance(now, force = false) {
    if (!force && now - this._lastGuidancePaint < 90) return;
    this._lastGuidancePaint = now;
    const status = this._statusEls ??= {
      strip: document.getElementById('liveStatus'),
      source: document.getElementById('liveSource'),
      message: document.getElementById('liveMessage'),
      resume: document.getElementById('resumeInput'),
      alert: document.getElementById('liveAlert'),
    };
    const { source, state, text, resume } = this.liveGuidance.read(this.analyzer, {
      now, lowTrust: this._lowTrustSecs > 1.5, delay: this.dafActive,
    });
    if (status.strip.dataset.state !== state) status.strip.dataset.state = state;
    const sourceLabel = isGuestSession ? 'Guest · ' + source : source;
    if (status.source.textContent !== sourceLabel) status.source.textContent = sourceLabel;
    if (status.resume.hidden === !!resume) status.resume.hidden = !resume;
    if (status.message.textContent !== text) {
      status.message.textContent = text;
      // Keep the ordinary voice/silence cycle out of screen reader speech.
      status.alert.textContent = ['warning', 'paused', 'note'].includes(state) ? text : '';
    }
  }

  updateMeters() {
    this._triggerMetricHighlight('articulation', 0.72);

    if (!this._meterEls) {
      this._meterEls = {
        pitch: document.getElementById('meterPitch'),
        valPitch: document.getElementById('valPitch'),
        resonance: document.getElementById('meterResonance'),
        valResonance: document.getElementById('valResonance'),
        scale: document.getElementById('liveScaleLabel'),
      };
    }
    const els = this._meterEls;
    const hz = this.calibrationWizard?.isWizardLoopActive ? null : measuredPitch(this.analyzer);
    const resonance = hz != null ? measuredResonance(this.analyzer) : null;
    els.pitch.style.opacity = hz == null ? '0' : '1';
    if (hz != null) els.pitch.style.left = pitchAxis(hz) * 100 + '%';
    els.resonance.style.opacity = resonance == null ? '0' : '1';
    if (resonance != null) els.resonance.style.left = clamp01(resonance) * 100 + '%';
    const pitchText = this._pitchReadout();
    const resText = this._resonancePosition();
    if (els.valPitch.textContent !== pitchText) els.valPitch.textContent = pitchText;
    if (els.valResonance.textContent !== resText) els.valResonance.textContent = resText;

    const now = performance.now();
    if (now - this._lastProfilePaint < 250) return;
    this._lastProfilePaint = now;
    if (els.scale) els.scale.textContent = this.analyzer.resonanceProfileV2
      ? 'Resonance uses your calibrated range.' : 'Resonance uses the default range.';

    if (!document.getElementById('settingsPanel').hidden) this._paintInputStatus();
  }

  _paintInputStatus() {
    const a = this.analyzer;
    const put = (id, text) => {
      const el = document.getElementById(id);
      if (el && el.textContent !== text) el.textContent = text;
    };
    put('pitchProfileLearned', !this.isRunning ? '—' : this._formatAdaptiveStatus(a.pitchProfile,
      p => Math.round(p.min) + '–' + Math.round(p.max) + ' Hz'));
    put('tiltProfileLearned', !this.isRunning ? '—' : this._formatAdaptiveStatus(a.tiltProfile,
      t => t.min.toFixed(1) + ' to ' + t.max.toFixed(1) + ' dB'));
    put('resonanceProfileLearned', this._resonanceSpanStatus());
    put('frameConfidenceLabel', !this.isRunning ? 'Start live practice to check your signal.' :
      a.feedbackPaused ? 'Feedback paused during playback.' :
      a.inputClipped ? 'Clipping. Lower the input level or move back.' :
      measuredResonance(a) != null ? 'Pitch and resonance detected.' :
      measuredPitch(a) != null ? 'Pitch detected. Try a steady vowel for resonance.' : 'Waiting for a clear voice signal.');
    document.getElementById('clearRangeBtn').hidden = !a.resonanceProfileV2;
  }

  _resonanceSpanStatus() {
    const p = this.analyzer.resonanceProfileV2;
    if (this.analyzer.audioElement) return 'File playback uses the default range.';
    if (p && this.resonanceProfileStatus === 'unwritable') return 'Your range · this tab only';
    if (!p) {
      // A refused profile used to read exactly like never having calibrated. They are different
      // facts and only one of them is the user's fault, so say which happened (§3.5: refusals
      // are re-prompted, not silently absorbed).
      switch (this.resonanceProfileStatus) {
        case 'metric-version-older':
          return 'Typical adult range — your saved range was calibrated on an older measurement';
        case 'metric-version-newer':
          return 'Typical adult range — your saved range needs a newer version of the app';
        case 'span-unusable':
        case 'unparseable':
        case 'not-an-object':
          return 'Typical adult range — your saved range could not be read';
        case 'unwritable':
          return 'Your range (this session only — it could not be saved)';
        default:
          return 'Typical adult range — calibrate to use your own';
      }
    }
    // Report the range the USER demonstrated, not the span's total width. Since the span gained
    // the across-vowel allowance those are different numbers, and the span's width is not a fact
    // about the speaker — it is posture plus the room left for their vowels. Quoting it here
    // would tell someone their postures spanned 21 points when they spanned 6.
    const demonstrated = Number.isFinite(p.observedSpread)
      ? Math.round(p.observedSpread * 100)
      : Math.round((p.span.max - p.span.min) * 100);
    return p.spreadFloored
      ? `Your range · ${demonstrated} points between samples, displayed with extra room`
      : `Your range · ${demonstrated} points between samples`;
  }

  // Render (or clear) the one-time span notice. Mirrors the suspended-rule notice in the
  // vibration panel: the fact, the reason, and one button that fixes it.
  _renderResonanceSpanNotice() {
    const host = document.getElementById('resonanceSpanNotice');
    if (!host) return;
    const notice = this.resonanceSpanNoticeDismissed ? null : this.resonanceSpanNotice;
    host.replaceChildren();
    if (!notice) { host.hidden = true; return; }
    host.hidden = false;

    const title = document.createElement('strong');
    title.textContent = notice.title;
    title.style.cssText = 'display:block;margin-bottom:3px';
    const body = document.createElement('span');
    body.textContent = notice.body;
    body.style.cssText = 'display:block;margin-bottom:6px';

    const act = document.createElement('button');
    act.type = 'button';
    act.className = 'btn btn-help';
    act.textContent = notice.action;
    act.addEventListener('click', () => {
      this._acknowledgeResonanceSpanNotice();
      this._renderResonanceSpanNotice();
      const setup = document.getElementById('guidedResonanceBtn');
      setup.focus();
      setup.click();
    });

    const later = document.createElement('button');
    later.type = 'button';
    later.className = 'btn btn-help';
    later.textContent = 'Not now';
    later.addEventListener('click', () => {
      this._acknowledgeResonanceSpanNotice();
      this._renderResonanceSpanNotice();
      document.getElementById('guidedResonanceBtn').focus();
    });

    host.append(title, body, act, later);
  }

  // Once acknowledged, never again — on either button. "Not now" still counts: the user has
  // been told, and re-asking every load is nagging rather than informing. The status line
  // above keeps saying which range they are on, which is where a reminder belongs.
  _acknowledgeResonanceSpanNotice() {
    this.resonanceSpanNoticeDismissed = true;
    try { safeStorage.setItem(RESONANCE_NOTICE_KEY, '1'); } catch { /* session-only is fine */ }
  }

  _formatAdaptiveStatus(profile, learnedFormatter) {
    if (profile.isLearned) return learnedFormatter(profile);
    const pct = Math.min(100, Math.round((profile.voicedTime / Math.max(0.1, profile.learningDuration)) * 100));
    return `Learning… ${pct}%`;
  }

  _meterLabel(val, low, mid, high) {
    const pct = Math.round(val * 100);
    if (pct <= 15) return `${pct}% · ${low}`;
    if (pct <= 55) return `${pct}% · ${mid}`;
    return `${pct}% · ${high}`;
  }

  // ---- Readout formatters (shared by HUD meters, expanded cards, and focus popup) ----

  _pitchReadout(rich = false) {
    const s = this._avgSummary('pitch');
    if (!s) return (rich || this.pitchDisplayMode === 'hz') ? '— Hz' : '—';
    const note = this._pitchHzToNoteLabel(s.medianHz);
    if (rich) {
      const range = this._avgWindowSecs > 0 ? ' · ' + s.rangeSemitones.toFixed(1) + ' st span (10–90%)' : '';
      return Math.round(s.medianHz) + ' Hz · ' + note + range;
    }
    switch (this.pitchDisplayMode) {
      case 'note': return note;
      case 'range': return `${s.rangeSemitones.toFixed(1)} st`;
      default: return `${Math.round(s.medianHz)} Hz`;
    }
  }

  _resonanceReadout(rich = false) {
    const s = this._avgSummary('resonance');
    if (!s) return '—';
    const position = Math.round(s.meanRes * 100) + '%';
    return rich && s.spacing != null ? position + ' · ≈' + Math.round(s.spacing) + ' Hz spacing' : position;
  }

  _resonancePosition() {
    return positionWord(this._avgSummary('resonance')?.meanRes);
  }

  _attackReadout() {
    const s = this._avgSummary('attack', true);
    if (!s) return '—';
    const v = this.attackMode === 'rise' ? s.meanRise
            : this.attackMode === 'abrupt' ? s.meanAbrupt
            : s.mean;
    const d = v <= 0.15 ? 'Gradual' : v <= 0.55 ? 'Medium' : 'Quick';
    return (this._avgWindowSecs > 0 ? '' : 'Last ') + Math.round(v * 100) + '% · ' + d;
  }

  _weightReadout() {
    const value = this._avgSummary('weight')?.[this.weightMode];
    const label = this.weightMode === 'h1h2' ? 'H1–H2' : 'High / low';
    return label + ' · ' + (Number.isFinite(value) ? value.toFixed(1) : '—') + ' dB';
  }

  _metricValue(metric) {
    switch (metric) {
      case 'pitch': return this._pitchReadout(true);
      case 'resonance': return this._resonancePosition();
      case 'voicemap': return this._voiceMapReadout();
      case 'bounce': return measuredPitch(this.analyzer) != null ? Math.round(this.analyzer.metrics.bounce * 100) + '% now' : '—';
      case 'weight': return this._weightReadout();
      case 'attack': return this._attackReadout();
      case 'vowels': {
        const point = this._vowelPlotPoints.at(-1);
        const a = this.analyzer;
        return a.frameValid && a._canF1Age === 0 && a._canF2Age === 0 && point && performance.now() / 1000 - point.t < 0.15 && measuredPitch(this.analyzer) != null
          ? 'F1 ' + Math.round(point.y) + ' · F2 ' + Math.round(point.x) + ' Hz' : '—';
      }
      default: return '';
    }
  }

  _sizeExpandedCanvases() {
    for (const canvas of document.querySelectorAll('.metric-card-canvas')) sizeChart(canvas);
    this._lastChartPaint = -Infinity;
  }

  _sizePopupCanvas() {
    sizeChart(document.getElementById('metricPopupCanvas'));
    this._lastChartPaint = -Infinity;
  }

  _updateExpandedMetrics() {
    if (!this.metersExpanded && !this.metricPopupOpen) return;
    const now = performance.now();
    if (now - this._lastChartPaint < (this.lowMotion ? 160 : 50)) return;
    this._lastChartPaint = now;
    if (this.drillPanel.open) this.drill.render();
    if (document.getElementById('envelopePanel').open) {
      document.getElementById('envelopeLegend').textContent =
        drawEnvelope(document.getElementById('envelopeCanvas'), this.analyzer);
    }
    if (this.metricPopupOpen) {
      this._renderPopupCanvas(this.metricPopupOpen);
      this._updatePopupValue(this.metricPopupOpen);
      return;
    }
    for (const card of document.querySelectorAll('.metric-card')) {
      const key = card.dataset.metric;
      const value = card.querySelector('.metric-card-value');
      const text = this._metricValue(key);
      if (value && value.textContent !== text) value.textContent = text;
      this._paintMetric(key, card.querySelector('canvas'));
    }
  }

  _paintMetric(key, canvas) {
    if (key === 'vowels') this._drawVowelPlot(canvas.id);
    else if (key === 'voicemap') this._drawVoiceMap(canvas.id);
    else {
      const series = key === 'weight' ? this.weightMode :
        key === 'attack' && this.attackMode !== 'combined' ? this.attackMode : key;
      drawHistory(canvas, this._metricHistory, series, performance.now() / 1000);
    }
  }

  _drawVowelPlot(canvasId) {
    const c = document.getElementById(canvasId);
    if (!c) return;
    const ctx = c.getContext('2d');
    const w = c.width, h = c.height;
    ctx.clearRect(0, 0, w, h);

    // Axes
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(w / 2, 0); ctx.lineTo(w / 2, h); ctx.stroke();

    // Reference vowel positions (approximate F2, F1 in Hz)
    const vowels = [
      { label: 'EE', f2: 2300, f1: 300 },
      { label: 'AH', f2: 1100, f1: 800 },
      { label: 'OO', f2: 800, f1: 350 },
      { label: 'EH', f2: 1800, f1: 550 },
      { label: 'AW', f2: 900, f1: 600 },
    ];

    // Conventional vowel-space orientation. High F2 is on the left.
    const mapF2 = f2 => clamp01((3500 - f2) / 3200) * w;
    const mapF1 = f1 => clamp01((f1 - 100) / 1200) * h;
    const dpr = c.chartScale || 1;
    // Reference labels
    ctx.font = `${12 * dpr}px "Space Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#b7bdda';
    for (const v of vowels) {
      const vx = mapF2(v.f2);
      const vy = mapF1(v.f1);
      ctx.fillText(v.label, vx, vy);
    }

    // Scatter points
    const pts = this._vowelPlotPoints;
    for (let i = 0; i < pts.length; i++) {
      const alpha = 0.2 + (i / pts.length) * 0.6;
      const size = 2 + (i / pts.length) * 2;
      ctx.fillStyle = `rgba(107, 203, 119, ${alpha})`;
      ctx.beginPath();
      ctx.arc(mapF2(pts[i].x), mapF1(pts[i].y), size * dpr, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // ---- Voice Map (pitch × resonance constellation) ----
  _voiceMapStatsFresh() {
    const t = performance.now() / 1000;
    if (!this._voiceMapStats || t - this._voiceMapStatsAt > 1) {
      this._voiceMapStats = summarizeVoiceCloud(this._voiceMapPoints);
      this._voiceMapStatsAt = t;
    }
    return this._voiceMapStats;
  }

  _voiceMapReadout() {
    const s = this._voiceMapStatsFresh();
    if (!s || s.n < 10) return '—';
    return 'Median ' + Math.round(s.medianHz) + ' Hz · ' + positionWord(s.medianRes);
  }

  _drawVoiceMap(canvasId) {
    const c = document.getElementById(canvasId);
    if (!c || !c.width) return;
    const ctx = c.getContext('2d');
    const w = c.width, h = c.height;
    const dpr = c.chartScale || 1;
    const MIN_HZ = 50, MAX_HZ = 600;
    const TRAIL_SECS = 4;
    // The card and the focus popup share this renderer; the popup earns slightly larger
    // type and a label for the middle of the resonance range.
    const large = h / dpr > 160;
    const fontPx = (large ? 13 : 11) * dpr;
    // Mark sizes scale with the canvas (floored at dpr) so fireflies/comet keep the same
    // visual proportion on the small card and the large focus popup.
    const sz = Math.max(dpr, Math.min(w, h) / 150);
    const X = (res) => clamp01(res) * w;
    const Y = (hz) => (1 - pitchHzToLogPosition(hz, MIN_HZ, MAX_HZ)) * h;

    ctx.clearRect(0, 0, w, h);
    const tint = p => alpha => meterColor(p.res, this.colorblindMode, alpha);

    // Log-pitch gridlines + Hz labels (equal vertical steps = equal musical intervals).
    // Labels sit ON the line, right-aligned in a quiet left gutter, so they read as part
    // of the grid instead of floating over the constellation.
    ctx.font = `${fontPx}px "Space Mono", monospace`;
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const gutter = 3 * dpr;
    for (const hz of [100, 200, 400]) {
      const y = Y(hz);
      const label = hz === 400 ? '400 Hz' : `${hz}`;
      const tw = ctx.measureText(label).width;
      ctx.beginPath(); ctx.moveTo(gutter * 2 + tw, y); ctx.lineTo(w, y); ctx.stroke();
      ctx.fillStyle = '#b4bad4';
      ctx.fillText(label, gutter, y);
    }
    // Resonance position on the active control range.
    for (const r of [0.25, 0.5, 0.75]) {
      const x = X(r);
      ctx.beginPath(); ctx.moveTo(x, h); ctx.lineTo(x, h - 4 * dpr); ctx.stroke();
      if (large && r === 0.5) {
        ctx.fillStyle = '#b4bad4';
        ctx.textAlign = 'center';
        ctx.fillText('Middle', x, h - 8 * dpr);
      }
    }
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#b4bad4';
    ctx.textAlign = 'left';
    ctx.fillText('Lower', gutter, h - 3 * dpr);
    ctx.textAlign = 'right';
    ctx.fillText('Upper', w - gutter, h - 3 * dpr);

    // Personal practice zone from the user's own pitch/resonance vibration rules
    // A SUSPENDED rule does not draw a target zone. The zone is the user's own goal read off
    // their alert thresholds, and a threshold whose metric they have not re-confirmed is not a
    // goal on this scale — drawing it would be the silent reinterpretation §3.5 forbids, in
    // pixels instead of haptics.
    const zone = voiceMapZoneFromRules((this.vibration?.rules || []).filter((r) => this._ruleOnCurrentScale(r)));
    if (zone) {
      const x0 = zone.resMin != null ? X(zone.resMin) : 0;
      const x1 = zone.resMax != null ? X(zone.resMax) : w;
      const y0 = zone.pitchMaxHz != null ? Y(zone.pitchMaxHz) : 0;
      const y1 = zone.pitchMinHz != null ? Y(zone.pitchMinHz) : h;
      ctx.fillStyle = 'rgba(255,255,255,0.035)';
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.setLineDash([3 * dpr, 3 * dpr]);
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      ctx.setLineDash([]);
    }

    const pts = this._voiceMapPoints;
    const now = performance.now() / 1000;

    // Density and age are visible independently of color.
    ctx.globalCompositeOperation = 'lighter';
    for (const p of pts) {
      const ageFade = Math.max(0.3, 1 - (now - p.t) / 300);
      const hue = tint(p);
      ctx.fillStyle = hue((0.04 + 0.10 * p.w) * ageFade);
      ctx.beginPath();
      ctx.arc(X(p.res), Y(p.hz), 1.1 * sz, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';

    // Home zone — mean ±1 SD ellipse of the session cloud (pitch SD in semitones)
    const s = this._voiceMapStatsFresh();
    if (s && s.n >= 20) {
      const stSpan = 12 * Math.log2(MAX_HZ / MIN_HZ); // full map height in semitones
      const rx = Math.max(3 * dpr, s.sdRes * w);
      const ry = Math.max(3 * dpr, (s.sdSemitones / stSpan) * h);
      ctx.beginPath();
      ctx.ellipse(X(s.meanRes), Y(s.meanHz), rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.03)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.3)';
      ctx.setLineDash([4 * dpr, 4 * dpr]);
      ctx.lineWidth = dpr;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Comet tail — the last few seconds of trajectory, brightening and thickening toward
    // now with an eased falloff (long faint tail, vivid tip). Segments spanning a silence
    // (>0.5 s gap) are not bridged. Additive, so the tail glows where it crosses the cloud.
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    for (let i = pts.length - 1; i >= 1; i--) {
      const p1 = pts[i], p0 = pts[i - 1];
      const age = now - p1.t;
      if (age > TRAIL_SECS) break;
      if (p1.t - p0.t > 0.5) continue;
      const k = Math.pow(1 - age / TRAIL_SECS, 1.4);
      const hue = tint(p1);
      ctx.strokeStyle = hue(0.06 + 0.40 * k);
      ctx.lineWidth = (0.5 + 2.5 * k) * sz;
      ctx.beginPath();
      ctx.moveTo(X(p0.res), Y(p0.hz));
      ctx.lineTo(X(p1.res), Y(p1.hz));
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';

    // The highlighted point requires a current measurement.
    const head = pts.length ? pts[pts.length - 1] : null;
    if (head) {
      const age = now - head.t;
      if (age < 0.18 && measuredResonance(this.analyzer) != null) {
        const conf = clamp01(this.analyzer.frameConfidence);
        const hue = tint(head);
        const hx = X(head.res), hy = Y(head.hz);
        const r = (4 + 3 * conf) * sz;
        const glow = ctx.createRadialGradient(hx, hy, 0, hx, hy, r * 2.4);
        glow.addColorStop(0, hue(0.35 + 0.55 * conf));
        glow.addColorStop(0.55, hue(0.18));
        glow.addColorStop(1, hue(0));
        ctx.fillStyle = glow;
        ctx.beginPath(); ctx.arc(hx, hy, r * 2.4, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = hue(0.5 + 0.5 * conf);
        ctx.beginPath(); ctx.arc(hx, hy, r * 0.55, 0, Math.PI * 2); ctx.fill();
      }
    }

    // Empty state
    if (pts.length < 5) {
      ctx.fillStyle = '#c5c9e4';
      ctx.textAlign = 'center';
      ctx.font = `${Math.round(9 * sz)}px "Space Mono", monospace`;
      ctx.fillText('Waiting for both readings', w / 2, h / 2);
    }
  }

  // Clearing one chart must leave calibration and session totals alone.
  _clearVoiceMap(btn) {
    this._voiceMapPoints.length = 0;
    this._voiceMapStats = null;
    this._voiceMapStatsAt = 0;
    this._voiceMapLastPush = 0;

    // Repaint the map + readouts immediately so the reset is visible even before the next frame.
    if (this.metricPopupOpen === 'voicemap') {
      this._renderPopupCanvas('voicemap');
      this._updatePopupValue('voicemap');
    }
    const vmEl = document.getElementById('expValVoiceMap');
    if (vmEl) vmEl.textContent = this._voiceMapReadout();

    if (btn) {
      const original = btn.textContent;
      btn.textContent = 'Map cleared';
      btn.disabled = true;
      setTimeout(() => { btn.textContent = original; btn.disabled = false; }, 1600);
    }
  }

  // ---- Metric Popup ----

  _openMetricPopup(metric) {
    this.metricPopupOpen = metric;
    const backdrop = document.getElementById('metricPopupBackdrop');
    const popup = document.getElementById('metricPopup');
    const title = document.getElementById('metricPopupTitle');
    const desc = document.getElementById('metricPopupDesc');
    // Tag the popup so per-metric layout (e.g. the Voice Map's wider frame + tall canvas) applies.
    if (popup) popup.dataset.metric = metric;

    const copy = {
      pitch: ['Pitch', 'Pitch is how high or low your voice sounds. The marker follows the current fundamental frequency from 50 to 600 Hz. Equal steps on the chart cover equal musical intervals. Try a comfortable phrase twice and listen for how the ending moves.'],
      resonance: ['Resonance', 'Lower, Middle and Upper show thirds of the selected range. The marker follows estimated formant spacing. Vowel, pitch, microphone and noise can move it. Compare the same phrase at a similar pitch. If there are gaps, try recording a take.'],
      bounce: ['Inflection', 'This relative cue rises with recent pitch movement. Try a statement and a question using the same words. Either amount of movement can suit your goal.'],
      vowels: ['Vowels', 'Dots show recent estimates of the first two formants, F1 and F2. Higher F1 is lower on the plot. Higher F2 is to the left. The letter pairs are approximate English examples and vary with speaker and accent.'],
      spectrum: ['Spectrogram', 'The chart shows sound energy after input filtering. Time runs left to right and frequency rises from 0 to 5,000 Hz. Brighter bands have more energy. They can be individual harmonics, background sounds or resonances.'],
      attack: ['Voice onset', 'Each dot represents the start of a voiced sound. Higher values suggest a quicker rise in volume. A consonant, a change of distance or microphone processing can change this cue. It cannot measure strain.'],
      weight: ['Tone balance', 'Compare the same vowel at a similar pitch and distance from the microphone. The high / low ratio compares energy at 2.5–5 kHz with energy near the first few harmonics. H1–H2 compares the levels of the first two harmonics. Neither measures vocal effort or fold thickness.'],
      voicemap: ['Voice map', 'Pitch rises vertically and resonance position increases to the right. Dots show recent paired measurements. The bright dot follows the latest pair. The ellipse shows typical variation. A rectangle shows your chosen alert thresholds, if set. Clearing the map keeps your calibration and session totals.'],
    };
    [title.textContent, desc.textContent] = copy[metric];
    const measurements = document.getElementById('metricResonanceDetails');
    measurements.hidden = metric !== 'resonance';
    measurements.open = false;
    backdrop.classList.add('show');
    popup.scrollTop = 0;
    this._updatePopupValue(metric);
    this.dialogManager.activate(popup, {
      initialFocus: document.getElementById('metricPopupClose'),
      onEscape: () => this._closeMetricPopup(),
    });
    this._sizePopupCanvas();
    this._renderPopupCanvas(metric);
  }

  _closeMetricPopup() {
    this.metricPopupOpen = null;
    document.getElementById('metricResonanceNumbers').textContent = '';
    this.dialogManager.deactivate(document.getElementById('metricPopup'));
    document.getElementById('metricPopupBackdrop').classList.remove('show');
    this._lastChartPaint = -Infinity;
  }

  _updatePopupValue(metric) {
    const value = document.getElementById('metricPopupValue');
    const caption = document.getElementById('metricPopupWindow');
    const average = this._avgWindowSecs > 0 ? this._avgWindowSecs + 's average' : 'Live';
    const scale = this.analyzer.resonanceProfileV2 ? 'Your range' : 'Default range';
    const labels = {
      pitch: average + ' · Chart shows the last 10s',
      resonance: average + ' · ' + scale + ' · Last 10s',
      bounce: 'Live · Last 10s',
      attack: (this._avgWindowSecs ? average : 'Last onset within 2s') + ' · Last 10s',
      weight: average + ' · Last 10s',
      vowels: 'Live · Up to 80 recent measurements',
      spectrum: 'Last 5s · Frequency in Hz',
      voicemap: scale + ' · Up to 90s of paired readings',
    };
    const text = this._metricValue(metric);
    if (metric === 'resonance') {
      const numbers = document.getElementById('metricResonanceNumbers');
      const reading = this._resonanceReadout(true);
      if (numbers.textContent !== reading) numbers.textContent = reading;
    }
    if (value.textContent !== text) value.textContent = text;
    if (caption.textContent !== labels[metric]) caption.textContent = labels[metric];
  }

  _renderPopupCanvas(metric) {
    this._paintMetric(metric, document.getElementById('metricPopupCanvas'));
  }
}

// Initialize if in main UI, export for testing harness
export const game = document.getElementById('app') ? new VoxBallGame() : null;

// Expose the live instance for host integrations (e.g. the Wear OS watch
// shell, which seeds vibration rules and reads alert state). Additive only —
// has no effect on the standalone web app.
if (typeof window !== 'undefined' && game) window.voxGame = game;
if (typeof window !== 'undefined') registerPwa();
