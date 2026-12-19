import { checkRecordingSize, reviewAudio, sectionAudio, playbackWav } from './recording-review-client.js';
import { analyzeSection } from './recording-analysis.js';
import { ReferencePlayer } from './review-listening.js';
import { meterRange, positionWord, recordedNumbers } from './resonance-display.js';
import { holdCaution, showMeasurements, spacingDirection, spacingMessage } from './hold-comparison.js';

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

// A reference keeps only these numbers. In particular there is no Blob,
// object URL, name, device ID or time series keeping a deleted take alive.
export function referenceFor(result, id, phrase, whole = result) {
  return {
    id, phrase, pitch: result.pitch?.medianHz, spacing: result.resonance?.spacingHz,
    pairedPitch: result.resonance?.pairedPitchHz, fullFit: fullFit(result),
    comparable: comparableCoverage(result),
    holdReason: result.hold?.reason, holdPitch: result.hold?.pitchHz,
    holdSpacing: result.hold?.spacingHz, holdLow: result.hold?.lowHz, holdHigh: result.hold?.highHz,
    holdFourth: result.hold?.useFourth, holdSeconds: result.hold?.supportedSec,
    ceilingHz: result.ceilingHz, version: result.metricVersion,
    fromSec: result.fromSec, toSec: result.toSec,
    duration: whole.duration, channel: whole.channel, channelChoice: whole.channelChoice,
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

// Suggest the longer unused side of a reference, rounded away from it to
// the editor's 10 ms grid. The user still chooses and applies both bounds.
export function otherSection(reference, duration) {
  if (!reference || !positive(duration) || !Number.isFinite(reference.fromSec) ||
      !positive(reference.toSec) || reference.fromSec < 0 ||
      reference.toSec <= reference.fromSec || reference.toSec > duration) return null;
  const before = Math.floor(100 * reference.fromSec + 1e-9) / 100;
  const after = Math.ceil(100 * reference.toSec - 1e-9) / 100;
  if (duration - after >= Math.max(before, 0.25) - 1e-9) {
    return { start: after, end: Math.ceil(duration * 100) / 100 };
  }
  return before >= 0.25 ? { start: 0, end: before } : null;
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
  // A practice safeguard, not a perceptual threshold. Compare pitch in
  // the actual formant-bearing portions, which can differ from clip pitch.
  if (Math.abs(12 * Math.log2(r.pairedPitchHz / reference.pairedPitch)) > 2) {
    return pitch + ' Pitch differed by over two semitones during the vowels. Match pitch more closely to compare spacing.';
  }
  const spacing = Math.round(r.spacingHz - reference.spacing);
  const caution = atHighPitch(r.pairedPitchHz) || atHighPitch(reference.pairedPitch)
    ? ' At higher pitches individual formants are harder to locate. Repeat both takes before interpreting a difference.'
    : ' Small differences may be measurement variation.';
  return pitch + ' Formant spacing ' + signed(spacing) + ' Hz.' + caution;
}

// Call only for separate recordings or disjoint sections, after the
// speaker has confirmed a single matching vowel and microphone setup.
export function compareHeldVowels(reference, result, phrase) {
  const wait = message => ({ message, details: '', rows: [] });
  if (!reference || !result) return wait('Choose two separate vowel holds to compare.');
  if (reference.phrase && phrase && reference.phrase !== phrase) return wait('These prompts differ.');
  if (reference.ceilingHz !== result.ceilingHz || reference.version !== result.metricVersion) {
    return wait('Use the same analysis settings for both holds.');
  }
  const current = result.hold;
  const guidance = {
    clipped: 'The sound overloaded the microphone. Try a little more distance.',
    short: 'Select a longer section of one comfortable vowel.',
    gap: 'There was a gap in the reading. Choose the steady middle of one vowel.',
    coverage: 'Too few comparable readings. Choose a clearer part of each hold.',
    pitch: 'Pitch varied during the hold. Try a smaller steady section.',
    spacing: 'Spacing varied during the hold. Choose the middle of a single vowel.',
  };
  for (const [which, reason] of [['Reference', reference.holdReason], ['Repeat', current?.reason]]) {
    if (reason !== 'ok') return wait(which + ' · ' + (guidance[reason] || guidance.coverage));
  }
  if (!reference.comparable || !comparableCoverage(result) || ![reference.holdSpacing, reference.holdPitch,
    reference.holdLow, reference.holdHigh, reference.holdSeconds, current.spacingHz, current.pitchHz,
    current.lowHz, current.highHz, current.supportedSec].every(positive)) return wait(guidance.coverage);
  if (typeof reference.holdFourth !== 'boolean' || typeof current.useFourth !== 'boolean' ||
      reference.holdLow > reference.holdSpacing || reference.holdHigh < reference.holdSpacing ||
      current.lowHz > current.spacingHz || current.highHz < current.spacingHz) return wait(guidance.coverage);
  if (reference.holdFourth !== current.useFourth) {
    return wait('The fourth formant was clearer in one hold. Choose sections with similar sound quality.');
  }
  if (Math.abs(12 * Math.log2(current.pitchHz / reference.holdPitch)) > 2) {
    return wait('Pitch differed by over two semitones. Compare at a similar pitch if comfortable.');
  }
  const direction = spacingDirection(
    { low: reference.holdLow, high: reference.holdHigh, median: reference.holdSpacing },
    { low: current.lowHz, high: current.highHz, median: current.spacingHz },
  );
  const message = spacingMessage(direction) + ' ' + holdCaution(reference.holdPitch, current.pitchHz);
  const change = signed(Math.round(current.spacingHz - reference.holdSpacing));
  const rows = [
    ['Median spacing', Hz(reference.holdSpacing) + ' → ' + Hz(current.spacingHz)],
    ['Pitch', Hz(reference.holdPitch) + ' → ' + Hz(current.pitchHz)],
    ['Spacing change', change + ' Hz'],
    ['Matched time', seconds(reference.holdSeconds) + ' → ' + seconds(current.supportedSec)],
  ];
  return { message, direction, rows, details: rows.map(row => row.join(' ')).join('. ') };
}

// A real gap always stays blank, including at the clip boundaries.
export function valueAt(result, track, time) {
  if (!Number.isFinite(time)) return null;
  const i = Math.round((time - result.startSec) / result.stepSec);
  return track[i] || null;
}

export function recordingGuidance(r) {
  if (r.lowTone && r.reason !== 'clipped' && !(r.clippedSec > 0.1)) {
    if (r.reason === 'no-voice') return 'No clear voice pitch. A steady low tone was detected. Try a quieter spot with the mic a little closer.';
    return 'A steady low tone in this recording may affect pitch. If you hear a hum, try a quieter spot. ' + guidanceForTake(r);
  }
  return guidanceForTake(r);
}

function guidanceForTake(r) {
  if (r.reason === 'clipped') return 'The signal overloaded. Move back from the mic or reduce its input level and try again.';
  if (r.reason === 'no-voice') return 'No steady pitch detected. Try recording one voice in a quiet room, with the mic a little closer.';
  if (r.reason === 'short') return 'Try a longer take. Hold a comfortable vowel for two or three seconds.';
  if (!r.resonance) return 'There’s a pitch reading, but too little clear vowel sound for resonance. Hold any comfortable vowel for two or three seconds.';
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
    this.el('Channel').addEventListener('change', e => {
      this.el('UseChannel').disabled = Number(e.target.value) === this.whole?.channel;
    });
    this.el('Channels').addEventListener('submit', e => {
      e.preventDefault();
      const channel = Number(this.el('Channel').value);
      if (!this.whole?.channelChoice || !(channel >= 1 && channel <= this.whole.channels) || channel === this.whole.channel) return;
      this.open({ ...this.current, name: this.el('Name').textContent, blob: this.sourceBlob,
        duration: this.whole.duration, channel });
    });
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
      this.retainedAudio = e.target.checked ? this.playbackFor(this.result) : null;
    });
    this.el('Seek').addEventListener('input', e => this.seek(Number(e.target.value)));
    this.el('Seek').addEventListener('keydown', e => {
      if (!this.result || !e.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      this.seek(this.audio.currentTime + (e.key === 'ArrowRight' ? 1 : -1));
    });
    this.el('Focus').addEventListener('click', () => this.toggleEditor(this.el('SectionForm').hidden));
    this.el('Whole').addEventListener('click', () => this.displaySection(this.whole));
    this.el('OtherSection').addEventListener('click', () => {
      if (!this.result || !this.current || this.el('OtherSection').hidden ||
          comparisonScope(this.reference, this.result, this.current.id) !== 'same') return;
      const bounds = otherSection(this.reference, this.whole.duration);
      if (!bounds) return;
      this.displaySection(this.whole);
      this.el('Start').value = bounds.start.toFixed(2);
      this.el('End').value = bounds.end.toFixed(2);
      this.toggleEditor(true);
      this.seek(bounds.start);
      const message = this.el('SectionMessage');
      message.hidden = false;
      message.textContent = 'Selected audio ' + (bounds.start ? 'after' : 'before') +
        ' the reference. Adjust the times to include only the sound you want to compare.';
      this.el('Start').focus();
    });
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
    let anchor;
    const point = e => {
      if (!this.result) return;
      const rect = graph.getBoundingClientRect();
      const fraction = Math.max(0, Math.min(1, (e.clientX - rect.left - AXIS) / (rect.width - AXIS)));
      return fraction * this.result.duration;
    };
    graph.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0 || !this.result) return;
      graph.setPointerCapture(e.pointerId);
      anchor = { x: e.clientX, time: point(e), result: this.result };
      this.seek(anchor.time);
    });
    graph.addEventListener('pointermove', e => {
      if (!graph.hasPointerCapture(e.pointerId) || anchor?.result !== this.result || !this.result) return;
      const time = point(e);
      if (this.result !== this.whole || !this.whole.evidence || this.whole.duration <= 0.25) {
        this.seek(time);
        return;
      }
      if (!anchor.dragging && Math.abs(e.clientX - anchor.x) < 6) return;
      if (!anchor.dragging) {
        anchor.dragging = true;
        this.audio.pause();
        this.toggleEditor(true);
      }
      this.el('Start').value = Math.min(anchor.time, time).toFixed(2);
      this.el('End').value = Math.max(anchor.time, time).toFixed(2);
      this.markSection();
    });
    graph.addEventListener('lostpointercapture', () => { anchor = null; });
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
      const next = !this.el('OtherSection').hidden ? 'OtherSection' : this.current.imported ? 'Retain' : 'Forget';
      this.el(next).focus();
    });
    this.el('Forget').addEventListener('click', () => {
      this.clearReference();
      this.renderComparison();
      this.el(this.result?.pitch ? 'Pin' : 'Close').focus();
    });
    this.el('Match').addEventListener('change', () => this.renderComparison());
    this.el('Hold').addEventListener('change', () => this.renderComparison());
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
    if (!wasActive) this.opener = document.activeElement;
    this.release();
    const controller = this.controller = new AbortController();
    const { signal } = controller;
    this.current = { id: source.id, phrase: source.phrase, imported: !!source.imported,
      interrupted: !!source.interrupted, reviewSettings: source.reviewSettings };
    this.el('Name').textContent = source.label || source.name;
    this.el('Status').textContent = 'Reading audio on this device…';
    this.el('Status').classList.remove('is-error');
    this.el('Progress').hidden = false;
    this.el('Progress').removeAttribute('value');
    for (const id of ['Results', 'Notes', 'Player', 'PlayerMessage', 'Sections', 'Compare', 'Channels']) this.el(id).hidden = true;
    this.el('Match').checked = false;
    this.el('Details').open = false;
    if (!wasActive) {
      this.onActiveChange(true);
      this.dialog.showModal();
    }
    this.dialog.scrollTop = this.el('Content').scrollTop = 0;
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
      const channel = source.channel ?? source.reviewed?.channel;
      const prepared = channel == null || channel === source.prepared?.channel ? source.prepared : null;
      let pcm;
      const result = prepared ?? await reviewAudio(source.blob, {
        settings: source.reviewSettings, signal, duration,
        channel, onChannelAudio: data => { pcm = data; },
        onProgress: percent => {
          if (!signal.aborted) this.el('Progress').value = percent;
        },
      });
      if (signal.aborted) return;
      if (result.channelChoice && !pcm) pcm = await sectionAudio(source.blob, result, signal);
      if (signal.aborted) return;
      if (this.reference && this.reference.id === source.id && this.reference.channel !== result.channel) {
        this.clearReference();
      }
      this.pcm = pcm ?? null;
      this.sourceBlob = source.blob;
      this.whole = this.result = result;
      if (result.channelChoice) {
        // Whole, excerpt and pinned playback must all match the measured
        // voice even if another person is louder on a different channel.
        this.releaseAudio();
        this.url = this.urls.create(this.playbackFor(result), 'review');
        this.audio.src = this.url;
        this.el('Channel').replaceChildren(...Array.from({ length: result.channels }, (_, i) =>
          new Option(String(i + 1), String(i + 1))));
        this.el('Channel').value = String(result.channel);
        this.el('UseChannel').disabled = true;
        this.el('Channels').hidden = false;
      }
      this.el('Start').value = '0.00';
      this.el('End').value = this.el('Start').max = this.el('End').max = (Math.ceil(result.duration * 100) / 100).toFixed(2);
      this.toggleEditor(false);
      this.isPitch = true;
      this.render();
      this.onResult?.(this.current.id, result);
      if (source.channel && result.channelChoice) this.el('Play').focus();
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

  playbackFor(result) {
    if (result.toSec) return playbackWav(this.pcm, result.fromSec, result.toSec);
    return result.channelChoice ? playbackWav(this.pcm, 0, result.duration) : this.sourceBlob;
  }

  displaySection(result) {
    const clip = this.playbackFor(result);
    this.releaseAudio();
    this.result = result;
    this.url = this.urls.create(clip, 'review');
    this.audio.src = this.url;
    this.el('Match').checked = this.el('Loop').checked = this.audio.loop = false;
    this.el('PlayerMessage').hidden = true;
    this.toggleEditor(false);
    this.render();
    this.dialog.scrollTop = this.el('Content').scrollTop = 0;
    this.el('Play').focus();
  }

  render() {
    const r = this.result;
    const selected = r !== this.whole;
    this.el('Sections').hidden = this.whole.duration <= 0.25 || !this.whole.evidence;
    this.el('Focus').hidden = selected;
    this.el('Whole').hidden = this.el('LoopLabel').hidden = !selected;
    const extent = selected ? 'Section ' + interval(r) : formatTime(r.duration) + ' total';
    this.el('Status').textContent = extent + ' · ' + seconds(r.voicedSec) + ' pitched';
    this.el('Results').hidden = false;
    this.el('Pitch').textContent = r.pitch ? Hz(r.pitch.medianHz) : '—';
    this.el('PitchRange').textContent = r.pitch ? range(r.pitch) : 'No clear pitch';
    this.el('Spacing').textContent = positionWord(r.resonance?.control);
    this.el('SpacingRange').textContent = r.resonance ? meterRange(r.span) : 'Too little evidence';
    this.el('PitchTab').disabled = !r.pitch;
    this.el('SpacingTab').disabled = !r.resonance;
    this.el('Player').hidden = false;
    this.el('Seek').max = r.duration;
    this.el('Notes').hidden = false;
    const interruption = this.current.interrupted ? 'Stopped early. Listen to the saved part before comparing. ' : '';
    this.el('Guidance').textContent = interruption + recordingGuidance(r);
    this.el('Support').textContent = seconds(r.supportedSec) + ' of ' + seconds(r.voicedSec)
      + ' pitched audio supported a formant estimate (' + Math.round(100 * r.coverage) + '%).'
      + (r.clippedSec ? ' Overloaded windows skipped · ' + seconds(r.clippedSec) + '.' : '');
    this.el('Scale').hidden = !r.resonance;
    this.el('Scale').textContent = r.resonance ? recordedNumbers(r) +
      ' Lower, Middle and Upper refer to thirds of the meter. Live smoothing can give a different result.' : '';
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
    const canSelect = scope === 'same' && !!otherSection(ref, this.whole.duration);
    this.el('OtherSection').hidden = !canSelect;
    if (this.whole.channelChoice) {
      this.el('ChannelNote').textContent = 'Review plays and measures channel ' + this.whole.channel +
        '. Listen for your voice before comparing.' + (ref?.id === current.id
          ? ' Switching channels clears this recording’s reference.' : this.result.toSec
            ? ' Switching channels returns to the whole recording.' : '');
    }
    const label = (ref?.toSec ? 'Reference ' + interval(ref) : 'Reference')
      + (ref?.channelChoice ? ' · Channel ' + ref.channel : '');
    this.el('ReferenceNote').textContent = !ref ? 'Keep these measurements in this tab to compare with another take or section.'
      : scope === 'same' ? label + ' set. ' + (ref.toSec
        ? canSelect ? 'Pick a separate section of this recording or try another take.'
          : 'Try another recording or set a shorter reference.'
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
    if (compare && ref.id !== current.id && !mismatch) {
      this.el('ReferenceNote').textContent += ' Use the same recorder and file type when you can. Compression can change spacing readings.';
    }
    this.el('MatchLabel').hidden = !compare || !!mismatch;
    const show = compare && (mismatch || this.el('Match').checked);
    this.el('HoldLabel').hidden = this.el('HoldHint').hidden = !show || !!mismatch;
    if (!show || mismatch) this.el('Hold').checked = false;
    const hold = this.el('Hold').checked ? compareHeldVowels(ref, this.result, current.phrase) : null;
    this.el('Difference').hidden = !show;
    this.el('Difference').textContent = show ? hold?.message ?? compareTakes(ref, this.result, current.phrase) : '';
    this.el('HoldDetails').hidden = !hold?.details;
    if (!hold?.details) this.el('HoldDetails').open = false;
    showMeasurements(this.el('HoldValues'), hold?.rows || []);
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
      if (clip) this.referencePlayer.play(clip, ref.toSec || ref.channelChoice ? ref : null);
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
    time = Math.max(0, Math.min(this.result.duration, time));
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
    this.el('Match').checked = this.el('Hold').checked = false;
    this.el('HoldDetails').open = false;
    this.el('HoldValues').textContent = '';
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
    this.el('Match').checked = this.el('Hold').checked = false;
    this.el('HoldDetails').open = false;
    this.el('Start').value = this.el('End').value = '';
    this.el('Start').removeAttribute('max');
    this.el('End').removeAttribute('max');
    this.el('Seek').max = 1;
    this.el('Seek').value = 0;
    this.el('SectionMessage').textContent = '';
    this.el('Channel').replaceChildren();
    this.el('ChannelNote').textContent = '';
    this.el('Channels').hidden = true;
    this.el('Canvas').width = 0;
    for (const id of ['Name', 'Pitch', 'PitchRange', 'Spacing', 'SpacingRange', 'Status',
      'Support', 'Scale', 'ReferenceNote', 'Difference', 'HoldValues', 'Time', 'Value', 'Guidance']) {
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
    if (this.opener?.isConnected) this.opener.focus({preventScroll:true});
    this.opener = null;
  }
}
