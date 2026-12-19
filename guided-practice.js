import { PRACTICE_PHRASES, practicePrompt, practiceTipForGoal, phraseFeedback } from './phrase-coach.js';
import { localFeedbackVoice, buildPhraseSpeechSummary } from './speech-feedback.js';
import { reviewAudio } from './recording-review-client.js';
import { meterRange, positionWord, recordedNumbers } from './resonance-display.js';
import { AXIS, drawTrack } from './recording-review.js';

const el = id => document.getElementById('practice' + id);
const hz = x => Number.isFinite(x) ? Math.round(x).toLocaleString() + ' Hz' : '—';

// Own a single analysis while the take is on screen. Changing exercises,
// retrying, ending the session and deletion all retire the same work.
export class GuidedPracticeView {
  constructor(game) {
    this.game = game;
    this.app = document.getElementById('app');
    this.panel = el('Panel');
    this.controller = null;
    this.result = this.feedback = this.clip = this.key = null;
    for (const [index, prompt] of PRACTICE_PHRASES.entries()) {
      el('Options').add(new Option((index + 1) + '. ' + prompt.label, index));
    }
    el('Options').add(new Option('Your own phrase', 'custom'));
    el('Options').addEventListener('change', e => {
      if (e.target.value === 'custom') el('Custom').focus();
      else this.select(+e.target.value);
    });
    el('UseBtn').addEventListener('click', () => {
      const text = el('Custom').value.trim();
      if (text) this.select(game.practice.index, text);
      else el('Custom').focus();
    });
    el('Custom').addEventListener('input', () => {
      el('UseBtn').disabled = !el('Custom').value.trim();
    });
    el('ChooseBtn').addEventListener('click', () => {
      if (game.isRecording || game.practice.saving) return;
      game.practice.stage = game.practice.stage === 'choose' ? 'prompt' : 'choose';
      this.game._renderPractice();
    });
    el('ChangeGoalBtn').addEventListener('click', () => {
      game.practice.stage = 'goal';
      this.game._renderPractice();
    });
    el('SpeakBtn').addEventListener('click', () => {
      if (game.currentSpeech) game.stopSpeech();
      else game.speakPhraseSummary(buildPhraseSpeechSummary(this));
    });
    // Ask for local voices once at setup. Some browsers fill this list later.
    localFeedbackVoice(window.speechSynthesis);
    window.speechSynthesis?.addEventListener?.('voiceschanged', () => this.updateSpeech());
    if (typeof ResizeObserver === 'function') {
      this.observer = new ResizeObserver(() => this.plot());
      this.observer.observe(el('Canvas'));
    } else {
      window.addEventListener('resize', () => this.plot());
    }
  }

  select(index, custom = '') {
    const state = this.game.practice;
    if (!state.active || this.game.isRecording || state.saving) return;
    Object.assign(state, { index, custom, notice: null, stage: 'prompt' });
    this.game._renderPractice();
  }

  clear() {
    this.controller?.abort();
    this.result = this.feedback = this.clip = this.controller = null;
    el('Cursor').hidden = true;
    el('Facts').hidden = true;
    el('Takeaway').textContent = '';
    el('Numbers').hidden = true;
    el('Numbers').open = false;
    for (const id of ['Pitch', 'Spacing', 'Support', 'Caption', 'Measurements']) el(id).textContent = '';
    const canvas = el('Canvas');
    canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
  }

  close() {
    this.clear();
    this.key = null;
    this.app.classList.remove('in-practice', 'practice-page');
    this.panel.classList.remove('show');
    el('Custom').value = '';
    el('Phrase').textContent = '';
    el('Btn').setAttribute('aria-expanded', 'false');
    el('Btn').focus({ preventScroll: true });
  }

  render() {
    const game = this.game, state = game.practice;
    if (!state.active) return;
    const { stage, index, takeId, custom, saving } = state;
    const goal = stage === 'goal', choosing = stage === 'choose';
    const results = stage === 'results', prompt = stage === 'prompt';
    const busy = game.isRecording || saving;
    const def = practicePrompt(state);
    const key = [stage, index, takeId, custom].join('|');
    const changed = key !== this.key;
    this.key = key;
    this.panel.dataset.stage = stage;
    this.panel.classList.add('show');
    this.app.classList.add('in-practice');
    this.app.classList.toggle('practice-page', !prompt);
    el('Btn').setAttribute('aria-expanded', 'true');
    el('GoalChoice').hidden = !goal;
    el('Chooser').hidden = !choosing;
    el('Results').hidden = !results;
    el('ChooseBtn').hidden = !choosing && !prompt;
    el('ChooseBtn').textContent = choosing ? 'Back to exercise' : 'Exercises';
    el('ChooseBtn').disabled = !!busy;
    el('SkipBtn').hidden = !prompt || !!custom;
    el('SkipBtn').disabled = !!busy;
    const last = !!custom || index + 1 === PRACTICE_PHRASES.length;
    el('SkipBtn').textContent = last ? 'Finish' : 'Skip';
    el('RetryBtn').hidden = !results;
    el('NextBtn').hidden = !results;
    el('NextBtn').textContent = last ? 'Finish' : 'Next exercise';
    el('RecordBtn').hidden = !prompt;
    el('RecordBtn').disabled = !!saving;
    el('RecordBtn').classList.toggle('recording', game.isRecording);
    el('RecordBtn').textContent = saving ? 'Saving…' : game.isRecording ? 'Done' : 'Record';
    const prefix = custom ? '' : (index + 1) + ' / ' + PRACTICE_PHRASES.length + ' · ';
    el('Progress').textContent = goal || choosing ? 'Practice · Mic open'
      : results ? 'Take saved · Mic open' : prefix + def.label;
    el('Phrase').setAttribute('aria-describedby', results ? 'practiceTakeaway' : 'practiceHint');
    el('Phrase').textContent = goal ? 'Choose a resonance prompt' : choosing ? 'What would you like to try?' : def.text;
    el('Hint').hidden = results || choosing;
    const hint = goal ? 'This changes one listening exercise. You can switch at any time.'
      : saving ? 'Saving this take…' : game.isRecording ? 'Recording. Press Done when you finish.'
        : state.notice || practiceTipForGoal(def, game.goalMode);
    if (el('Hint').textContent !== hint) el('Hint').textContent = hint;
    if (results) {
      const clip = game.recordings.find(rec => rec.id === takeId);
      if (clip && clip !== this.clip) this.analyze(clip, def);
      el('PlayBtn').textContent = game.currentPlayback?.recordingId === takeId ? 'Stop playback' : 'Play take';
      this.updateSpeech();
    } else if (this.clip) {
      this.clear();
    }
    if (changed) {
      if (choosing) {
        el('Options').value = custom ? 'custom' : String(index);
        el('Custom').value = custom || '';
        el('UseBtn').disabled = !custom;
      }
      el('Body').scrollTop = 0;
      this.panel.scrollTop = 0;
      el('Phrase').focus({ preventScroll: true });
    }
  }

  async analyze(clip, def = practicePrompt(this.game.practice), prepared) {
    this.clear();
    this.clip = clip;
    const { signal } = this.controller = new AbortController();
    el('Takeaway').textContent = 'Checking the recorded audio on this device…';
    el('ReviewBtn').disabled = true;
    try {
      const r = prepared ?? await reviewAudio(clip.blob, { settings: clip.reviewSettings, duration: clip.duration,
        channel: clip.reviewed?.channel, signal });
      if (signal.aborted) return;
      const feedback = phraseFeedback(r, def);
      this.feedback = feedback;
      this.result = r;
      this.game.clips?.reviewed(clip.id, r);
      el('Takeaway').textContent = feedback.takeaway;
      el('Facts').hidden = !r.pitch;
      if (!r.pitch) return;
      el('Pitch').textContent = hz(r.pitch.medianHz);
      el('Spacing').textContent = positionWord(r.resonance?.control);
      const measurements = recordedNumbers(r);
      el('Measurements').textContent = measurements;
      el('Numbers').hidden = !measurements;
      const spacing = r.resonance
        ? meterRange(r.span) + ' · Resonance available for ' + Math.round(100 * r.coverage) + '% of pitched audio.'
        : 'Too little clear vowel sound to estimate spacing.';
      el('Support').textContent = (r.channelChoice ? 'Channel ' + r.channel + ' in Review. ' : '')
        + r.voicedSec.toFixed(1) + ' s pitched. ' + spacing;
      el('Caption').textContent = 'Pitch in Hz' + (Number.isFinite(feedback.movement)
        ? ' · ' + feedback.movement.toFixed(1) + ' semitones across the middle 80%' : '')
        + (feedback.endingText && !feedback.takeaway.includes(feedback.endingText) ? '. ' + feedback.endingText : '');
      this.plot();
    } catch {
      if (!signal.aborted) el('Takeaway').textContent = 'Your clip was saved. The browser could not analyze it. Listen back or try another recording.';
    } finally {
      if (!signal.aborted) {
        el('ReviewBtn').disabled = false;
        this.updateSpeech();
      }
    }
  }

  plot() {
    if (this.result?.pitch) drawTrack(el('Canvas'), this.result.pitchTrack, this.result, true);
  }

  playback(time) {
    const cursor = el('Cursor');
    cursor.hidden = !this.result?.pitch || time == null;
    if (!cursor.hidden) {
      const ratio = Math.min(1, Math.max(0, time / this.result.duration));
      cursor.style.left = 'calc(' + ratio * 100 + '% + ' + AXIS * (1 - ratio) + 'px)';
    }
  }

  updateSpeech() {
    const btn = el('SpeakBtn');
    btn.hidden = !this.feedback || !localFeedbackVoice(window.speechSynthesis) || !window.SpeechSynthesisUtterance;
    btn.textContent = this.game.currentSpeech ? 'Stop speaking' : 'Hear feedback';
  }
}
