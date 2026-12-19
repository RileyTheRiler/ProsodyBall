import { RECORDING_LIMITS, retainedAudioBytes } from './recording-lifecycle.js';
import { meterRange, positionWord } from './resonance-display.js';

const byId = id => document.getElementById(id);
const text = (tag, className, textContent) => Object.assign(document.createElement(tag), { className, textContent });
const hz = x => Math.round(x).toLocaleString() + ' Hz';

// Keep only aggregate values with the clip. The review worker owns its
// waveform and the active review owns the two full-resolution tracks.
export function clipSummary(result) {
  return {
    pitch: result.pitch?.medianHz ?? null,
    spacing: result.resonance?.spacingHz ?? null,
    ...(result.channelChoice ? { channel: result.channel } : {}),
    ...(Number.isFinite(result.resonance?.control)
      ? { position: result.resonance.control, range: meterRange(result.span) } : {}),
    coverage: result.coverage,
    duration: result.duration,
  };
}

export function clipReadout(clip) {
  if (clip.interrupted && !clip.reviewed) return 'Stopped early. Listen to the saved part before comparing.';
  return (clip.interrupted ? 'Stopped early · ' : '') + clipMeasurements(clip);
}

function clipMeasurements(clip) {
  const r = clip.reviewed;
  if (r) {
    const prefix = r.channel ? 'Channel ' + r.channel + ' · ' : '';
    if (!r.pitch) return prefix + 'Review found too little clear pitch.';
    if (Number.isFinite(r.position)) {
      return prefix + 'Median pitch ' + hz(r.pitch) + ' · Resonance ' + positionWord(r.position) +
        ' · ' + r.range + ' · ' + Math.round(100 * r.coverage) + '% coverage';
    }
    return prefix + 'Median pitch ' + hz(r.pitch) + (r.spacing
      ? ' · Spacing ' + hz(r.spacing) + ' (' + Math.round(100 * r.coverage) + '% coverage)'
      : ' · No spacing estimate');
  }
  if (clip.liveAnalysisGap) return 'Live readings had a gap. Choose Review to measure the recording.';
  const m = clip.metrics;
  if (!m?.pitchAvgHz) return 'No clear live pitch. Try Review.';
  // Live snapshots are for orientation only. A match and comparable evidence
  // need explicit confirmation in recording review.
  const voiced = Math.round(m.voicedRatio * m.sampleCount);
  const enough = Number.isFinite(m.resonanceAvg) && m.resonanceSamples >= 8 && m.resonanceSamples >= 0.12 * voiced;
  if (clip.reviewSettings?.span) {
    return 'Live averages · ' + hz(m.pitchAvgHz) + ' pitch · Resonance ' +
      (enough ? positionWord(m.resonanceAvg) + ' · ' + meterRange(clip.reviewSettings.span) : '—');
  }
  const resonance = enough ? Math.round(100 * m.resonanceAvg) + '%' : '—';
  return 'Live averages · ' + hz(m.pitchAvgHz) + ' pitch · ' + resonance + ' resonance';
}

export class ClipList {
  constructor(game) {
    this.game = game;
    this.panel = byId('recordingsDrawer');
    this.trigger = byId('recordingsBtn');
    this.list = byId('recordingsList');
    this.closeBtn = byId('closeClipsBtn');
    this.clearBtn = byId('clearAllRecs');
    this.dialog = byId('deleteClipDialog');
    this.rows = [];
    this.closeBtn.addEventListener('click', () => this.close());
    this.clearBtn.addEventListener('click', () => this.confirm(null));
    byId('keepClipBtn').addEventListener('click', () => this.dialog.close());
    byId('deleteClipBtn').addEventListener('click', () => {
      const target = this.pending;
      this.dialog.close();
      if (!target) return;
      const { clip, index } = target;
      if (clip) {
        const current = game.recordings.indexOf(clip);
        if (current < 0) return;
        game.deleteRecording(current);
      } else {
        // Keep takes added after the confirmation was opened.
        if (target.count !== game.recordings.length) return;
        game.clearAllRecordings();
      }
      (this.rows[index]?.review ?? this.rows.at(-1)?.review ?? this.closeBtn).focus();
    });
    this.dialog.addEventListener('close', () => {
      if (!this.dialog.open) {
        this.pending = null;
        byId('deleteClipLabel').textContent = '';
      }
    });
    this.dialog.addEventListener('click', e => e.stopPropagation());
    // A row can disappear during its click. Don't pass that stale event to
    // the page's outside-click handler.
    this.panel.addEventListener('click', e => e.stopPropagation());
    document.addEventListener('focusin', e => {
      if (!this.panel.classList.contains('show') || this.panel.contains(e.target) ||
          this.trigger.contains(e.target) || this.dialog.open || game.review?.active) return;
      this.close(false);
    });
    this.render();
  }

  open() {
    this.render();
    this.list.scrollTop = 0;
    this.panel.classList.add('show');
    this.trigger.setAttribute('aria-expanded', 'true');
    this.closeBtn.focus({ preventScroll: true });
  }

  close(restore = true) {
    this.panel.classList.remove('show');
    this.trigger.setAttribute('aria-expanded', 'false');
    if (restore) this.trigger.focus({ preventScroll: true });
  }

  confirm(clip) {
    const count = this.game.recordings.length;
    if (!count || this.dialog.open) return;
    this.pending = { clip, count, index: this.game.recordings.indexOf(clip) };
    const all = !clip && count > 1;
    byId('deleteClipTitle').textContent = all ? 'Delete all ' + count + ' clips?' : 'Delete this clip?';
    byId('deleteClipBtn').textContent = all ? 'Delete all' : 'Delete clip';
    byId('deleteClipLabel').textContent = clip?.phrase || clip?.timestamp || '';
    this.dialog.showModal();
  }

  // Refresh only the measurements. Replacing the list after closing
  // Review would throw away keyboard focus and the current scroll position.
  reviewed(id, result) {
    const clip = this.game.recordings.find(c => c.id === id);
    if (!clip) return;
    clip.reviewed = clipSummary(result);
    this.update();
  }

  update() {
    const game = this.game;
    const busy = game.isRecording || !!game._recordingFinalizePromise;
    byId('clipsBusy').hidden = !busy;
    for (const row of this.rows) {
      const { clip, metric, meta, play, review, pin, index } = row;
      const playing = game.currentPlayback?.recordingId === clip.id;
      metric.textContent = clipReadout(clip);
      const duration = clip.reviewed?.duration ?? clip.duration;
      meta.textContent = (duration < 10 ? duration.toFixed(1) + ' s' : game.formatDuration(duration)) + ' · ' + clip.timestamp;
      play.disabled = review.disabled = busy;
      play.textContent = playing ? 'Stop' : 'Play';
      play.setAttribute('aria-label', play.textContent + ' clip ' + (index + 1));
      play.classList.toggle('playing', playing);
      pin.hidden = game.review?.reference?.id !== clip.id;
    }
  }

  render() {
    const game = this.game;
    const count = game.recordings.length;
    byId('recBadge').textContent = count;
    this.trigger.setAttribute('aria-label', 'Clips ' + count + ' saved in this tab');
    this.trigger.classList.toggle('visible', count > 0);
    this.clearBtn.hidden = count < 2;
    byId('summaryReviewBtn').hidden = !game.recordings.some(clip => clip.sessionId === game.session.startTimeId);
    byId('recsEmpty').hidden = !!count;
    const mib = retainedAudioBytes(game.recordings) / 1048576;
    const used = mib > 0 && mib < 0.1 ? '<0.1' : String(Math.round(mib * 10) / 10);
    byId('clipStorage').textContent = count + ' of ' + RECORDING_LIMITS.maxSavedRecordings + ' clips · '
      + used + ' of '
      + RECORDING_LIMITS.maxRetainedAudioBytes / 1048576 + ' MiB';
    const fragment = document.createDocumentFragment();
    this.rows.length = 0;
    for (let i = count - 1; i >= 0; i--) {
      const clip = game.recordings[i];
      const item = document.createElement('article');
      item.className = 'rec-item';
      const heading = document.createElement('header');
      const title = text('h3', 'rec-item-name', 'Clip ' + (i + 1));
      const pin = text('span', 'clip-reference', 'Reference');
      const meta = text('p', 'rec-item-meta', '');
      heading.append(title, pin, meta);
      item.append(heading);
      if (clip.phrase) {
        const phrase = text('p', 'rec-phrase', clip.phrase);
        phrase.dir = 'auto';
        item.append(phrase);
      }
      const metric = text('p', 'rec-item-metrics', '');
      const progress = text('div', 'rec-progress', '');
      const fill = text('div', 'rec-progress-fill', '');
      fill.id = 'rec-progress-' + i;
      progress.append(fill);
      const actions = text('div', 'rec-item-actions', '');
      const button = (action, label, activate) => {
        const b = text('button', 'rec-btn', label);
        b.type = 'button';
        b.setAttribute('aria-label', label + ' clip ' + (i + 1));
        b.dataset.action = action;
        b.dataset.index = i;
        b.addEventListener('click', () => {
          const index = game.recordings.indexOf(clip);
          if (index >= 0) activate(index);
        });
        actions.append(b);
        return b;
      };
      const review = button('review', 'Review', () => game._reviewClip(clip));
      const play = button('play', 'Play', index => {
        if (game.currentPlayback?.recordingId === clip.id) game.stopPlayback();
        else game.playRecording(index);
      });
      play.id = 'rec-play-' + i;
      button('download', 'Download', index => game.downloadRecording(index));
      button('delete', 'Delete', () => this.confirm(clip));
      this.rows[i] = { clip, index: i, metric, meta, play, review, pin };
      item.append(metric, progress, actions);
      fragment.append(item);
    }
    byId('clipItems').replaceChildren(fragment);
    this.update();
  }
}
