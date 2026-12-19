import { VowelBaseline } from './resonance-metric.js';
import { AnalysisClock, ANALYSIS_STEP_SEC } from './analysis-clock.js';

// The vowel set §5's Phase 4 entry names, in the order it names them. Each is ONE production
// and becomes ONE segment: the ceiling search compares candidates on how well they track
// formants across the vowel space, and a boundary run through a continuity tracker is a
// measurement of the boundary (see VoiceAnalyzer.calibrateLpcCeiling).
export const VOWEL_SET_PROMPTS = Object.freeze([
  { vowel: 'ə', say: 'uh', hint: 'the last sound in “sofa”' },
  { vowel: 'i', say: 'ee', hint: 'the vowel in “see”' },
  { vowel: 'u', say: 'oo', hint: 'the vowel in “who”' },
  { vowel: 'æ', say: 'a', hint: 'the vowel in “cat”' },
  { vowel: 'ɑ', say: 'ah', hint: 'the first vowel in “father”' },
]);

// The standard phrase: the Rainbow Passage's opening sentence, which is already the fixture
// every frame-yield number in this redesign is measured on.
export const CALIBRATION_PHRASE =
  'When the sunlight strikes raindrops in the air, they act like a prism and form a rainbow.';

export const VOWEL_HOLD_SECS = 2.0;
export const PHRASE_SECS = 16;
// Below this a production has not produced enough evidence to be worth scoring a ceiling on.
export const VOWEL_MIN_WINDOWS = 12;
const MIN_POSTURE_READINGS = 8;
// How many times the quick room check listens again after hearing someone talk.
// What a hold step needs to know: is a voice being heard right now, and how loud is the input?
// `metrics.energy` answers neither. It is normalized against the speaker's own recent loudness, so
// a steady held vowel (exactly what these steps ask for) becomes the new normal and reads ~0
// within about 1.3 s. Gated on it, the vowel check failed on 2 of 3 synthetic vowels held for
// 4.5 s, resonance setup kept only 48–63% of a hold's readings, and every level bar in the wizard
// dropped to empty while the person was still holding the note.
//
// "Heard" is a confident pitch in a window whose absolute level is above the room's noise floor.
export const HEARD_MIN_PITCH_CONFIDENCE = 0.5;
export function voiceHeard(analyzer) {
  const rms = analyzer?.inputRms;
  return !analyzer?.inputClipped && !analyzer?.feedbackPaused && analyzer?.isSpeechFrame !== false
    && (!analyzer?.audioCtx?.state || analyzer.audioCtx.state === 'running')
    && analyzer?.lastPitch > 0
    && analyzer.pitchConfidence >= HEARD_MIN_PITCH_CONFIDENCE
    && Number.isFinite(rms) && rms > (analyzer.noiseFloor || 0);
}

// Level-meter fill, 0..1, on a decibel scale: -60 dBFS reads empty, -10 dBFS full. A held note
// keeps a steady bar instead of draining to nothing.
export function inputLevel(analyzer) {
  const rms = analyzer?.inputRms;
  if (!(rms > 0)) return 0;
  return Math.max(0, Math.min(1, (20 * Math.log10(rms) + 60) / 50));
}

export const ROOM_CHECK_MAX_RETRIES = 2;

// Three postures. Only the two DELIBERATE extremes set the ends of the span; habitual sets
// none of it (see spanFromPostures). The wording avoids male/female framing throughout, per
// §2.10 — longer/darker to shorter/brighter, which is what the axis actually is.
export const POSTURE_PROMPTS = Object.freeze([
  {
    key: 'habitual',
    instruction: 'Read this in your usual speaking voice.',
  },
  {
    key: 'brighter',
    instruction: 'Try a slightly brighter sound. Keep your pitch and volume comfortable.',
  },
  {
    key: 'darker',
    instruction: 'Try a slightly darker sound. Keep your pitch and volume comfortable.',
  },
]);

export class CalibrationWizard {
  constructor({ overlayId = 'calibrationOverlay', titleId = 'calStepTitle', descId = 'calStepDesc', progressId = 'calProgressFill', nextBtnId = 'calNextBtn', skipBtnId = 'calSkipBtn', visualId = 'calVisualContainer', focusManager = null } = {}) {
    this.overlay = document.getElementById(overlayId);
    this.titleEl = document.getElementById(titleId);
    this.descEl = document.getElementById(descId);
    this.progressEl = document.getElementById(progressId);
    this.nextBtn = document.getElementById(nextBtnId);
    this.skipBtn = document.getElementById(skipBtnId);
    this.visualEl = document.getElementById(visualId);
    this.statusEl = document.getElementById('calStatus');
    this.closeBtn = document.getElementById('calCloseBtn');
    this.closeBtn?.addEventListener('click', () => this.cancel());
    this.dialog = this.overlay?.querySelector?.('[role="dialog"]') || this.overlay;
    this.focusManager = focusManager;
    this.isWizardLoopActive = false;
    this._analysisClock = new AnalysisClock();
  }

  _show(guided = false) {
    if (this.closeBtn) this.closeBtn.hidden = !guided;
    this._status('');
    this.overlay?.classList.add('show');
    this.focusManager?.activate(this.dialog, {
      initialFocus: this.nextBtn,
      onEscape: () => this.cancel(),
    });
  }
  _hide() {
    this.overlay?.classList.remove('show');
    this.focusManager?.deactivate(this.dialog);
    this.isWizardLoopActive = false;
  }

  _status(message) {
    if (this.statusEl && this.statusEl.textContent !== message) this.statusEl.textContent = message;
  }

  // Drive the analyzer at its fixed 60 Hz operating point (see analysis-clock.js). These loops
  // sleep 60–80 ms between iterations, and used to call update() once per iteration with the
  // whole gap as dt — ~15 updates a second, a quarter of the rate every per-frame time constant
  // in the analyzer is tuned for. The calibration readings were taken at that rate.
  // At least one step per iteration: each loop reads fresh analyzer state right after this.
  _stepAnalyzer(analyzer, dt) {
    const steps = Math.max(1, this._analysisClock.advance(dt));
    for (let i = 0; i < steps; i++) analyzer.update(ANALYSIS_STEP_SEC);
  }

  cancel() {
    this._cancelWait?.();
    this._hide();
  }

  _clearVisual() {
    if (this.visualEl) this.visualEl.innerHTML = '';
  }

  _strong(text, className = '') {
    return Object.assign(document.createElement('strong'), { textContent: text, className });
  }

  // ===== PHASE 4: GUIDED VOWEL-SET CALIBRATION =====
  //
  // docs/RESONANCE_REDESIGN.md §5's Phase 4 entry: "guided calibration extended to a vowel set
  // (ə i u æ ɑ) plus a standard phrase, sampling three postures: habitual, comfortably
  // brighter, comfortably darker."
  //
  // It replaces §2.8's rejected six-second passive learner and the two-step darkest/brightest
  // flow below, and it does two DIFFERENT jobs in a deliberate order:
  //
  //   PART 1 — THE VOWEL SET sizes the ANALYSIS. Five held vowels at the user's habitual
  //   posture, captured as five SEPARATE SEGMENTS and handed to calibrateLpcCeiling(). That
  //   method takes segments rather than a flat frame list for a measured reason (see its
  //   comment): running one continuity tracker across a vowel boundary measures the boundary,
  //   and it silently rigged the search — the ceiling that found FEWER formants scored best,
  //   0.775 per-formant yield against 0.306 for the ceiling that was three times more accurate.
  //   The vowel set is also what makes the search meaningful: a ceiling is chosen on how well
  //   it tracks formants ACROSS the vowel space, so one sustained /ɑ/ would choose it on a
  //   twentieth of the evidence.
  //
  //   PART 2 — THE THREE POSTURES size the DISPLAY, and they run AFTER the ceiling is applied,
  //   on the standard phrase. The two deliberate extremes set the ends of `resonanceControl`'s
  //   span; the habitual posture sets none of it and is recorded so a later session can tell
  //   "your range moved" from "you are having a dark day". Measuring the postures BEFORE the
  //   ceiling would build the span out of readings the next frame is about to invalidate.
  //
  // The phrase is the Rainbow Passage's opening sentence — the app's own reference material,
  // already the fixture every yield number in this redesign is measured on — rather than a
  // sentence invented here.
  async runVowelSetCalibration(analyzer, { onProfile = null } = {}) {
    if (!this.overlay) return { outcome: 'skipped', reason: 'missing-overlay' };
    if (!analyzer || !analyzer.isActive) return { outcome: 'skipped', reason: 'inactive' };
    const previous = {
      lpcCeilingHz: analyzer.lpcCeilingHz,
      lpcCeilingSource: analyzer.lpcCeilingSource,
      resonanceProfileV2: analyzer.resonanceProfileV2,
      resonanceSpan: analyzer.resonanceSpan,
      resonanceSpanId: analyzer.resonanceSpanId,
      vowelTemplates: analyzer.vowelTemplates,
      vowelAdaptation: analyzer.vowelAdaptation,
    };
    let committed = false;
    try {
      this.isWizardLoopActive = true;
      this._show(true);
      const extended = document.getElementById('extendedVowels')?.checked;
      const round = [VOWEL_SET_PROMPTS[1], { vowel: 'ɛ', say: 'eh', hint: 'the vowel in “bed”' },
        VOWEL_SET_PROMPTS[4], { vowel: 'o', say: 'oh', hint: 'the first part of the vowel in “go”' },
        VOWEL_SET_PROMPTS[2]];
      const prompts = extended ? [...round, ...round, ...round] : VOWEL_SET_PROMPTS;
      this._clearVisual();
      this._setStep(
        'Find your resonance range',
        (extended ? 'Repeat five vowels three times' : 'Try five vowels')
        + ' and read one sentence three ways. Start each sound when you’re ready. '
        + 'Use a comfortable voice and stop if anything feels strained. You can keep practicing without this setup.',
        0,
      );
      this._showBtn(this.nextBtn, 'Start');
      this._showBtn(this.skipBtn, 'Cancel');
      if (await this._waitForClick() === 'skip') { this._hide(); return { outcome: 'cancelled', reason: 'user-cancel' }; }

      // ---- Part 1: the vowel set -> the analysis ceiling ----------------------------------
      const segments = [];
      const segmentVowels = [];   // which prompt each kept segment answered
      for (let i = 0; i < prompts.length; i++) {
        const v = prompts[i];
        const seg = await this._guidedStep(analyzer, {
          title: `Vowels · ${i + 1} of ${prompts.length}`,
          instruction: [this._strong(v.say, 'cal-vowel'), 'Hold ', v.hint, ' for about two seconds.'],
          progressBase: 4 + i * 35 / prompts.length,
          progressSpan: 35 / prompts.length,
          holdSecs: VOWEL_HOLD_SECS,
        });
        if (!this.isWizardLoopActive) { this._hide(); return { outcome: 'cancelled', reason: 'closed' }; }
        // A production that produced almost no audio is dropped rather than padded. A short
        // segment is not a shorter measurement of the same thing — it is a different amount of
        // evidence, and scoreLpcCeiling already refuses a candidate with too few frames.
        if (seg.length >= VOWEL_MIN_WINDOWS) { segments.push(seg); segmentVowels.push(v.vowel); }
      }
      if (segments.length < 3) {
        return await this._calibrationFailed('Too few clear vowels',
          'The previous range is unchanged. Try again in a quiet spot with the mic nearby.',
          { outcome: 'incomplete', reason: 'insufficient-vowels', vowels: segments.length });
      }

      this._setStep('Checking the vowels', 'Choosing a frequency range for analysis…', 40);
      this._clearVisual();
      this._status('');
      this._hideBtn(this.nextBtn);
      this._hideBtn(this.skipBtn);
      // Give the browser time to paint the analysis message before the
      // ceiling sweep and check for cancellation before touching a profile.
      await new Promise(resolve => setTimeout(resolve, 40));
      if (!this.isWizardLoopActive) return { outcome: 'cancelled', reason: 'closed' };
      // Not real time: this is the multi-solve §3.4 forbids per frame and permits here.
      const sweep = analyzer.calibrateVowelsInSteps
        ? await analyzer.calibrateVowelsInSteps(segments, async ratio => {
          if (this.progressEl) this.progressEl.style.width = (40 + 2 * ratio) + '%';
          await this._tick(0);
          return this.isWizardLoopActive && analyzer.isActive;
        })
        : { ceiling: analyzer.calibrateLpcCeiling(segments) };
      if (!sweep || !this.isWizardLoopActive) return { outcome: 'cancelled', reason: 'closed' };
      const { ceiling, evidence } = sweep;
      // Re-read the same holds at the chosen ceiling to learn how far this speaker's vowels
      // move the axis. The span needs that number or it rails on ordinary speech.
      //
      // Optional by construction: this is one more measurement over audio already captured, and
      // failing to get it must cost the user their calibration under no circumstances. A missing
      // method or a throw degrades to the published allowance, which is the population span's
      // own construction — the same fallback a measurement that finds too few vowels takes.
      let vowelExcursionResult = null;
      try {
        if (typeof analyzer.measureVowelSetExcursion === 'function') {
          vowelExcursionResult = analyzer.measureVowelSetExcursion(segments, { evidence });
        }
      } catch {
        vowelExcursionResult = null;
      }
      // Each hold's own formant pattern, from the same replay. Its /æ/ is what moves this
      // user's /æ/ template (adaptVowelTemplates in dsp-utils.js): the corpora disagree about
      // /æ/ by dialect, and the user's own hold is the only evidence of theirs. Optional on the
      // same terms as the excursion: failing to measure it leaves the shipped template.
      let vowelPatterns = null;
      try {
        if (typeof analyzer.measureVowelSetPatterns === 'function') {
          vowelPatterns = analyzer.measureVowelSetPatterns(segments, segmentVowels, { evidence });
        }
      } catch {
        vowelPatterns = null;
      }
      // Release the raw vowel samples now, even if the user pauses for a
      // long time to read or prepare the next prompt.
      const vowelBaseline = new VowelBaseline();
      for (const id of new Set(segmentVowels)) {
        const rows = segments.flatMap((seg, i) => segmentVowels[i] === id ? evidence?.get(seg) || [] : []);
        if (rows.length >= VOWEL_MIN_WINDOWS) vowelBaseline.add(id, rows);
      }
      evidence?.clear();
      segments.length = 0;

      // ---- Part 2: three postures on the standard phrase -> the personal span --------------
      const postures = { habitual: [], brighter: [], darker: [] };
      for (let i = 0; i < POSTURE_PROMPTS.length; i++) {
        const posture = POSTURE_PROMPTS[i];
        const readings = await this._guidedStep(analyzer, {
          title: `Your range · ${i + 1} of ${POSTURE_PROMPTS.length}`,
          instruction: [posture.instruction, this._strong(CALIBRATION_PHRASE, 'cal-phrase')],
          progressBase: 42 + i * 18,
          progressSpan: 18,
          holdSecs: PHRASE_SECS,
          phrase: true,
        });
        if (!this.isWizardLoopActive) { this._hide(); return { outcome: 'cancelled', reason: 'closed' }; }
        postures[posture.key] = readings;
      }

      const applied = analyzer.applyVowelSetCalibration({
        postures,
        // This speaker's own across-vowel travel, from the vowel-set holds already captured
        // above. Measured AFTER the ceiling was applied, for the same reason the postures were:
        // on the analysis the app will actually run. Null when too few vowels survived, and the
        // span then falls back to the published allowance rather than to none.
        vowelExcursion: vowelExcursionResult ? vowelExcursionResult.excursion : null,
        vowelPatterns, vowelBaseline,
        ceilingHz: ceiling && ceiling.selected ? ceiling.ceilingHz : null,
        // The habitual reading is stored on the profile so a later session can compare like
        // with like without re-running the whole flow.
        phraseAbsolute: postures.habitual.length
          ? postures.habitual.slice().sort((a, b) => a - b)[Math.floor(postures.habitual.length / 2)]
          : null,
      });
      this._clearVisual();
      this._status('');
      this._hideBtn(this.skipBtn);
      if (!applied.ok) {
        return await this._calibrationFailed('Couldn’t map your range',
          applied.reason === 'insufficient-samples'
            ? 'Too little clear vowel sound. Keep your current range and try again in a quieter room.'
            : 'Your previous range is unchanged. You can retry from Settings.',
          { outcome: 'incomplete', reason: applied.reason, counts: applied.counts });
      }

      if (typeof onProfile === 'function') onProfile(applied.profile);
      committed = true;

      if (this.closeBtn) this.closeBtn.hidden = true;
      this._setStep(
        'Your range is ready',
        applied.span.spreadFloored
          ? 'The readings were close together. The meter uses a wider range to leave room for different vowels. There’s no need to force a bigger change.'
          : applied.span.postureOrderSwapped
            ? 'The spacing readings came out in the opposite order from the prompts. The meter follows measured spacing. Listen back to decide what you like.'
            : 'The resonance meter now uses your personal range. Higher values mean wider estimated formant spacing. Any position is fine.',
        100,
      );
      this._showBtn(this.nextBtn, 'Done');
      await this._waitForClick();
      return {
        outcome: 'completed', reason: 'completed',
        profile: applied.profile, span: applied.span, ceiling, counts: applied.counts,
      };
    } catch (err) {
      const errMsg = err && err.message ? err.message : String(err);
      console.error('Vowel-set calibration failed:', errMsg, err);
      return { outcome: 'incomplete', reason: 'exception', error: errMsg };
    } finally {
      if (!committed) Object.assign(analyzer, previous);
      analyzer.resetResonanceEvidence?.();
      this._hide();
      this._clearVisual();
      this._hideBtn(this.nextBtn);
      this._hideBtn(this.skipBtn);
    }
  }

  async _calibrationFailed(title, body, result) {
    this._clearVisual();
    this._status('');
    this._setStep(title, body, 100);
    this._hideBtn(this.skipBtn);
    this._showBtn(this.nextBtn, 'Done');
    await this._waitForClick();
    this._hide();
    return result;
  }

  // The timer starts after the user sees the prompt and chooses to begin.
  // A retry always gets a new array, and a cancelled step never applies it.
  async _guidedStep(analyzer, opts) {
    const { title, instruction, progressBase, phrase } = opts;
    this._clearVisual();
    this._setStep(title, instruction, progressBase);
    let retry = false;
    while (this.isWizardLoopActive) {
      this._status(retry
        ? (phrase ? 'Too little clear vowel sound. Try reading more slowly in a quiet space.'
          : 'Too little clear voice. Try again at your usual volume or skip this vowel.')
        : (phrase ? 'Press Finish reading at the end of the sentence.' : 'Start when you’re ready.'));
      this._showBtn(this.nextBtn, retry ? 'Try again' : phrase ? 'Start reading' : 'Start vowel');
      const canSkip = retry && !phrase;
      this._showBtn(this.skipBtn, canSkip ? 'Skip vowel' : 'Cancel');
      const choice = await this._waitForClick();
      if (!this.isWizardLoopActive) break;
      if (choice === 'skip') {
        if (!canSkip) this.cancel();
        return [];
      }
      const result = phrase
        ? await this._capturePostureReadings(analyzer, opts)
        : await this._captureAudioSegment(analyzer, opts);
      if (!this.isWizardLoopActive) break;
      if (result.length >= (phrase ? MIN_POSTURE_READINGS : VOWEL_MIN_WINDOWS)) return result;
      retry = true;
      this._clearVisual();
      if (this.progressEl) this.progressEl.style.width = progressBase + '%';
    }
    return [];
  }

  async _captureAudioSegment(analyzer, opts) {
    const windows = [];
    await this._runHold(analyzer, opts, () => {
      const td = analyzer.timeDomainData;
      // timeDomainData is reused by the capture pipeline.
      if (td?.length) windows.push(Float32Array.from(td));
      return windows.length;
    });
    return windows;
  }

  async _capturePostureReadings(analyzer, opts) {
    const readings = [];
    analyzer.resetResonanceEvidence?.();
    await this._runHold(analyzer, opts, () => {
      if (analyzer.resonancePresent && !analyzer.resonanceHeld && Number.isFinite(analyzer.resonanceAbsolute)) {
        readings.push(analyzer.resonanceAbsolute);
      }
      return readings.length;
    });
    return readings;
  }

  _levelBar(label = 'Mic level') {
    this._clearVisual();
    this.visualEl?.appendChild(Object.assign(document.createElement('span'), { textContent: label }));
    const track = document.createElement('div');
    track.className = 'cal-vu-track';
    const fill = document.createElement('div');
    fill.className = 'cal-vu-fill';
    track.appendChild(fill);
    this.visualEl?.appendChild(track);
    return fill;
  }

  _time() { return performance.now(); }
  _tick(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

  async _runHold(analyzer, { progressBase, progressSpan, holdSecs, phrase }, onFrame) {
    this._hideBtn(this.nextBtn);
    this._hideBtn(this.skipBtn);
    const level = this._levelBar();
    let finished = false;
    const finish = () => { finished = true; };
    if (phrase) {
      this._showBtn(this.nextBtn, 'Finish reading');
      this.nextBtn?.addEventListener('click', finish);
    } else {
      this.dialog?.focus?.({ preventScroll: true });
    }
    const start = this._time();
    const sampleRate = analyzer.audioCtx?.sampleRate;
    const initialTime = analyzer.audioCtx?.currentTime;
    const windowSeconds = sampleRate > 0 ? (analyzer.timeDomainData?.length || 0) / sampleRate : 0;
    let last = start, elapsedVoice = 0, readings = 0, began = null, lastHeard = start;
    let lastSample = analyzer.captureStats?.endSample;
    this._analysisClock.reset();
    try {
      while (!finished && this.isWizardLoopActive) {
        if (!this.overlay?.classList.contains('show') || !analyzer.isActive) { this.cancel(); break; }
        const now = this._time();
        const dt = (now - last) / 1000;
        last = now;
        this._stepAnalyzer(analyzer, dt);
        const sample = analyzer.captureStats?.endSample;
        const fresh = !analyzer.capture || (sample != null && sample !== lastSample);
        lastSample = sample;
        // Reject overlapping windows with audio from before the button
        // press, including queued worklet messages when the main thread stalls.
        const audioTime = analyzer.capture ? sample / sampleRate : analyzer.audioCtx?.currentTime;
        const inside = initialTime == null || audioTime - initialTime >= windowSeconds;
        const heard = inside && fresh && voiceHeard(analyzer);
        if (heard) {
          began ??= now;
          lastHeard = now;
          elapsedVoice += Math.min(dt, .09);
          readings = onFrame();
        }
        const readingTime = began == null ? 0 : (now - began) / 1000;
        const progress = Math.min(1, (phrase ? readingTime : elapsedVoice) / holdSecs);
        if (this.progressEl) this.progressEl.style.width = (progressBase + progress * progressSpan) + '%';
        level.style.width = (fresh ? inputLevel(analyzer) * 100 : 0) + '%';
        if (analyzer.inputClipped) {
          this._status('Input overloaded. Move a little farther from the mic.');
        } else if (analyzer.audioCtx?.state && analyzer.audioCtx.state !== 'running') {
          this._status('Audio paused. Close setup and resume the microphone.');
        } else if (began == null || now - lastHeard > 1500) {
          this._status('Listening for your voice…');
        } else if (phrase) {
          this._status(readings >= MIN_POSTURE_READINGS ? 'Reading detected. Finish when you’re ready.' : 'Listening for clear vowel sounds…');
        } else {
          this._status('Voice detected. Hold the vowel comfortably.');
        }
        // Keep the initial wait separate from the reading or vowel.
        // A natural release after a usable hold need not be extended.
        if (began == null && now - start >= 8000) break;
        if (phrase ? readingTime >= holdSecs :
          elapsedVoice >= holdSecs || readingTime >= holdSecs + 4 ||
          (readings >= VOWEL_MIN_WINDOWS && now - lastHeard >= 600)) break;
        if ((now - start) / 1000 >= holdSecs + 14) break;
        await this._tick(60);
      }
    } finally {
      this.nextBtn?.removeEventListener('click', finish);
      this._clearVisual();
    }
  }

  // ===== GUIDED RESONANCE CALIBRATION =====
  // A deliberate two-step flow (run from Settings) that maps the user's resonance range by
  // asking them to hold their darkest, then brightest, sound — instead of inferring it passively
  // from ambient speech. Reuses this overlay + manual-update-loop pattern; the caller must have an
  // active analyzer and should close the settings panel first.
  async runResonanceCalibration(analyzer) {
    if (!this.overlay) return { outcome: 'skipped', reason: 'missing-overlay' };
    if (!analyzer || !analyzer.isActive) return { outcome: 'skipped', reason: 'inactive' };
    try {
      this.isWizardLoopActive = true;
      this._show();
      this._clearVisual();
      this._setStep(
        '🎚 Resonance Setup',
        'Let’s map your resonance range in two held sounds — your deepest, then your brightest. About 12 seconds. Ready?',
        0
      );
      this._showBtn(this.nextBtn, 'Start');
      this._showBtn(this.skipBtn, 'Cancel');
      if (await this._waitForClick() === 'skip') { this._hide(); return { outcome: 'cancelled', reason: 'user-cancel' }; }

      const dark = await this._captureResonanceStep(analyzer, {
        title: 'Step 1 of 2 · Deepest',
        instruction: ['Make your ', this._strong('deepest, most hollow'), ' sound — like a big yawn, ',
          this._strong('“awww”'), ', pulled back in your throat. Hold it steady…'],
        progressBase: 10,
      });
      if (!this.isWizardLoopActive) { this._hide(); return { outcome: 'cancelled', reason: 'closed' }; }

      const bright = await this._captureResonanceStep(analyzer, {
        title: 'Step 2 of 2 · Brightest',
        instruction: ['Now your ', this._strong('brightest, most forward'), ' sound — a smiley ',
          this._strong('“eee”'), ' right at the front of your mouth. Hold it steady…'],
        progressBase: 55,
      });
      if (!this.isWizardLoopActive) { this._hide(); return { outcome: 'cancelled', reason: 'closed' }; }

      const MIN_SAMPLES = 5;
      if (dark.f1.length < MIN_SAMPLES || bright.f1.length < MIN_SAMPLES) {
        this._clearVisual();
        this._setStep(
          'Didn’t catch a steady sound',
          'I couldn’t hear a clear held vowel for each step. Find a quieter spot and try again from Settings whenever you like.',
          100
        );
        this._hideBtn(this.skipBtn);
        this._showBtn(this.nextBtn, 'Done');
        await this._waitForClick();
        this._hide();
        return { outcome: 'incomplete', reason: 'insufficient-samples', darkN: dark.f1.length, brightN: bright.f1.length };
      }

      const applied = analyzer.applyGuidedResonanceRange(dark, bright);
      this._clearVisual();
      this._hideBtn(this.skipBtn);
      if (!applied) {
        this._setStep('Couldn’t map the range', 'Something looked off in the readings — please try again from Settings.', 100);
        this._showBtn(this.nextBtn, 'Done');
        await this._waitForClick();
        this._hide();
        return { outcome: 'incomplete', reason: 'apply-failed' };
      }
      const rp = analyzer.resonanceProfile;
      this._setStep(
        '🎉 Resonance calibrated!',
        `Your map now spans your own range (F1 ${Math.round(rp.f1Min)}–${Math.round(rp.f1Max)} Hz) — deepest at the left, brightest at the right.`,
        100
      );
      this._showBtn(this.nextBtn, 'Done');
      await this._waitForClick(4000, 'next');
      return { outcome: 'completed', reason: 'completed' };
    } catch (err) {
      const errMsg = err && err.message ? err.message : String(err);
      console.error('Resonance calibration failed:', errMsg, err);
      return { outcome: 'incomplete', reason: 'exception', error: errMsg };
    } finally {
      this._hide();
      this._clearVisual();
      this._hideBtn(this.nextBtn);
      this._hideBtn(this.skipBtn);
    }
  }

  // Capture a single held-sound step: drive the analyzer for a fixed hold, collecting F1/F2/ΔF on
  // confident voiced vowel frames, with a live level meter. Returns {f1, f2, disp} arrays.
  async _captureResonanceStep(analyzer, { title, instruction, progressBase }) {
    this._hideBtn(this.nextBtn);
    this._hideBtn(this.skipBtn);
    this._setStep(title, instruction, progressBase);

    this._clearVisual();
    const vuTrack = document.createElement('div');
    vuTrack.className = 'cal-vu-track';
    const vuFill = document.createElement('div');
    vuFill.className = 'cal-vu-fill';
    vuTrack.appendChild(vuFill);
    if (this.visualEl) this.visualEl.appendChild(vuTrack);

    const HOLD_SECS = 4.5;
    const f1 = [], f2 = [], disp = [];
    const start = performance.now();
    let last = start;
    this._analysisClock.reset();
    while ((performance.now() - start) / 1000 < HOLD_SECS && this.isWizardLoopActive) {
      if (!this.overlay?.classList.contains('show')) { this.isWizardLoopActive = false; break; }
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      this._stepAnalyzer(analyzer, dt);

      if (vuFill) vuFill.style.width = `${inputLevel(analyzer) * 100}%`;

      if (analyzer.formantConfidence > 0.3 && analyzer.vowelLikelihood > 0.3 && voiceHeard(analyzer) &&
          analyzer.smoothF1 > 0 && analyzer.smoothF2 > 0 && analyzer.formantDispersionHz > 0) {
        f1.push(analyzer.smoothF1);
        f2.push(analyzer.smoothF2);
        disp.push(analyzer.formantDispersionHz);
      }

      const elapsed = (now - start) / 1000;
      if (this.progressEl) this.progressEl.style.width = `${progressBase + (elapsed / HOLD_SECS) * 40}%`;
      await new Promise(r => setTimeout(r, 60));
    }
    return { f1, f2, disp };
  }

  _setStep(title, desc, progress) {
    if (this.titleEl) this.titleEl.textContent = title;
    if (this.dialog) this.dialog.scrollTop = 0;
    if (this.descEl) {
      this.descEl.textContent = '';
      if (typeof desc === 'object' && desc !== null && (desc.nodeType !== undefined || Array.isArray(desc))) {
        if (Array.isArray(desc)) {
          this.descEl.append(...desc);
        } else {
          this.descEl.appendChild(desc);
        }

      } else {
        this.descEl.textContent = desc;
      }
    }
    if (this.progressEl) this.progressEl.style.width = `${progress}%`;
  }

  _showBtn(btn, text) {
    if (!btn) return;
    btn.textContent = text;
    btn.style.display = 'inline-block';
    if (btn === this.nextBtn) btn.focus?.({ preventScroll: true });
  }

  _hideBtn(btn) {
    if (!btn) return;
    btn.style.display = 'none';
  }

  _waitForClick(timeoutMs = 0, timeoutChoice = 'next') {
    return new Promise(resolve => {
      let timer = null;
      const onNext = () => { cleanup(); resolve('next'); };
      const onSkip = () => { cleanup(); resolve('skip'); };
      this._cancelWait = onSkip;
      const cleanup = () => {
        this._cancelWait = null;
        if (timer) clearTimeout(timer);
        this.nextBtn?.removeEventListener('click', onNext);
        this.skipBtn?.removeEventListener('click', onSkip);
      };
      this.nextBtn?.addEventListener('click', onNext);
      this.skipBtn?.addEventListener('click', onSkip);
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          cleanup();
          resolve(timeoutChoice);
        }, timeoutMs);
      }
    });
  }

  // One pass of the room check: listen until the analyzer finishes its noise calibration or the
  // wait runs out. Returns whether it finished.
  async _measureRoom(analyzer, attempt = 0) {
    this._hideBtn(this.nextBtn);
    this._hideBtn(this.skipBtn);
    this._setStep('Step 1 of 2 · Room Check', attempt === 0
      ? 'Stay quiet for a moment while we listen to your room…'
      : 'Quiet again for a moment — just the room this time…', 10);

    const vuFill = this._levelBar();

    analyzer.waitingForRoomCheck = false;
    analyzer.roomCheckStart = analyzer.audioCtx?.currentTime;
    const calDuration = analyzer.noiseCalibrationDuration || 1.0;
    const maxWait = calDuration + 3;
    const roomStart = performance.now();
    let last = performance.now();

    this._analysisClock.reset();

    while ((performance.now() - roomStart) / 1000 < maxWait && this.isWizardLoopActive) {
      if (!this.overlay?.classList.contains('show')) {
        this.isWizardLoopActive = false;
        break;
      }

      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      this._stepAnalyzer(analyzer, dt);

      if (vuFill) vuFill.style.width = `${inputLevel(analyzer) * 100}%`;

      const elapsed = (performance.now() - roomStart) / 1000;
      const pct = Math.min(40, 10 + (elapsed / calDuration) * 30);
      if (this.progressEl) this.progressEl.style.width = `${pct}%`;

      if (analyzer.isCalibrated) break;
      await new Promise(r => setTimeout(r, 80));
    }

    return !!analyzer.isCalibrated;
  }

  async run(analyzer) {
    if (!this.overlay) return { outcome: 'skipped', skipped: true, reason: 'missing-overlay' };

    try {
      this.isWizardLoopActive = true;
      this._show();
    this._setStep(
      'Check your microphone',
      'First, stay quiet for a moment so we can measure the room. Then try a steady “ah”. You can also skip and start practicing.',
      0
    );
    this._showBtn(this.nextBtn, 'Check room');
    this._showBtn(this.skipBtn, 'Skip');

    const welcomeChoice = await this._waitForClick();
    if (!this.isWizardLoopActive) return { outcome: 'cancelled', skipped: true, reason: 'closed' };
    if (welcomeChoice === 'skip') {
      this._hide();
      return { outcome: 'skipped', skipped: true, reason: 'user-skip' };
    }

    // The room check, repeated when it heard someone talking. A voice measured as "the room"
    // becomes the noise floor for the whole session, and nothing quieter than that voice
    // registers afterwards, so it is never accepted silently: the person chooses, and if they
    // do not, it listens again (at most ROOM_CHECK_MAX_RETRIES times).
    for (let attempt = 0; ; attempt++) {
      const calibrated = await this._measureRoom(analyzer, attempt);
      if (!this.isWizardLoopActive) return { outcome: 'cancelled', skipped: true, reason: 'closed' };
      if (!calibrated) {
        this._setStep(
          'Room check incomplete',
          'There was too little audio to measure the room. Check the microphone in Settings or continue with the current levels.',
          40
        );
        this._showBtn(this.nextBtn, 'Continue');
        this._showBtn(this.skipBtn, 'Cancel');
        const failChoice = await this._waitForClick();
        this._hide();
        if (failChoice === 'skip') {
          return { outcome: 'cancelled', skipped: true, reason: 'user-cancel' };
        }
        return { outcome: 'incomplete', skipped: true, reason: 'timeout', step: 1 };
      }

      if (!analyzer.noiseCalibrationSpeechSuspected || attempt >= ROOM_CHECK_MAX_RETRIES) break;
      const speechDesc = document.createDocumentFragment();
      speechDesc.append(
        'It sounded like someone was talking. If a voice is measured as the room\u2019s background noise, ',
        'quieter speech won\u2019t register later.',
        document.createElement('br'), document.createElement('br'),
        'Stay quiet for a second and let it listen again.'
      );
      this._setStep('Room Check · that sounded like talking', speechDesc, 10);
      this._showBtn(this.nextBtn, 'Listen again');
      this._showBtn(this.skipBtn, 'Use it anyway');
      const speechChoice = await this._waitForClick(8000, 'next');
      if (!this.isWizardLoopActive) return { outcome: 'cancelled', skipped: true, reason: 'closed' };
      if (speechChoice === 'skip') break;
      analyzer.resetCalibration?.();
    }

    this._clearVisual();
    const roomDoneDesc = document.createDocumentFragment();
    roomDoneDesc.append(analyzer.noiseCalibrationSpeechSuspected
      ? 'The room sample may include talking. Check it again in quiet if the ball barely reacts.'
      : 'Room calibrated.', document.createElement('br'), document.createElement('br'),
      'Press Next, then hold a comfortable “ah” for about two seconds. You can skip the vowel check.');
    this._setStep(
      'Step 1 of 2 · Room Check ✓',
      roomDoneDesc,
      40
    );
    this._showBtn(this.nextBtn, 'Next');
    this._showBtn(this.skipBtn, 'Skip');

    const roomDoneChoice = await this._waitForClick();
    if (!this.isWizardLoopActive) return { outcome: 'cancelled', skipped: true, reason: 'closed' };
    if (roomDoneChoice === 'skip') {
      this._hide();
      return { outcome: 'skipped', skipped: true, reason: 'user-skip-step-2' };
    }

    this._hideBtn(this.nextBtn);
    this._showBtn(this.skipBtn, 'Skip check');
    const holdVowelDesc = document.createDocumentFragment();
    holdVowelDesc.append('Say ', Object.assign(document.createElement('strong'), { textContent: '"ahhh"' }), ' steadily now…');
    this._setStep('Step 2 of 2 · Hold a Vowel', holdVowelDesc, 50);

    const vowelFill = this._levelBar('Steady vowel');
    let lastSample = analyzer.captureStats?.endSample;
    const vowelStart = performance.now();
    let vowelStable = 0;
    let vowelPassed = false;
    let shownVowelState = null;
    let last = performance.now();
    const vowelTimeout = 10;

    // Record clicks that arrive while the tracking loop is still running, so the
    // loop can keep measuring vowel stability ("keep going") and still exit the
    // moment the user decides. Listeners are removed deterministically below.
    let pendingChoice = null;
    const onLoopNext = () => { pendingChoice = 'next'; };
    const onLoopSkip = () => { pendingChoice = 'skip'; };
    this.nextBtn?.addEventListener('click', onLoopNext);
    this.skipBtn?.addEventListener('click', onLoopSkip);

    try {
    this._analysisClock.reset();
    while ((performance.now() - vowelStart) / 1000 < vowelTimeout && this.isWizardLoopActive) {
      if (!this.overlay?.classList.contains('show')) {
        this.isWizardLoopActive = false;
        break;
      }

      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      this._stepAnalyzer(analyzer, dt);

      const elapsed = (now - vowelStart) / 1000;
      const sample = analyzer.captureStats?.endSample;
      const fresh = !analyzer.capture || (sample != null && sample !== lastSample);
      lastSample = sample;
      const heardNow = fresh && voiceHeard(analyzer);
      // A stalled UI or repeated worklet window supplies no extra vowel
      // time. Count actual evidence and cap the contribution of one poll.
      if (dt > .25) vowelStable = 0;
      if (analyzer.metrics.vowel > 0.28 && heardNow) {
        vowelStable += Math.min(.1, dt);
        if (vowelStable >= 1.2) vowelPassed = true;
      } else {
        vowelStable = Math.max(0, vowelStable - dt * 0.5);
      }
      const fraction = vowelPassed ? 1 : Math.min(1, vowelStable / 1.2);
      const pct = 50 + fraction * 40;
      if (this.progressEl) this.progressEl.style.width = pct + '%';
      vowelFill.style.width = (fraction * 100) + '%';

      // The instruction stays on screen the whole time, with a status line under it that says
      // what is being heard — so someone who is not getting through is told so, instead of being
      // offered "Next" as if it had worked.
      const vowelState = vowelPassed ? 'passed'
        : analyzer.inputClipped ? 'overload'
          : heardNow ? 'holding'
          : elapsed >= 1.5 ? 'quiet' : 'start';
      if (vowelState !== shownVowelState) {
        shownVowelState = vowelState;
        const say = () => Object.assign(document.createElement('strong'), { textContent: '"ahhh"' });
        const d = document.createDocumentFragment();
        if (vowelState === 'passed') {
          d.append('Steady vowel detected. Press ', Object.assign(document.createElement('strong'), { textContent: 'Next' }), ' to finish.');
        } else if (vowelState === 'overload') {
          d.append('Input overloaded. Move a little farther from the mic and try ', say(), ' again.');
        } else if (vowelState === 'holding') {
          d.append('Keep holding ', say(), ' steadily…');
        } else if (vowelState === 'quiet') {
          d.append('Say ', say(), ' steadily — I can\u2019t hear you yet. Check your microphone or move a little closer.');
        } else {
          d.append('Say ', say(), ' steadily now…');
        }
        this._setStep(vowelState === 'passed' ? 'Step 2 of 2 · Hold a Vowel ✓' : 'Step 2 of 2 · Hold a Vowel', d, Math.max(50, pct));
      }

      // Until the vowel has been heard there is nothing to confirm, so the only way on is an
      // honest skip. A "Next" here used to lead straight to "🎉 All Set! Calibration complete"
      // and a `completed` outcome for a check that never heard a voice.
      if (vowelPassed && this.nextBtn && this.nextBtn.style.display === 'none') {
        this._showBtn(this.nextBtn, 'Next');
        this._showBtn(this.skipBtn, 'Skip');
      }

      // Keep tracking vowel stability until the user clicks Next/Skip or the loop
      // times out. The await is what yields to the event loop — without it this
      // becomes a synchronous busy-loop that freezes the page and spins
      // analyzer.update() thousands of times per second.
      if (pendingChoice) break;
      await new Promise(r => setTimeout(r, 80));
    }
    } finally {
      this.nextBtn?.removeEventListener('click', onLoopNext);
      this.skipBtn?.removeEventListener('click', onLoopSkip);
    }

    if (!this.isWizardLoopActive) return { outcome: 'cancelled', skipped: true, reason: 'closed' };
    if (!pendingChoice && !vowelPassed) {
      // Timed out without hearing a steady vowel. Say so plainly rather than "All set!".
      this._setStep(
        'We couldn\u2019t hear a steady vowel',
        'You can still practice. If the ball stays still, check the microphone in Settings.',
        95
      );
      this._showBtn(this.nextBtn, 'Continue');
      this._hideBtn(this.skipBtn);
      await this._waitForClick();
      this._hide();
      return { outcome: 'partial', skipped: false, reason: 'vowel-not-heard' };
    }

    // Same safeguard for the final confirmation step.
    const vowelChoice = pendingChoice ?? await this._waitForClick();
    // A "next" can only mean done once the vowel was heard. Anything else is a skip.
    if (vowelChoice === 'skip' || !vowelPassed) {
      this._hide();
      return { outcome: 'partial', skipped: true, reason: 'user-skip-vowel-step' };
    }

    this._hideBtn(this.nextBtn);
    this._hideBtn(this.skipBtn);
    this._setStep('Voice check complete', 'Ready to practice.', 100);

    await new Promise(r => setTimeout(r, 800));
    return { outcome: 'completed', skipped: false, reason: 'completed' };
    } catch (err) {
      const errName = err && err.name ? err.name : 'UnknownError';
      const errMsg = err && err.message ? err.message : String(err);
      console.error(`Calibration wizard failed (${errName}):`, errMsg, err);
      return { outcome: 'incomplete', skipped: true, reason: 'exception', error: errMsg };
    } finally {
      this._hide();
      this._clearVisual();
      this._hideBtn(this.nextBtn);
      this._hideBtn(this.skipBtn);
    }
  }
}
