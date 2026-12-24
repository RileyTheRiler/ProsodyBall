import { checkRecordingSize, reviewAudio, sectionAudio, playbackWav } from './recording-review-client.js';
import { analyzeSection } from './recording-analysis.js';
import { ReferencePlayer } from './review-listening.js';
import { ALIGN_MAX_FRAMES, alignedSpacing } from './take-alignment.js';

export const AXIS = 33; // keep the cursor and time series clear of the Hz labels

const formatTime = (seconds, digits = 1) => {
  const units = 10 ** digits;
  const total = Math.max(0, Math.round(seconds * units));
  return Math.floor(total / (60 * units)) + ':' +
    ((total % (60 * units)) / units).toFixed(digits).padStart(3 + digits, '0');
};
const interval = r => formatTime(r.fromSec, 2) + '–' + formatTime(r.toSec, 2);
const Hz = x => Math.round(x).toLocaleString() + ' Hz';
const range = x => Math.round(x.lowHz).toLocaleString() + '–' + Hz(x.highHz);
const seconds = x => x.toFixed(x < 1 && x > 0 ? 2 : 1) + ' s';
const signed = delta => (delta > 0 ? '+' : '') + delta;
const fullFit = result => result.resonance?.fourFormantSec >= 0.5 * result.supportedSec;
const positive = x => Number.isFinite(x) && x > 0;
const comparableCoverage = result => result.coverage >= 0.35 && !(result.clippedSec > 0.1);
const atHighPitch = hz => hz >= 260; // extra caution for the upper band in the recording benchmark
// Matched-moment comparison (take-alignment.js). On LibriSpeech sentences
// with pitch raised x1.26 or x1.5 and formants unchanged, it moved 0.0 to
// 0.2% on average (p90 under 3.5%), so it tolerates a larger pitch change
// than the whole-take median. Natural repeats of one RAVDESS sentence
// differed by SD 2.6%, p90 2.4 to 3.3%; smaller changes are not shown as
// brighter or darker.
const MATCHED_MOMENT_PITCH_LIMIT_ST = 7;
const MATCHED_MOMENT_REPEAT_PCT = 3;

// A reference keeps only these numbers. In particular there is no Blob,
// object URL, name or device ID keeping a deleted take alive. For takes up
// to 30 s it also keeps the spacing track and a coarse spectral envelope per
// 20 ms (take-alignment.js), so a repeat can be compared at the same
// moments. Neither is audio, and both go when the reference is cleared.
export function referenceFor(result, id, phrase, whole = result) {
  const short = result.spacingTrack?.length <= ALIGN_MAX_FRAMES && result.features;
  return {
    ...(short && { spacingTrack: Float32Array.from(result.spacingTrack), features: Float32Array.from(result.features) }),
    id, phrase, pitch: result.pitch?.medianHz, spacing: result.resonance?.spacingHz,
    pairedPitch: result.resonance?.pairedPitchHz, fullFit: fullFit(result),
    comparable: comparableCoverage(result),
    ceilingHz: result.ceilingHz, version: result.metricVersion,
    fromSec: result.fromSec, toSec: result.toSec,
    duration: whole.duration, channel: whole.channel,
  };
}

// Boundaries are rounded to decoded sample positions by analyzeSection.
// Two excerpts of one recording may touch, but cannot share samples.
export function comparisonScope(ref, result, id) {
  if (!ref || ref.id !== id) return 'separate';
  if (ref.fromSec === result.fromSec && ref.toSec === result.toSec) return 'same';
  if (ref.toSec <= result.fromSec || result.toSec <= ref.fromSec) return 'separate';
  return 'overlap';
}

export function compareTakes(reference, result, phrase) {
  if (reference.phrase && phrase && reference.phrase !== phrase) {
    return 'These prompts differ. Repeat the reference phrase for a closer comparison.';
  }
  if (!positive(reference.pitch) || !positive(result.pitch?.medianHz)) return 'Both takes need a clear pitch to compare.';
  const delta = Math.round(result.pitch.medianHz - reference.pitch);
  const pitch = 'Median pitch ' + signed(delta) + ' Hz.';
  const r = result.resonance;
  if (!positive(reference.spacing) || !positive(r?.spacingHz)) return pitch + ' One take has too little resonance evidence.';
  if (!reference.comparable || !comparableCoverage(result)) {
    return pitch + ' Limited or overloaded audio. Record both takes in a quiet space before comparing spacing.';
  }
  if (!positive(r.pairedPitchHz) || !positive(reference.pairedPitch)) {
    return pitch + ' No matched pitch reading during the vowel sounds.';
  }
  if (reference.ceilingHz !== result.ceilingHz || reference.version !== result.metricVersion) {
    return pitch + ' Use the same analysis settings to compare formant spacing.';
  }
  if (fullFit(result) !== reference.fullFit) {
    return pitch + ' The upper formants differed in clarity. Try again in a quiet space.';
  }
  const caution = atHighPitch(r.pairedPitchHz) || atHighPitch(reference.pairedPitch)
    ? ' At higher pitches individual formants are harder to locate. Repeat both takes before interpreting a difference.'
    : '';
  // A practice safeguard, not a perceptual threshold. Compare pitch in
  // the actual formant-bearing portions, which can differ from clip pitch.
  const semitones = 12 * Math.log2(r.pairedPitchHz / reference.pairedPitch);
  const aligned = alignedSpacing(reference, result);
  if (aligned && Math.abs(semitones) <= MATCHED_MOMENT_PITCH_LIMIT_ST) {
    const percent = Math.round(100 * (aligned.ratio - 1));
    const compared = seconds(aligned.pairs * result.stepSec) + ' of matching vowel sound compared.';
    const moved = Math.abs(semitones) > 2
      ? ' Pitch ' + (semitones > 0 ? 'rose ' : 'fell ') + Math.round(Math.abs(semitones)) + ' semitones. Matching the same moments keeps that from moving spacing much on its own.'
      : '';
    const verdict = Math.abs(100 * (aligned.ratio - 1)) < MATCHED_MOMENT_REPEAT_PCT
      ? ' Formant spacing is about the same as the reference (' + signed(percent) + '%). Repeats of one phrase usually differ by up to ' + MATCHED_MOMENT_REPEAT_PCT + '%.'
      : ' Formant spacing ' + signed(percent) + '% at matching moments' + (percent > 0 ? ' (brighter).' : ' (darker).');
    return pitch + verdict + ' ' + compared + moved + caution;
  }
  if (Math.abs(semitones) > 2) {
    return pitch + ' Pitch differed by over ' + (aligned ? MATCHED_MOMENT_PITCH_LIMIT_ST : 'two') + ' semitones during the vowels. Match pitch more closely to compare spacing.';
  }
  const spacing = Math.round(r.spacingHz - reference.spacing);
  return pitch + ' Formant spacing ' + signed(spacing) + ' Hz.' + (caution || ' Small differences may be measurement variation.');
}

// A real gap always stays blank, including at the clip boundaries.
export function valueAt(result, track, time) {
  if (!Number.isFinite(time)) return null;
  const i = Math.round((time - result.startSec) / result.stepSec);
  return track[i] || null;
}

export function recordingGuidance(r) {
  if (r.reason === 'clipped') return 'The signal overloaded. Move back from the mic or reduce its input level and try again.';
  if (r.reason === 'no-voice') return 'No steady pitch detected. Try recording one voice in a quiet room, with the mic a little closer.';
  if (r.reason === 'short') return 'Try a longer take. Hold a comfortable vowel for two or three seconds.';
  if (!r.resonance) return 'There’s a pitch reading, but too little clear vowel sound for resonance. Try a steady “eh” as in “bed” for two or three seconds.';
  if (r.clippedSec > 0.1) return 'Some audio overloaded and was skipped. Try a lower input level before comparing takes.';
  if (!comparableCoverage(r) || !fullFit(r)) return 'Limited resonance evidence. For a clearer reading, repeat the same vowel at a comfortable pitch in a quiet space.';
  if (atHighPitch(r.resonance.pairedPitchHz)) {
    return 'At this pitch, harmonics are farther apart and spacing can be less reliable. Keep your comfortable pitch and repeat the same vowel to check consistency.';
  }
  return 'Listen back and notice what feels comfortable. Repeat the same vowel or phrase at a similar pitch and mic distance to compare resonance.';
}

export function drawTrack(canvas, series, result, isPitch) {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(dpr, dpr);
  const center = isPitch ? result.pitch.medianHz : result.resonance.spacingHz;
  let low = center * 0.92, high = center * 1.08;
  for (const value of series) {
    if (value) { low = Math.min(low, value); high = Math.max(high, value); }
  }
  const yFor = hz => 10 + (height - 20) * (high - hz) / (high - low);
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillStyle = '#bdc4de';
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = '#333751';
  ctx.lineWidth = 1;
  for (const hz of [low, (high + low) / 2, high]) {
    const y = yFor(hz);
    ctx.beginPath();
    ctx.moveTo(AXIS, y);
    ctx.lineTo(width, y);
    ctx.stroke();
    ctx.fillText(Math.round(hz), 0, y);
  }
  ctx.strokeStyle = isPitch ? '#6ee7d1' : '#c2acff';
  ctx.lineWidth = 2;
  ctx.lineJoin = ctx.lineCap = 'round';
  ctx.beginPath();
  let gap = true;
  for (let i = 0; i < series.length; i++) {
    if (!series[i]) { gap = true; continue; }
    const x = AXIS + (width - AXIS) * (result.startSec + i * result.stepSec) / result.duration;
    const y = yFor(series[i]);
    if (gap) ctx.moveTo(x, y);
    ctx.lineTo(x, y);
    gap = false;
  }
  ctx.stroke();
}

export class RecordingReview {
  constructor({ urls, fileSettings, onActiveChange, onResult, canOpen, clipAudio = () => null }) {
    this.urls = urls;
    this.fileSettings = fileSettings;
    this.onActiveChange = onActiveChange;
    this.onResult = onResult;
    this.canOpen = canOpen;
    this.dialog = document.getElementById('recordingReview');
    this.audio = this.el('Audio');
    this.clipAudio = clipAudio;
    this.retainedAudio = null;
    this.referencePlayer = new ReferencePlayer(urls, message => this.listeningState(message));
    this.reference = null;
    this.current = null;
    this.result = null;
    this.controller = null;
    this.raf = null;
    this.fileInput = this.el('FileInput');
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (file) this.open({ id: Symbol(), imported: true, name: file.name, blob: file, reviewSettings: this.fileSettings() });
    });
    for (const name of ['FileBtn', 'Another']) {
      this.el(name).addEventListener('click', () => {
        if (!this.canOpen()) return;
        this.referencePlayer.stop();
        this.audio.pause();
        this.fileInput.click();
      });
    }
    this.dialog.addEventListener('click', e => e.stopPropagation());
    this.el('Close').addEventListener('click', () => this.close());
    this.dialog.addEventListener('close', () => { if (!this.dialog.open) this.close(); });
    this.dialog.addEventListener('cancel', e => { e.preventDefault(); this.close(); });
    this.el('PitchTab').addEventListener('click', () => this.select(true));
    this.el('SpacingTab').addEventListener('click', () => this.select(false));
    this.el('Play').addEventListener('click', () => this.play());
    this.el('ListenRef').addEventListener('click', () => this.playReference());
    this.el('ListenCurrent').addEventListener('click', () => {
      if (!this.result) return;
      if (!this.audio.paused) {
        this.audio.pause();
        this.seek(0);
      } else {
        this.seek(0);
        this.play();
      }
    });
    this.el('Retain').addEventListener('change', e => {
      if (!this.current?.imported || comparisonScope(this.reference, this.result, this.current.id) !== 'same') return;
      this.retainedAudio = !e.target.checked ? null : this.result.toSec
        ? playbackWav(this.pcm, this.result.fromSec, this.result.toSec) : this.sourceBlob;
    });
    this.el('Seek').addEventListener('input', e => this.seek(Number(e.target.value)));
    this.el('Focus').addEventListener('click', () => this.toggleEditor(this.el('SectionForm').hidden));
    this.el('Whole').addEventListener('click', () => this.displaySection(this.whole));
    this.el('Loop').addEventListener('change', e => { this.audio.loop = e.target.checked && !!this.result?.toSec; });
    this.el('SectionForm').addEventListener('submit', e => {
      e.preventDefault();
      this.applySection();
    });
    for (const side of ['Start', 'End']) {
      this.el(side).addEventListener('input', () => this.markSection());
      this.el(side + 'Here').addEventListener('click', () => {
        this.audio.pause();
        this.el(side).value = this.audio.currentTime.toFixed(2);
        this.markSection();
      });
    }
    const graph = this.el('Graph');
    const point = e => {
      if (!this.result) return;
      const rect = graph.getBoundingClientRect();
      const fraction = Math.max(0, Math.min(1, (e.clientX - rect.left - AXIS) / (rect.width - AXIS)));
      this.seek(fraction * this.result.duration);
    };
    graph.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0) return;
      graph.setPointerCapture(e.pointerId);
      point(e);
    });
    graph.addEventListener('pointermove', e => { if (graph.hasPointerCapture(e.pointerId)) point(e); });
    this.audio.addEventListener('play', () => {
      if (!this.audio.paused) this.referencePlayer.stop();
      this.playState();
    });
    this.audio.addEventListener('pause', () => this.playState());
    this.audio.addEventListener('ended', () => this.playState());
    this.audio.addEventListener('timeupdate', () => this.cursor(this.audio.currentTime));
    this.el('Pin').addEventListener('click', () => {
      if (!this.result?.pitch) return;
      this.el('Match').checked = false;
      this.clearReference();
      this.reference = referenceFor(this.result, this.current.id, this.current.phrase, this.whole);
      this.renderComparison();
      this.el(this.current.imported ? 'Retain' : 'Forget').focus();
    });
    this.el('Forget').addEventListener('click', () => {
      this.clearReference();
      this.renderComparison();
      this.el('Pin').focus({ preventScroll: true });
    });
    this.el('Match').addEventListener('change', () => this.renderComparison());
    if (typeof ResizeObserver === 'function') {
      this.observer = new ResizeObserver(() => this.plot());
      this.observer.observe(graph);
    } else {
      window.addEventListener('resize', () => this.plot());
    }
  }

  el(name) { return document.getElementById('review' + name); }
  get active() { return this.current !== null; }

  async open(source) {
    if (!source?.blob || !this.canOpen()) return;
    const wasActive = this.active;
    this.release();
    const controller = this.controller = new AbortController();
    const { signal } = controller;
    this.current = { id: source.id, phrase: source.phrase, imported: !!source.imported };
    this.el('Name').textContent = source.label || source.name;
    this.el('Status').textContent = 'Reading audio on this device…';
    this.el('Status').classList.remove('is-error');
    this.el('Progress').hidden = false;
    this.el('Progress').removeAttribute('value');
    for (const id of ['Results', 'Notes', 'Player', 'PlayerMessage', 'Sections', 'Compare']) this.el(id).hidden = true;
    this.el('Match').checked = false;
    this.el('Details').open = false;
    if (!wasActive) {
      this.onActiveChange(true);
      this.dialog.showModal();
    }
    this.el('Content').scrollTop = 0;
    this.el('Close').focus({ preventScroll: true });
    try {
      checkRecordingSize(source.blob, source.duration);
      this.url = this.urls.create(source.blob, 'review');
      this.audio.src = this.url;
      // MediaRecorder WebM can have an infinite metadata duration. Use
      // decoded sample time in that case and always check again after decode.
      const duration = source.duration ?? await this.readDuration(signal);
      if (signal.aborted) return;
      this.el('Status').textContent = 'Checking pitch and resonance…';
      const result = source.prepared ?? await reviewAudio(source.blob, {
        settings: source.reviewSettings, signal, duration,
        onProgress: percent => {
          if (!signal.aborted) this.el('Progress').value = percent;
        },
      });
      if (signal.aborted) return;
      this.sourceBlob = source.blob;
      this.whole = this.result = result;
      this.el('Start').value = '0.00';
      this.el('End').value = this.el('Start').max = this.el('End').max = (Math.ceil(result.duration * 100) / 100).toFixed(2);
      this.toggleEditor(false);
      this.isPitch = true;
      this.render();
      this.onResult?.(this.current.id, result);
    } catch (error) {
      if (signal.aborted) return;
      this.el('Status').textContent = error.message || 'Couldn’t open this audio. Try a WAV or MP3.';
      this.el('Status').classList.add('is-error');
      this.releaseAudio();
    } finally {
      if (!signal.aborted) this.el('Progress').hidden = true;
    }
  }

  readDuration(signal) {
    if (this.audio.readyState >= 1) return this.audio.duration;
    return new Promise(resolve => {
      const settle = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', settle);
        this.audio.removeEventListener('loadedmetadata', settle);
        this.audio.removeEventListener('error', settle);
        resolve(this.audio.duration);
      };
      const timer = setTimeout(settle, 2500);
      signal.addEventListener('abort', settle, { once: true });
      this.audio.addEventListener('loadedmetadata', settle, { once: true });
      this.audio.addEventListener('error', settle, { once: true });
    });
  }

  toggleEditor(show) {
    this.editorRevision = (this.editorRevision ?? 0) + 1;
    this.el('SectionForm').hidden = !show;
    this.el('Focus').setAttribute('aria-expanded', String(show));
    this.el('Apply').disabled = false;
    this.markSection();
  }

  markSection() {
    this.el('SectionMessage').hidden = true;
    const mark = this.el('Mark');
    mark.hidden = true;
    if (!this.whole || this.el('SectionForm').hidden) return;
    const { duration } = this.whole;
    const a = this.el('Start').valueAsNumber / duration;
    const b = Math.min(1, this.el('End').valueAsNumber / duration);
    if (!(a >= 0 && b > a)) return;
    mark.hidden = false;
    mark.style.left = 'calc(' + 100 * a + '% + ' + AXIS * (1 - a) + 'px)';
    mark.style.right = 'calc(' + 100 * (1 - b) + '% - ' + AXIS * (1 - b) + 'px)';
  }

  async applySection() {
    if (!this.whole || this.el('Apply').disabled || this.el('SectionForm').hidden) return;
    const { signal } = this.controller;
    const revision = this.editorRevision;
    const message = this.el('SectionMessage');
    const a = this.el('Start').valueAsNumber, b = this.el('End').valueAsNumber;
    const { duration } = this.whole;
    const end = Math.min(duration, b);
    message.hidden = false;
    if (!(a >= 0 && b <= Number(this.el('End').max) && end > a)) {
      message.textContent = 'Choose a start before the end, between 0 and ' + this.el('End').max + ' seconds.';
      return;
    }
    if (end - a < 0.25 - 1e-9 || (a === 0 && end === duration)) {
      message.textContent = 'Select at least 0.25 seconds and less than the whole recording.';
      return;
    }
    this.audio.pause();
    this.el('Apply').disabled = true;
    message.textContent = 'Preparing section…';
    try {
      const section = analyzeSection(this.whole, a, end);
      const pcm = this.pcm || await sectionAudio(this.sourceBlob, this.whole, signal);
      if (signal.aborted || this.editorRevision !== revision) return;
      this.pcm = pcm;
      // A closed or edited selection cannot take over the player on a
      // delayed decode. Keep the preview available for a new submission.
      if (this.el('SectionForm').hidden || a !== this.el('Start').valueAsNumber || b !== this.el('End').valueAsNumber) return;
      this.displaySection(section);
    } catch {
      if (!signal.aborted && this.editorRevision === revision) {
        message.textContent = 'Couldn’t prepare this section. Try a shorter recording or a WAV file.';
      }
    } finally {
      if (!signal.aborted && this.editorRevision === revision) this.el('Apply').disabled = false;
    }
  }

  displaySection(result) {
    const selected = result !== this.whole;
    const clip = selected ? playbackWav(this.pcm, result.fromSec, result.toSec) : this.sourceBlob;
    this.releaseAudio();
    this.result = result;
    this.url = this.urls.create(clip, 'review');
    this.audio.src = this.url;
    this.el('Match').checked = this.el('Loop').checked = this.audio.loop = false;
    this.el('PlayerMessage').hidden = true;
    this.toggleEditor(false);
    this.render();
    this.el('Play').focus({ preventScroll: true });
    this.el('Content').scrollTop = 0;
  }

  render() {
    const r = this.result;
    const selected = r !== this.whole;
    this.el('Sections').hidden = this.whole.duration <= 0.25 || !this.whole.evidence;
    this.el('Focus').hidden = selected;
    this.el('Whole').hidden = this.el('LoopLabel').hidden = !selected;
    const extent = selected ? 'Section ' + interval(r) : formatTime(r.duration) + ' total';
    this.el('Status').textContent = extent + ' · ' + seconds(r.voicedSec) + ' pitched'
      + (r.channels > 1 ? ' · Channel ' + r.channel + ' of ' + r.channels : '');
    this.el('Results').hidden = false;
    this.el('Pitch').textContent = r.pitch ? Hz(r.pitch.medianHz) : '—';
    this.el('PitchRange').textContent = r.pitch ? range(r.pitch) : 'No clear pitch';
    this.el('Spacing').textContent = r.resonance ? Hz(r.resonance.spacingHz) : '—';
    this.el('SpacingRange').textContent = r.resonance ? range(r.resonance) : 'Too little evidence';
    this.el('PitchTab').disabled = !r.pitch;
    this.el('SpacingTab').disabled = !r.resonance;
    this.el('Player').hidden = false;
    this.el('Seek').max = r.duration;
    this.el('Notes').hidden = false;
    this.el('Guidance').textContent = recordingGuidance(r);
    this.el('Support').textContent = seconds(r.supportedSec) + ' of ' + seconds(r.voicedSec)
      + ' pitched audio supported a formant estimate (' + Math.round(100 * r.coverage) + '%).'
      + (r.clippedSec ? ' Overloaded windows skipped · ' + seconds(r.clippedSec) + '.' : '');
    this.el('Scale').hidden = !r.resonance;
    if (r.resonance) {
      this.el('Scale').textContent = 'On the ' + (r.span.source === 'population' ? 'default' : 'personal')
        + ' meter, the spacing estimate falls at ' + Math.round(100 * r.resonance.control)
        + '%. This is a position within a range. The live meter smooths recent sounds, so it can differ from this recording median.';
    }
    this.select(this.isPitch || !r.resonance);
    this.renderComparison();
    this.playState();
  }

  renderComparison() {
    const ref = this.reference, current = this.current;
    const scope = comparisonScope(ref, this.result, current.id);
    const compare = ref && scope === 'separate';
    this.el('Compare').hidden = !this.result?.pitch && !ref;
    this.el('Pin').hidden = scope === 'same' || !this.result?.pitch;
    this.el('Pin').textContent = ref ? 'Replace reference' : 'Use as reference';
    this.el('Forget').hidden = !ref;
    const label = ref?.toSec ? 'Reference ' + interval(ref) : 'Reference';
    this.el('ReferenceNote').textContent = !ref ? 'Keep these measurements in this tab to compare with another take or section.'
      : scope === 'same' ? label + ' set. ' + (ref.toSec
        ? 'Return to the whole recording and pick a separate section, or try another take.'
        : 'Review another recording to compare with this one.')
        : scope === 'overlap' ? label + ' overlaps this selection. Choose two separate sections or another recording.'
          : label + ' · ' + Hz(ref.pitch) + ' pitch' + (ref.spacing ? ' · ' + Hz(ref.spacing) + ' spacing' : '');
    // Audio from another imported file is opt-in. Sections of the open
    // file and existing clips are available without another retained copy.
    this.el('RetainLabel').hidden = scope !== 'same' || !current.imported;
    this.el('Retain').checked = !!this.retainedAudio;
    const available = compare && (this.retainedAudio || this.clipAudio(ref.id)
      || (ref.id === current.id && ref.toSec && this.pcm));
    this.el('Listen').hidden = !available;
    if (compare && !available) this.el('ReferenceNote').textContent += ' Only measurements were kept.';
    this.listeningState();
    const mismatch = ref?.phrase && current.phrase && ref.phrase !== current.phrase;
    this.el('MatchLabel').hidden = !compare || !!mismatch;
    const show = compare && (mismatch || this.el('Match').checked);
    this.el('Difference').hidden = !show;
    this.el('Difference').textContent = show ? compareTakes(ref, this.result, current.phrase) : '';
  }

  playReference() {
    if (this.referencePlayer.active) { this.referencePlayer.stop(); return; }
    const ref = this.reference;
    if (!ref || !this.current || this.el('Listen').hidden) return;
    this.audio.pause();
    if (ref.id === this.current.id && ref.toSec && this.pcm) {
      this.referencePlayer.play(playbackWav(this.pcm, ref.fromSec, ref.toSec));
    } else if (this.retainedAudio) {
      this.referencePlayer.play(this.retainedAudio);
    } else {
      const clip = this.clipAudio(ref.id);
      if (clip) this.referencePlayer.play(clip, ref.toSec ? ref : null);
      else this.listeningState('Reference audio is no longer available.');
    }
  }

  listeningState(message) {
    const ref = this.el('ListenRef'), current = this.el('ListenCurrent');
    const referencePlaying = !!this.referencePlayer.active;
    const playing = !this.audio.paused && !this.audio.ended;
    ref.classList.toggle('is-playing', referencePlaying);
    ref.setAttribute('aria-label', referencePlaying ? 'Stop reference' : 'Play reference');
    current.classList.toggle('is-playing', playing);
    current.textContent = this.result?.toSec ? 'This section' : 'This take';
    current.setAttribute('aria-label', (playing ? 'Stop ' : 'Play ') + current.textContent.toLowerCase()
      + (playing ? '' : ' from the start'));
    if (message !== undefined) {
      this.el('ListenMessage').textContent = message;
      this.el('ListenMessage').hidden = !message;
    }
  }

  select(isPitch) {
    this.isPitch = isPitch;
    this.el('PitchTab').setAttribute('aria-pressed', String(isPitch && !!this.result.pitch));
    this.el('SpacingTab').setAttribute('aria-pressed', String(!isPitch));
    this.el('Plot').hidden = !this.result.pitch;
    this.el('TrackName').textContent = isPitch ? 'Pitch' : 'Formant spacing';
    this.plot();
    this.cursor(this.audio.currentTime);
  }

  get track() { return this.isPitch ? this.result.pitchTrack : this.result.spacingTrack; }

  plot() {
    if (this.result?.pitch) drawTrack(this.el('Canvas'), this.track, this.result, this.isPitch);
  }

  async play() {
    if (!this.audio.paused) { this.audio.pause(); return; }
    this.referencePlayer.stop();
    this.listeningState('');
    try {
      this.el('PlayerMessage').hidden = true;
      await this.audio.play();
    } catch (e) {
      if (!this.active || e.name === 'AbortError') return;
      this.el('PlayerMessage').textContent = 'The browser couldn’t play this format. Try a WAV or MP3 file.';
      this.el('PlayerMessage').hidden = false;
    }
  }

  playState() {
    cancelAnimationFrame(this.raf);
    if (!this.result) return;
    this.listeningState();
    const playing = !this.audio.paused && !this.audio.ended;
    this.el('Play').setAttribute('aria-label', (playing ? 'Pause ' : 'Play ') + (this.result.toSec ? 'section' : 'recording'));
    this.el('PlayIcon').toggleAttribute('hidden', playing);
    this.el('PauseIcon').toggleAttribute('hidden', !playing);
    const tick = () => {
      if (!this.result) return;
      this.cursor(this.audio.currentTime);
      if (!this.audio.paused && !this.audio.ended) this.raf = requestAnimationFrame(tick);
    };
    tick();
  }

  seek(time) {
    if (!this.result) return;
    this.referencePlayer.stop();
    this.audio.currentTime = time;
    this.cursor(time);
  }

  cursor(time) {
    if (!this.result) return;
    const t = Math.min(time, this.result.duration);
    const value = valueAt(this.result, this.track, t);
    const reading = value ? Hz(value) : '—';
    const ratio = t / this.result.duration;
    this.el('Cursor').style.left = 'calc(' + 100 * ratio + '% + ' + AXIS * (1 - ratio) + 'px)';
    this.el('Value').textContent = reading;
    this.el('Time').textContent = formatTime(t) + ' / ' + formatTime(this.result.duration);
    const slider = this.el('Seek');
    slider.value = t;
    slider.setAttribute('aria-valuetext', t.toFixed(2) + ' seconds, ' + (value ? this.el('TrackName').textContent + ' ' + reading : 'no reading'));
  }

  clearReference() {
    this.referencePlayer.clear();
    this.reference = this.retainedAudio = null;
    this.el('Retain').checked = false;
    this.listeningState('');
  }

  remove(id) {
    if (this.reference && (id === undefined || id === this.reference.id)) {
      this.clearReference();
      if (this.current && this.result) this.renderComparison();
    }
    if (this.current && (id === undefined || id === this.current.id)) this.close();
  }

  releaseAudio() {
    this.referencePlayer.clear();
    this.listeningState('');
    if (!this.url) return;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.urls.release(this.url);
    this.url = null;
  }

  release() {
    this.controller?.abort();
    this.controller = this.result = this.current = this.whole = this.pcm = this.sourceBlob = null;
    cancelAnimationFrame(this.raf);
    this.releaseAudio();
    this.el('Loop').checked = this.audio.loop = false;
    this.el('Start').value = this.el('End').value = '';
    this.el('Start').removeAttribute('max');
    this.el('End').removeAttribute('max');
    this.el('Seek').max = 1;
    this.el('Seek').value = 0;
    this.el('SectionMessage').textContent = '';
    this.el('Canvas').width = 0;
    for (const id of ['Name', 'Pitch', 'PitchRange', 'Spacing', 'SpacingRange', 'Status',
      'Support', 'Scale', 'ReferenceNote', 'Difference', 'Time', 'Value', 'Guidance']) {
      this.el(id).textContent = '';
    }
    this.el('Seek').removeAttribute('aria-valuetext');
  }

  close() {
    if (!this.active) return;
    this.release();
    this.retainedAudio = null;
    this.el('Retain').checked = false;
    this.dialog.close();
    this.onActiveChange(false);
  }
}
