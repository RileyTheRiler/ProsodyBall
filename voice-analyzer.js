import { Spectrum, realCepstrum } from './audio-spectrum.js';
import { measuredResonance } from './live-feedback.js';
import {
  F3_FLOOR_HZ, ambiguousUpperAssignment, hasRhoticBand, LpcEstimator, periodicEvidence, supportedFormantBand,
} from './formant-estimator.js';
import { attachCapture, clippedWindow } from './audio-capture.js';
import {
  clamp01, computeFrameReliability, normalizeAgainstPercentiles, normalizeAgainstRange,
  computeWeightTarget, computeAttackHardness, computeSpectralCentroid, fitFormantDispersion,
  formantEstimateConfidence, computeCPP, aPosterioriSnrDb, snrToConfidence,
  snrTier, adaptiveOverSubtraction, NOISE_PROFILE_UPDATE_RATE, steadyStateWeight,
  selectResonanceMethod, semitoneSpread, noiseCalibrationKeepMask, roomCheckLooksLikeSpeech,
  fitPersonalRange, rangeFromExtremeSamples, fitFormantScale, formantPatternResiduals,
  resonanceAbsoluteV2, addScaleFit, poolLiveScale, resonanceScoreV1,
  classifyVowel, f2PositionFromResidual, normalizeResidualScale, VOWEL_TEMPLATE_FORMANTS,
  VOWEL_TEMPLATES, adaptVowelTemplates, ResonanceAggregator, frameValidity,
  formantMeasurementNoise, crossEstimatorAgreement, resonanceConfidence, RESONANCE_CONFIDENCE_FLOOR,
  spectralBrightness, windowHomogeneity, rhoticFromRho, residualScaleFactor,
  selectLpcCeiling, LPC_DEFAULT_CEILING_HZ, LPC_CEILING_CANDIDATES_HZ, FORMANT_NOISE_F0_REF_HZ,
  formantMaskedByNoise, FORMANT_MASK_MIN_SNR_DB,
} from './dsp-utils.js';
import {
  RESONANCE_METRIC_VERSION, RESONANCE_SCALE_ABSOLUTE, RESONANCE_SCALE_CONTROL, RESONANCE_POPULATION_SPAN,
  resonanceControl, spanFromPostures, makeResonanceProfile, makeReading,
  vowelReferencedReading,
} from './resonance-metric.js';
import { CENTROID_LO_HZ, CENTROID_HI_HZ, SNR_VOICE_BAND_LO_HZ, SNR_VOICE_BAND_HI_HZ } from './dsp-constants.generated.js';
import { SpeechGate } from './speech-gate.js';
import { estimatePitchYin } from './pitch-estimator.js';
import { mainsFilter } from './mains-rejection.js';

// ============================================================
// DSP TUNING CONSTANTS
// Centralised so they're easy to find, tweak, and document.
// ============================================================
const INTONATION_ST_DIVISOR = 6.0;        // Semitone std-dev mapped to [0,1] bounce (0–1 ST flat, 2–4 conversational, 4–6 expressive)
const BOUNCE_HOLD_DECAY = 0.985;
const TEMPO_TRANSITION_DIVISOR = 12;      // Energy crossings → [0,1] tempo
const VOWEL_ONSET_SECS = 0.15;           // Seconds of sustain before vowel metric starts rising (sustain/diagnostic mode)
const VOWEL_SATURATION_SECS = 0.6;       // Additional seconds to reach vowel = 1.0 (sustain/diagnostic mode)
const VOWEL_DECAY_RATE = 0.85;           // Per-frame decay multiplier when not vowel-like (sustain mode)
const VOWEL_CONNECTED_ONSET_SECS = 0.05; // Onset delay for connected-speech mode
const VOWEL_CONNECTED_SATURATION_SECS = 0.20; // Saturation time for connected-speech mode
const VOWEL_CONNECTED_DECAY_RATE = 0.92; // Per-frame decay for connected-speech mode
const ARTIC_SENSITIVITY_GAIN = 1.2;      // Gain applied to articulation normalisation
const MIN_NOISE_PROFILE_FRAMES = 8;      // Ambient frames needed before a per-bin noise profile is trusted
// Reported SNR is bounded before smoothing. Trust (snrToConfidence) and the over-subtraction
// factor both saturate at SNR_GREEN_DB, so readings past these edges carry no extra
// information — but an unbounded power ratio swings tens of dB per frame against near-digital
// silence (a hard noise gate, a clean recording's gaps), which makes the smoothed value, the
// tier, and the ball's vividness flap. Clamping keeps the tiers steady without touching the
// 10-20 dB region the ramp actually reads.
const SNR_DB_FLOOR = -10;
const SNR_DB_CEIL = 45;
const SYLLABLE_DEBOUNCE_SECS = 0.08;     // Minimum seconds between syllable onsets
const SYLLABLE_ON_MULT = 0.6;            // Energy range multiplier for syllable-on threshold
const SYLLABLE_OFF_MULT = 0.15;          // Energy range multiplier for syllable-off threshold
const SYLLABLE_IMPULSE_DECAY = 0.88;     // Per-frame decay of syllable impulse
// Estimator frames a formant may go unmeasured before it is dropped from the ΔF fit. Counted
// in frames where the estimator actually RAN (voiced + vowel-like), so ordinary silence never
// ages a formant out — only an estimator that keeps failing to find one does. ~12 frames is
// 0.2 s of continuous phonation at the rAF frame rate.
const FORMANT_STALE_FRAMES = 12;
// A short closure can sit inside a word. A longer lack of voicing separates
// attempts. Count audio time, since the pool itself only counts accepted fits.
const RESONANCE_PAUSE_SEC = 0.6;
// Half the span YIN reads (20 ms of signal + the 50 Hz lag = ~43 ms), so the resonance stage's
// voicing check is centred on the LPC window's centre. See VoiceAnalyzer._resonanceVoicing.
const RESONANCE_VOICING_HALF_SPAN_S = 0.0215;
// Frames a canonical formant may go unmeasured before its tracker restarts from the next
// measurement instead of gliding to it. Below the stale bound on purpose: a pause too short to
// clear the reading (~67 ms and up) is still long enough for the next vowel to be a different
// one, and the filter has no reason to trust a state it has not measured for that long. On the
// Hillenbrand recordings this took tracked F2 within 10% from 68.7% to 82.3% (2, 4 and 8 all
// within 0.4 points of each other); formant-tracker.test.mjs pins it.
const FORMANT_REACQUIRE_FRAMES = 4;
// The reference used to recognize vowel patterns spans several vowel
// nuclei. The meter gives the most recent sounds more weight. Otherwise
// even a full vowel can end before the previous sound stops dominating.
const FORMANT_SCALE_POOL_FRAMES = 100;
// Per-estimator calibration onto the shared confidence scale (see formantEstimateConfidence).
// Calibrated so all four report a comparable median confidence on clean read speech, measured
// against fixtures/audio-eval/rainbow_passage.wav at the live frame rate; the parity is locked
// by resonance-reliability.test.mjs so this can't silently drift apart again. These express
// scale only — between-method PRECISION is expressed once, in RESONANCE_METHOD_TRUST below.
const FORMANT_CONF_GAIN = {
  harmonic: 1.0,   // reference: peak prominence over the harmonic envelope's dynamic range
  cepstral: 1.0,   // same prominence currency as harmonic
  lpc: 2.1,        // pole-bandwidth score runs low; replaces an ad-hoc inline ×2.5
  centroid: 3.0,   // spectral concentration runs lowest of the four
};
// Measurement precision per estimator, used ONLY as the Kalman measurement-noise scale. Kept
// separate from FORMANT_CONF_GAIN so "how sure am I this frame has formants" and "how precise
// is this estimator when it is sure" stay distinct quantities.
const RESONANCE_METHOD_TRUST = {
  lpc: 1.0,      // precise root-solved values -> low measurement noise
  harmonic: 0.7, // good but harmonic-resolution limited
  cepstral: 0.5, // smooth but broad
  centroid: 0.3, // conflates pitch
};
// ============================================================
// PHASE 3 — ESTIMATOR DISCIPLINE (docs/RESONANCE_REDESIGN.md §5)
// ============================================================
// How often the secondary estimators run as cross-checks. §3.4 is the whole reason this is a
// number greater than 1: "three LPC solves per frame at 60 fps on a phone, a watch and an
// ESP32 is not affordable". The cross-checks are cheap (both work off the FFT magnitudes the
// frame already computed — no root solve), but they are still not free, and they are answering
// a question that does not change frame to frame: "is the primary estimator describing the
// same spectrum the other methods see?" Every 6th frame is 10 Hz at the 60 fps update rate,
// which is faster than any real tracking failure develops.
//
// The two run on OPPOSITE frames rather than together, so the per-frame cost is one
// cross-check, not two.
// EXPRESSED IN SECONDS, NOT FRAMES, and that is not a stylistic choice. DSP_CONTRACT's
// frame-rate fidelity section records what happens otherwise: "every EMA rate, steady-state
// tolerance and profile-learning duration in the resonance stage is expressed per frame — so
// the harness was validating the pipeline at an operating point no user ever runs at." A
// cross-check cadence in frames has the same defect, and it showed up as a number: at the
// 735-sample hop the reporting tools use (33 ms on the 22.05 kHz fixture) the pooled cepstral/
// LPC ratio is 1.057 and 10% of clean frames are suppressed; at the rAF loop's true 60 fps the
// same audio gives 1.275 and 33%. Same recording, same estimators, different statistic —
// because a 16-reading pool covered 3.2 s at one rate and 1.6 s at the other.
const CROSS_CHECK_PERIOD_SEC = 0.1;
// Seconds of cross-check history each secondary pools. ~2 s, the same order as the scale's own
// pooling window, which is the point: the two statistics have to describe the same stretch of
// speech.
const CROSS_CHECK_POOL_SEC = 2.0;
const CROSS_CHECK_MIN_POOL = 6;
// Frames of validity history the validity RATE is computed over — the term that reaches
// resonanceConfidence. One rejected frame is not a reason to stop showing a number; a run of
// them is. ~0.5 s at 60 fps.
const VALIDITY_HISTORY_FRAMES = 30;

const WEIGHT_TILT_BASE = 0.45;           // Baseline blend weight for spectral-tilt heaviness
const WEIGHT_H1H2_BLEND = 0.25;          // Max blend weight for the H1-H2 breathiness cue (× confidence)
const WEIGHT_CPP_BLEND = 0.30;           // Blend weight for CPP breathiness cue (× confidence); source-only, no filter contamination
const H1H2_HEAVY_DB = -2;                // H1-H2 (dB) anchor for pressed/heavy phonation
const H1H2_LIGHT_DB = 14;                // H1-H2 (dB) anchor for breathy/light phonation
const WEIGHT_SMOOTH_BASE = 0.10;         // Base EMA rate toward the weight target
const ATTACK_RISE_WINDOW_SECS = 0.06;    // Capture peak energy-rise within 60ms of an onset
const ATTACK_IMPULSE_DECAY = 0.90;       // Per-frame decay of the vocal-attack impulse
const ATTACK_RISE_LEARN_RATE = 0.02;     // EMA rate for the adaptive rise-rate ceiling
const ATTACK_ABRUPT_BLEND = 0.30;        // Blend weight for onset-abruptness vs amplitude-rise hardness

// The start and end of a session have no resonance reading. Zero is a
// legitimate position on the meter. Keep the diagnostic fields typed too.
const INITIAL_METRICS = Object.freeze({
  bounce: 0, vowel: 0, articulation: 0,
  pitch: 0, pitchEffort: 0,
  energy: 0, resonance: null,
  attack: 0, weight: 0,
  snrDb: 20, snrTier: 'green', snrConfidence: 1, speechLikelihood: 1,
  resSteadiness: 1, resMethod: 'harmonic',
});

// ============================================================
// VOICE ANALYZER
// ============================================================
export class VoiceAnalyzer {
  constructor() {
    this.lpc = new LpcEstimator();
    this._buffers = {}; // Pre-allocated typed arrays for performance
    this.audioCtx = null;
    this.analyser = null;
    this.analyserFormant = null;
    this.analyserHF = null;
    this.source = null;
    this.stream = null;
    this.audioElement = null; // store audio element for cleanup
    this.isActive = false;

    this.timeDomainData = null;
    this.hfFrequencyData = null;
    this.frequencyData = null; // full-spectrum for formant/resonance analysis
    this.formantFreqData = null; // dedicated low-smoothing spectrum for formant peaks

    // Pitch
    this.pitchHistory = [];
    this.pitchHistoryMax = 30;
    this.lastPitch = 0;
    this.lastVoicedHz = 0;
    this.smoothPitchHz = 160; // smoothed Hz for color mapping
    this.inputRms = 0; // RMS of the latest analysis window (absolute, not normalized)
    this._roomFft = null;
    this._pitchWorkspace = {};
    this._resonanceVoicingWorkspace = {};
    this.pitchConfidence = 0;  // 0=unreliable, 1=very confident (from YIN CMND)
    this.capture = null;
    this.captureStats = null;

    // Resonance — harmonic envelope formant estimation
    // 'auto' picks an estimator per-frame from the smoothed SNR (see selectResonanceMethod);
    // the rest force one estimator. 'auto' is the default so the live number leans on whichever
    // method degrades least in the current noise instead of one static choice.
    this.resonanceMethod = 'auto'; // 'auto' | 'harmonic' | 'cepstral' | 'lpc' | 'centroid'
    this.activeResonanceMethod = 'harmonic'; // estimator actually used this frame (resolves 'auto')
    this.smoothResonance = 0.5; // 0=low/dark resonance, 1=high/bright resonance
    this.smoothF1 = 500;        // smoothed F1 estimate (Hz)
    this.smoothF2 = 1500;       // smoothed F2 estimate (Hz) — primary resonance correlate
    this.smoothF3 = 2700;       // smoothed F3 estimate (Hz) — secondary resonance cue
    this.formantConfidence = 0;  // how reliable current F1/F2/F3 estimates are
    this.vowelLikelihood = 0;   // 0=not vowel-like, 1=strong vowel formants
    this.resonanceVoiced = false; // this frame passed the resonance stage's voicing check
    // Steady-state targeting: weight live frames by how "held" they are so vowel targets
    // dominate the estimate over onset/offset/coarticulation frames (see steadyStateWeight).
    this.formantSteadiness = 1;  // smoothed steady-state weight [floor..1] for the live score
    this._prevResF1 = 0;         // last accepted raw F1 candidate (for frame-to-frame delta)
    this._prevResF2 = 0;         // last accepted raw F2 candidate
    // Frames since each formant was last actually MEASURED (not merely coasted). smoothF1/2/3
    // hold their defaults until an estimator supplies a value and hold their last value when
    // one stops finding it — so without this, ΔF (55% of the resonance score) can be driven by
    // a constant 2700 Hz F3 the mic never saw. Anything past FORMANT_STALE_FRAMES is dropped
    // from the ΔF fit, which degrades to the F1/F2 pair instead of trusting a frozen number.
    this._f1Age = Infinity;
    this._f2Age = Infinity;
    this._f3Age = Infinity;
    this.dispersionFitQuality = 0;  // 0..1 goodness-of-fit of the last uniform-tube ΔF fit
    this.dispersionFormantsUsed = 0; // how many formants that fit actually used

    // ====== RESONANCE v2 (docs/RESONANCE_REDESIGN.md §5 — instrumented only) ======
    // Computed alongside v1 every frame and displayed nowhere. v1 above remains the
    // metric the ball, HUD, haptics, necklace and bulb all read.
    this.smoothF4 = 0;           // 0 = F4 never measured. No default: unlike F1/F2/F3 there is
                                 // no fallback value that is better than admitting absence,
                                 // and F3/F4 carry the scale regression between them, so a
                                 // fabricated F4 would be a fabricated tract length.
    this._f4Age = Infinity;
    this.formantScaleHz = 0;     // pooled, upper-formant-weighted ΔF (Hz) — the tract SIZE
    this.formantScaleFrameHz = 0;// this frame's unpooled weighted ΔF, for divergence logging
    this.apparentVtlV2Cm = 0;    // 35000 / (2·formantScaleHz)
    this.formantPattern = [];    // r_i = F_i/((i-0.5)·ΔF) — the tract SHAPE. Phase 2 input.
    // ---- THE TWO SCALES (§4). Phase 4: these are what the app displays. ----
    // Both are `null` when the frame produced no reading, never 0. 0 is a real position on
    // either axis — "as long a tract as this scale goes" — and a suppressed frame is not that.
    // Everything downstream tests for null; nothing coerces it.
    this.resonanceAbsolute = null;  // ΔF_scale / 2ΔF_ref. Perception model, cross-session,
                                    // cross-device. Never personally normalised, which is the
                                    // whole point of keeping it separate (§2.7).
    this.resonanceControl = null;   // where that sits inside a SPAN — the population span
                                    // until the user calibrates, their own after. Ball, HUD,
                                    // haptics. This is the displayed number.
    this.resonancePresent = false;  // one boolean the UI reads, so "is there a reading" is not
                                    // re-derived from three different fields in four places.
    this.formantScaleFitQuality = 0;
    this.formantScaleFormantsUsed = 0;
    this._scalePool = [];        // rolling window of per-frame weighted ΔF + confidence
    this._freshScaleFrames = 0;
    this._ambiguousPair = null;
    this._sinceScaleSec = 0;
    this.resonanceHeld = false;  // a visual bridge must never count as another observation
    this.resonanceEpoch = 0;

    // ------ Phase 2: vowel conditioning (docs/RESONANCE_REDESIGN.md §5) ------
    // Also instrumented only. None of this reaches the interface: §6 is explicit that the
    // user still sees one ring, and five internal variables is an implementation detail.
    this.formantPatternNormalized = [];  // formantPattern on the scale-invariant frame
    this.formantPatternScaleFactor = 0;  // ρ = ΔF_frame / ΔF_pooled. Phase 3's rhotic cue.
    this.vowelId = null;         // classified vowel, or null for "no vowel this frame".
                                 // null is a real answer, not a missing one — §6 requires
                                 // this to degrade to abstention rather than guess.
    this.vowelPosterior = 0;     // 0..1 confidence in that identity
    this.vowelDistance = 0;      // distance to the nearest template, in across-vowel SDs
    this.vowelAbstainReason = 'no-residuals';
    this.f2PositionRatio = 0;    // F2 / expected F2 for this vowel at this speaker's scale.
                                 // 0 = no reading; 1.0 = exactly on the published norm.
    this._v2FrameIndex = 0;      // frame counter, so nucleus gaps are detectable
    // Exercise mode drives what the ball would show; speech mode is what session statistics
    // read (§5). Both run over the same stream so they can never be computed from two
    // different frame sets and then compared.
    this.v2Aggregator = new ResonanceAggregator();
    this.f2PositionAggregator = new ResonanceAggregator();

    // ------ Phase 3: estimator discipline (docs/RESONANCE_REDESIGN.md §5) ------
    // Still instrumented only. §6: the user sees one ring; five internal variables is an
    // implementation detail and if it reaches the interface the redesign has failed.
    //
    // The canonical measurement. Root-solved LPC at this speaker's own analysis ceiling, run
    // every frame regardless of `resonanceMethod`, with its own Kalman filters so that nothing
    // downstream of it can be moved by which estimator the room's noise selected. v1 keeps its
    // own smoothF1/F2/F3 above and is untouched.
    this.canonicalF1 = 0;
    this.canonicalF2 = 0;
    this.canonicalF3 = 0;
    this.canonicalF4 = 0;
    this.canonicalConfidence = 0;
    this.canonicalSteadiness = 1;
    this._canF1Age = Infinity; this._canF2Age = Infinity;
    this._canF3Age = Infinity; this._canF4Age = Infinity;
    this._prevCanF1 = 0; this._prevCanF2 = 0;
    // Per-user LPC analysis ceiling. null = not calibrated, use the published default, which is
    // byte-identical to the pre-Phase-3 arithmetic. Set by calibrateLpcCeiling() (Phase 4 owns
    // the guided vowel-set UI that would call it) and nudged by the background re-check.
    this.lpcCeilingHz = null;
    this.lpcCeilingSource = 'default';   // 'default' | 'calibrated' | 'background'

    // ---- Which assignment defines the canonical MEASUREMENT (§5 Phase 4, item a) ----
    //
    // Phase 3 handed this over as a problem: the LPC loop admits a pole as F3 only above
    // 2000 Hz, P&B's adult-male /ɝ/ has F3 = 1690 Hz, and the live path therefore named a
    // synthesized /ɝ/ correctly on 0.0% of frames. Phase 3 could not widen the slot because the
    // assignment was shared with v1 and v1's output was frozen. Phase 4 retires v1, so the
    // constraint is gone and the question becomes a measurement rather than a blocker.
    //
    // 'standard' — the shipped policy. F3 admitted only above 2000 Hz.
    // 'rhotic'   — the widened floor (F3_RHOTIC_FLOOR_HZ) AS THE MEASUREMENT. Same solve, same
    //              pole list, second slot assignment, so no extra LPC.
    //
    // /ɝ/ IS NO LONGER THIS SETTING'S JOB (December 2026). The band rule (`_rhoticBandFrame`)
    // names /ɝ/ under either setting: a frame whose rhotic-capable F3 lies in [1500, 2000) Hz
    // close above F2, with no ordinary F3 in the standard pass, is /ɝ/, keeps its F3 out of the
    // scale fit and holds the shown scale. On tools/rho-rhotic.mjs's live stimuli (P&B F1–F3,
    // Hillenbrand men's F4) that names /ɝ/ on 100% of frames at F0 110/130/180 and no other
    // vowel as /ɝ/.
    //
    // What 'rhotic' still changes is every other frame with a pole under 2000 Hz: it feeds that
    // pole to the scale fit and the classifier as F3. On the stimuli that buys nothing; on the
    // Rainbow Passage it costs 2.3 points of vowel yield (90.7% → 88.4%) and moves the mean
    // displayed value 2.4 points (0.4737 → 0.4501). So it ships OFF. tools/rhotic-assignment.mjs
    // measures both settings and its --check asserts this one.
    //
    // History: before the band rule, measured with the old 3.5·ΔF fixture F4, 'rhotic' took /ɝ/
    // recall from 0% to 92.5% / 25.4% / 31.3% with 0.2–0.3% false positives, but read /ɝ/ as
    // /æ/ above F0 110. Phase 3's "manufactures rhotics at F0 180 (/ɔ/ → /ɝ/ on 47 of 67)" was
    // the ρ-corroborated detector's failure, not the slot's.
    this.canonicalAssignment = 'standard';

    // ---- The personal span, and the versioned profile it came from (§3.5, §5 Phase 4) ----
    // No profile = not calibrated = the PUBLISHED POPULATION SPAN, which is a real axis with
    // real ends rather than an absent one, so `resonanceControl` is defined on frame one and
    // the ball works out of the box. Calibrating replaces it with the speaker's own.
    //
    // The span is NOT reset by stop() or by a new session: it is a property of the speaker, it
    // is persisted, and losing it on reload is exactly the defect §3.5's "learned personal
    // ranges" bullet describes and that the grep in resonance-metric.js found to be the actual
    // state of the app before this phase.
    this.resonanceProfileV2 = null;
    this.resonanceSpan = RESONANCE_POPULATION_SPAN;
    this.resonanceSpanId = RESONANCE_POPULATION_SPAN.spanId;
    this.resonanceMetricVersion = RESONANCE_METRIC_VERSION;
    // The templates the classifier names vowels against. The shipped inventory until a
    // calibration profile carrying the speaker's own /æ/ is installed (adaptVowelTemplates);
    // persisted with that profile, and reset with it, for the same reasons the span is.
    this.vowelTemplates = VOWEL_TEMPLATES;
    this.vowelAdaptation = null;
    // Frame validity (§5). `frameValid` is this frame's verdict; the history behind it is what
    // reaches confidence, because one bad frame is not a reason to stop showing a number.
    this._steadyId = null;
    this.frameValid = false;
    this.frameInvalidReasons = [];
    this.canonicalRaw = [0, 0, 0, 0];      // this frame's raw LPC solve, pre-gate
    this.canonicalAccepted = [0, 0, 0, 0]; // what survived the gates
    this._noiseMaskedAge = Infinity;       // canonical frames since an F3/F4 was masked by noise
    this.formantMaskMinSnrDb = FORMANT_MASK_MIN_SNR_DB; // a posteriori band SNR below which F3/F4 is noise
    this.validityRate = 0;
    this._validityHistory = [];
    // The last VALID observation of EACH formant, so one rejected frame does not become the
    // reference a whole run is judged against, and a valid frame that missed F3 does not wipe
    // the F3 reference. Aged out on the same bound the scale fit uses.
    this._lastValidRef = [0, 0, 0, 0];
    this._lastValidRefAge = [Infinity, Infinity, Infinity, Infinity];
    this._lpcSolveCount = 0;             // LPC solves this session; tools/estimator-discipline.mjs
    // Cross-estimator agreement (§3.4). The secondaries never redefine the scale; they produce
    // this one number and nothing else.
    this.crossEstimatorAgreement = null; // null = no check has run yet
    this.crossCheckDeltaFHz = { cepstral: 0, harmonic: 0 };
    this._crossPool = { cepstral: [], harmonic: [] };
    this._crossCheckClock = 0;
    this._crossCheckTurn = 0;
    // The confidence model of §4's diagram, and the gate that suppresses the readout below it.
    this.resonanceConfidenceV2 = 0;
    this.resonanceSuppressionConfidence = 0;
    this.resonanceSuppressed = true;
    this.resonanceSuppressReason = 'no-reading';
    // The demoted centroid (§5, D1). A secondary brightness feature, never a resonance
    // substitute: it resolves no F3, so it cannot fit a tract or name a vowel.
    this.spectralBrightness = 0;
    // ρ, and whether this window makes it readable (Phase 2's hand-off).
    this.windowHomogeneityCv = 0;
    this.windowIsHomogeneous = true;
    this.rhoticDetected = false;         // the ρ detector's verdict (instrumented, not displayed)
    // Did the band rule read THIS frame as a rhotic (`_rhoticBandFrame`)? When it did and the
    // frame was shown, vowelId is 'ɝ'.
    this.rhoticFrame = false;
    this._lastFitQuality = 0;            // the last non-rhotic frame's scale-fit quality
    this.rhoRelative = 0;
    this.rhoReason = 'no-rho';
    this._rhoWindow = [];                // recent (rho, vowel) for the running median
    this._resFrameSeq = 0;
    this._lpcCacheFrame = -1; this._lpcCacheCeiling = 0; this._lpcCache = null;

    // Mean formant spacing (ΔF) -> apparent vocal-tract length.
    this.formantDispersionHz = 0;
    // Cepstral peak prominence for the optional tone feedback device.
    this.cppDb = 12;
    this.cppConfidence = 0;
    this._cppFrameCounter = 0;   // CPP runs every Nth frame (cost control)

    // Kalman filters for formants
    const initKalman = () => ({
      x: [0, 0], // [freq, velocity]
      P: [[10000, 0], [0, 1000]],
      Q: [[100, 0], [0, 10]],
      initialized: false
    });
    this._kalmanF1 = initKalman();
    this._kalmanF2 = initKalman();
    this._kalmanF3 = initKalman();
    this._kalmanF4 = initKalman();
    // Phase 3: the canonical path tracks its own formants. Sharing v1's filters would make the
    // canonical value depend on which estimator fed them, which is the whole thing this phase
    // removes; and the canonical filters carry F0 in their measurement noise, which v1's must
    // not, because v1's displayed output may not move.
    this._kalmanCanF1 = { ...initKalman(), noOvershoot: true };
    this._kalmanCanF2 = { ...initKalman(), noOvershoot: true };
    this._kalmanCanF3 = { ...initKalman(), noOvershoot: true };
    this._kalmanCanF4 = { ...initKalman(), noOvershoot: true };

    // Spectral tilt diagnostic (light vs heavy vocal weight)
    this.spectralTiltRawDb = -14;
    this.spectralTiltSmoothedDb = -14;
    this.spectralWeight = 0.5; // 0=heavy, 1=light
    this.spectralTiltConfidence = 0;
    this.inputClipped = false;
    this.lastAnalysisAt = null;
    this.lastVoicedAt = -Infinity;
    this.roomContaminated = false;

    // Vocal weight (heaviness, 0=light .. 1=heavy) and vocal attack (onset hardness)
    this.weightSmoothed = 0.5;
    this.prevGatedRms = 0;
    this.attackRisePeak = 0;
    this.attackWindowTimer = -1; // <0 = inactive; >=0 = counting up during capture window
    this.attackRiseCeiling = 0.02;
    this.attackImpulse = 0;
    this.onsetMeasurement = null;
    this.harmonicDifferenceDb = null;
    this.attackPeakTime = 0;     // time (s) into the onset window at which the rise peaked
    this.attackRiseHardness = 0; // latched per-onset rise-rate hardness (display sub-cue)
    this.attackAbruptness = 0;   // latched per-onset onset abruptness (display sub-cue)
    this.h1h2SmoothedDb = 6;     // smoothed H1-H2 (dB); ~6 ≈ modal-voice default → mid weight
    this.h1h2Confidence = 0;     // 0..1 trust in the current H1-H2 estimate

    // Energy
    this.energyHistory = [];
    this.energyHistoryMax = 40;
    this.smoothEnergy = 0;
    this.energyBaselineWindow = [];
    this.energyBaselineWindowMax = 120;
    this.energyPercentiles = { p50: 0.002, p75: 0.004, p90: 0.008 };

    // Syllable detection
    this.syllableState = 'silent';
    this.syllableThreshold = 0.015;
    this.lastSyllableTime = 0;
    this.syllableImpulse = 0;

    // Vowel
    this.sustainedDuration = 0;
    this.sustainedThreshold = 0.02;
    this.defaultSustainedThreshold = 0.02;
    // Ring buffer of recent voiced-segment durations for vowel mode detection.
    this._phonationDurations = [];
    this._phonationDurMax = 20;
    this._currentPhonationStart = -1; // timestamp when current voiced segment began

    // Adaptive Pitch Range
    this.pitchProfile = {
      samples: [],
      min: 80,     // Default fallback
      max: 380,    // Default fallback
      isLearned: false,
      voicedTime: 0,
      learningDuration: 5.0
    };

    // Adaptive Spectral Tilt Range
    this.tiltProfile = {
      samples: [],
      min: -34,    // Default heavy fallback
      max: -4,     // Default light fallback
      isLearned: false,
      voicedTime: 0,
      learningDuration: 5.0
    };

    // Adaptive Resonance Range — learns the user's OWN F1 / F2 / formant-dispersion span
    // during the first several seconds of voiced vowels, so the resonance score's 0% and
    // 100% mean *this speaker's* darkest and brightest rather than fixed population anchors.
    // Until learned, the score falls back to the fixed-anchor formulas (byte-identical to the
    // pre-calibration behaviour, which the golden eval asserts on). Not persisted — relearned
    // each session, exactly like pitchProfile / tiltProfile.
    this.resonanceProfile = {
      samples: [],      // {f1, f2, disp} from clean held-vowel frames
      f1Min: 300, f1Max: 900,     // fixed-anchor fallbacks (mirror the old formulas)
      f2Min: 1000, f2Max: 2400,
      dispMin: 1029, dispMax: 1250, // dispersion (Hz) at aVTL 17 cm (longer/darker) → 14 cm (shorter/brighter)
      isLearned: false,
      voicedTime: 0,
      learningDuration: 6.0
    };

    // Adaptive HF energy tracking (for articulation normalisation)
    this.hfEnergyWindow = [];
    this.hfEnergyWindowMax = 60;
    this.hfPercentiles = { p50: 0, p90: 0.02 };

    // Noise floor calibration
    this.pitchRoomFloor = 0;
    this.noiseFloor = 0.015; // default, will be calibrated
    this.hfNoiseFloor = 0; // HF baseline for fans/AC
    this.noiseCalibrationSamples = [];
    this.noiseCalibrationMags = []; // per-frame linear spectra, so loud frames can be removed
    this.noiseCalibrationVoiced = []; // per-frame "had a pitch" flags, to notice talking during the check
    this.noiseCalibrationSpeechSuspected = false;
    this.hfCalibrationSamples = [];
    this.noiseCalibrationDuration = 1.0; // seconds — longer for steady noise like fans
    this.noiseCalibrationTimer = 0;
    this.isCalibrated = false;
    this._mainsRetry = null;
    this.noiseAdaptRate = 0.002; // ongoing adaptation for changing environments

    // Per-frame SNR / noise-trust (Layer A feature packet; see docs/DSP_CONTRACT.md).
    // Start optimistic (assume a quiet room) so the UI doesn't flash red before the
    // first measurement lands.
    this.snrDb = 20;            // raw a-posteriori SNR over the voice band this frame
    this.snrDbSmoothed = 20;    // EMA used for the over-subtraction factor + tiering
    this.snrConfidence = 1;     // 0..1 trust derived from SNR; folds into the gate
    this.snrTier = 'green';     // 'green' | 'yellow' | 'red' for UI/haptics
    this.overSubFactor = 1.5;   // SNR-adaptive spectral over-subtraction (was hardcoded 1.5)
    // Scalar voice-band noise power, learned on pause frames. Only used when there is no
    // per-bin noise profile (calibration skipped/cancelled), so the fallback still measures
    // SNR over the same 300-3500 Hz band the calibrated path does. 0 = not yet learned.
    this.voiceBandNoisePow = 0;

    this.metrics = { ...INITIAL_METRICS };
    this.frameConfidence = 0; // overall frame confidence for game-level gating

    // Optional speech-only gate (see speech-gate.js). Off by default: it is a
    // second opinion layered on top of the SNR/confidence gate, and a user in a
    // quiet room gains nothing from it.
    this.speechGateEnabled = false;
    this.speechGate = new SpeechGate();
    this.isSpeechFrame = true;   // permissive when the gate is off
    this.speechLikelihood = 1;
    this.wasLastFrameReliable = false;
    this.noiseSpectralProfile = null;
  }

  // Helper to reuse typed arrays to prevent garbage collection spikes in hot loops
  _getBuffer(name, ArrayType, size) {
    if (!this._buffers[name] || this._buffers[name].length < size) {
      this._buffers[name] = new ArrayType(size);
    }
    return this._buffers[name];
  }

  async start(audioFile = null, inputOptions = {}) {
    // A browser permission prompt can outlive a cancelled start or a whole
    // session. A late stream must never replace the new session's input.
    if (this.audioCtx) this.stop();
    this.isPhoneMic = !!inputOptions.phoneMic;
    const request = this._activeInputRequest = {};
    const cancelled = () => this._activeInputRequest !== request;
    const abort = { ok: false, error: 'AbortError', message: 'Input cancelled' };
    try {
      this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();

      // Kick resume immediately (fire-and-forget) while still in the user-gesture
      // call stack so iOS Safari grants permission to un-suspend the context before
      // getUserMedia breaks the synchronous gesture chain.
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }

      if (audioFile) {
        // A file can contain someone else's voice. Temporarily use the
        // same default range and ceiling as an imported recording review.
        this._profileBeforeFile = this.resonanceProfileV2;
        this.clearResonanceProfile();
        this.audioElement = new Audio();
        this.audioElement.src = URL.createObjectURL(audioFile);
        this.audioElement.loop = false;

        if (this.audioCtx.state === 'suspended') {
          await this.audioCtx.resume();
          if (cancelled()) return abort;
        }

        this.source = this.audioCtx.createMediaElementSource(this.audioElement);
        // Connect to destination so user can hear it
        this.source.connect(this.audioCtx.destination);
      } else if (inputOptions.stream) {
        this.stream = inputOptions.stream;
        this.source = this.audioCtx.createMediaStreamSource(this.stream);
      } else {
        // Handle microphone input
        const requestedConstraints = {
          channelCount: { ideal: 1 },
          echoCancellation: inputOptions.echoCancellation === true,
          noiseSuppression: inputOptions.noiseSuppression === true,
          autoGainControl: inputOptions.autoGainControl === true,
        };
        if (inputOptions.deviceId) {
          requestedConstraints.deviceId = { exact: inputOptions.deviceId };
        }
        const stream = await navigator.mediaDevices.getUserMedia({ audio: requestedConstraints });
        if (cancelled()) {
          stream.getTracks().forEach(track => track.stop());
          return abort;
        }
        this.stream = stream;
        this.source = this.audioCtx.createMediaStreamSource(this.stream);
      }

      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 4096; // Larger window → better low-freq pitch resolution
      this.analyser.smoothingTimeConstant = 0.8;
      this.source.connect(this.analyser);

      // Dedicated formant analyser — lower smoothing for crisper spectral peaks
      this.analyserFormant = this.audioCtx.createAnalyser();
      this.analyserFormant.fftSize = 4096;
      this.analyserFormant.smoothingTimeConstant = 0.5; // Less temporal blur than main analyser
      this.source.connect(this.analyserFormant);

      this.analyserHF = this.audioCtx.createAnalyser();
      this.analyserHF.fftSize = 1024;
      this.analyserHF.smoothingTimeConstant = 0.3; // Fast response for consonant transients
      const hfFilter = this.audioCtx.createBiquadFilter();
      hfFilter.type = 'highpass';
      hfFilter.frequency.value = 2000; // Captures consonant bursts (s, t, k, etc.)
      this.source.connect(hfFilter);
      hfFilter.connect(this.analyserHF);

      this.timeDomainData = new Float32Array(this.analyser.fftSize);
      this.frequencyData = new Float32Array(this.analyser.frequencyBinCount);
      this.formantFreqData = new Float32Array(this.analyserFormant.frequencyBinCount);
      this.hfFrequencyData = new Uint8Array(this.analyserHF.frequencyBinCount);
      const track = this.stream?.getAudioTracks?.()[0];
      const settings = track?.getSettings?.() || {};
      this.captureStats = {
        mode: 'polling', frames: 0, dropped: 0, clipped: 0, interruptions: 0, endSample: null,
        sampleRate: this.audioCtx.sampleRate, inputRate: settings.sampleRate,
        channels: settings.channelCount,
        unknown: track ? ['echoCancellation', 'noiseSuppression', 'autoGainControl']
          .filter(key => settings[key] === undefined) : [],
        processing: ['echoCancellation', 'noiseSuppression', 'autoGainControl']
          .filter(key => settings[key] === true),
      };
      try {
        const capture = await attachCapture(this, hfFilter);
        if (cancelled()) {
          capture?.close();
          return abort;
        }
        this.capture = capture;
      } catch (err) {
        if (cancelled()) return abort;
        console.warn('Sample-clock capture unavailable. Using display timing.', err);
      }

      this.isActive = true;
      if (audioFile) this.finalizeNoiseCalibration();
      this.waitingForRoomCheck = !!inputOptions.waitForRoomCheck;

      // We must play it to get logic processing
      if (this.audioElement) {
        try {
          await this.audioElement.play();
          if (cancelled()) return abort;
        } catch (playErr) {
          if (cancelled()) return abort;
          console.error("Autoplay prevented:", playErr);
          this.stop();
          return { ok: false, error: "AutoPlayError", message: playErr.message };
        }
      }

      return { ok: true, audioElement: this.audioElement };
    } catch (e) {
      if (cancelled()) return abort;
      console.error('Mic/Audio access denied:', e);
      this.stop();
      return { ok: false, error: e.name, message: e.message };
    }
  }

  stop() {
    this._activeInputRequest = null;
    this.isActive = false;
    this.capture?.close();
    this.capture = null;
    this.feedbackPaused = false;
    this.isPhoneMic = false;
    this.roomCheckStart = 0;
    this.waitingForRoomCheck = false;
    this.smoothEnergy = 0;
    this.hfEnergyWindow = [];
    this.voiceBandNoisePow = 0;
    this.snrDb = this.snrDbSmoothed = 20;
    this.snrConfidence = 1;
    this.snrTier = 'green';
    this.syllableThreshold = 0.015;
    this.sustainedThreshold = this.defaultSustainedThreshold;
    this.lastPitch = 0;
    this.lastSyllableTime = 0;

    if (this.audioElement) {
      this.audioElement.onended = this.audioElement.onerror = null;
      this.audioElement.pause();
      URL.revokeObjectURL(this.audioElement.src);
      this.audioElement.src = "";
      this.audioElement = null;
    }

    if (this.source) { try { this.source.disconnect(); } catch (e) { } }
    // FIX: stop stream tracks so mic LED turns off
    if (this.stream) {
      this.stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
      this.stream = null;
    }
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      this.audioCtx.close().catch(() => { });
    }
    this.audioCtx = null;
    this.analyser = null;
    this.analyserFormant = null;
    this.analyserHF = null;
    this.source = null;
    // Release the last captured waveform and derived sample buffers. A
    // recording, if requested, owns its own audio. Never mutate a buffer
    // that might instead be a view into a file or a replay fixture.
    this.timeDomainData = this.frequencyData = this.formantFreqData = this.hfFrequencyData = null;
    this._rawSpectrumMag = this._roomFft = this._cppWorkspace = null;
    this._rawSpectrumFrame = -1;
    this._buffers = {};
    this.lpc = new LpcEstimator();
    this._pitchWorkspace = {};
    this._resonanceVoicingWorkspace = {};
    this.inputRms = this.frameConfidence = 0;
    this.pitchBeforeSpeechGate = this.confidenceBeforeSpeechGate = 0;
    this.speechGate.reset();
    this.isSpeechFrame = !this.speechGateEnabled;
    this.speechLikelihood = this.speechGateEnabled ? 0 : 1;
    this.pitchHistory = [];
    this.energyHistory = [];
    this.energyBaselineWindow = [];
    this.energyPercentiles = { p50: 0.002, p75: 0.004, p90: 0.008 };
    this.smoothPitchHz = 160;
    this.pitchConfidence = 0;
    this.lastPitch = this.lastVoicedHz = 0;

    this.smoothResonance = 0.5;
    this.smoothF1 = 500;
    this.smoothF2 = 1500;
    this.smoothF3 = 2700;
    this.formantConfidence = 0;
    this.vowelLikelihood = 0;
    this.resonanceVoiced = false;
    this.formantSteadiness = 1;
    this._prevResF1 = 0;
    this._prevResF2 = 0;
    // Infinity, not 0: after a restart no formant has been measured yet, so none may be trusted
    // into the ΔF fit until an estimator actually supplies one.
    this._f1Age = Infinity;
    this._f2Age = Infinity;
    this._f3Age = Infinity;
    this.dispersionFitQuality = 0;
    this.dispersionFormantsUsed = 0;
    this.smoothF4 = 0;
    this._f4Age = Infinity;
    this.formantScaleHz = 0;
    this.formantScaleFrameHz = 0;
    this.apparentVtlV2Cm = 0;
    this.formantPattern = [];
    this.resonanceAbsolute = null;
    this.resonanceControl = null;
    this.resonancePresent = false;
    this.formantScaleFitQuality = 0;
    this.formantScaleFormantsUsed = 0;
    this._scalePool = [];
    this._freshScaleFrames = 0;
    this._ambiguousPair = null;
    this._sinceScaleSec = 0;
    this.resonanceHeld = false;
    this.formantPatternNormalized = [];
    this.formantPatternScaleFactor = 0;
    this.vowelId = null;
    this.vowelPosterior = 0;
    this.vowelDistance = 0;
    this.vowelAbstainReason = 'no-residuals';
    this.f2PositionRatio = 0;
    this._v2FrameIndex = 0;
    this.v2Aggregator.reset();
    this.f2PositionAggregator.reset();
    // Phase 3 state. The selected ceiling is deliberately NOT reset: it is a property of the
    // speaker, not of the session, and re-running a multi-ceiling search from scratch every
    // time the mic restarts would throw away the one thing calibration produced.
    this.canonicalF1 = 0; this.canonicalF2 = 0; this.canonicalF3 = 0; this.canonicalF4 = 0;
    this.canonicalConfidence = 0;
    this.canonicalSteadiness = 1;
    this._canF1Age = Infinity; this._canF2Age = Infinity;
    this._canF3Age = Infinity; this._canF4Age = Infinity;
    this._prevCanF1 = 0; this._prevCanF2 = 0;
    this._steadyId = null;
    this.frameValid = false;
    this.frameInvalidReasons = [];
    this.canonicalRaw = [0, 0, 0, 0];
    this.canonicalAccepted = [0, 0, 0, 0];
    this._noiseMaskedAge = Infinity;
    this.validityRate = 0;
    this._validityHistory = [];
    this._lastValidRef = [0, 0, 0, 0];
    this._lastValidRefAge = [Infinity, Infinity, Infinity, Infinity];
    this._lpcSolveCount = 0;
    this.crossEstimatorAgreement = null;
    this.crossCheckDeltaFHz = { cepstral: 0, harmonic: 0 };
    this._crossPool = { cepstral: [], harmonic: [] };
    this._crossCheckClock = 0;
    this._crossCheckTurn = 0;
    this.resonanceConfidenceV2 = 0;
    this.resonanceSuppressionConfidence = 0;
    this.resonanceSuppressed = true;
    this.resonanceSuppressReason = 'no-reading';
    this.spectralBrightness = 0;
    this.windowHomogeneityCv = 0;
    this.windowIsHomogeneous = true;
    this.rhoticDetected = false;
    this.rhoticFrame = false;
    this._lastFitQuality = 0;
    this.rhoRelative = 0;
    this.rhoReason = 'no-rho';
    this._rhoWindow = [];
    this._resFrameSeq = 0;
    this._lpcCacheFrame = -1; this._lpcCacheCeiling = 0; this._lpcCache = null;
    this.formantDispersionHz = 0;
    this.cppDb = 12;
    this.cppConfidence = 0;
    this._cppFrameCounter = 0;

    const initKalman = () => ({
      x: [0, 0],
      P: [[10000, 0], [0, 1000]],
      Q: [[100, 0], [0, 10]],
      initialized: false
    });
    this._kalmanF1 = initKalman();
    this._kalmanF2 = initKalman();
    this._kalmanF3 = initKalman();
    this._kalmanF4 = initKalman();
    this._kalmanCanF1 = { ...initKalman(), noOvershoot: true };
    this._kalmanCanF2 = { ...initKalman(), noOvershoot: true };
    this._kalmanCanF3 = { ...initKalman(), noOvershoot: true };
    this._kalmanCanF4 = { ...initKalman(), noOvershoot: true };

    this.spectralTiltRawDb = -14;
    this.spectralTiltSmoothedDb = -14;
    this.spectralWeight = 0.5;
    this.spectralTiltConfidence = 0;
    this.inputClipped = false;
    this.lastAnalysisAt = null;
    this.lastVoicedAt = -Infinity;
    this.roomContaminated = false;
    this.weightSmoothed = 0.5;
    this.prevGatedRms = 0;
    this.attackRisePeak = 0;
    this.attackWindowTimer = -1;
    this.attackRiseCeiling = 0.02;
    this.attackImpulse = 0;
    this.onsetMeasurement = null;
    this.harmonicDifferenceDb = null;
    this.attackPeakTime = 0;
    this.attackRiseHardness = 0;
    this.attackAbruptness = 0;
    this.h1h2SmoothedDb = 6;
    this.h1h2Confidence = 0;
    this.sustainedDuration = 0;
    this._phonationDurations = [];
    this._currentPhonationStart = -1;
    this.syllableImpulse = 0;
    this.syllableState = 'silent';
    this.noiseCalibrationSamples = [];
    this.noiseCalibrationMags = []; // per-frame linear spectra, so loud frames can be removed
    this.noiseCalibrationVoiced = [];
    this.noiseCalibrationSpeechSuspected = false;
    this.hfCalibrationSamples = [];
    this.noiseCalibrationTimer = 0;
    this.isCalibrated = false;
    this._mainsRetry = null;
    this.pitchRoomFloor = 0;
    this.noiseFloor = 0.015;
    this.hfNoiseFloor = 0;
    this.pitchProfile = { samples: [], min: 80, max: 380, isLearned: false, voicedTime: 0, learningDuration: 5.0 };
    this.tiltProfile = { samples: [], min: -34, max: -4, isLearned: false, voicedTime: 0, learningDuration: 5.0 };
    this.resonanceProfile = { samples: [], f1Min: 300, f1Max: 900, f2Min: 1000, f2Max: 2400, dispMin: 1029, dispMax: 1250, isLearned: false, voicedTime: 0, learningDuration: 6.0 };
    Object.assign(this.metrics, INITIAL_METRICS);
    this.metrics.speechLikelihood = this.speechLikelihood;
    this.wasLastFrameReliable = false;
    this.noiseSpectralProfile = null;
    if (this._profileBeforeFile) {
      this.applyResonanceProfile(this._profileBeforeFile);
      this._profileBeforeFile = null;
    }
  }

  /** Reset calibration state so a fresh calibration can run cleanly */
  resetCalibration() {
    this._invalidateInput('calibrating');
    this.noiseCalibrationSamples = [];
    this.noiseCalibrationMags = []; // per-frame linear spectra, so loud frames can be removed
    this.noiseCalibrationVoiced = [];
    this.noiseCalibrationSpeechSuspected = false;
    this.hfCalibrationSamples = [];
    this.hfEnergyWindow = [];
    this.roomContaminated = false;
    this.noiseCalibrationTimer = 0;
    this.isCalibrated = false;
    this._mainsRetry = null;
    this.noiseSpectralProfile = null;
    this.voiceBandNoisePow = 0;
  }

  /**
   * Close out noise calibration from whatever ambient samples were collected, and flip
   * isCalibrated on. update() calls this when its timer completes; the wizard's
   * skip/cancel/timeout paths call it too, so they can never mark the analyzer calibrated
   * while noiseSpectralProfile still holds the raw per-bin SUM that this step averages.
   * An un-averaged sum reads N x too loud: it pinned SNR to the red tier (leaving the ball
   * permanently grey) and made spectral subtraction floor the whole spectrum.
   *
   * Below MIN_NOISE_PROFILE_FRAMES ambient frames the room is not characterised well enough
   * to trust a per-bin profile at all, so the profile is dropped and the session runs on the
   * scalar voice-band fallback instead — no profile beats a bad one.
   */
  // The room as last measured on this input, so the next session on the same microphone can start
  // calibrated. stop() resets the analyzer, and the wizard runs only once per page, so every
  // session after the first used to start from nothing: no per-bin noise profile (no spectral
  // subtraction), no consonant noise baseline (fan hiss read as articulation), no room pitch
  // floor, and the default 0.015 floor instead of the measured one. Nothing told the user.
  exportRoomCalibration({ includeFallback = false } = {}) {
    if (!this.isCalibrated || !this.audioCtx || (!includeFallback && !this.noiseSpectralProfile)) return null;
    return {
      sampleRate: this.audioCtx.sampleRate,
      noiseSpectralProfile: this.noiseSpectralProfile ? Float32Array.from(this.noiseSpectralProfile) : null,
      noiseFloor: this.noiseFloor,
      hfNoiseFloor: this.hfNoiseFloor,
      pitchRoomFloor: this.pitchRoomFloor,
      voiceBandNoisePow: this.voiceBandNoisePow,
      syllableThreshold: this.syllableThreshold,
      sustainedThreshold: this.sustainedThreshold,
      speechSuspected: this.noiseCalibrationSpeechSuspected,
      roomContaminated: this.roomContaminated,
    };
  }

  // Apply a snapshot from exportRoomCalibration() in place of a new room check. Refused unless the
  // analysis matches it exactly (sample rate and spectrum size): a profile measured on another
  // grid would be subtracted from the wrong frequencies.
  restoreRoomCalibration(snap, { includeFallback = false } = {}) {
    if (!snap || this.isCalibrated || !this.audioCtx || snap.sampleRate !== this.audioCtx.sampleRate) return false;
    const fallback = includeFallback && snap.noiseSpectralProfile === null;
    if (!this.frequencyData || (!fallback && snap.noiseSpectralProfile?.length !== this.frequencyData.length)) return false;
    this.noiseSpectralProfile = fallback ? null : Float32Array.from(snap.noiseSpectralProfile);
    this.noiseFloor = snap.noiseFloor;
    this.hfNoiseFloor = snap.hfNoiseFloor;
    this.pitchRoomFloor = snap.pitchRoomFloor;
    this.voiceBandNoisePow = snap.voiceBandNoisePow;
    this.syllableThreshold = snap.syllableThreshold;
    this.sustainedThreshold = snap.sustainedThreshold;
    this.noiseCalibrationSpeechSuspected = !!snap.speechSuspected;
    this.roomContaminated = !!snap.roomContaminated;
    this.noiseCalibrationSamples = [];
    this.noiseCalibrationMags = [];
    this.hfCalibrationSamples = [];
    this.waitingForRoomCheck = false;
    this._mainsRetry = mainsFilter(this.noiseSpectralProfile, this.audioCtx?.sampleRate);
    this.isCalibrated = true;
    console.log(`Room calibration reused: floor=${(this.noiseFloor * 1000).toFixed(1)}mRMS`);
    return true;
  }

  // Which input a room calibration belongs to: the device, its browser processing (echo
  // cancellation, noise suppression and gain control all change what the room sounds like) and
  // the sample rate. Null when it cannot be told: audio files, and streams with no device id
  // (the phone mic arrives over WebRTC and its room can change between sessions).
  roomCalibrationInputKey() {
    if (this.audioElement || !this.audioCtx) return null;
    const track = this.stream?.getAudioTracks?.()[0];
    const settings = track?.getSettings?.() || {};
    if (!settings.deviceId) return null;
    const flag = (v) => (v === true ? '1' : v === false ? '0' : '?');
    return [settings.deviceId, flag(settings.echoCancellation), flag(settings.noiseSuppression),
      flag(settings.autoGainControl), this.audioCtx.sampleRate].join('|');
  }

  finalizeNoiseCalibration() {
    if (this.isCalibrated) return;
    const samples = this.noiseCalibrationSamples;
    const n = samples.length;

    if (n >= MIN_NOISE_PROFILE_FRAMES) {
      // Frames that are not room noise are dropped BEFORE anything is measured from them. The
      // room check asks for quiet, but people cough, say "ok", or bump the desk — and a
      // mean + 4·std floor over one second is dominated by that one event: 10 frames of a word at
      // 0.1 RMS among 50 frames of 0.003 RMS room put the floor at ~0.16, pitch detection then
      // needed ~0.32 RMS, and the slow adaptation took ~19 s to bring it back. The outlier test
      // is robust (median + 6 × MAD-σ, with a relative floor on the scale so a perfectly steady
      // room does not reject its own ordinary variation), so in a quiet room nothing is dropped
      // and the floor is exactly what it was.
      const keep = noiseCalibrationKeepMask(samples);
      let kept = 0, sum = 0, sqSum = 0;
      for (let i = 0; i < n; i++) {
        if (!keep[i]) continue;
        kept++;
        sum += samples[i];
        sqSum += samples[i] * samples[i];
      }
      const mean = sum / kept;
      // Optimize standard deviation with single pass: Math.sqrt(E[X^2] - (E[X])^2)
      const std = Math.sqrt(Math.max(0, (sqSum / kept) - (mean * mean)));
      this.noiseCalibrationRejectedFrames = n - kept;
      // The outlier mask above copes with a cough or an "ok" — a minority of frames. It cannot
      // cope with someone talking through most of the second: then the speech IS the median, it
      // becomes the floor, and the session hears nothing quieter than that voice. That has to be
      // told to the person rather than silently accepted, so flag it for the wizard.
      this.noiseCalibrationSpeechSuspected = roomCheckLooksLikeSpeech(samples, this.noiseCalibrationVoiced);

      // Set floor at mean + 4*std — aggressively above ambient noise (fans, AC, etc)
      this.noiseFloor = Math.max(0.001, mean + std * 4);

      // HF noise floor — mean + 2*std of HF energy during silence (the same kept frames: a
      // cough is broadband, so it inflates the HF baseline and mutes articulation all session)
      const hfSamples = this.hfCalibrationSamples;
      let hfSum = 0, hfSqSum = 0, hfN = 0;
      for (let i = 0; i < hfSamples.length; i++) {
        if (i < n && !keep[i]) continue;
        hfN++;
        hfSum += hfSamples[i];
        hfSqSum += hfSamples[i] * hfSamples[i];
      }
      const hfMean = hfN ? hfSum / hfN : 0;
      const hfStd = hfN
        ? Math.sqrt(Math.max(0, (hfSqSum / hfN) - (hfMean * hfMean)))
        : 0;
      this.hfNoiseFloor = hfMean + hfStd * 2;

      this.pitchRoomFloor = mean + std * 4;
      this.roomContaminated = kept < n && this.noiseCalibrationMags.length !== n;
      if (this.roomContaminated) this.noiseSpectralProfile = null;

      // Average the accumulated spectral profile over the kept frames. Spectral subtraction
      // removes this profile from every frame for the rest of the session, so a word left in
      // it would be subtracted from the user's own voice.
      if (this.noiseSpectralProfile) {
        let divisor = n;
        const mags = this.noiseCalibrationMags || [];
        for (let f = 0; f < n; f++) {
          if (keep[f] || !mags[f] || mags[f].length !== this.noiseSpectralProfile.length) continue;
          for (let i = 0; i < this.noiseSpectralProfile.length; i++) this.noiseSpectralProfile[i] -= mags[f][i];
          divisor--;
        }
        for (let i = 0; i < this.noiseSpectralProfile.length; i++) {
          this.noiseSpectralProfile[i] = Math.max(0, this.noiseSpectralProfile[i] / divisor);
        }
      }
      this.noiseCalibrationMags = [];
      // A real calibration replaces the thresholds outright, so recalibrating into a
      // quieter room can lower them again.
      this.syllableThreshold = this.noiseFloor * 1.2;
      this.sustainedThreshold = this.noiseFloor * 1.5;
      console.log(`Noise calibrated: floor=${(this.noiseFloor * 1000).toFixed(1)}mRMS, hfFloor=${this.hfNoiseFloor.toFixed(4)}, frames=${n}`);
    } else {
      // Nothing measured — only raise the thresholds toward the fallback floor, never
      // lower ones an earlier calibration had already established.
      this.noiseSpectralProfile = null;
      this.noiseFloor = Math.max(0.008, this.noiseFloor || 0.01);
      this.syllableThreshold = Math.max(this.syllableThreshold || 0, this.noiseFloor * 1.2);
      this.sustainedThreshold = Math.max(this.sustainedThreshold || 0, this.noiseFloor * 1.5);
      console.log(`Noise calibration incomplete (${n} frames) — using scalar voice-band SNR fallback.`);
    }

    this.waitingForRoomCheck = false;
    this._mainsRetry = mainsFilter(this.noiseSpectralProfile, this.audioCtx?.sampleRate);
    this.isCalibrated = true;
  }

  /**
   * Reset the per-SPEAKER adaptive profiles (pitch / tilt / resonance) back to their unlearned
   * defaults so the next person recalibrates from scratch — for passing the app between people.
   * Deliberately keeps the room's NOISE calibration (isCalibrated / noiseFloor / noise profile)
   * intact, since the environment hasn't changed. Also neutralizes the live resonance readout so
   * the previous speaker's value doesn't linger on screen.
   */
  resetSpeakerProfiles() {
    this.pitchProfile = { samples: [], min: 80, max: 380, isLearned: false, voicedTime: 0, learningDuration: 5.0 };
    this.tiltProfile = { samples: [], min: -34, max: -4, isLearned: false, voicedTime: 0, learningDuration: 5.0 };
    this.resonanceProfile = { samples: [], f1Min: 300, f1Max: 900, f2Min: 1000, f2Max: 2400, dispMin: 1029, dispMax: 1250, isLearned: false, voicedTime: 0, learningDuration: 6.0 };
    this.smoothResonance = 0.5;
  }

  /**
   * Set the resonance range from a GUIDED calibration: two arrays each of {f1, f2, disp} samples
   * captured while the user deliberately held their darkest sound then their brightest. Maps the
   * dark extreme → 0% and the bright extreme → 100% (per axis), marks the profile learned, and
   * clears the passive-learning buffer so it can't overwrite the deliberate range. Returns false
   * (leaving the profile untouched) if any axis had no usable samples.
   */
  applyGuidedResonanceRange(dark, bright) {
    const f1 = rangeFromExtremeSamples(dark.f1, bright.f1, { minSpread: 120, absMin: 150, absMax: 1400 });
    const f2 = rangeFromExtremeSamples(dark.f2, bright.f2, { minSpread: 250, absMin: 700, absMax: 3200 });
    const disp = rangeFromExtremeSamples(dark.disp, bright.disp, { minSpread: 120, absMin: 600, absMax: 1800 });
    if (!f1 || !f2 || !disp) return false;
    const rp = this.resonanceProfile;
    rp.f1Min = f1.min; rp.f1Max = f1.max;
    rp.f2Min = f2.min; rp.f2Max = f2.max;
    rp.dispMin = disp.min; rp.dispMax = disp.max;
    rp.samples = [];
    rp.voicedTime = 0;
    rp.isLearned = true;
    this.smoothResonance = 0.5;
    return true;
  }

  // ================= Phase 4: the personal span, versioned ==========================
  //
  // docs/RESONANCE_REDESIGN.md §5's Phase 4 entry and §3.5. Three methods, and the ORDER they
  // are meant to be called in is the design:
  //
  //   1. `calibrateLpcCeiling(segments)` over the guided VOWEL SET — several distinct
  //      productions, one segment each, which is the input that search was built for.
  //   2. the three POSTURE holds, measured live AT THE CHOSEN CEILING, producing the absolute
  //      readings the span is built from.
  //   3. `applyVowelSetCalibration()`, which turns those into a span and a stored profile.
  //
  // Doing 2 before 1 would build the span on a ceiling that is about to change, and a span is
  // exactly the thing that must not be re-derived silently. This is also why the span is NOT
  // computed from the vowel-set holds: those are one posture, so they measure the speaker's
  // tract, not the speaker's range.

  // Install a parsed, version-checked profile. The only way the span ever moves.
  applyResonanceProfile(profile) {
    if (!profile || !profile.span || !Number.isFinite(profile.span.min) || !Number.isFinite(profile.span.max)) {
      return false;
    }
    this.resonanceProfileV2 = profile;
    this.resonanceSpan = {
      min: profile.span.min, max: profile.span.max,
      source: profile.spanSource || 'calibrated',
      metricVersion: profile.metricVersion,
    };
    this.resonanceSpanId = profile.spanId;
    // The user's own /æ/ travels with it too: it was measured on the same holds, at the same
    // ceiling. Derived here from the stored MEASUREMENT rather than stored as a template, so a
    // profile saved before a change to the adaptation rule is read under the current rule.
    const adapted = adaptVowelTemplates(profile.vowelPatterns ? profile.vowelPatterns['æ'] : null);
    this.vowelTemplates = adapted.templates;
    this.vowelAdaptation = { applied: adapted.applied, reason: adapted.reason, d2: adapted.d2 };
    // The ceiling travels with the span because they were measured together on the same voice.
    // A profile carrying a ceiling but restored onto a different microphone is still the right
    // ceiling — it is a property of the SPEAKER's tract, not of the room (§5 Phase 3).
    if (Number.isFinite(profile.ceilingHz) && profile.ceilingHz > 0) {
      if (profile.ceilingHz !== (this.lpcCeilingHz || LPC_DEFAULT_CEILING_HZ)) this.resetResonanceEvidence();
      this.lpcCeilingHz = profile.ceilingHz;
      this.lpcCeilingSource = 'calibrated';
    }
    // Moving the display span alone must never move the underlying measurement.
    if (this.resonancePresent) {
      this.metrics.resonance = this.resonanceControl = resonanceControl(this.resonanceAbsolute, this.resonanceSpan);
    }
    return true;
  }

  // Back to the published population span. Used by the settings "reset calibration" control and
  // when a stored profile is refused for being on another metric version — in both cases the
  // app falls back to an axis it can defend, rather than to no axis at all.
  clearResonanceProfile() {
    this.resetResonanceEvidence();
    this.resonanceProfileV2 = null;
    this.resonanceSpan = RESONANCE_POPULATION_SPAN;
    this.resonanceSpanId = RESONANCE_POPULATION_SPAN.spanId;
    this.lpcCeilingHz = null;
    this.lpcCeilingSource = 'default';
    this.vowelTemplates = VOWEL_TEMPLATES;
    this.vowelAdaptation = null;
  }

  // `postures` = { habitual: [absolute…], brighter: [absolute…], darker: [absolute…] }, each an
  // array of the live `resonanceAbsolute` readings collected during that posture's hold.
  // Suppressed frames contribute nothing — they are not readings — so the caller filters nulls
  // rather than pushing zeros, and `minSamples` is what stops a span being fitted to two frames.
  applyVowelSetCalibration({
    postures, ceilingHz = null, phraseAbsolute = null, at = null, minSamples = 8,
    vowelExcursion = null, vowelPatterns = null, vowelBaseline = null,
  } = {}) {
    const counts = {
      habitual: (postures?.habitual || []).length,
      brighter: (postures?.brighter || []).length,
      darker: (postures?.darker || []).length,
    };
    if (counts.brighter < minSamples || counts.darker < minSamples) {
      return { ok: false, reason: 'insufficient-samples', counts };
    }
    // The postures set where the span sits and how much of it a deliberate change traverses;
    // `vowelExcursion` sets how much room is left over for the vowels the speaker will actually
    // produce. Passing this speaker's own measured excursion is what stops the meter railing on
    // ordinary speech — see measureVowelSetExcursion and RESONANCE_ACROSS_VOWEL_HALF_EXCURSION.
    const span = spanFromPostures(postures, { vowelExcursion });
    if (!span) return { ok: false, reason: 'no-span', counts };
    const profile = makeResonanceProfile({
      span,
      ceilingHz: Number.isFinite(ceilingHz) ? ceilingHz : this.lpcCeilingHz,
      calibratedAt: at || new Date().toISOString(),
      postureSamples: counts,
      phraseAbsolute,
      vowelPatterns, vowelBaseline,
    });
    if (!this.applyResonanceProfile(profile)) return { ok: false, reason: 'apply-failed', counts };
    return { ok: true, profile, span, counts };
  }

  // The reading, packaged so it can be stored or aggregated without the caller having to
  // remember which scale it is on or which version produced it. §3.5's first requirement, in
  // the one place that knows all three facts.
  currentResonanceReading(scale = RESONANCE_SCALE_CONTROL) {
    const value = scale === RESONANCE_SCALE_ABSOLUTE ? this.resonanceAbsolute : this.resonanceControl;
    if (value == null) return null;
    return makeReading(value, {
      scale,
      metricVersion: RESONANCE_METRIC_VERSION,
      spanId: scale === RESONANCE_SCALE_CONTROL ? this.resonanceSpanId : null,
    });
  }

  // Per-bin A-weighting lookup table. The gain for a bin depends only on the bin's
  // centre frequency, which is fixed for a given (sampleRate, fftSize) — computing
  // sqrt/log10/pow for hundreds of bins on every frame is wasted work.
  _aWeightTableFor(fftBinHz, numBins) {
    if (!this._aWeightTable || this._aWeightTable.length !== numBins || this._aWeightTableBinHz !== fftBinHz) {
      const t = new Float32Array(numBins);
      for (let i = 0; i < numBins; i++) t[i] = this._aWeightGain(i * fftBinHz);
      this._aWeightTable = t;
      this._aWeightTableBinHz = fftBinHz;
    }
    return this._aWeightTable;
  }

  // Helper: IEC 61672 A-weighting gain (linear)
  _aWeightGain(freqHz) {
    if (freqHz < 20) return 0.01;
    const f2 = freqHz * freqHz;
    const f4 = f2 * f2;
    const num = 12194 * 12194 * f4;
    const den = (f2 + 20.6 * 20.6) * Math.sqrt((f2 + 107.7 * 107.7) * (f2 + 737.9 * 737.9)) * (f2 + 12194 * 12194);
    const Ra = num / den;
    const A = 20 * Math.log10(Ra) + 2.0;
    return Math.pow(10, A / 10);
  }

  // A canonical formant that has gone unmeasured for more than FORMANT_REACQUIRE_FRAMES starts
  // its tracker afresh at the next measurement. Without this the filter carries the vowel before
  // a pause into the one after it with undiminished confidence (it never predicts while
  // unmeasured, so its covariance never grows), and reads the new vowel as the old one for the
  // first several frames.
  _reacquireIfLost(filter, unmeasuredFrames) {
    if (unmeasuredFrames > FORMANT_REACQUIRE_FRAMES) filter.initialized = false;
  }

  // Helper: 1D Constant-Velocity Kalman Filter Update
  _kalmanUpdate(filter, measurement, measurementNoise) {
    const dt = 1; // 1 frame
    // 1. Predict
    let [x, v] = filter.x;
    let P = filter.P;
    const Q = filter.Q;

    if (!filter.initialized) {
      filter.x = [measurement, 0];
      filter.P = [[10000, 0], [0, 1000]];
      filter.initialized = true;
      return measurement;
    }

    // x_pred = F * x
    const x_pred = [x + v * dt, v];

    // P_pred = F * P * F^T + Q
    const P_pred = [
      [P[0][0] + dt * P[1][0] + dt * (P[0][1] + dt * P[1][1]) + Q[0][0], P[0][1] + dt * P[1][1] + Q[0][1]],
      [P[1][0] + dt * P[1][1] + Q[1][0], P[1][1] + Q[1][1]]
    ];

    // 2. Update
    // y = z - H * x_pred (H = [1, 0])
    const y = measurement - x_pred[0];

    // S = H * P_pred * H^T + R
    const S = P_pred[0][0] + measurementNoise;

    // K = P_pred * H^T / S
    const K = [P_pred[0][0] / S, P_pred[1][0] / S];

    // x = x_pred + K * y
    filter.x = [x_pred[0] + K[0] * y, x_pred[1] + K[1] * y];

    // P = (I - K * H) * P_pred
    filter.P = [
      [(1 - K[0]) * P_pred[0][0], (1 - K[0]) * P_pred[0][1]],
      [-K[1] * P_pred[0][0] + P_pred[1][0], -K[1] * P_pred[0][1] + P_pred[1][1]]
    ];

    // NO OVERSHOOT PAST THE EVIDENCE (canonical filters only). A constant-velocity model treats
    // a step as the start of a ramp: on a vowel change it builds velocity on the way up and
    // carries the estimate 14–18% of the step PAST the new value, whatever R is, and takes ten
    // frames to come back (measured: held /ʌ/ after /u/, true F1 649 Hz, tracked F1 peaking at
    // 696 Hz, read as /ɑ/ for six frames). Once the estimate has passed the measurement in the
    // direction it is moving, the velocity that carried it there is not evidence of further
    // motion, so it is dropped. A glide never trips this — the estimate trails the measurements
    // — so rise time and glide lag are unchanged; only the overshoot goes (to 2–4% of a step).
    if (filter.noOvershoot && (filter.x[0] - measurement) * filter.x[1] > 0) filter.x[1] = 0;

    return filter.x[0];
  }

  // ========================================================
  // YIN pitch detector — research-grade monophonic f0 estimation
  // Based on de Cheveigné & Kawahara (2002)
  // Steps: difference function → cumulative mean normalized
  //        difference → absolute threshold → parabolic interp
  // Plus median filter for octave-jump suppression
  // ========================================================
  _percentile(values, p) {
    if (!values.length) return 0;
    // OPTIMIZATION: Use quickselect algorithm to find percentile without fully sorting
    const k = Math.min(values.length - 1, Math.max(0, Math.floor((values.length - 1) * p)));
    return this._quickselect([...values], k, 0, values.length - 1);
  }

  _quickselect(arr, k, left, right) {
    while (left < right) {
      const pivotIndex = this._partition(arr, left, right);
      if (pivotIndex === k) {
        return arr[k];
      } else if (k < pivotIndex) {
        right = pivotIndex - 1;
      } else {
        left = pivotIndex + 1;
      }
    }
    return arr[k];
  }

  _partition(arr, left, right) {
    const pivot = arr[right];
    let i = left;
    for (let j = left; j < right; j++) {
      if (arr[j] <= pivot) {
        const temp = arr[i];
        arr[i] = arr[j];
        arr[j] = temp;
        i++;
      }
    }
    const temp = arr[i];
    arr[i] = arr[right];
    arr[right] = temp;
    return i;
  }

  // Keep the legacy lastPitch field fresh for existing consumers.
  get currentPitch() { return this.lastPitch; }
  get pitchIsFresh() { return this.currentPitch > 0; }
  get roomHasLowTone() { return !!this._mainsRetry; }

  _windowPitch(td, live, magnitude) {
    const sampleRate = this.audioCtx.sampleRate;
    const end = live ? td.length : Math.min(td.length,
      (td.length >> 1) + Math.round(RESONANCE_VOICING_HALF_SPAN_S * sampleRate));
    const estimate = samples => estimatePitchYin(live ? samples : samples.subarray(0, end), {
      sampleRate, live,
      // The broadband game floor has an artificial lower bound. Require
      // headroom over actual measured room noise without inheriting that clamp.
      minRms: this.isCalibrated ? Math.max(this.pitchRoomFloor * 1.5, this.noiseFloor * 0.8) : 0.015,
      workspace: live ? this._pitchWorkspace : this._resonanceVoicingWorkspace,
    });
    const raw = estimate(td);
    // Only retry a measured period. A live frame cannot borrow future
    // support for an unvoiced interval as a recorded analysis can.
    return this._mainsRetry && raw.hz && magnitude
      ? this._mainsRetry(raw, td, magnitude, estimate) : raw;
  }

  detectPitch(magnitude) {
    const result = this._windowPitch(this.timeDomainData, true, magnitude);
    this.pitchConfidence = result.confidence;
    return result.hz;
  }

  // Voicing for the RESONANCE stage, judged on the same stretch of audio the formants describe.
  //
  // YIN reads only the newest ~43 ms of the 4096-sample buffer (20 ms of signal plus a 50 Hz
  // lag), so detectPitch() answers "is the last 43 ms voiced?". The LPC reads the whole 93 ms
  // window, centred ~25 ms earlier. In connected speech that mismatch matters: a frame whose
  // formants describe the middle of a vowel was judged voiced or not by the consonant after it,
  // and a frame whose newest audio had reached the vowel was analysed while the LPC window still
  // sat on the consonant before it. Measured on LibriSpeech dev-clean
  // (tools/connected-speech-benchmark.mjs), judging voicing on the window's centre names 28.0%
  // of stressed content-word vowels instead of 26.2%; Hillenbrand's isolated vowels go 61.4 ->
  // 61.9% of tokens. Displayed pitch keeps detectPitch(): centring that would add ~25 ms of
  // latency (tools/pitch-accuracy.mjs). Only the canonical/v2 stream uses this check; the
  // legacy v1 path keeps its gate on displayed pitch so its golden vectors stay valid.
  //
  // Same detector, level floor and speech gate as detectPitch(). Keep
  // interpolation centered for LPC instead of weighting recent samples.
  _resonanceVoicing() {
    if (!this.isSpeechFrame) return { hz: 0, confidence: 0 };
    return this._centeredPitch(this.timeDomainData);
  }

  _centeredPitch(td) {
    // Buffered analysis windows have no corresponding current spectrum.
    return this._windowPitch(td, false, td === this.timeDomainData ? this._rawSpectrumMag : null);
  }

  update(dt) {
    if (!this.isActive || !this.analyser || this.capture || this.waitingForRoomCheck) return;
    this.analyser.getFloatTimeDomainData(this.timeDomainData);
    if (this.captureStats) this.captureStats.frames++;
    this._analyzeFrame(dt, performance.now() / 1000);
  }

  _invalidateInput(reason) {
    this.pitchBeforeSpeechGate = this.confidenceBeforeSpeechGate = 0;
    this.lastPitch = this.pitchConfidence = this.frameConfidence = 0;
    this.lastVoicedAt = -Infinity;
    this.isSpeechFrame = false;
    this.resonanceVoiced = false;
    this.metrics.energy = 0;
    this._currentPhonationStart = -1;
    this.resetResonanceEvidence();
    this.frameInvalidReasons = [reason];
    this.resonanceSuppressReason = reason;
  }

  // Analyze this window alone when measuring the room. The smoothed
  // spectrum can still contain the preceding word in a silent pause.
  // Worklet capture already has the transform. The AnalyserNode fallback
  // needs its own only for calibration, pause updates and per-pole checks.
  _currentMagnitude(current) {
    if (current) return current;
    if (this._roomFft?.window.length !== this.timeDomainData.length) {
      this._roomFft = new Spectrum(this.timeDomainData.length);
    }
    this._roomFft.transform(this.timeDomainData);
    return this._roomFft.magnitude;
  }

  _analyzeFrame(dt, now, currentSpectrum = null) {
    if (this.feedbackPaused) return;
    this.lastAnalysisAt = performance.now();
    this.onsetMeasurement = null;
    this.harmonicDifferenceDb = null;
    this.inputClipped = clippedWindow(this.timeDomainData);
    if (this.inputClipped) {
      if (this.captureStats) this.captureStats.clipped++;
      this._invalidateInput('clipped');
      return;
    }
    let rms = 0;
    for (let i = 0; i < this.timeDomainData.length; i++) {
      rms += this.timeDomainData[i] * this.timeDomainData[i];
    }
    rms = Math.sqrt(rms / this.timeDomainData.length);
    // Absolute input level of this window. metrics.energy is relative to the speaker's recent
    // loudness, so it cannot say "a voice is being heard" or drive a level meter.
    this.inputRms = rms;

    // --- Noise floor calibration ---
    // Collect ambient noise samples for ~1s, then compute thresholds
    if (!this.isCalibrated) {
      this.noiseCalibrationTimer += dt;
      this.noiseCalibrationSamples.push(rms);
      // Was this frame pitched? Room noise almost never is; a voice usually is. One YIN pass per
      // frame for about a second — cheap, and only while calibrating.
      const calPitch = estimatePitchYin(this.timeDomainData, {
        sampleRate: this.audioCtx.sampleRate, workspace: this._pitchWorkspace,
      });
      this.noiseCalibrationVoiced.push(calPitch.hz > 0 && calPitch.confidence >= 0.5);
      // Also sample HF energy during calibration (for fan/AC baseline)
      if (!this.capture) this.analyserHF.getByteFrequencyData(this.hfFrequencyData);
      let hfSample = 0;
      for (let i = 0; i < this.hfFrequencyData.length; i++) hfSample += this.hfFrequencyData[i];
      this.hfCalibrationSamples.push(hfSample / (this.hfFrequencyData.length * 255));

      const calibrationMag = this._currentMagnitude(currentSpectrum);
      if (!this.noiseSpectralProfile) {
        this.noiseSpectralProfile = new Float32Array(this.frequencyData.length);
      }
      const frameMags = new Float32Array(this.frequencyData.length);
      this.noiseCalibrationMags.push(frameMags);
      for (let i = 0; i < this.frequencyData.length; i++) {
        const mag = calibrationMag[i];
        this.noiseSpectralProfile[i] += mag;
        frameMags[i] = mag;
      }

      if (this.noiseCalibrationTimer >= this.noiseCalibrationDuration) {
        this.finalizeNoiseCalibration();
      }
      // During calibration, don't trigger any metrics
      return;
    }

    const raw = this._currentMagnitude(currentSpectrum);
    let pitch = this.detectPitch(raw);
    // --- Slow ongoing noise floor adaptation (for changing environments) ---
    if (rms < this.noiseFloor * 1.5 && !pitch) {
      this.noiseFloor += (rms * 1.2 - this.noiseFloor) * this.noiseAdaptRate;
      this.noiseFloor = Math.max(0.001, this.noiseFloor);
      this.syllableThreshold = this.noiseFloor * 1.2;
      this.sustainedThreshold = this.noiseFloor * 1.5;
    }

    // --- Gate: subtract noise floor from RMS ---
    const gatedRms = Math.max(0, rms - this.noiseFloor);
    this.smoothEnergy += (gatedRms - this.smoothEnergy) * 0.15;

    this.energyHistory.push(gatedRms);
    if (this.energyHistory.length > this.energyHistoryMax) this.energyHistory.shift();
    this.energyBaselineWindow.push(gatedRms);
    if (this.energyBaselineWindow.length > this.energyBaselineWindowMax) this.energyBaselineWindow.shift();
    if (this.energyBaselineWindow.length >= 12) {
      this.energyPercentiles.p50 = this._percentile(this.energyBaselineWindow, 0.5);
      this.energyPercentiles.p75 = this._percentile(this.energyBaselineWindow, 0.75);
      this.energyPercentiles.p90 = this._percentile(this.energyBaselineWindow, 0.9);
    }

    // --- HF energy (articulation) — gated against both main noise floor and HF baseline ---
    if (!this.capture) this.analyserHF.getByteFrequencyData(this.hfFrequencyData);
    let hfEnergy = 0;
    for (let i = 0; i < this.hfFrequencyData.length; i++) {
      hfEnergy += this.hfFrequencyData[i];
    }
    hfEnergy = hfEnergy / (this.hfFrequencyData.length * 255);
    // Keep percentiles in raw units. Normalization subtracts the baseline once.
    if (hfEnergy <= this.hfNoiseFloor) hfEnergy = 0;
    // Only gate if WELL below speech level — consonants can be brief and quiet
    if (rms < this.noiseFloor * 1.3) hfEnergy = 0;

    // Track HF energy percentiles for adaptive articulation normalisation
    if (hfEnergy > 0) {
      this.hfEnergyWindow.push(hfEnergy);
      if (this.hfEnergyWindow.length > this.hfEnergyWindowMax) this.hfEnergyWindow.shift();
      if (this.hfEnergyWindow.length >= 8) {
        this.hfPercentiles.p50 = this._percentile(this.hfEnergyWindow, 0.5);
        this.hfPercentiles.p90 = this._percentile(this.hfEnergyWindow, 0.9);
      }
    }

    if (!this.capture) this.analyser.getFloatFrequencyData(this.frequencyData);
    // --- Spectral subtraction + per-frame voice-band SNR ---
    // Over-subtraction adapts to the *previous* frame's smoothed SNR (SNR moves slowly
    // relative to the frame rate, so this frame's factor is known before the loop). On
    // detected pause frames we also EMA the per-bin noise profile toward the current
    // spectrum, so a changing room (HVAC cycling, car RPM) re-tracks instead of
    // mis-subtracting a profile frozen at calibration time.
    this.overSubFactor = adaptiveOverSubtraction(this.snrDbSmoothed);
    const snrBinHz = this.audioCtx.sampleRate / this.analyser.fftSize;
    const SNR_LO_HZ = SNR_VOICE_BAND_LO_HZ, SNR_HI_HZ = SNR_VOICE_BAND_HI_HZ; // voice band (from spec); excludes <300 Hz rumble
    const profileRate = rms < this.noiseFloor * 1.5 && !(pitch > 0 && this.pitchConfidence > 0.35)
      ? NOISE_PROFILE_UPDATE_RATE : 0;
    const profiled = this.isCalibrated && this.noiseSpectralProfile;
    this._rawSpectrumMag = raw;
    this._rawSpectrumFrame = this._resFrameSeq + 1;
    if (profiled) {
      let snrSigPow = 0, snrNoisePow = 0;
      // This frame's spectrum before smoothing or subtraction, for the per-formant noise test in the
      // canonical path (formantMaskedByNoise). After subtraction every band looks clean, which
      // is exactly what that test must not be fooled by.
      for (let i = 0; i < this.frequencyData.length; i++) {
        let signalMag = Math.pow(10, this.frequencyData[i] / 20);
        if (profileRate > 0) {
          // A pause frame is a fresh ambient sample: nudge the per-bin profile toward it.
          this.noiseSpectralProfile[i] += (raw[i] - this.noiseSpectralProfile[i]) * profileRate;
        }
        let noiseMag = this.noiseSpectralProfile[i] || 0;
        const fHz = i * snrBinHz;
        if (fHz >= SNR_LO_HZ && fHz <= SNR_HI_HZ) {
          snrSigPow += (profileRate ? raw[i] : signalMag) ** 2;
          snrNoisePow += noiseMag * noiseMag;
        }
        // SNR-adaptive over-subtraction (floor 0.01) — replaces the old constant 1.5.
        let cleanMag = Math.max(0.01 * signalMag, signalMag - this.overSubFactor * noiseMag);
        // Re-convert to dB scale for native compatibility with downstream dsp engines
        this.frequencyData[i] = cleanMag > 1e-10 ? 20 * Math.log10(cleanMag) : -200;
      }
      this.snrDb = aPosterioriSnrDb(snrSigPow, snrNoisePow);
    } else {
      // Pre-calibration / calibration-skipped fallback. Measure the SAME voice-band
      // a-posteriori SNR the calibrated path does, but against a scalar voice-band noise
      // power learned on pause frames instead of a per-bin profile.
      //
      // This used to be a broadband amplitude ratio (rms / noiseFloor), which compared the
      // whole spectrum — rumble, handling noise, HVAC — against a scalar floor that itself
      // has a hard 0.01 minimum. Ordinary conversational speech scored ~6-14 dB that way and
      // so never cleared the 20 dB green threshold, leaving snrConfidence near zero and the
      // ball grey for the entire session whenever the calibration wizard was skipped.
      let snrSigPow = 0;
      for (let i = 0; i < this.frequencyData.length; i++) {
        const fHz = i * snrBinHz;
        if (fHz < SNR_LO_HZ) continue;
        if (fHz > SNR_HI_HZ) break;
        const signalMag = profileRate ? raw[i] : Math.pow(10, this.frequencyData[i] / 20);
        snrSigPow += signalMag * signalMag;
      }
      if (profileRate) {
        // Silence is a valid observation, including on a digital input.
        const ambientPow = Math.max(1e-12, snrSigPow);
        this.voiceBandNoisePow = this.voiceBandNoisePow > 0
          ? this.voiceBandNoisePow + (ambientPow - this.voiceBandNoisePow) * profileRate
          : ambientPow;
      }
      this.snrDb = this.voiceBandNoisePow > 0
        // Until a pause has been observed there is no voice-band noise estimate yet, so keep
        // the old broadband ratio for those first frames rather than inventing a number.
        ? aPosterioriSnrDb(snrSigPow, this.voiceBandNoisePow)
        : 20 * Math.log10(Math.max(rms, 1e-6) / Math.max(this.noiseFloor, 1e-6));
    }
    this.snrDb = Math.max(SNR_DB_FLOOR, Math.min(SNR_DB_CEIL, this.snrDb));
    this.snrDbSmoothed += (this.snrDb - this.snrDbSmoothed) * 0.2;
    this.snrConfidence = snrToConfidence(this.snrDbSmoothed);
    this.snrTier = snrTier(this.snrDbSmoothed);
    this.metrics.snrDb = this.snrDbSmoothed;
    this.metrics.snrConfidence = this.snrConfidence;

    // --- Optional speech-only gate ---
    // Evaluated here because this is the first point where frequencyData holds
    // the noise-subtracted spectrum. The SNR gate above answers "is this signal
    // clean?"; this one answers the different question "is this a voice at all?"
    // — which is what rejects a loud fan or a fridge hum rather than merely
    // distrusting them.
    this.pitchBeforeSpeechGate = pitch;
    this.confidenceBeforeSpeechGate = this.pitchConfidence;
    if (this.speechGateEnabled) {
      const { isSpeech, likelihood } = this.speechGate.update({
        magnitudesDb: this.frequencyData,
        binHz: snrBinHz,
        pitchHz: pitch,
        harmonicity: this.pitchConfidence,
      });
      this.isSpeechFrame = isSpeech;
      this.speechLikelihood = likelihood;
    } else {
      this.isSpeechFrame = true;
      this.speechLikelihood = 1;
    }
    // Classify this window before allowing it into pitch history or learning.
    // Speech can be unvoiced. Periodicity alone is not proof of speech.
    if (!this.isSpeechFrame) {
      pitch = 0;
      this.pitchConfidence = 0;
    }
    this.lastPitch = pitch;
    if (pitch > 0) {
      if (this.pitchConfidence > 0.35) this.lastVoicedAt = this.lastAnalysisAt;
      this.lastVoicedHz = pitch;
      this.pitchHistory.push(pitch);
      if (this.pitchHistory.length > this.pitchHistoryMax) this.pitchHistory.shift();
      // Only update smooth Hz when confident — prevents flicker during breathy/whispered speech
      if (this.pitchConfidence > 0.4) {
        const lerpRate = 0.08 + this.pitchConfidence * 0.12; // faster lerp when more confident
        this.smoothPitchHz += (pitch - this.smoothPitchHz) * lerpRate;

        // --- ADAPTIVE PITCH RANGE LEARNING ---
        if (!this.pitchProfile.isLearned) {
          this.pitchProfile.samples.push(pitch);
          this.pitchProfile.voicedTime += dt;
          if (this.pitchProfile.voicedTime >= this.pitchProfile.learningDuration) {
            const sorted = [...this.pitchProfile.samples].sort((a, b) => a - b);
            // Ignore lowest and highest 5% to remove potential octave errors
            const p05 = sorted[Math.floor(sorted.length * 0.05)];
            const p95 = sorted[Math.floor(sorted.length * 0.95)];

            this.pitchProfile.min = Math.max(50, p05 * 0.85);
            this.pitchProfile.max = Math.min(800, p95 * 1.25);
            this.pitchProfile.isLearned = true;
          }
        }
      }
    }

    this.metrics.speechLikelihood = this.speechLikelihood;
    this.metrics.snrTier = this.snrTier;
    const fData = this.frequencyData;

    // ====== SPECTRAL TILT (dynamic pitch-aware band ratio) ======
    // Heavy band tracks lower harmonics around F0, light band samples 2.5k-5k breath/brightness.
    const fftBinHz = this.audioCtx.sampleRate / this.analyser.fftSize;
    const eps = 1e-12;
    const activeF0 = pitch || this.lastVoicedHz || this.smoothPitchHz || 160;
    const lowStartHz = Math.max(70, activeF0 * 0.5);
    const lowEndHz = Math.min(2200, activeF0 * 3.5);
    const highStartHz = 2500;
    const highEndHz = Math.min(5000, this.audioCtx.sampleRate * 0.5 - fftBinHz);

    const aWeights = this._aWeightTableFor(fftBinHz, fData.length);
    const sumBandPowerAWeighted = (loHz, hiHz) => {
      if (hiHz <= loHz) return 0;
      const startBin = Math.max(0, Math.floor(loHz / fftBinHz));
      const endBin = Math.min(fData.length - 1, Math.ceil(hiHz / fftBinHz));
      if (endBin < startBin) return 0;
      let sum = 0;
      for (let i = startBin; i <= endBin; i++) {
        const mag = Math.pow(10, fData[i] / 20);
        sum += mag * mag * aWeights[i];
      }
      return sum;
    };

    const eLowTilt = sumBandPowerAWeighted(lowStartHz, lowEndHz);
    const eHighTilt = sumBandPowerAWeighted(highStartHz, highEndHz);
    let rawTiltDb = 10 * Math.log10((eHighTilt + eps) / (eLowTilt + eps));
    // Guard against -Infinity/NaN when both bands are near-zero
    if (!isFinite(rawTiltDb)) rawTiltDb = this.spectralTiltSmoothedDb;

    // Ambient spectral tilt describes the room, not a calibrated microphone response.
    this.spectralTiltRawDb = rawTiltDb;
    this.hasBandBalance = eLowTilt > eps && eHighTilt > eps;

    // EMA smoothing to reduce frame jitter while preserving control latency.
    const tiltAlpha = 0.16;
    this.spectralTiltSmoothedDb += (rawTiltDb - this.spectralTiltSmoothedDb) * tiltAlpha;

    // --- ADAPTIVE TILT RANGE LEARNING ---
    if (pitch > 0 && this.pitchConfidence > 0.4) {
      if (!this.tiltProfile.isLearned) {
        this.tiltProfile.samples.push(this.spectralTiltSmoothedDb);
        this.tiltProfile.voicedTime += dt;
        if (this.tiltProfile.voicedTime >= this.tiltProfile.learningDuration || this.tiltProfile.samples.length > 200) {
          const sorted = [...this.tiltProfile.samples].sort((a, b) => a - b);
          // Remove extreme outliers
          const p10 = sorted[Math.floor(sorted.length * 0.10)];
          const p90 = sorted[Math.floor(sorted.length * 0.90)];

          // Ensure a decent spread so control isn't overly twitchy
          const median = sorted[Math.floor(sorted.length * 0.5)];
          const spread = Math.max(16, p90 - p10); // Minimum 16dB range

          this.tiltProfile.min = median - spread * 0.55;
          this.tiltProfile.max = median + spread * 0.45;
          this.tiltProfile.isLearned = true;
        }
      }
    }

    // Typical speech tilt spans roughly -34dB (heavy) to -4dB (light) on mobile mics.
    const heavyAnchorDb = this.tiltProfile.isLearned ? this.tiltProfile.min : -34;
    const lightAnchorDb = this.tiltProfile.isLearned ? this.tiltProfile.max : -4;
    const normalized = normalizeAgainstRange(this.spectralTiltSmoothedDb, heavyAnchorDb, lightAnchorDb);
    const tiltConfidenceGate = rms > this.noiseFloor * 1.35 ? 1 : Math.max(0, (rms - this.noiseFloor) / Math.max(1e-6, this.noiseFloor * 0.5 || 1e-6));
    this.spectralWeight += (normalized - this.spectralWeight) * (0.12 + tiltConfidenceGate * 0.2);
    this.spectralTiltConfidence += (tiltConfidenceGate - this.spectralTiltConfidence) * 0.2;

    // ====== H1–H2 (open quotient / breathiness cue for weight) ======
    // The raw difference between harmonic levels also depends on formants,
    // microphone response and pitch. Show it only when both peaks have energy.
    if (pitch > 0 && this.pitchConfidence > 0.4 && activeF0 > 0) {
      const hSearch = Math.max(1, Math.floor((activeF0 / fftBinHz) * 0.25));
      const harmonicPeakDb = (centerHz) => {
        const center = centerHz / fftBinHz;
        const lo = Math.max(1, Math.floor(center) - hSearch);
        const hi = Math.min(fData.length - 1, Math.ceil(center) + hSearch);
        let peak = -Infinity;
        for (let i = lo; i <= hi; i++) if (fData[i] > peak) peak = fData[i];
        return peak;
      };
      const h1 = harmonicPeakDb(activeF0);
      const h2 = harmonicPeakDb(activeF0 * 2);
      if (isFinite(h1) && isFinite(h2)) {
        if (Math.min(h1, h2) > -95) this.harmonicDifferenceDb = h1 - h2;
        this.h1h2SmoothedDb += ((h1 - h2) - this.h1h2SmoothedDb) * 0.16;
        this.h1h2Confidence += (clamp01(this.pitchConfidence) - this.h1h2Confidence) * 0.2;
      }
    } else {
      this.h1h2Confidence *= 0.9;
    }

    // ====== FORMANT / RESONANCE ANALYSIS ======
    // Two-stage approach:
    //   Stage 1: Band energy ratios for vowel vs consonant detection (fast, always-on)
    //   Stage 2: Harmonic envelope peak-picking for F1/F2 estimation (only during voiced vowels)
    const binHz = this.audioCtx.sampleRate / this.analyser.fftSize;

    // --- Stage 1: Band energy for vowel detection ---
    const bandEnergy = (lo, hi) => {
      const startBin = Math.floor(lo / binHz);
      const endBin = Math.min(Math.ceil(hi / binHz), fData.length - 1);
      let sum = 0;
      for (let i = startBin; i <= endBin; i++) {
        sum += Math.pow(10, fData[i] / 20);
      }
      return sum / Math.max(1, endBin - startBin + 1);
    };

    const eLow = bandEnergy(250, 900);   // F1 region
    const eMid = bandEnergy(900, 2800);  // F2 region
    const eHigh = bandEnergy(2800, 6000); // Fricative region
    const eTotal = eLow + eMid + eHigh + 0.0001;

    const vowelRatio = (eLow + eMid) / eTotal;
    const fricativeRatio = eHigh / eTotal;
    const hasEnough = rms > 1.5 * Math.max(this.pitchRoomFloor, this.noiseFloor) && this.snrDb >= 6;
    const rawVowelLike = hasEnough ? Math.max(0, vowelRatio - fricativeRatio) : 0;
    this.vowelLikelihood += (rawVowelLike - this.vowelLikelihood) * 0.2;

    // --- Stage 2: Resonance estimation (method-selectable) ---
    // Only run during confident voiced vowels
    // Voicing is judged on the centre of the analysis window (see _resonanceVoicing), not on
    // the newest 43 ms that displayed pitch reads. The vowel-likelihood test is cheap, so it
    // goes first and the second YIN pass runs only on frames that could qualify.
    //
    // The legacy v1 path (smoothResonance and its estimators) keeps its own gate on displayed
    // pitch, unchanged: v1 is displayed nowhere, its golden vectors pin it, and moving it would
    // rebaseline them for nothing. Only the canonical/v2 stream, which the app does show, moves
    // to the centred check.
    const v1Voiced = pitch > 0 && this.pitchConfidence > 0.4 && this.vowelLikelihood > 0.25;
    const resVoicing = this.vowelLikelihood > 0.25 ? this._resonanceVoicing() : { hz: 0, confidence: 0 };
    this.resonanceVoiced = resVoicing.hz > 0 && resVoicing.confidence > 0.4;
    // The F0 v2 is given: displayed pitch when there is one (it has been through octave
    // correction), else the centred estimate.
    const resPitch = pitch > 0 ? pitch : resVoicing.hz;
    if (v1Voiced || this.resonanceVoiced) {
      if (!this.capture) this.analyserFormant.getFloatFrequencyData(this.formantFreqData);
      if (this.isCalibrated && this.noiseSpectralProfile) {
        // Both analysers use fftSize=4096 so bins match exactly. Reuse this frame's
        // SNR-adaptive over-subtraction factor (set in the main spectrum pass above).
        for (let i = 0; i < this.formantFreqData.length; i++) {
          let signalMag = Math.pow(10, this.formantFreqData[i] / 20);
          let noiseMag = this.noiseSpectralProfile[i] || 0;
          let cleanMag = Math.max(0.01 * signalMag, signalMag - this.overSubFactor * noiseMag);
          this.formantFreqData[i] = cleanMag > 1e-10 ? 20 * Math.log10(cleanMag) : -200;
        }
      }

      let f1Candidate = 0, f2Candidate = 0, f3Candidate = 0, f4Candidate = 0, conf = 0;

      // ================= PHASE 3: the canonical estimator (§5, §3.4) =================
      // ONE estimator defines the measurement. Root-solved downsampled LPC runs here, every
      // frame, at this speaker's own analysis ceiling, and everything the v2 stream reports is
      // built from it — whatever `resonanceMethod` says and whatever the room's noise is doing.
      //
      // §3.4's argument, restated as the reason this block exists: the four estimators carry
      // systematic BIAS, not just noise (lpc −0.3, cepstral −1.7, centroid +5.0, harmonic −11.9
      // score points against a vowel whose answer is known), and the `auto` ladder swaps between
      // three of them mid-session. Every swap is a step in the reported resonance that the
      // speaker did not cause. Hysteresis made the steps rarer; only this makes them stop.
      //
      // Both LPC paths share one polynomial root search, including at a
      // personal ceiling. The optional background ceiling check is separate.
      this._resFrameSeq++;
      const periodicHz = this.isCalibrated && this._rawSpectrumFrame === this._resFrameSeq
        ? periodicEvidence(this._rawSpectrumMag, this.noiseSpectralProfile, binHz, resVoicing) : 0;
      const sourceHz = resVoicing.confidence >= 0.65 ? resVoicing.hz : 0;
      const canonical = this._lpcAtCeiling(this.lpcCeilingHz || LPC_DEFAULT_CEILING_HZ, periodicHz, sourceHz, resVoicing.confidence);

      // Shared by v1's steadiness weight and v2's scale pool; reads only the pitch history.
      let pitchDevSt = 0;
      const ph = this.pitchHistory;
      if (ph.length >= 3) {
        const n = Math.min(5, ph.length); // short window → local glide, not long-window prosody
        let sum = 0;
        for (let i = ph.length - n; i < ph.length; i++) sum += ph[i];
        const mean = sum / n;
        if (mean > 0) {
          let sq = 0;
          for (let i = ph.length - n; i < ph.length; i++) {
            const st = 12 * Math.log2(ph[i] / mean);
            sq += st * st;
          }
          pitchDevSt = Math.sqrt(sq / n);
        }
      }

      if (v1Voiced) {

        // In 'auto', resolve the estimator from the (slow-moving) smoothed SNR so the live
        // number leans on whichever method degrades least in the current noise; otherwise honour
        // the explicit selection. activeResonanceMethod feeds methodTrust + the UI/metrics.
        const effectiveMethod = this.resonanceMethod === 'auto'
          // Pass the incumbent so the ladder has hysteresis: an SNR parked on a tier edge would
          // otherwise swap estimators every frame, and each swap steps the reported resonance.
          ? selectResonanceMethod(this.snrDbSmoothed, { current: this.activeResonanceMethod })
          : this.resonanceMethod;
        this.activeResonanceMethod = effectiveMethod;

        switch (effectiveMethod) {
          case 'harmonic':
            ({ f1: f1Candidate, f2: f2Candidate, f3: f3Candidate, confidence: conf } =
              this._resonanceHarmonicEnvelope(pitch));
            break;
          case 'cepstral':
            ({ f1: f1Candidate, f2: f2Candidate, f3: f3Candidate, confidence: conf } =
              this._resonanceCepstral(pitch));
            break;
          case 'lpc':
            // f4 defaults to 0 in the destructure: only the LPC path can produce one, and the
            // other three estimators must not be made to look as though they abstained when
            // they were never asked.
            //
            // PHASE 4: the same solve the canonical path just made, at the SAME ceiling.
            //
            // Through Phases 1-3 this line read `this._lpcAtCeiling(LPC_DEFAULT_CEILING_HZ)` —
            // pinned to the published default even for a user whose canonical path had chosen a
            // different one — because v1 was the displayed number and its output had to stay
            // byte-identical. That pin is the whole reason a second LPC solve per frame existed
            // (§5's Phase 3 budget table: 0.994 solves/frame shared, 1.989 when the two ceilings
            // differed). v1 is no longer displayed, so the pin has nothing left to protect and
            // the duplicate solve goes with it. Measured after: tools/resonance-two-scale.mjs.
            //
            // v1 stays COMPUTABLE, which is what migration needs: `resonanceScoreV1` is untouched,
            // its golden vectors are untouched, and for an uncalibrated user — every fixture and
            // every golden test — the two ceilings are the same number, so this is the same call
            // it always was.
            ({ f1: f1Candidate, f2: f2Candidate, f3: f3Candidate, f4: f4Candidate = 0, confidence: conf } =
              canonical);
            break;
          case 'centroid':
            ({ f1: f1Candidate, f2: f2Candidate, f3: f3Candidate, confidence: conf } =
              this._resonanceCentroid());
            break;
          default:
            ({ f1: f1Candidate, f2: f2Candidate, f3: f3Candidate, confidence: conf } =
              this._resonanceHarmonicEnvelope(pitch));
        }

        // --- Steady-state weighting (vowel-target targeting) ---
        // Reuse existing primitives — recent pitch trajectory + this method's raw F1/F2 — to
        // gauge how "held" this frame is. Onset/offset/glide frames score low; held vowels score
        // high. The weight modulates how hard a frame may move the live estimate (below), so the
        // resonance number leans on clinician-measurable steady frames without any separate mode.
        let formantRelDelta = 0;
        if (this._prevResF1 > 0 && this._prevResF2 > 0 && f1Candidate > 0 && f2Candidate > 0) {
          formantRelDelta = Math.abs(f1Candidate - this._prevResF1) / this._prevResF1
                          + Math.abs(f2Candidate - this._prevResF2) / this._prevResF2;
        }
        if (f1Candidate > 0) this._prevResF1 = f1Candidate;
        if (f2Candidate > 0) this._prevResF2 = f2Candidate;
        const steadiness = steadyStateWeight({ pitchSemitoneDev: pitchDevSt, formantRelDelta });
        this.formantSteadiness += (steadiness - this.formantSteadiness) * 0.3;
        this.metrics.resSteadiness = this.formantSteadiness;
        this.metrics.resMethod = effectiveMethod;

        // --- Kalman-Filtered Formant Continuity ---
        // Replaces simple EMA/jump-penalty with a 1D constant-velocity model.
        // During pitch slides, velocity tracks the true formant trajectory
        // and rejects harmonic-locked outliers.

        const methodTrust = RESONANCE_METHOD_TRUST[effectiveMethod] || RESONANCE_METHOD_TRUST.harmonic;

        // Adaptive measurement noise: low confidence = large R (trust prediction more).
        // Steady-state weight folds in here too so jumpy transition frames inflate R (and are
        // pulled toward the prediction) while held-vowel frames are trusted at face value.
        const R_base = 2500; // Hz^2 base measurement noise
        const R_scale = Math.max(0.1, conf * methodTrust * this.formantSteadiness);
        const R = R_base / (R_scale * R_scale);

        // Age every formant this estimator frame, then reset the ones it actually measured. A
        // formant the estimator keeps missing goes stale and stops contributing to ΔF.
        this._f1Age++; this._f2Age++; this._f3Age++; this._f4Age++;
        if (f1Candidate > 0) { this.smoothF1 = this._kalmanUpdate(this._kalmanF1, f1Candidate, R); this._f1Age = 0; }
        if (f2Candidate > 0) { this.smoothF2 = this._kalmanUpdate(this._kalmanF2, f2Candidate, R); this._f2Age = 0; }
        if (f3Candidate > 0) { this.smoothF3 = this._kalmanUpdate(this._kalmanF3, f3Candidate, R); this._f3Age = 0; }
        // F4 gets the same continuity treatment as F1-F3 and nothing more. It is tracked in its
        // own filter so a missed F4 coasts rather than snapping, but it is never defaulted: if
        // no estimator has ever produced one, smoothF4 stays 0 and the scale fit runs on F1-F3.
        if (f4Candidate > 0) { this.smoothF4 = this._kalmanUpdate(this._kalmanF4, f4Candidate, R); this._f4Age = 0; }
        this.formantConfidence += (conf - this.formantConfidence) * 0.15;

        // --- Formant dispersion (ΔF) ---
        // Computed BEFORE the resonance score, not after: ΔF is the score's largest single term,
        // and updating it afterwards meant every frame's resonance was built on the previous
        // frame's tract-length estimate (and, on the first voiced frame of a session, on 0).
        //
        // Stale formants are withheld rather than passed in frozen — the fit then falls back to
        // the F1/F2 pair, which is a real (if noisier) measurement, instead of a value the mic
        // never produced. fitQuality reports how well the surviving formants actually lie on a
        // uniform-tube series; a frame that fits no tube gets its ΔF down-weighted below.
        const dispFit = fitFormantDispersion([
          this._f1Age <= FORMANT_STALE_FRAMES ? this.smoothF1 : 0,
          this._f2Age <= FORMANT_STALE_FRAMES ? this.smoothF2 : 0,
          this._f3Age <= FORMANT_STALE_FRAMES ? this.smoothF3 : 0,
        ]);
        this.dispersionFitQuality = dispFit.fitQuality;
        this.dispersionFormantsUsed = dispFit.n;
        if (dispFit.deltaF > 0) {
          // Goodness-of-fit joins confidence and steadiness in the EMA step, so a frame whose
          // formants don't describe a plausible tract nudges ΔF instead of moving it.
          const dispRate = (0.05 + conf * 0.08) * this.formantSteadiness * (0.25 + 0.75 * dispFit.fitQuality);
          this.formantDispersionHz = this.formantDispersionHz > 0
            ? this.formantDispersionHz + (dispFit.deltaF - this.formantDispersionHz) * dispRate
            // Seed on the first usable fit rather than crawling up from 0. Starting at zero meant
            // ΔF spent the opening seconds of a session far below any real vocal tract, which
            // clamped vtlScore — the 55% term — to a constant 0 for that whole stretch.
            : dispFit.deltaF;
        }

        // --- Resonance score: aVTL-primary, with F1 and gated F2 ---
        // Primary: apparent vocal-tract length from formant dispersion (ΔF), fitted across F1–F3,
        // which is steadier across vowels than raw F2 alone.
        //
        // NOT vowel-robust, and this comment used to claim it was. Measured against Peterson &
        // Barney adult-male means fed as ground truth (no estimator, no noise, no smoothing), one
        // nominal tract's apparent length ranges 13.8 cm (/i/) to 21.7 cm (/u/) and this score
        // swings 73 points across the vowel set — while the male→female norm shift moves it 23.
        // Vowel identity moves the reading about three times more than speaker sex does. Praat's
        // own documentation says the same independently. Decomposing scale from shape is
        // docs/RESONANCE_REDESIGN.md Phase 1; nothing here changes it yet.
        //
        // Anchors: aVTL 17 cm → score 0 (longer tract, darker), 14 cm → score 1 (shorter tract,
        // brighter). These are tract-length anchors, not male/female anchors: F0 and formants
        // overlap substantially between gender groups, and ASHA is explicit that there is no
        // single acoustic definition of a feminine or masculine voice.
        const aVTL_cm = this.formantDispersionHz > 0 ? 35000 / (2 * this.formantDispersionHz) : 0;
        const rp = this.resonanceProfile;
        let vtlScore, f1Score, f2Score;
        if (rp.isLearned) {
          // Personal calibration: each sub-score is normalized against THIS speaker's own
          // learned span (brighter = wider dispersion, higher F1, higher F2), so 0%/100% mean
          // their darkest/brightest instead of population anchors. This is what lets a voice
          // that reads a flat ~65% on the fixed anchors actually travel the full 0–100 range.
          vtlScore = this.formantDispersionHz > 0
            ? normalizeAgainstRange(this.formantDispersionHz, rp.dispMin, rp.dispMax)
            : 0;
          f1Score = normalizeAgainstRange(this.smoothF1, rp.f1Min, rp.f1Max);
          f2Score = this.vowelLikelihood > 0.4
            ? normalizeAgainstRange(this.smoothF2, rp.f2Min, rp.f2Max)
            : vtlScore;
        } else {
          // Fixed-anchor fallback — the pre-calibration behaviour the golden eval asserts on.
          // Anchors: 17 cm (longer/darker, score 0) → 14 cm (shorter/brighter, score 1). The
          // arithmetic now lives in resonanceScoreV1() so the d′ benchmark scores Peterson &
          // Barney means through the function users actually see, not a copy of it; the terms,
          // the clamp order and the 55/25/20 weights are unchanged.
          //
          // F1 (25%): higher F1 reads brighter/more open. It is also one of the two formants
          // that *define the vowel*, so much of this term's movement is vowel identity rather
          // than tract configuration — and it has already been counted once inside vtlScore's
          // ΔF fit. That double count is what §1.4 measures and what v2 below removes.
          // F2 (20%): only when a vowel-like frame is detected; otherwise it folds into
          // vtlScore to avoid penalising back vowels (/u/ F2 ≈ 1000 Hz).
          ({ vtlScore, f1Score, f2Score } = resonanceScoreV1({
            deltaFHz: this.formantDispersionHz,
            f1: this.smoothF1,
            f2: this.smoothF2,
            vowelLike: this.vowelLikelihood > 0.4,
          }));
        }
        const rawResonance = vtlScore * 0.55 + f1Score * 0.25 + f2Score * 0.20;
        // Steady-state weight scales the EMA step: held vowels move the score quickly toward
        // their reading; transition frames only nudge it (floor), so the live number settles on
        // vowel targets rather than chasing onsets/glides.
        this.smoothResonance += (rawResonance - this.smoothResonance) * (0.05 + conf * 0.08) * this.formantSteadiness;

        // ================= resonanceAbsolute v2 — instrumented only ==================
        // docs/RESONANCE_REDESIGN.md §5. Computed every frame beside v1 and displayed
        // nowhere: `smoothResonance` above is still the number the ball, HUD, haptics,
        // necklace and bulb read. Nothing below writes to it.
        //
        // Phase 3 moved this out of line and off the active estimator. It now runs on the
        // canonical LPC solve and its own Kalman filters, so nothing in it can be moved by
        // which estimator the room's noise selected — see _updateResonanceV2.
      }
      if (this.resonanceVoiced) {
        this._updateResonanceV2(canonical, resPitch, pitchDevSt, dt);
      }
      // ============================ end v2 ========================================

      if (v1Voiced) {
        const rp = this.resonanceProfile;

        // --- ADAPTIVE RESONANCE RANGE LEARNING ---
        // Collect F1 / F2 / dispersion from clean, steady, vowel-like frames over the first few
        // seconds of voicing, then fix the personal 0–100% span from robust percentiles. Mirrors
        // the pitch/tilt learners; kept off the golden path because a short clip reaches neither
        // the time nor the sample threshold (so the fixed-anchor branch above still runs there).
        if (!rp.isLearned && conf > 0.4 && this.formantSteadiness > 0.5 &&
            this.vowelLikelihood > 0.4 && this.smoothF1 > 0 && this.smoothF2 > 0 && this.formantDispersionHz > 0) {
          rp.samples.push({ f1: this.smoothF1, f2: this.smoothF2, disp: this.formantDispersionHz });
          rp.voicedTime += dt;
          if (rp.voicedTime >= rp.learningDuration || rp.samples.length > 200) {
            this._learnResonanceRange();
          }
        }

        // --- Cepstral Peak Prominence (breathiness) — every Nth frame for cost control ---
        this._cppFrameCounter = (this._cppFrameCounter + 1) % 6;
        if (this._cppFrameCounter === 0 && pitch > 0) {
          const rate = this.audioCtx.sampleRate;
          const cepstrum = realCepstrum(raw, this._cppWorkspace ??= {});
          const rawCpp = computeCPP(cepstrum.subarray(0, Math.ceil(rate / 50) + 1), rate / pitch,
            { minQuefrency: Math.round(0.001 * rate) });
          if (rawCpp > 0) {
            this.cppDb += (rawCpp - this.cppDb) * 0.2;
            this.cppConfidence += (Math.min(1, this.pitchConfidence) - this.cppConfidence) * 0.2;
          }
        }
      }
    }
    if (!v1Voiced) {
      this.cppConfidence *= 0.9;
      // During silence/unvoiced: decay confidence, coast Kalman filters on prediction
      this.formantConfidence *= 0.95;
      if (this._kalmanF1 && this._kalmanF1.initialized) {
        this.smoothF1 = this._kalmanUpdate(this._kalmanF1, this.smoothF1, 1e6); // large R = ignore measurement
      }
      if (this._kalmanF2 && this._kalmanF2.initialized) {
        this.smoothF2 = this._kalmanUpdate(this._kalmanF2, this.smoothF2, 1e6);
      }
      if (this._kalmanF3 && this._kalmanF3.initialized) {
        this.smoothF3 = this._kalmanUpdate(this._kalmanF3, this.smoothF3, 1e6);
      }
    }
    if (!this.resonanceVoiced) {
      // PHASE 3: past a real pause, the canonical stream stops reading rather than holding its
      // last value. v1 coasts because a coasting displayed number is what it has always done and
      // its output may not move; v2 has no such obligation, and §5 is explicit that below the
      // floor the app shows NO resonance rather than a substitute — a value from before a pause
      // presented as a live one is exactly the substitute that forbids.
      //
      // BUT ONLY PAST A REAL PAUSE. Connected speech is full of unvoiced frames inside words —
      // stop closures, fricatives, the gap between two syllables — and clearing on every one of
      // them is not honesty, it is a stutter: measured on the Rainbow Passage it cut the vowel
      // yield from 87.0% to 57.6% by making the pooling window restart at every consonant. The
      // formants age on exactly the bound the scale fit already uses, and the reading is cleared
      // when they have all gone stale, which is ~0.2 s of continuous non-phonation.
      this._canF1Age++; this._canF2Age++; this._canF3Age++; this._canF4Age++;
      this.resonanceHeld = this.resonancePresent;
      this._freshScaleFrames = 0;
      this._ambiguousPair = null;
      const previousQuiet = this._sinceScaleSec;
      this._sinceScaleSec += dt;
      this.canonicalConfidence *= 0.95;
      if (previousQuiet < RESONANCE_PAUSE_SEC && this._sinceScaleSec >= RESONANCE_PAUSE_SEC) {
        this.resetResonanceEvidence();
      } else if (this._canF1Age > FORMANT_STALE_FRAMES && this._canF2Age > FORMANT_STALE_FRAMES
        && this._canF3Age > FORMANT_STALE_FRAMES && this._canF4Age > FORMANT_STALE_FRAMES) {
        this._decayCanonicalStream();
      }
    }

    // ====== METRICS ======

    // 1. BOUNCE — pitch variation in semitones relative to modal F0.
    // Using semitones instead of Hz means the score is invariant to the user's absolute pitch:
    // the same expressive range sounds the same whether produced by a bass or a soprano.
    // Computed into a local and committed below, once this frame's reliability is known: the
    // "freeze on a muddy frame" branch has to be able to keep LAST frame's value, which it
    // cannot do if this frame's has already overwritten it.
    const prevBounce = this.metrics.bounce;
    let bounceRaw = null;
    if (this.pitchHistory.length > 3) {
      // Octave errors (12 st from the window's median) are dropped before the spread is taken;
      // see semitoneSpread.
      bounceRaw = clamp01(semitoneSpread(this.pitchHistory) / INTONATION_ST_DIVISOR);
    }

    // Pre-calculate robust baseline for dynamic thresholding across metrics
    const baseEnergyRange = Math.max(0.001, this.energyPercentiles.p90 - this.energyPercentiles.p50);



    // 3. VOWEL ELONGATION — sustained voicing WITH vowel-like formants
    //    Uses vowelLikelihood to distinguish real vowels from "sss" or "mmm".
    //    Mode detection: track recent voiced-segment lengths. If the median is long (>0.5 s)
    //    we're in diagnostic/sustain mode; short segments → connected speech mode with
    //    faster onset/saturation so natural conversational pacing can reach 1.0.
    const isVoiced = pitch > 0 && this.pitchConfidence > 0.4;
    // Update phonation duration ring buffer when a voiced segment ends.
    if (isVoiced && this._currentPhonationStart < 0) {
      this._currentPhonationStart = now;
    } else if (!isVoiced && this._currentPhonationStart >= 0) {
      const segDur = now - this._currentPhonationStart;
      this._phonationDurations.push(segDur);
      if (this._phonationDurations.length > this._phonationDurMax) this._phonationDurations.shift();
      this._currentPhonationStart = -1;
    }
    // Choose timing constants based on typical phonation length.
    let vowelOnset = VOWEL_ONSET_SECS;
    let vowelSat = VOWEL_SATURATION_SECS;
    let vowelDecay = VOWEL_DECAY_RATE;
    if (this._phonationDurations.length >= 4) {
      const sorted = [...this._phonationDurations].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      if (median < 0.5) {
        vowelOnset = VOWEL_CONNECTED_ONSET_SECS;
        vowelSat = VOWEL_CONNECTED_SATURATION_SECS;
        vowelDecay = VOWEL_CONNECTED_DECAY_RATE;
      }
    }
    const isVowelSound = isVoiced && this.vowelLikelihood > 0.3;
    if (isVowelSound) {
      this.sustainedDuration += dt * (0.5 + this.vowelLikelihood * 0.5); // stronger vowels accumulate faster
    } else {
      this.sustainedDuration *= vowelDecay;
    }
    this.metrics.vowel = Math.min(1, Math.max(0, this.sustainedDuration - vowelOnset) / vowelSat);

    // 4. ARTICULATION — HF bursts (adaptive ceiling from running HF percentiles)
    const hfCeiling = this.hfEnergyWindow.length >= 8
      ? Math.max(this.hfPercentiles.p90, this.hfNoiseFloor + 0.02)
      : Math.max(this.hfNoiseFloor + 0.02, this.hfNoiseFloor * 3.5);
    // Smoothed toward a *gated* target further down, once this frame's reliability gates
    // are known — see the articulation update below computeFrameReliability().
    const articTarget = normalizeAgainstPercentiles(hfEnergy, this.hfNoiseFloor, hfCeiling, ARTIC_SENSITIVITY_GAIN);

    // Energy rise rate (per second) — feeds the Vocal Attack onset-hardness metric.
    const riseRate = Math.max(0, gatedRms - this.prevGatedRms) / Math.max(1e-3, dt);
    this.prevGatedRms = gatedRms;

    // 5. SYLLABLE SEPARATION — energy onset detection (uses gated energy)
    const dynamicSyllableOn = this.energyPercentiles.p50 + baseEnergyRange * SYLLABLE_ON_MULT;
    const dynamicSyllableOff = this.energyPercentiles.p50 + baseEnergyRange * SYLLABLE_OFF_MULT;
    const syllableOnThreshold = Math.max(0.005, dynamicSyllableOn);
    const syllableOffThreshold = Math.max(0.002, dynamicSyllableOff);
    if (gatedRms > syllableOnThreshold && this.syllableState === 'silent') {
      if (now - this.lastSyllableTime > SYLLABLE_DEBOUNCE_SECS) {
        this.lastSyllableTime = now;
        this.syllableImpulse = 1.0;
        // Open the vocal-attack capture window at this phonation onset.
        this.attackWindowTimer = 0;
        this.attackRisePeak = riseRate;
        this.attackPeakTime = 0;
      }
      this.syllableState = 'voiced';
    } else if (gatedRms < syllableOffThreshold) {
      this.syllableState = 'silent';
    }
    this.syllableImpulse *= SYLLABLE_IMPULSE_DECAY;

    // 6. VOCAL ATTACK — onset hardness from the peak energy-rise rate at phonation
    //    onset. Steep rise = hard/glottal (→1); gradual rise = soft/breathy (→0).
    if (this.attackWindowTimer >= 0) {
      this.attackWindowTimer += dt;
      if (riseRate > this.attackRisePeak) {
        this.attackRisePeak = riseRate;
        this.attackPeakTime = this.attackWindowTimer;
      }
      if (this.attackWindowTimer >= ATTACK_RISE_WINDOW_SECS) {
        // Train the ceiling only on reliably-voiced onsets, so coughs, mic bumps, or
        // unvoiced bursts can't ratchet it up and de-sensitize real phonation onsets.
        if (this.pitchConfidence > 0.35 || this.formantConfidence > 0.35) {
          const k = this.attackRisePeak > this.attackRiseCeiling ? 0.30 : ATTACK_RISE_LEARN_RATE;
          this.attackRiseCeiling += (this.attackRisePeak - this.attackRiseCeiling) * k;
        }
        // Breathiness refinement: breathy onsets (poor pitch lock, HF-noisy) read softer.
        const cleanliness = clamp01(this.pitchConfidence) *
                            (1 - 0.5 * clamp01(this.metrics.articulation));
        // Onset abruptness: impulsive onsets peak at the very start of the capture window
        // (→1), gradual/breathy onsets peak later within it (→0).
        const onsetAbruptness = 1 - clamp01(this.attackPeakTime / ATTACK_RISE_WINDOW_SECS);
        const hardness = computeAttackHardness({
          risePeak: this.attackRisePeak,
          riseCeiling: this.attackRiseCeiling,
          cleanliness,
          onsetAbruptness,
          abruptWeight: ATTACK_ABRUPT_BLEND
        });
        this.attackImpulse = Math.max(this.attackImpulse, hardness);
        // Latch the two sub-cues for the Attack-mode display (does NOT affect metrics.attack):
        // rise-rate hardness (steepness of the energy onset) vs onset abruptness (timing).
        this.attackRiseHardness = clamp01(this.attackRisePeak / Math.max(1e-6, this.attackRiseCeiling));
        this.attackAbruptness = onsetAbruptness;
        // Keep one value per voiced onset. The visual impulse decays over
        // many frames and would count strong onsets more than once.
        if (pitch > 0 && this.pitchConfidence > 0.35) this.onsetMeasurement = hardness;
        this.attackWindowTimer = -1; // close window
      }
    }
    this.attackImpulse *= ATTACK_IMPULSE_DECAY;
    this.metrics.attack = this.attackImpulse;

    const voicedStrength = normalizeAgainstPercentiles(gatedRms, this.energyPercentiles.p50, this.energyPercentiles.p90, 1);
    const reliability = computeFrameReliability({
      pitchConfidence: this.pitchConfidence,
      formantConfidence: this.formantConfidence,
      voicedStrength,
      spectralTiltConfidence: this.spectralTiltConfidence,
      snrConfidence: this.snrConfidence,
      wasLastFrameReliable: this.wasLastFrameReliable
    });
    const { voicedGate } = reliability;
    // A frame the speech gate rejected is not merely low-confidence, it is the
    // wrong kind of sound — so it is forced unreliable outright rather than
    // being blended in at reduced weight.
    const reliableFrame = reliability.reliableFrame && this.isSpeechFrame;
    const confidenceGate = this.isSpeechFrame ? reliability.confidenceGate : 0;
    this.wasLastFrameReliable = reliableFrame;

    // Bounce moves only on frames that carry pitch evidence. It is the spread of the recent
    // pitch track, and an unvoiced frame — a consonant, the gap between words, a breath — adds
    // nothing to that track, so it HOLDS (fading slowly) instead of being re-scaled. It used to
    // be multiplied by confidence × 0.35 on every unvoiced frame, which made it mostly a measure
    // of how much of the time the speaker was voiced; that only looked right while a stale
    // pitch confidence (never reset after voicing ended) propped the multiplier up. A muddy
    // voiced frame is treated the same way: no update rather than a down-scaled one.
    const muddy = !reliableFrame && gatedRms < this.energyPercentiles.p75;
    if (pitch > 0 && bounceRaw != null && !muddy) {
      this.metrics.bounce = bounceRaw * confidenceGate;
    } else {
      this.metrics.bounce = prevBounce * BOUNCE_HOLD_DECAY;
    }

    // Articulation eases toward the gated target. The gate is applied to the TARGET, not to
    // the smoothed value: multiplying the EMA state itself each frame compounded, settling at
    // 0.3·T·g/(1−0.7g) instead of g·T — roughly 40-70% of the intended level even on clean
    // frames, which quietly drained the prosody score (and with it the ball's saturation).
    const articGate = Math.max(0.25, voicedGate * 0.8 + confidenceGate * 0.2);
    this.metrics.articulation += (articTarget * articGate - this.metrics.articulation) * 0.3;
    this.metrics.attack *= Math.max(0.2, voicedGate);

    const pitchRange = Math.max(50, this.pitchProfile.max - this.pitchProfile.min);
    // pitchEffort: position within the user's own adaptive range — hygiene/practice feedback only.
    this.metrics.pitchEffort = pitch > 0 ? Math.max(0, Math.min(1, (pitch - this.pitchProfile.min) / pitchRange)) : this.metrics.pitchEffort * 0.95;
    // Legacy alias so existing UI reads of metrics.pitch still work.
    this.metrics.pitch = this.metrics.pitchEffort;
    this.metrics.energy = normalizeAgainstPercentiles(gatedRms, this.energyPercentiles.p50, this.energyPercentiles.p90, 1.1);
    // §4: the ball, HUD and haptics read CONTROL. `metrics.resonance` is the shared bus every
    // presentation surface hangs off, so this one assignment is where v1 stops being displayed.
    // It is `null` on a frame with no reading — every consumer tests for it (there is no 0 that
    // means "nothing", because 0 is a real position on this axis).
    this.metrics.resonance = this.resonanceControl;

    // 7. WEIGHT — perceived heaviness (1=heavy/thick, 0=light/breathy). Source-only cues only;
    //    F2 (a filter/resonance property) has been removed to avoid cross-contamination.
    //    Tilt 45% + CPP 30% + H1-H2 25%.
    const heavinessTilt = 1 - this.spectralWeight;
    // CPP: higher CPP = more periodic/pressed (heavier); lower = breathier (lighter).
    // Anchors: 6 dB (breathy/light) → 14 dB (modal-pressed/heavy).
    const cppHeaviness = clamp01((this.cppDb - 6) / 8);
    const cppW = WEIGHT_CPP_BLEND * this.cppConfidence;
    // H1-H2 breathiness cue → lightness; only blended in when a clean F0 gives a trustworthy estimate.
    const h1h2Light = normalizeAgainstRange(this.h1h2SmoothedDb, H1H2_HEAVY_DB, H1H2_LIGHT_DB);
    const weightTarget = computeWeightTarget({
      tiltHeaviness: heavinessTilt,
      tiltWeight: WEIGHT_TILT_BASE,
      h1h2Heaviness: 1 - h1h2Light,
      h1h2Weight: WEIGHT_H1H2_BLEND * this.h1h2Confidence,
      cppHeaviness,
      cppWeight: cppW,
    });
    // Only move while tilt is trustworthy, so the metric holds its last value rather
    // than drifting toward "light" during silence or noisy low-confidence frames.
    if (this.spectralTiltConfidence > 0.2) {
      this.weightSmoothed += (weightTarget - this.weightSmoothed) * (WEIGHT_SMOOTH_BASE + this.spectralTiltConfidence * 0.18);
    }
    this.metrics.weight = this.weightSmoothed;

    // Expose overall frame confidence so the game loop can gate the prosody score.
    // The 0.15 floor keeps the ball responsive through ordinary unreliable frames;
    // a gate-rejected frame gets 0 instead, because that floor is what would let a
    // running fan keep nudging the meters all session.
    this.frameConfidence = reliableFrame ? confidenceGate : (this.isSpeechFrame ? 0.15 : 0);
    this.onMeasurement?.(dt, now);
  }

  // The Phase-2 session summary (docs/RESONANCE_REDESIGN.md §5), in both aggregation modes.
  //
  // Still instrumented only, and still deliberately not rendered — §6's second risk is that the
  // decomposition leaks into the UI, and one ring means one number on the summary card too.
  // Phase 4 switched that card from v1 to the plain mean of `resonanceControl`, which is the
  // scale the ring showed while the user was speaking. What the two aggregation modes are FOR is
  // a cross-session comparison this app does not yet persist; when it does, this is the call
  // that provides it, on the absolute axis, in speech mode.
  //
  // §5 says session statistics use SPEECH mode and the ball keeps EXERCISE mode, so both are
  // returned from one call over one frame stream: reading them from two places is how they
  // would end up computed over two different sets of frames and then compared as though they
  // were not.
  resonanceV2Summary() {
    return {
      absolute: {
        exercise: this.v2Aggregator.exercise(),
        speech: this.v2Aggregator.speech(),
      },
      f2Position: {
        exercise: this.f2PositionAggregator.exercise(),
        speech: this.f2PositionAggregator.speech(),
      },
    };
  }

  // Fix the personal resonance span from the collected held-vowel samples. Each axis uses a
  // robust p05–p95 range (drops octave-jump/outlier frames) with a minimum-spread floor so a
  // monotone setup can't collapse the scale, then pads ±25% of the spread outward. The padding
  // maps the user's natural setup voice to roughly the middle 17–83% of the meter, leaving
  // headroom at both ends so deliberately darkening or brightening still travels toward 0/100
  // — which is exactly what "it won't go below 60%" was missing.
  _learnResonanceRange() {
    const rp = this.resonanceProfile;
    const col = (key) => rp.samples.map((s) => s[key]);
    const f1 = fitPersonalRange(col('f1'), { floorSpread: 150, absMin: 150, absMax: 1400 });
    const f2 = fitPersonalRange(col('f2'), { floorSpread: 300, absMin: 700, absMax: 3200 });
    const disp = fitPersonalRange(col('disp'), { floorSpread: 150, absMin: 600, absMax: 1800 });
    if (!f1 || !f2 || !disp) return; // no usable samples — stay on the fixed-anchor fallback
    rp.f1Min = f1.min; rp.f1Max = f1.max;
    rp.f2Min = f2.min; rp.f2Max = f2.max;
    rp.dispMin = disp.min; rp.dispMax = disp.max;
    rp.isLearned = true;
  }

  // ============================================
  // RESONANCE METHOD A: Harmonic Envelope (Refined)
  // Samples FFT at harmonics of F0 to extract the vocal tract transfer function.
  // Improvements over v1:
  //  - 5-point Gaussian-weighted envelope smoothing (better noise rejection)
  //  - Parabolic interpolation of FREQUENCY at envelope peaks (sub-harmonic resolution)
  //  - Spectral tilt compensation (removes ~6 dB/octave glottal source rolloff)
  //  - F3 estimation for additional resonance information
  // ============================================
  _resonanceHarmonicEnvelope(pitch) {
    const fmtData = this.formantFreqData;
    const f0 = pitch;
    const binHz = this.audioCtx.sampleRate / this.analyserFormant.fftSize;
    const maxHarmonicHz = 5500;
    const numHarmonics = Math.min(40, Math.floor(maxHarmonicHz / f0));

    if (numHarmonics < 4) return { f1: 0, f2: 0, f3: 0, confidence: 0 };

    // Sample FFT at each harmonic with peak-search and parabolic amplitude interpolation
    const harmonicAmps = this._getBuffer('harmonicAmps', Float32Array, numHarmonics);
    for (let h = 0; h < numHarmonics; h++) {
      const hFreq = f0 * (h + 1);
      const bin = hFreq / binHz;
      const binInt = Math.floor(bin);
      if (binInt < 1 || binInt + 1 >= fmtData.length) continue;

      // Search ±30% of harmonic spacing for actual peak
      let peakBin = binInt, peakVal = fmtData[binInt];
      const searchRange = Math.max(1, Math.floor(f0 / binHz * 0.3));
      for (let s = -searchRange; s <= searchRange; s++) {
        const idx = binInt + s;
        if (idx >= 0 && idx < fmtData.length && fmtData[idx] > peakVal) {
          peakVal = fmtData[idx]; peakBin = idx;
        }
      }
      // Parabolic interpolation for sub-bin amplitude
      if (peakBin > 0 && peakBin < fmtData.length - 1) {
        const a = fmtData[peakBin - 1], b = fmtData[peakBin], c = fmtData[peakBin + 1];
        const denom = a - 2 * b + c;
        harmonicAmps[h] = Math.abs(denom) > 0.001 ? b - (a - c) * (a - c) / (8 * denom) : b;
      } else {
        harmonicAmps[h] = peakVal;
      }
    }

    // Spectral tilt compensation: +6 dB/octave to counteract glottal source rolloff
    // This prevents F1 from always dominating F2 in the envelope
    for (let h = 0; h < numHarmonics; h++) {
      const hFreq = f0 * (h + 1);
      harmonicAmps[h] += 6 * Math.log2(hFreq / f0); // +6 dB per octave
    }

    // 5-point Gaussian-weighted smoothing (σ ≈ 1.0 harmonics)
    const gWeights = [0.06, 0.24, 0.40, 0.24, 0.06];
    const env = this._getBuffer('env', Float32Array, numHarmonics);
    for (let i = 0; i < numHarmonics; i++) {
      let sum = 0, wSum = 0;
      for (let k = -2; k <= 2; k++) {
        const j = i + k;
        if (j >= 0 && j < numHarmonics) {
          sum += harmonicAmps[j] * gWeights[k + 2];
          wSum += gWeights[k + 2];
        }
      }
      env[i] = sum / wSum;
    }

    return this._peakPickFormants(env, f0, numHarmonics);
  }

  // ============================================
  // RESONANCE METHOD B: Cepstral Smoothing (Refined)
  // True cepstral-style spectral envelope extraction.
  // Improvements over v1:
  //  - Window width = 1.5× harmonic spacing (fully suppresses harmonic ripple)
  //  - Spectral tilt pre-compensation (+6 dB/oct before smoothing)
  //  - Parabolic interpolation at spectral peaks for sub-bin accuracy
  //  - Proper triangular weighting kernel (better sidelobe rejection vs box filter)
  // ============================================
  _resonanceCepstral(pitch) {
    const fmtData = this.formantFreqData;
    const binHz = this.audioCtx.sampleRate / this.analyserFormant.fftSize;
    const numBins = fmtData.length;

    // 1.5× harmonic spacing fully fills gaps between harmonics
    const smoothWidth = Math.max(5, Math.round(1.5 * pitch / binHz));
    const halfW = Math.floor(smoothWidth / 2);

    // Pre-pass: spectral tilt compensation (+6 dB/octave relative to F0)
    // Applied BEFORE smoothing so it isn't diluted by the averaging kernel.
    // This counteracts the natural glottal source rolloff that makes F2/F3
    // peaks appear 6-12 dB weaker than F1 in the raw spectrum.
    const tiltComp = this._getBuffer('tiltComp', Float32Array, numBins);
    for (let i = 0; i < numBins; i++) {
      const freq = i * binHz;
      tiltComp[i] = fmtData[i] + (freq > pitch ? 6 * Math.log2(freq / pitch) : 0);
    }

    // Triangular kernel smoothing on tilt-compensated spectrum
    // Triangular shape: center-weighted, zero at edges — better sidelobe
    // rejection than a box filter, cleaner envelope extraction
    const smoothed = this._getBuffer('smoothed', Float32Array, numBins);
    for (let i = 0; i < numBins; i++) {
      let sum = 0, wSum = 0;
      for (let j = i - halfW; j <= i + halfW; j++) {
        if (j >= 0 && j < numBins) {
          const dist = Math.abs(j - i);
          const triWeight = 1 - dist / (halfW + 1);
          sum += tiltComp[j] * triWeight;
          wSum += triWeight;
        }
      }
      smoothed[i] = sum / wSum;
    }

    // Peak-pick with parabolic interpolation
    const minF1Hz = 200, maxF1Hz = 1100;
    const minF2Hz = 600, maxF2Hz = 3500;
    const minF3Hz = 2200, maxF3Hz = 4200;
    const minSepHz = 300;

    let f1 = 0, f1Amp = -Infinity;
    let f2 = 0, f2Amp = -Infinity;
    let f3 = 0, f3Amp = -Infinity;

    // Collect all peaks with parabolic refinement
    const peaks = [];
    const f1Start = Math.max(2, Math.floor(minF1Hz / binHz));
    const f3End = Math.min(Math.ceil(maxF3Hz / binHz), numBins - 2);
    for (let i = f1Start; i <= f3End; i++) {
      if (smoothed[i] > smoothed[i - 1] && smoothed[i] > smoothed[i + 1]) {
        // Parabolic interpolation for sub-bin frequency
        const a = smoothed[i - 1], b = smoothed[i], c = smoothed[i + 1];
        const denom = a - 2 * b + c;
        let refinedBin = i;
        let refinedAmp = b;
        if (Math.abs(denom) > 0.001) {
          const delta = 0.5 * (a - c) / denom;
          refinedBin = i + Math.max(-0.5, Math.min(0.5, delta));
          refinedAmp = b - (a - c) * (a - c) / (8 * denom);
        }
        peaks.push({ freq: refinedBin * binHz, amp: refinedAmp });
      }
    }

    // Assign peaks to F1, F2, F3
    for (const p of peaks) {
      if (p.freq >= minF1Hz && p.freq <= maxF1Hz && p.amp > f1Amp) {
        f1Amp = p.amp; f1 = p.freq;
      }
    }
    const f2Floor = Math.max(minF2Hz, f1 + minSepHz);
    for (const p of peaks) {
      if (p.freq >= f2Floor && p.freq <= maxF2Hz && p.amp > f2Amp) {
        f2Amp = p.amp; f2 = p.freq;
      }
    }
    const f3Floor = Math.max(minF3Hz, f2 + minSepHz);
    for (const p of peaks) {
      if (p.freq >= f3Floor && p.freq <= maxF3Hz && p.amp > f3Amp) {
        f3Amp = p.amp; f3 = p.freq;
      }
    }

    // Confidence
    const specSlice = smoothed.subarray(f1Start, f3End + 1);
    let specMin = 0, specRange = 0;
    if (specSlice.length > 0) {
      specMin = specSlice[0]; let specMax = specSlice[0];
      for (let i = 1; i < specSlice.length; i++) {
        if (specSlice[i] < specMin) specMin = specSlice[i];
        if (specSlice[i] > specMax) specMax = specSlice[i];
      }
      specRange = specMax - specMin;
    }
    let conf = 0;
    if (specRange > 1) {
      const f1P = f1 > 0 ? Math.min(1, (f1Amp - specMin) / specRange) : 0.1;
      const f2P = f2 > 0 ? Math.min(1, (f2Amp - specMin) / specRange) : 0.1;
      conf = formantEstimateConfidence({
        structure: (f1P + f2P) / 2,
        gain: FORMANT_CONF_GAIN.cepstral,
        pitchConfidence: this.pitchConfidence,
        vowelLikelihood: this.vowelLikelihood,
      });
    }
    // `measured` is the pre-default vector, added for Phase 3's cross-check. A defaulted
    // 500/1500 Hz is not a measurement, and a cross-check that compared against one would be
    // scoring the canonical estimator against a constant.
    const measured = [f1, f2, f3, 0];
    if (f1 === 0) f1 = 500;
    if (f2 === 0) f2 = 1500;

    return { f1, f2, f3, confidence: conf, measured };
  }

  // ==========================================================================
  // PHASE 3 — THE CANONICAL RESONANCE PATH (docs/RESONANCE_REDESIGN.md §5)
  // ==========================================================================
  //
  // Everything the v2 stream reports is computed here, from one estimator, with its own
  // continuity filters and its own confidence. `resonanceMethod` does not reach this method at
  // all. That is the whole of §5's first bullet — "LPC becomes the single scale-defining
  // estimator; selectResonanceMethod no longer swaps the measurement" — and it is why the
  // between-method spread on the v2 stream is not small but exactly zero: there is no branch
  // for the estimator identity to take.
  //
  // Still instrumented only. v1's smoothResonance remains the sole displayed number, and §6's
  // "the user should still see one ring" is not relaxed by any of this.

  // Memoised LPC solve, keyed on frame, ceiling and pitch inputs. The canonical path and v1's `lpc` case share
  // one solve whenever they want the same ceiling, which is the uncalibrated default — so the
  // common case costs exactly what it cost before Phase 3.
  _lpcAtCeiling(ceilingHz, periodicHz = 0, sourceHz = 0, pitchConfidence = this.pitchConfidence) {
    if (this._lpcCacheFrame === this._resFrameSeq && this._lpcCacheCeiling === ceilingHz
        && this._lpcCachePeriodicHz === periodicHz && this._lpcCacheSourceHz === sourceHz) {
      return this._lpcCache;
    }
    const r = this._resonanceLPC({ ceilingHz, periodicHz, sourceHz, pitchConfidence });
    this._lpcCacheFrame = this._resFrameSeq;
    this._lpcCacheCeiling = ceilingHz;
    this._lpcCachePeriodicHz = periodicHz;
    this._lpcCacheSourceHz = sourceHz;
    this._lpcCache = r;
    this._lpcSolveCount++;      // read by tools/estimator-discipline.mjs; §5 requires the cost measured
    return r;
  }

  // Which of the solve's two assignments the canonical measurement reads. Both come from the
  // SAME pole list and the same LPC solve, so this is a choice between two readings of one
  // measurement, never a second solve.
  //
  // A THIRD VARIANT WAS CONSIDERED AND ABANDONED, recorded because the reason is a real limit
  // rather than a preference. Restricting the widened slot to poles corroborated by F4 is a
  // physical claim, not a threshold — a rhotic constriction lowers F3 toward F2 and leaves F4
  // where it was, so a genuine rhotic shows an unusually wide F3-F4 gap. It cannot be evaluated
  // here: the synthesized corpus places every vowel's F4 at 3.5·ΔF of THAT VOWEL'S OWN fit, so
  // the synthetic /ɝ/'s F4 has already been dragged down with its F3 and shows a gap of 1.09·ΔF
  // against the uniform tube's 1.00 — no separation at all. Fixing the fixture (F4 from the
  // SPEAKER's scale, which is what one tract length means) is defensible on its own, but doing
  // it in order to make a candidate pass is the thing this plan forbids. It is a Phase 5
  // question, on material where F4 is where a mouth put it.
  // Which of this frame's F3/F4 sit in a band the calibrated room noise already fills. All false
  // when there is no calibrated noise profile or no unsubtracted spectrum for THIS frame: the
  // absence of a noise measurement is never read as noise.
  _noiseMaskedFormants(formants, periodicHz = 0) {
    const none = [false, false, false, false];
    if (!this.isCalibrated || !this.noiseSpectralProfile || !this._rawSpectrumMag) return none;
    if (this._rawSpectrumFrame !== this._resFrameSeq || !Array.isArray(formants)) return none;
    const binHz = this.audioCtx.sampleRate / this.analyser.fftSize;
    return [0, 1, 2, 3].map((i) => i >= 2 && formants[i] > 0
      && (formantMaskedByNoise(this._rawSpectrumMag, this.noiseSpectralProfile, formants[i], binHz,
        this.formantMaskMinSnrDb)
        || (periodicHz > 0 && !supportedFormantBand(this._rawSpectrumMag, formants[i], periodicHz, binHz))));
  }

  _selectCanonicalAssignment(canonical) {
    const standard = (canonical && canonical.measured) || [0, 0, 0, 0];
    if (this.canonicalAssignment !== 'rhotic') return standard;
    const rhotic = (canonical && canonical.measuredRhotic) || [0, 0, 0, 0];
    // The two assignments only differ when the widened slot found a pole below the standard
    // floor. Otherwise they are the same vector and there is nothing to choose between.
    const widened = rhotic[2] > 0 && rhotic[2] < F3_FLOOR_HZ && rhotic[0] > 0 && rhotic[1] > 0;
    return widened ? rhotic : standard;
  }

  // Is this frame a rhotic, by the band rule? See RHOTIC_MAX_F3_F2_RATIO and
  // RHOTIC_STANDARD_F3_MIN_HZ for where each condition comes from. A noise-masked rhotic F3 is
  // never one: the noise mask exists so a noise pole is not read as a formant.
  _rhoticBandFrame(canonical) {
    return hasRhoticBand(canonical) && !this._noiseMaskedFormants(canonical.measuredRhotic, canonical?.periodicHz)[2];
  }

  _uncertainUpperFrame(canonical, frameSec) {
    const [, f2, f3, f4] = canonical?.measuredRhotic ?? [];
    const previous = this._ambiguousPair;
    this._ambiguousPair = null;
    if (this.rhoticFrame || ambiguousUpperAssignment(canonical)) {
      // Only a resolved fourth peak can start the dropout timer. An
      // isolated three-peak ambiguity in noise must expire on this frame.
      if (f4 > 0) {
        const masked = this._noiseMaskedFormants(canonical.measuredRhotic, canonical.periodicHz);
        if (!masked[2] && !masked[3]) this._ambiguousPair = { f2, f3, remaining: 0.06 };
      }
      return !this.rhoticFrame;
    }
    // On some holds F4 drops out at alternating window phases. Losing
    // it briefly cannot resolve the same close pair. A new pair, a new
    // fourth peak, a gap or 60 ms without confirmation ends this guard.
    if (!previous || f4 || !(frameSec > 0 && frameSec < previous.remaining) ||
        !(Math.abs(f2 / previous.f2 - 1) < 0.05 && Math.abs(f3 / previous.f3 - 1) < 0.05)) return false;
    previous.remaining -= frameSec;
    this._ambiguousPair = previous;
    return true;
  }

  get resonanceVowelId() {
    if (!this.vowelId || this._steadyId !== this.vowelId || !(this._steadySeconds >= 0.3)
        || !this.frameValid || this.rhoticFrame || measuredResonance(this) == null) return null;
    return this.vowelId;
  }

  get resonanceVowelCents() {
    const id = this.resonanceVowelId;
    if (!id) return null;
    return vowelReferencedReading(this.canonicalAccepted, id, this.vowelPosterior,
      this.resonanceProfileV2?.vowelBaseline)?.cents ?? null;
  }

  _updateResonanceV2(canonical, pitchHz, pitchDevSt, frameSec) {
    const previousId = this._steadyId;
    this._steadyId = null;
    // The MEASUREMENT runs on the standard assignment, except on a frame the band rule reads as
    // a rhotic. Using the rhotic-capable assignment as the measurement on EVERY frame names /ɝ/
    // where /ɝ/ is, but its F3 then feeds the scale fit and the classifier, and the rhotic F3
    // is not a tract-length formant: on the live check it read /ɝ/ as /æ/ on up to a quarter of
    // frames and moved the displayed value on the Rainbow Passage. So a rhotic frame keeps F1,
    // F2 and F4 from the rhotic assignment, drops F3, names the vowel /ɝ/ directly, and holds
    // the pooled scale where the surrounding vowels put it (see the scale pool below).
    let measured = this._selectCanonicalAssignment(canonical);
    this.rhoticFrame = this._rhoticBandFrame(canonical);
    const uncertainUpper = this._uncertainUpperFrame(canonical, frameSec);
    if (uncertainUpper) {
      // Retain the lower measurements without feeding ambiguous peaks to
      // the upper trackers or assigning a vowel name from this pattern.
      const [f1, f2] = canonical.measuredRhotic;
      measured = [f1, f2, 0, 0];
    }
    if (this.rhoticFrame) {
      const rr = canonical.measuredRhotic;
      measured = [rr[0], rr[1], 0, rr[3]];
    }
    const bandwidths = (this.rhoticFrame ? canonical?.bandwidthsRhotic : canonical?.bandwidths) || [];
    // F3 and F4 whose band the calibrated room noise already fills (formantMaskedByNoise).
    // They are withheld here, as a per-formant gate, so the Kalman filters, the scale fit and
    // the vowel never see a noise pole as a formant. F1 and F2 are not tested: they are the
    // strongest part of a vowel and the voice-band SNR already covers their band.
    const masked = this._noiseMaskedFormants(measured, canonical?.periodicHz);
    if (masked[2] || masked[3]) this._noiseMaskedAge = 0;
    else if (this._noiseMaskedAge < Infinity) this._noiseMaskedAge++;

    // ---- 1. FRAME VALIDITY (§5) ------------------------------------------------------
    // Five gates, each answering a different question, evaluated against the last VALID
    // observation of each formant rather than against the last frame — one rejected frame must
    // not become the reference a whole run of frames is then judged against.
    const validity = frameValidity(measured, {
      bandwidths,
      previous: this._lastValidRef,
      previousAgeFrames: this._lastValidRefAge,
      residual: canonical.modelResidual,
      // The caller's OWN frame interval, not an assumed one. The continuity bound is a velocity
      // in Hz/s, so it needs the elapsed time to become a step in Hz — and the app's harnesses
      // do not all run at 60 fps: fixtures/audio-eval/rainbow_passage.wav is 22.05 kHz, so the
      // 735-sample hop the reporting tools call "the live rate" is 33 ms there, half the rate
      // the rAF loop runs at on a 44.1 kHz context. Assuming 1/60 made the gate twice as strict
      // as intended on every fixture measurement.
      frameSec: frameSec > 0 ? frameSec : undefined,
      masked,
    });
    // Fewer than two formants is ABSENCE, not invalidity, and is kept as its own category: a
    // gate that counted "nothing to check" as "checked and failed" would report a precision it
    // had not earned.
    this.frameValid = validity.valid;
    this.frameInvalidReasons = validity.nFormants < 2
      ? ['too-few-formants']
      : validity.failed.concat(validity.perFormant.flatMap((r, i) => r.map((x) => `F${i + 1}:${x}`)));
    // The formants this frame is allowed to contribute, with the poles that failed their own
    // gate withheld. A frame whose F3 jumped 900 Hz still has an F1 and an F2 worth having.
    const accepted = validity.accepted;
    // Instrumented for tools/frame-validity.mjs: the raw solve and what survived the gates.
    // Reporting a gate's precision and recall is impossible without both.
    this.canonicalRaw = measured;
    this.canonicalAccepted = accepted;
    this._validityHistory.push(this.frameValid ? 1 : 0);
    if (this._validityHistory.length > VALIDITY_HISTORY_FRAMES) this._validityHistory.shift();
    let vSum = 0;
    for (const v of this._validityHistory) vSum += v;
    this.validityRate = this._validityHistory.length ? vSum / this._validityHistory.length : 0;

    // Update the per-formant continuity reference AFTER judging this frame against it, and age
    // it out on the same bound the scale fit uses: a formant unseen for a fifth of a second is
    // not evidence about this one.
    if (validity.failed.length === 0) {
      for (let i = 0; i < 4; i++) {
        if (validity.accepted[i] > 0) { this._lastValidRef[i] = validity.accepted[i]; this._lastValidRefAge[i] = 0; }
      }
    }
    for (let i = 0; i < 4; i++) {
      if (++this._lastValidRefAge[i] > FORMANT_STALE_FRAMES) this._lastValidRef[i] = 0;
    }

    // ---- 2. Canonical steadiness ------------------------------------------------------
    // The same steadyStateWeight v1 uses, but computed from the CANONICAL formants. Reusing
    // v1's would make the canonical pool weights depend on the active estimator through the
    // back door, which is exactly the dependency this phase exists to cut.
    let canRelDelta = 0;
    if (this._prevCanF1 > 0 && this._prevCanF2 > 0 && measured[0] > 0 && measured[1] > 0) {
      canRelDelta = Math.abs(measured[0] - this._prevCanF1) / this._prevCanF1
                  + Math.abs(measured[1] - this._prevCanF2) / this._prevCanF2;
    }
    if (measured[0] > 0) this._prevCanF1 = measured[0];
    if (measured[1] > 0) this._prevCanF2 = measured[1];
    const canSteady = steadyStateWeight({ pitchSemitoneDev: pitchDevSt, formantRelDelta: canRelDelta });
    this.canonicalSteadiness += (canSteady - this.canonicalSteadiness) * 0.3;
    this.canonicalConfidence += ((canonical.confidence || 0) - this.canonicalConfidence) * 0.15;

    // ---- 3. Kalman continuity, with F0 IN THE MEASUREMENT NOISE (§5) -------------------
    // The physical fact this encodes: LPC places a formant from the harmonics that fall near
    // it, and as F0 rises the harmonics thin out and the pole is pulled toward whichever single
    // harmonic is nearest. The error grows with the spacing, and the spacing is F0. So the
    // variance rises as (F0/100 Hz)² — 4× the measurement variance at 200 Hz, which is the band
    // transfeminine users are training into and precisely where the app has been trusting its
    // formants as though nothing had changed.
    //
    // This is the ONLY place F0 enters the resonance measurement. It does not enter the SCORE:
    // a score that moved with pitch would be reporting pitch twice. It enters how far the
    // filter is willing to be moved by one frame, and how much the result is trusted.
    //
    // INVALID FRAMES DO NOT UPDATE THE FILTERS. That is what a validity gate is for; the
    // formant coasts on the prediction and ages toward being dropped from the fit. The yield
    // this costs is measured and reported (tools/frame-validity.mjs), not assumed away.
    const R = formantMeasurementNoise({
      confidence: canonical.confidence || 0,
      steadiness: this.canonicalSteadiness,
      methodTrust: RESONANCE_METHOD_TRUST.lpc,
      f0Hz: pitchHz,
    });
    this._canF1Age++; this._canF2Age++; this._canF3Age++; this._canF4Age++;
    if (validity.failed.length === 0) {
      // Frame-level failures (order, model residual, swap) reject the whole frame — there is no
      // single formant to blame. Formant-level failures reject only their own pole, which is
      // already reflected in `accepted`.
      if (accepted[0] > 0) { this._reacquireIfLost(this._kalmanCanF1, this._canF1Age); this.canonicalF1 = this._kalmanUpdate(this._kalmanCanF1, accepted[0], R); this._canF1Age = 0; }
      if (accepted[1] > 0) { this._reacquireIfLost(this._kalmanCanF2, this._canF2Age); this.canonicalF2 = this._kalmanUpdate(this._kalmanCanF2, accepted[1], R); this._canF2Age = 0; }
      if (accepted[2] > 0) { this._reacquireIfLost(this._kalmanCanF3, this._canF3Age); this.canonicalF3 = this._kalmanUpdate(this._kalmanCanF3, accepted[2], R); this._canF3Age = 0; }
      if (accepted[3] > 0) { this._reacquireIfLost(this._kalmanCanF4, this._canF4Age); this.canonicalF4 = this._kalmanUpdate(this._kalmanCanF4, accepted[3], R); this._canF4Age = 0; }
    }

    // ---- 4. Scale, pooled over the rolling window -------------------------------------
    const scaleInputs = [
      this._canF1Age <= FORMANT_STALE_FRAMES ? this.canonicalF1 : 0,
      this._canF2Age <= FORMANT_STALE_FRAMES ? this.canonicalF2 : 0,
      this._canF3Age <= FORMANT_STALE_FRAMES ? this.canonicalF3 : 0,
      this._canF4Age <= FORMANT_STALE_FRAMES ? this.canonicalF4 : 0,
    ];
    // NO UPPER FORMANT, NO SCALE. The weights give F1 and F2 almost no say because they are set
    // by the vowel, not the tract (CV 32% and 38%); a fit with neither F3 nor F4 is therefore a
    // vowel-shaped number, not a tract length. Measured before this rule: clean /u/ at tract scale
    // 0.9 has F3 = 2016 Hz, LPC places it just under the 2000 Hz floor, and the F1+F2 fit showed
    // ΔF ≈ 557 Hz against a true 780 Hz on 59 of 67 frames. Such a frame is absence, not a reading.
    const hasUpperFormant = scaleInputs[2] > 0 || scaleInputs[3] > 0;
    const complete = accepted.every(f => f > 0);
    const scaleFit = hasUpperFormant
      ? fitFormantScale(scaleInputs, { scaleTolerance: complete })
      : { deltaF: 0, n: 0, residualHz: 0, fitQuality: 0, leverage: [] };
    // A rhotic frame's own fit is not a tract length. Its F3 is gone and a Kalman F3 coasting
    // from the vowel before stands in, while its F4 (Hillenbrand men's /ɝ/: 3347 Hz, the lowest
    // of any vowel) reads short of the tract's. Measured with a realistic F4: the frame ΔF on
    // /ɝ/ came out ~1300 Hz against the speaker's ~1010, and the shown scale climbed 7–30% over
    // the vowel. So a rhotic frame reports no frame scale, keeps the last ordinary frame's fit
    // quality, and adds nothing to the pool.
    this.formantScaleFrameHz = this.rhoticFrame || uncertainUpper ? 0 : scaleFit.deltaF;
    if (!this.rhoticFrame) this._lastFitQuality = scaleFit.fitQuality;
    this.formantScaleFitQuality = this.rhoticFrame ? this._lastFitQuality : scaleFit.fitQuality;
    this.formantScaleFormantsUsed = scaleFit.n;

    // Only a fresh upper formant can support a new fit. A brief visual
    // bridge is useful across consonants, but a sustained voiced sound
    // without measurable F3/F4 must also let the previous vowel expire.
    // An isolated fourth peak is suspect if the fit found both middle
    // peaks and the validity checks rejected both assignments.
    const middleRejected = measured[1] > 0 && measured[2] > 0 && !accepted[1] && !accepted[2];
    const freshUpperFormant = accepted[2] > 0 || (accepted[3] > 0 && !middleRejected);
    this.resonanceHeld = !this.frameValid || !freshUpperFormant || this.rhoticFrame || !scaleFit.deltaF;
    const resolved = complete && accepted[1] - accepted[0] > bandwidths[0] + bandwidths[1];
    this._freshScaleFrames = !this.resonanceHeld && this._scalePool.length < 8 &&
      this.isSpeechFrame && this.pitchConfidence > 0.35 && this.canonicalConfidence > 0 &&
      scaleFit.fitQuality > 0 && resolved ? this._freshScaleFrames + 1 : 0;
    if (this.resonanceHeld) {
      this._sinceScaleSec += frameSec;
      if (this._sinceScaleSec >= RESONANCE_PAUSE_SEC && this._scalePool.length) {
        const rhotic = this.rhoticFrame;
        this.resetResonanceEvidence();
        this.rhoticFrame = rhotic;
        this.resonanceSuppressReason = rhotic ? 'rhotic' : 'no-pooled-scale';
        return;
      }
    } else {
      const afterGap = this._sinceScaleSec > FORMANT_STALE_FRAMES / 60;
      this._sinceScaleSec = 0;
      const weight = Math.max(1e-3, this.canonicalConfidence * this.canonicalSteadiness * scaleFit.fitQuality);
      addScaleFit(this._scalePool, { deltaF: scaleFit.deltaF, weight, accepted }, afterGap);
      if (this._scalePool.length > FORMANT_SCALE_POOL_FRAMES) this._scalePool.shift();
    }

    // ---- 5. Cross-estimator check, at reduced rate (§3.4) -----------------------------
    // The secondaries do not vote and never touch the value. They answer one question — is the
    // primary describing the same spectrum the other methods see — and the answer lowers
    // confidence when it is no. Run on alternating frames so the per-frame cost is one cheap
    // FFT-domain check, never two, and never a second root solve.
    //
    // THE COMPARISON IS MASKED TO THE FORMANTS BOTH ESTIMATORS ACTUALLY PRODUCED, and it is
    // made on this frame's RAW formants on both sides. Neither is fussiness. Comparing a
    // Kalman-smoothed multi-frame canonical ΔF against a raw single-frame check ΔF measures the
    // smoothing, not the estimators; and comparing a 3-formant fit against a 2-formant one
    // compares different constraint surfaces, which is the same error that cost Phase 2 47
    // points of yield when F4 reached the classifier. Measured on the Rainbow Passage,
    // unmasked and unsmoothed the "disagreement" between LPC and cepstral is a median 28% —
    // almost all of it the comparison's own construction rather than the estimators'.
    // The two secondaries alternate on successive cross-check slots, so the per-slot cost is one
    // cheap FFT-domain check and never two, and never a second root solve.
    this._crossCheckClock += frameSec > 0 ? frameSec : 1 / 60;
    if (this._crossCheckClock >= CROSS_CHECK_PERIOD_SEC) {
      this._crossCheckClock = 0;
      this._crossCheckTurn = (this._crossCheckTurn + 1) % 2;
      const which = this._crossCheckTurn === 0 ? 'cepstral' : 'harmonic';
      const r = which === 'cepstral'
        ? this._resonanceCepstral(pitchHz)
        : this._resonanceHarmonicEnvelope(pitchHz);
      const check = (r && r.measured) || [0, 0, 0, 0];
      const shared = [0, 1, 2, 3].map((i) => (measured[i] > 0 && check[i] > 0));
      const nShared = shared.filter(Boolean).length;
      const checkFit = nShared >= 2
        ? fitFormantScale(check.map((f, i) => (shared[i] ? f : 0))) : { deltaF: 0 };
      const primaryFit = nShared >= 2
        ? fitFormantScale(measured.map((f, i) => (shared[i] ? f : 0))) : { deltaF: 0 };
      this.crossCheckDeltaFHz[which] = checkFit.deltaF;
      // AGREEMENT IS POOLED, NOT PER FRAME, and that is a correction to how this was first
      // built rather than a convenience. The canonical value the app reports is pooled over the
      // reference window; the question a cross-check answers is "do the other methods put ΔF in
      // the same place over that window", not "do a root solve and a harmonic envelope agree on
      // one 16.7 ms hop". Measured per frame on the Rainbow Passage, median agreement is 0.38 —
      // a residual 7.4% of ΔF that is genuine single-frame scatter between two very different
      // algorithms, not evidence that the measurement is wrong, and reading it as such
      // suppressed 62% of a clean recording of read speech.
      //
      // The pooled statistic is the MEDIAN RATIO of check to primary over the window. A median
      // so one frame where a secondary lost F3 cannot swing it; a ratio so it is scale-free and
      // the two secondaries' pools can be compared with each other.
      if (primaryFit.deltaF > 0 && checkFit.deltaF > 0) {
        const pool = this._crossPool[which];
        pool.push(checkFit.deltaF / primaryFit.deltaF);
        // Each secondary is checked on every other slot, so its own readings arrive at half the
        // slot rate; the pool holds CROSS_CHECK_POOL_SEC of them either way.
        const maxPool = Math.max(CROSS_CHECK_MIN_POOL,
          Math.round(CROSS_CHECK_POOL_SEC / (2 * CROSS_CHECK_PERIOD_SEC)));
        while (pool.length > maxPool) pool.shift();
      }
      const ratios = [];
      for (const k of ['cepstral', 'harmonic']) {
        const pool = this._crossPool[k];
        if (pool.length < CROSS_CHECK_MIN_POOL) continue;
        const sorted = pool.slice().sort((x, y) => x - y);
        ratios.push([k, sorted[Math.floor(sorted.length / 2)]]);
      }
      if (ratios.length) {
        // Both secondaries must agree with the primary; the WORSE of the two is the answer,
        // because a check that fails is evidence and a check that passes is only the absence of
        // that evidence. Averaging them would let a passing cepstral cover a failing harmonic.
        let worst = 1;
        for (const [k, ratio] of ratios) {
          const a = crossEstimatorAgreement(1, ratio, { checkMethod: k, primaryMethod: 'lpc' });
          if (a != null && a < worst) worst = a;
        }
        this.crossEstimatorAgreement = worst;
      }
    }

    // ---- 6. spectralBrightness: the demoted centroid (§5, D1) -------------------------
    // Never a resonance substitute. It is computed from the spectrum this frame already has,
    // it resolves no F3, and nothing downstream of resonance reads it.
    this.spectralBrightness = spectralBrightness(computeSpectralCentroid(
      this._rawSpectrumMag, this.audioCtx.sampleRate / this.analyser.fftSize, CENTROID_LO_HZ, CENTROID_HI_HZ));

    // ---- 7. THE CONFIDENCE MODEL, AND THE SUPPRESSION GATE (§4, §5, D1) ---------------
    // §4's diagram: F0 · SNR · path quality · fit residual · cross-estimator agreement. A
    // product, not a weighted sum — these are independent necessary conditions, and a frame
    // with perfect cross-estimator agreement and no SNR is not half-good, it is three
    // estimators agreeing on noise.
    const terms = {
      snrConfidence: this.snrConfidence,
      formantConfidence: this.canonicalConfidence,
      validityRate: this.validityRate,
      fitQuality: this.formantScaleFitQuality,
      f0Hz: pitchHz,
    };
    // TWO NUMBERS, AND THE DIFFERENCE BETWEEN THEM IS THE CROSS-CHECK.
    //
    // `resonanceConfidenceV2` is the reported confidence — what a vividness or a progress bar
    // would read — and the cross-estimator agreement is in it, as §3.4 and §5 require.
    // `resonanceSuppressionConfidence` is what the floor tests, and it is NOT, because a
    // cross-check cannot establish that the PRIMARY measurement failed.
    //
    // That is measured, not asserted. On the Rainbow Passage the cepstral estimator's F3
    // differs from the canonical LPC's by a median 25.6% (F1 and F2 by ~8%), and the weighted
    // scale fit puts leverage 1.00 on F3 against 0.06 and 0.04 on F1 and F2 — so essentially
    // ALL of the ΔF disagreement between the two estimators is the secondary's own F3
    // imprecision. The cepstral envelope is a smoothed spectral peak; F3 is where it is worst.
    // Letting that suppress the primary is backwards, and it costs: with agreement in the
    // suppression decision the app declined 26% of a clean recording of read speech and vowel
    // yield fell from 87.0% to 71.2%. §5 is explicit — "if a gate costs more than it buys,
    // report the number and leave it off". Seventeen points of yield for a term that is mostly
    // reporting a known property of the CHECKER is more than it buys.
    //
    // It is not discarded. It stays in the reported confidence, where a coarse second opinion
    // legitimately makes a reading less trustworthy without making it absent, and
    // tools/frame-validity.mjs measures what it is worth there: on clean synthetic frames its
    // lowest agreement quartile is 23.2% bad against 0.2% for its highest.
    this.resonanceConfidenceV2 = resonanceConfidence({ ...terms, agreement: this.crossEstimatorAgreement });
    this.resonanceSuppressionConfidence = resonanceConfidence(terms);

    const pooled = poolLiveScale(this._scalePool, this._freshScaleFrames, !this.resonanceHeld);
    const currentDeltaF = uncertainUpper ? 0 : pooled.recentDeltaF;
    const belowFloor = this.resonanceSuppressionConfidence < RESONANCE_CONFIDENCE_FLOOR;
    const expired = this._sinceScaleSec > FORMANT_STALE_FRAMES / 60;
    if (belowFloor || !(currentDeltaF > 0) || expired) {
      // §5: "below the SNR floor the app shows NO resonance rather than a substitute." Every
      // v2 output is cleared, not frozen and not defaulted — a stale reading presented as a
      // live one is the same lie as a fabricated one, and D1 is explicit that the low-SNR case
      // is handled by suppressing feedback rather than by silently switching to a brightness
      // number that is computable from noise but wrong.
      this.resonanceSuppressed = true;
      // When the pool is empty because the room noise has been masking F3/F4, say so: "too noisy
      // for resonance" calls for different advice than "no formant structure".
      const maskedUpperBand = this._noiseMaskedAge <= FORMANT_STALE_FRAMES
        && (!(currentDeltaF > 0) || !hasUpperFormant);
      this.resonanceSuppressReason = maskedUpperBand ? 'formants-masked-by-noise'
        : this.rhoticFrame ? 'rhotic'
        : uncertainUpper ? 'ambiguous-formants'
        : expired || !(currentDeltaF > 0) ? 'no-pooled-scale' : this._weakestConfidenceTerm(pitchHz);
      this.resonanceAbsolute = null;
      this.resonanceControl = null;
      this.resonancePresent = false;
      // The SCALE is cleared too, not just the score. "No reading" has to mean no reading:
      // leaving formantScaleHz standing at its last value would let anything downstream — a
      // report, a future display, the next phase — read a stale tract length as a live one,
      // which is the same failure as showing a substitute.
      this.formantScaleHz = 0;
      this.apparentVtlV2Cm = 0;
      this.formantPattern = [];
      this.formantPatternNormalized = [];
      this.formantPatternScaleFactor = 0;
      // A vowel's relative pattern is independent of the reporting scale.
      // During pool warm-up the classifier normalizes the *current* F1–F3
      // internally, so it needs no historical vowel or borrowed scale.
      // This never supplies a numeric resonance reading or aggregate.
      const rhotic = this.rhoticFrame && this.frameValid && !maskedUpperBand;
      const warming = !pooled.deltaF && !belowFloor && !this.resonanceHeld
        && accepted[0] && accepted[1] && accepted[2];
      const vc = warming ? classifyVowel(formantPatternResiduals(scaleInputs, scaleFit.deltaF),
        { templates: this.vowelTemplates }) : null;
      this.vowelId = rhotic ? 'ɝ' : vc?.vowel ?? null;
      this.vowelPosterior = rhotic ? 1 : vc?.posterior ?? 0;
      this.vowelDistance = Number.isFinite(vc?.distance) ? vc.distance : 0;
      this.vowelAbstainReason = this.vowelId ? 'ok' : vc?.reason ?? this.resonanceSuppressReason;
      this.f2PositionRatio = 0;
      this.rhoticDetected = false;
      this.rhoRelative = 0;
      this.rhoReason = 'suppressed';
      // A suppressed frame closes any open nucleus rather than extending it: it is not a frame
      // of a vowel, it is a frame the app declined to read.
      this.v2Aggregator.push({ value: 0, weight: 0, vowel: null, index: this._v2FrameIndex });
      this.f2PositionAggregator.push({ value: 0, weight: 0, vowel: null, index: this._v2FrameIndex });
      this._v2FrameIndex++;
      return;
    }

    this.resonanceSuppressed = false;
    this.resonanceSuppressReason = 'ok';
    this.formantScaleHz = currentDeltaF;
    this.apparentVtlV2Cm = 35000 / (2 * currentDeltaF);
    // Pattern and rhotic comparisons need context from other vowels.
    this.formantPattern = formantPatternResiduals(scaleInputs, pooled.deltaF);
    // ---- THE TWO SCALES, computed once, here (§4) ----------------------------------
    // `resonanceAbsolute` is what the perception model and every cross-speaker or cross-device
    // comparison read. `resonanceControl` is that same reading expressed inside a span, and it
    // is what the ball, the HUD and the haptics read. They are one measurement viewed twice —
    // there is no second estimator, no second smoother and no second suppression decision.
    this.resonanceAbsolute = resonanceAbsoluteV2(currentDeltaF);
    this.resonanceControl = resonanceControl(this.resonanceAbsolute, this.resonanceSpan);
    this.resonancePresent = this.resonanceControl != null;

    // ---- 8. Vowel, and ρ (Phase 2's hand-off, answered) --------------------------------
    const pattern = normalizeResidualScale(
      this.formantPattern.slice(0, VOWEL_TEMPLATE_FORMANTS), undefined, VOWEL_TEMPLATE_FORMANTS);
    this.formantPatternNormalized = pattern.residuals;
    this.formantPatternScaleFactor = pattern.scaleFactor;
    const vc = classifyVowel(pattern.residuals, { preNormalized: true, templates: this.vowelTemplates });

    // ρ. Phase 2 measured that /ɝ/ is the most isolated vowel in the set along this dimension
    // and refused to read it, because ρ is also what a pooling-window mismatch moves and Phase 2
    // could not tell the two apart. Phase 3 can: the window's own homogeneity says whether ρ
    // carries vowel information at all (in a sustained hold it does not — the window has
    // collapsed onto one vowel and ρ → 1 by construction), the validity gates say whether this
    // frame's F3 is a measurement or a tracking failure, and dividing by the window's running
    // median ρ removes the composition effect, which scales every vowel's ρ by a common factor.
    //
    // Measured (tools/rho-rhotic.mjs): held out across P&B's two populations, this takes the
    // classifier from 95% to 100% correct at 0% abstention and removes the /ɝ/→/æ/ confusion
    // without introducing another. It holds down to three distinct vowels in the window and is
    // gated off below that, where the median stops meaning anything.
    const hom = windowHomogeneity(this._scalePool);
    this.windowHomogeneityCv = hom.cv;
    this.windowIsHomogeneous = hom.homogeneous;
    // A rhotic frame's pattern has no measured F3, so its ρ and its template match describe a
    // vowel that was not spoken. It does not enter the ρ window under a wrong name.
    if (vc.vowel && pattern.scaleFactor > 0 && !this.rhoticFrame) {
      this._rhoWindow.push({ rho: pattern.scaleFactor, vowel: vc.vowel });
      if (this._rhoWindow.length > FORMANT_SCALE_POOL_FRAMES) this._rhoWindow.shift();
    }
    const rhos = this._rhoWindow.map((e) => e.rho).sort((a, b) => a - b);
    const medianRho = rhos.length ? rhos[Math.floor(rhos.length / 2)] : 1;
    const distinctVowels = new Set(this._rhoWindow.map((e) => e.vowel)).size;
    // TWO INDEPENDENT ROUTES TO A RHOTIC, and both have to be checked, because they fail in
    // opposite directions:
    //
    //   ρ ON THE STANDARD ASSIGNMENT catches a rhotic whose F3 the extractor still resolved
    //   above 2000 Hz — a weak or coarticulated one.
    //
    //   ρ ON THE RHOTIC-CAPABLE ASSIGNMENT catches the strong ones, where F3 has dropped below
    //   the standard floor and the standard pass simply cannot see it. This is the case
    //   Peterson & Barney's /ɝ/ actually is: their adult-male F3 is 1690 Hz, and before this
    //   the live path named /ɝ/ correctly on 0.0% of frames of a synthesized /ɝ/ — it read as
    //   /ʊ/ on 64 of 67 — because the extractor had no slot for the pole.
    //
    // The second route is admitted ONLY when ρ corroborates it. That is exactly the job Phase 2
    // handed ρ: the low floor makes a rhotic F3 visible, and ρ decides whether to believe it.
    // Without the corroboration the widened slot manufactures rhotics at high F0 (measured:
    // /ɔ/ read as /ɝ/ on 47 frames in 67 at F0 180); with it, the widened slot only ever
    // produces a rhotic when the frame's own apparent scale has collapsed the way a rhotic
    // collapses it.
    const rhoOpts = {
      windowMedianRho: medianRho,
      heterogeneous: !hom.homogeneous,
      frameValid: this.frameValid,
      windowFrames: this._rhoWindow.length,
      windowVowels: distinctVowels,
    };
    let rh = rhoticFromRho(pattern.scaleFactor, rhoOpts);
    if (!rh.rhotic) {
      const rhoticMeasured = (canonical && canonical.measuredRhotic) || [0, 0, 0, 0];
      const rhoticMasked = this._noiseMaskedFormants(rhoticMeasured, canonical?.periodicHz);
      const rhoticRaw = rhoticMeasured.map((f, i) => (rhoticMasked[i] ? 0 : f));
      // Only when the widened slot actually found something the standard pass did not: a pole
      // below the standard F3 floor. Otherwise the two assignments are the same vector and
      // re-testing it is just the same test again.
      if (rhoticRaw[2] > 0 && rhoticRaw[2] < F3_FLOOR_HZ && rhoticRaw[0] > 0 && rhoticRaw[1] > 0) {
        const rhoticPattern = formantPatternResiduals(
          [rhoticRaw[0], rhoticRaw[1], rhoticRaw[2]], pooled.deltaF);
        const rhoRhotic = residualScaleFactor(rhoticPattern);
        const alt = rhoticFromRho(rhoRhotic, rhoOpts);
        if (alt.rhotic) rh = alt;
      }
    }
    this.rhoticDetected = rh.rhotic;
    this.rhoRelative = rh.rhoRelative;
    this.rhoReason = rh.reason;

    // WHO NAMES /ɝ/: THE BAND RULE, NOT ρ. `rhoticDetected` above is ρ's verdict and it stays
    // instrumented only. On the live check (tools/rho-rhotic.mjs, measured Hillenbrand F4) it
    // fires on 94–100% of /ɝ/ frames but also on 5–16% of non-rhotic frames, because the live
    // window rarely holds enough distinct vowels for its median ρ to mean anything.
    //
    // The band rule (`_rhoticBandFrame`) reads the F3 directly, which is what makes a rhotic a
    // rhotic. It names /ɝ/ on 100% of /ɝ/ frames at F0 110/130/180, and no non-rhotic frame of
    // the check is named /ɝ/. It does not depend on the classifier either: without an F3 the
    // pattern has no axis that separates /ɝ/, and the template match read it as /u/ or /ʊ/.
    //
    // On a rhotic frame the posterior is 1 because the identity is a rule, not a template
    // distance, and there is no f2Position: f2Position is F2 against the F2 a vowel's template
    // expects at this scale, and the /ɝ/ template's F2 position is set by an F3 the frame does
    // not carry. A 0 closes the f2Position nucleus, the same as a frame with no vowel.
    if (this.rhoticFrame) {
      this.vowelId = 'ɝ';
      this.vowelPosterior = 1;
      this.vowelDistance = 0;
      this.vowelAbstainReason = 'ok';
      this.f2PositionRatio = 0;
    } else {
      this.vowelId = vc.vowel;
      this.vowelPosterior = vc.posterior;
      this.vowelDistance = Number.isFinite(vc.distance) ? vc.distance : 0;
      this.vowelAbstainReason = this.vowelId ? 'ok' : vc.reason;
      this.f2PositionRatio = this.vowelId
        ? f2PositionFromResidual(pattern.residuals, this.vowelId)
        : 0;
    }

    if (this.frameValid && !this.rhoticFrame && !this.resonanceHeld && this.vowelId &&
        this.canonicalSteadiness >= 0.5 && this.vowelPosterior >= 0.6) {
      this._steadyId = this.vowelId;
      this._steadySeconds = (previousId === this.vowelId ? this._steadySeconds : 0) + frameSec;
    }
    const aggWeight = this.resonanceHeld ? 0 : Math.max(0, this.canonicalConfidence * this.canonicalSteadiness);
    const aggSample = { weight: aggWeight, vowel: this.vowelId, index: this._v2FrameIndex };
    // The aggregator carries ABSOLUTE, always. Session statistics that survive a recalibration
    // have to be on the axis that does not move when the span does (§4).
    this.v2Aggregator.push({ ...aggSample, value: this.resonanceAbsolute });
    this.f2PositionAggregator.push({ ...aggSample, value: this.f2PositionRatio });
    this._v2FrameIndex++;

  }

  // A new take, calibration posture, prolonged pause, or broken input starts
  // a fresh measurement. Keep the speaker profile and completed session data.
  // Otherwise a full median pool needs 50 new *accepted* fits before moving.
  resetResonanceEvidence() {
    this._decayCanonicalStream();
    this.resonanceEpoch++;
    this._scalePool.length = this._rhoWindow.length = this._validityHistory.length = 0;
    this._freshScaleFrames = 0;
    this._ambiguousPair = null;
    this._lastValidRef.fill(0);
    this._lastValidRefAge.fill(Infinity);
    this._canF1Age = this._canF2Age = this._canF3Age = this._canF4Age = Infinity;
    this.canonicalF1 = this.canonicalF2 = this.canonicalF3 = this.canonicalF4 = 0;
    this._prevCanF1 = this._prevCanF2 = this._lastFitQuality = 0;
    this.canonicalConfidence = this.validityRate = this.formantScaleFitQuality = 0;
    this.canonicalSteadiness = 1;
    this._noiseMaskedAge = Infinity;
    this._crossPool.cepstral.length = this._crossPool.harmonic.length = 0;
    this.crossEstimatorAgreement = null;
    this._crossCheckClock = this._crossCheckTurn = 0;
  }

  // Clear the readout ahead of expiring the pool, so ordinary between-syllable
  // gaps do not force a full refill. Close any open vowel nucleus here.
  _decayCanonicalStream() {
    this.resonanceHeld = false;
    this.metrics.resonance = null;
    this._steadyId = null;
    this.frameValid = false;
    this.frameInvalidReasons = ['not-voiced'];
    this.resonanceSuppressed = true;
    this.resonanceSuppressReason = 'not-voiced';
    this.resonanceConfidenceV2 = 0;
    this.resonanceSuppressionConfidence = 0;
    this.resonanceAbsolute = null;
    this.resonanceControl = null;
    this.resonancePresent = false;
    this.formantScaleHz = 0;
    this.formantScaleFrameHz = 0;
    this.apparentVtlV2Cm = 0;
    this.formantPattern = [];
    this.formantPatternNormalized = [];
    this.formantPatternScaleFactor = 0;
    this.vowelId = null;
    this.vowelPosterior = 0;
    this.vowelDistance = 0;
    this.vowelAbstainReason = 'not-voiced';
    this.f2PositionRatio = 0;
    this.rhoticDetected = false;
    this.rhoticFrame = false;
    this.rhoRelative = 0;
    this.rhoReason = 'not-voiced';
    this.v2Aggregator.push({ value: 0, weight: 0, vowel: null, index: this._v2FrameIndex });
    this.f2PositionAggregator.push({ value: 0, weight: 0, vowel: null, index: this._v2FrameIndex });
    this._v2FrameIndex++;
  }

  // Which term of the confidence product collapsed. Reported rather than inferred, because
  // "the app is showing you nothing" is a claim it should be able to justify to the user, and
  // because "SNR too low" and "your pitch is above where this measurement is reliable" call for
  // completely different advice.
  _weakestConfidenceTerm(pitchHz) {
    // The cross-estimator term is deliberately absent: it does not participate in the
    // suppression decision (see the two-numbers note above), so it can never be the reason the
    // app declined to show one.
    const terms = {
      'low-snr': this.snrConfidence,
      'no-formant-structure': this.canonicalConfidence,
      'frames-failing-validity': this.validityRate,
      'formants-fit-no-tract': this.formantScaleFitQuality,
      'f0-too-high-to-resolve-formants': pitchHz > FORMANT_NOISE_F0_REF_HZ ? FORMANT_NOISE_F0_REF_HZ / pitchHz : 1,
    };
    let worst = 'low-snr', worstVal = Infinity;
    for (const [k, v] of Object.entries(terms)) {
      if (v < worstVal) { worstVal = v; worst = k; }
    }
    return worst;
  }

  // ---- Per-user LPC analysis ceiling (§5) ---------------------------------------------
  //
  // The guided resonance setup supplies separate vowel holds here.
  // The same search is exercised by tools/lpc-ceiling.mjs.
  //
  // `segments` is an array of SEGMENTS, each an array of Float32Array analysis windows at
  // this.audioCtx.sampleRate. A flat array of windows is accepted as a single segment. The
  // distinction is load-bearing: Phase 4's calibration records a VOWEL SET, which is several
  // separate productions, and running the continuity tracker straight across the boundary
  // between two of them is a measurement of the boundary rather than of the ceiling. It also
  // silently rigged the comparison — the tracker got stuck on the previous vowel's formants,
  // every subsequent frame failed continuity, and the ceiling that had found FEWER formants
  // (so had fewer to fail) scored best. Measured: it selected 4500 Hz with a per-formant yield
  // of 0.775 against 0.306 for the ceiling that was actually three times more accurate.
  //
  // Each candidate ceiling is run over ALL the audio — the multi-solve §3.4 forbids per frame
  // and permits here, because calibration is not real time.
  calibrateLpcCeiling(segments, { candidates = LPC_CEILING_CANDIDATES_HZ } = {}) {
    const sweep = this._ceilingSweep(segments, candidates);
    let step;
    do { step = sweep.next(); } while (!step.done);
    return step.value.ceiling;
  }

  // Use the same solver and order in the wizard and in synchronous offline
  // benchmarks. A yield point is always between frames. No saved microphone
  // buffer or live estimator state can leak into the next recording.
  async calibrateVowelsInSteps(segments, checkpoint) {
    const context = this.audioCtx;
    const sweep = this._ceilingSweep(segments, LPC_CEILING_CANDIDATES_HZ);
    const total = segments.reduce((n, segment) => n + segment.length, 0) * LPC_CEILING_CANDIDATES_HZ.length;
    let nextYield = performance.now() + 8, count = 0;
    while (true) {
      const step = sweep.next();
      if (step.done) return step.value;
      count++;
      if (performance.now() < nextYield && count < total) continue;
      if (!await checkpoint(count / total) || this.audioCtx !== context) return null;
      nextYield = performance.now() + 8;
    }
  }

  * _ceilingSweep(segments, candidates) {
    const segs = Array.isArray(segments) && segments.length && Array.isArray(segments[0])
      ? segments : [segments];
    if (!segs.some(seg => Array.isArray(seg) && seg.length)) {
      return { ceiling: { ceilingHz: LPC_DEFAULT_CEILING_HZ, selected: false, reason: 'no-audio', scored: [] } };
    }
    const tracks = [];
    const pitches = new WeakMap();
    for (const ceilingHz of candidates) {
      const frames = [];
      const evidence = new Map();
      for (const seg of segs) {
        if (!Array.isArray(seg)) continue;
        const valid = [];
        for (const reading of this._vowelFrames(seg, ceilingHz, pitches)) {
          frames.push(reading);
          if (reading.valid) valid.push(reading.formants);
          yield;
        }
        evidence.set(seg, valid);
      }
      tracks.push({ ceilingHz, frames, evidence });
    }
    const ceiling = selectLpcCeiling(tracks);
    if (ceiling.selected) {
      if (this.lpcCeilingHz !== ceiling.ceilingHz) this.resetResonanceEvidence();
      this.lpcCeilingHz = ceiling.ceilingHz;
      this.lpcCeilingSource = 'calibrated';
    }
    const hz = this.lpcCeilingHz || LPC_DEFAULT_CEILING_HZ;
    return { ceiling, evidence: tracks.find(track => track.ceilingHz === hz)?.evidence };
  }

  // A fresh continuity reference for every vowel. Pass each saved window
  // directly to LPC, without ever replacing the live microphone buffer.
  * _vowelFrames(seg, ceilingHz, pitches = new WeakMap()) {
    const ref = [0, 0, 0, 0];
    const ages = [Infinity, Infinity, Infinity, Infinity];
    for (const frame of seg) {
      // Match live pulse weighting, computing F0 just once per saved
      // window across candidate ceilings. Never reuse the current mic's
      // voicing decision or spectrum to condition an earlier vowel.
      if (!pitches.has(frame)) {
        const { hz, confidence } = this._centeredPitch(frame);
        pitches.set(frame, confidence >= 0.65 ? hz : 0);
      }
      const r = this.lpc.measure(frame, this.audioCtx.sampleRate, ceilingHz, 0, pitches.get(frame));
      const v = frameValidity(r?.measured || [0, 0, 0, 0], {
        bandwidths: r?.bandwidths, previous: ref, previousAgeFrames: ages, frameSec: 0.06, residual: r?.modelResidual,
      });
      for (let k = 0; k < 4; k++) {
        if (!v.failed.length && v.accepted[k] > 0) { ref[k] = v.accepted[k]; ages[k] = 0; }
        if (++ages[k] > FORMANT_STALE_FRAMES) ref[k] = 0;
      }
      yield { formants: v.accepted, bandwidths: r?.bandwidths, valid: v.valid };
    }
  }

  // How far THIS speaker's vowels move the absolute axis, measured from the guided vowel-set
  // holds the calibration already captures for the ceiling search. No extra prompts, no extra
  // audio: the same segments, replayed once more.
  //
  // WHY THE SPAN NEEDS THIS. A calibrated span is built from the speaker's POSTURE range, but
  // what pours through it while they use the app is posture PLUS vowel, and vowel is the bigger
  // of the two — measured live, holding four vowels moves one speaker 14.5 points where a
  // GAVT-sized posture change moves 6. Without an allowance for it the meter rails on ordinary
  // speech, which is the bug a user hit the moment they took this app's advice and calibrated.
  // RESONANCE_POPULATION_SPAN has always carried exactly this allowance; the personal span did
  // not. See RESONANCE_ACROSS_VOWEL_HALF_EXCURSION in resonance-metric.js.
  //
  // MUST RUN AFTER calibrateLpcCeiling, for the same reason the postures do: measuring on a
  // ceiling that is about to change measures the wrong analysis. Each segment is ONE held vowel,
  // so its own median IS its pooled value — that is the Phase 2 result that a sustained hold
  // collapses the pooling window onto the vowel being held, which is why holds rail in the first
  // place and why they are the right thing to measure here.
  //
  // Returns null rather than a guess when there is too little to measure. spanFromPostures then
  // falls back to the published half-excursion, which is still the population span's own
  // construction — a worse number than the speaker's own, but never a fabricated one.
  measureVowelSetExcursion(segments, { minVowels = 3, minFramesPerVowel = 6, evidence = null } = {}) {
    const segs = Array.isArray(segments) && segments.length && Array.isArray(segments[0])
      ? segments : [segments];
    if (!segs.length) return null;
    const perVowel = [];
    for (const seg of segs) {
      const deltas = [];
      for (const accepted of evidence?.get(seg) ?? this._replayValidFormants(seg)) {
        const fit = fitFormantScale(accepted);
        if (fit.deltaF > 0) deltas.push(fit.deltaF);
      }
      if (deltas.length < minFramesPerVowel) continue;
      deltas.sort((a, b) => a - b);
      perVowel.push(resonanceAbsoluteV2(deltas[Math.floor(deltas.length / 2)]));
    }
    if (perVowel.length < minVowels) return null;
    const excursion = Math.max(...perVowel) - Math.min(...perVowel);
    return { excursion, perVowel, vowels: perVowel.length };
  }

  // Each held vowel's own formant PATTERN, in the classifier's scale-invariant frame (r′, the
  // same normalisation the live path applies before classifyVowel), from the same replay of the
  // same holds. `vowels[i]` names `segments[i]`. Returns { [vowel]: [r′₁, r′₂, r′₃] }, each the
  // per-dimension median over the frames the app would have believed that had F1–F3 all present
  // (two classifier dimensions need three formants), and leaves out a vowel with too few.
  //
  // The /æ/ entry is what adaptVowelTemplates moves the user's /æ/ template toward. The others
  // are stored with the profile so a later change can use them without asking for new holds.
  measureVowelSetPatterns(segments, vowels, { minFramesPerVowel = 6, evidence = null } = {}) {
    const out = {};
    if (!Array.isArray(segments) || !Array.isArray(vowels)) return out;
    segments.forEach((seg, i) => {
      const v = vowels[i];
      if (!v) return;
      const dims = [[], [], []];
      for (const accepted of evidence?.get(seg) ?? this._replayValidFormants(seg)) {
        if (![0, 1, 2].every((k) => accepted[k] > 0)) continue;
        const fit = fitFormantScale(accepted);
        if (!(fit.deltaF > 0)) continue;
        const rn = normalizeResidualScale(
          formantPatternResiduals(accepted, fit.deltaF).slice(0, VOWEL_TEMPLATE_FORMANTS),
          undefined, VOWEL_TEMPLATE_FORMANTS).residuals;
        if (rn.length < 3 || rn.some((x) => !(x > 0))) continue;
        for (let k = 0; k < 3; k++) dims[k].push(rn[k]);
      }
      if (dims[0].length < minFramesPerVowel) return;
      out[v] = dims.map((xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]);
    });
    return out;
  }

  // Replay one held segment through the live LPC path, with the same continuity and ageing
  // discipline the ceiling search and the live path use, so the formants it yields are the
  // formants the app would have read. Yields each believed frame's accepted [F1..F4]; a frame the
  // validity gates reject is not a quieter vote, it is no vote — the rule the displayed value
  // follows. MUST RUN AFTER calibrateLpcCeiling (see measureVowelSetExcursion).
  * _replayValidFormants(seg) {
    if (!Array.isArray(seg)) return;
    for (const frame of this._vowelFrames(seg, this.lpcCeilingHz || LPC_DEFAULT_CEILING_HZ)) {
      if (frame.valid) yield frame.formants;
    }
  }

  _resonanceLPC({ ceilingHz = LPC_DEFAULT_CEILING_HZ, periodicHz = 0, sourceHz = 0, pitchConfidence = this.pitchConfidence } = {}) {
    const r = this.lpc.measure(this.timeDomainData, this.audioCtx.sampleRate, ceilingHz, periodicHz, sourceHz);
    if (!r) return { f1: 0, f2: 0, f3: 0, confidence: 0, ceilingHz, periodicHz: 0 };
    const confidence = formantEstimateConfidence({
      structure: r.structure,
      gain: FORMANT_CONF_GAIN.lpc,
      pitchConfidence,
      vowelLikelihood: this.vowelLikelihood,
    });
    // Only the legacy display stream substitutes F1 and F2. The canonical
    // estimator and clip review always use the measured array.
    const [f1, f2, f3, f4] = r.measured;
    // Require harmonic support only when the cycle average ran. In moving
    // speech, the smoothed FFT can still contain the previous vowel's pitch.
    return { ...r, f1: f1 || 500, f2: f2 || 1500, f3, f4, confidence, sourceHz,
      periodicHz: r.averaged ? periodicHz : 0 };
  }

  // ============================================
  // RESONANCE METHOD D: Spectral Centroid (Refined Baseline)
  // Improved control/baseline for comparison.
  // Improvements:
  //  - Amplitude clamping prevents extreme dB values from dominating centroid
  //  - Spectral concentration (kurtosis) as proper confidence measure
  //  - Third-band centroid for F3 region
  //  - Noise floor subtraction from linear amplitudes
  // ============================================
  _resonanceCentroid() {
    const fmtData = this.formantFreqData;
    const binHz = this.audioCtx.sampleRate / this.analyserFormant.fftSize;
    const numBins = fmtData.length;

    // Convert dB to linear with floor clamping (prevents extreme values)
    const noiseFloorDb = -80;
    const linearAmp = (bin) => {
      const db = Math.max(noiseFloorDb, fmtData[bin]);
      return Math.pow(10, (db - noiseFloorDb) / 20); // normalized: 0 at noise floor
    };

    // Helper: weighted centroid + concentration for a band
    const bandAnalysis = (loHz, hiHz) => {
      const startBin = Math.max(0, Math.floor(loHz / binHz));
      const endBin = Math.min(numBins - 1, Math.ceil(hiHz / binHz));
      let wFreq = 0, wSum = 0, wFreqSq = 0;
      for (let i = startBin; i <= endBin; i++) {
        const amp = linearAmp(i);
        const freq = i * binHz;
        wFreq += freq * amp;
        wFreqSq += freq * freq * amp;
        wSum += amp;
      }
      if (wSum < 0.001) return { centroid: (loHz + hiHz) / 2, concentration: 0 };
      const centroid = wFreq / wSum;
      const variance = wFreqSq / wSum - centroid * centroid;
      const bandWidth = hiHz - loHz;
      // Concentration: 1 when perfectly focused, 0 when spread across band
      const concentration = Math.max(0, 1 - Math.sqrt(Math.max(0, variance)) / (bandWidth * 0.35));
      return { centroid, concentration };
    };

    const b1 = bandAnalysis(200, 1100);
    const b2 = bandAnalysis(900, 3500);

    // Confidence from concentration × voicing quality, on the shared scale. Spectral
    // concentration is the lowest-reading of the four structure measures, so without the
    // calibration gain this estimator's confidence could not clear even the 0.2 gate that
    // admits a frame to the resonance readout — the method the SNR ladder falls back to in
    // noise reported a frozen number that nothing downstream would display.
    const avgConcentration = (b1.concentration + b2.concentration) / 2;
    const conf = formantEstimateConfidence({
      structure: avgConcentration,
      gain: FORMANT_CONF_GAIN.centroid,
      pitchConfidence: this.pitchConfidence,
      vowelLikelihood: this.vowelLikelihood,
    });

    // No F3. A band centroid is a weighted average, so it is pulled toward the centre of its
    // own band whenever the spectrum inside it is not sharply peaked — and the F3 band is the
    // widest and least peaked of the three, overlapping F2's upper skirt below and fricative
    // energy above. Measured against a synthesized vowel with F3 at 2850 Hz, the 2200-4200 Hz
    // centroid read 3149 Hz: +11%, which the ΔF fit turns into +8% on apparent tract length and
    // +21 points on the resonance score, because F3 carries the most leverage in that fit.
    //
    // Returning 0 declares F3 unmeasured rather than guessing it. The ΔF fit then works from
    // F1/F2 alone — both within 2% here — which is what its slot-aware form is for. This is the
    // method's honest resolution: it is the noise-tolerant fallback, not a formant tracker.
    return { f1: b1.centroid, f2: b2.centroid, f3: 0, confidence: conf };
  }

  // Shared formant peak-picking for harmonic envelope methods (A)
  // Finds F1, F2, F3 with constraints, fallbacks, and confidence scoring
  _peakPickFormants(env, f0, numHarmonics) {
    const minF1Hz = 200, maxF1Hz = 1100;
    const minF2Hz = 600, maxF2Hz = 3500;
    const minF3Hz = 2200, maxF3Hz = 4200;
    const minSepHz = 300;

    // Collect all local maxima with parabolic frequency interpolation
    const peaks = [];
    for (let i = 1; i < numHarmonics - 1; i++) {
      if (env[i] > env[i - 1] && env[i] > env[i + 1]) {
        const a = env[i - 1], b = env[i], c = env[i + 1];
        const denom = a - 2 * b + c;
        let refinedIdx = i;
        let refinedAmp = b;
        if (Math.abs(denom) > 0.001) {
          const delta = 0.5 * (a - c) / denom;
          refinedIdx = i + Math.max(-0.5, Math.min(0.5, delta));
          refinedAmp = b - (a - c) * (a - c) / (8 * denom);
        }
        // Map harmonic index to frequency: H(i+1) = f0 * (i+1)
        // With fractional index: f0 * (refinedIdx + 1)
        peaks.push({ freq: f0 * (refinedIdx + 1), amp: refinedAmp });
      }
    }

    let f1 = 0, f1Amp = -Infinity;
    let f2 = 0, f2Amp = -Infinity;
    let f3 = 0, f3Amp = -Infinity;
    let usedF1Fallback = false, usedF2Fallback = false;

    // Assign F1
    for (const p of peaks) {
      if (p.freq >= minF1Hz && p.freq <= maxF1Hz && p.amp > f1Amp) {
        f1Amp = p.amp; f1 = p.freq;
      }
    }

    // Assign F2
    const f2FloorHz = Math.max(minF2Hz, f1 + minSepHz);
    for (const p of peaks) {
      if (p.freq >= f2FloorHz && p.freq <= maxF2Hz && p.amp > f2Amp) {
        f2Amp = p.amp; f2 = p.freq;
      }
    }

    // Assign F3
    const f3FloorHz = Math.max(minF3Hz, f2 + minSepHz);
    for (const p of peaks) {
      if (p.freq >= f3FloorHz && p.freq <= maxF3Hz && p.amp > f3Amp) {
        f3Amp = p.amp; f3 = p.freq;
      }
    }

    // Fallbacks: band-energy centroid (mark as lower confidence)
    if (f1 === 0) {
      usedF1Fallback = true;
      let w = 0, wS = 0;
      for (let i = 0; i < numHarmonics; i++) {
        const hFreq = f0 * (i + 1);
        if (hFreq >= minF1Hz && hFreq <= maxF1Hz) {
          const amp = Math.pow(10, env[i] / 20);
          w += hFreq * amp; wS += amp;
        }
      }
      f1 = wS > 0 ? w / wS : 500;
    }
    if (f2 === 0) {
      usedF2Fallback = true;
      let w = 0, wS = 0;
      for (let i = 0; i < numHarmonics; i++) {
        const hFreq = f0 * (i + 1);
        if (hFreq >= f2FloorHz && hFreq <= maxF2Hz) {
          const amp = Math.pow(10, env[i] / 20);
          w += hFreq * amp; wS += amp;
        }
      }
      f2 = wS > 0 ? w / wS : 1500;
    }

    let envMin = 0, envRange = 0;
    if (env.length > 0) {
      envMin = env[0]; let envMax = env[0];
      for (let i = 1; i < env.length; i++) {
        if (env[i] < envMin) envMin = env[i];
        if (env[i] > envMax) envMax = env[i];
      }
      envRange = envMax - envMin;
    }
    let prominence = 0;
    if (envRange > 0) {
      const f1P = usedF1Fallback ? 0.2 : Math.min(1, (f1Amp - envMin) / envRange);
      const f2P = usedF2Fallback ? 0.2 : Math.min(1, (f2Amp - envMin) / envRange);
      prominence = (f1P + f2P) / 2;
    }
    const confidence = formantEstimateConfidence({
      structure: prominence,
      gain: FORMANT_CONF_GAIN.harmonic,
      pitchConfidence: this.pitchConfidence,
      vowelLikelihood: this.vowelLikelihood,
    });

    // `measured` is the pre-fallback vector, added for Phase 3's cross-check: the fallback F1/F2
    // this path substitutes are inferences, not measurements, and a cross-check that scored the
    // canonical estimator against them would be scoring it against its own assumptions.
    const measured = [usedF1Fallback ? 0 : f1, usedF2Fallback ? 0 : f2, f3, 0];
    return { f1, f2, f3, confidence, measured };
  }
}
