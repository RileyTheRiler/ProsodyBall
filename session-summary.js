import { RESONANCE_POPULATION_SPAN } from './resonance-metric.js';
import { positionWord } from './resonance-display.js';

// Each admitted sample-clock measurement has the same duration. Counting
// rounded hertz keeps the full distribution in constant space, even after
// the live charts have rolled over.
export class PitchDistribution {
  constructor() {
    this.counts = new Uint32Array(601);
    this.total = 0;
  }
  add(hz) {
    if (!Number.isFinite(hz) || hz < 50 || hz > 600) return;
    this.counts[Math.round(hz)]++;
    this.total++;
  }
  quantile(fraction) {
    if (!this.total) return null;
    let rank = Math.round(fraction * (this.total - 1));
    for (let i = 50; i < this.counts.length; i++) {
      rank -= this.counts[i];
      if (rank < 0) return i;
    }
    return null;
  }
  groups() {
    if (!this.total) return [];
    const low = this.quantile(0);
    const high = this.quantile(1);
    const width = [5, 10, 20, 25, 50].find(w => high - low < 24 * w);
    const start = Math.max(50, Math.floor(low / width) * width - width);
    const end = Math.min(601, Math.ceil((high + 1) / width) * width + width);
    const groups = [];
    for (let i = start; i < end; i += width) {
      let n = 0;
      const last = Math.min(i + width - 1, 600);
      for (let j = i; j <= last; j++) n += this.counts[j];
      groups.push({ low: i, high: last, count: n, fraction: n / this.total });
    }
    return groups;
  }
}

const hz = value => Math.round(value).toLocaleString() + ' Hz';
const percent = fraction => Math.round(fraction * 100) + '%';

export function liveSummary(sess) {
  const stats = [];
  const lowTone = !sess.fromFile && sess.roomHasLowTone && !sess.roomSpeechSuspected
    ? 'A steady low tone may affect pitch. In a quieter spot, open Settings and choose “Check room sound”.' : '';
  // A few pitched frames can be a click or the tail of a sound.
  if (sess.prosodySeconds < 0.16 || !sess.pitchCount || !sess.pitches?.total) {
    const note = sess.fromFile
      ? 'Too little clear pitch in this file. Try Review a recording with a longer sample of one voice.'
      : sess.roomSpeechSuspected
        ? 'Too little clear pitch. The room check heard talking. Try a fresh room check in quiet from Settings.'
        : 'Too little clear pitch. Check your microphone in Settings, then try a steady vowel in a quiet room.';
    return { stats, note: lowTone ? 'Too little clear pitch. ' + lowTone : note, groups: [] };
  }
  const p = sess.pitches;
  const q10 = p.quantile(0.1), q90 = p.quantile(0.9);
  stats.push(
    { value: hz(p.quantile(0.5)), label: 'Median pitch' },
    { value: q10 === q90 ? hz(q10) : q10 + '–' + q90 + ' Hz', label: 'Middle 80% of pitch' },
  );
  const coverage = sess.resonanceCount / (sess.resonanceCount + sess.resonanceSuppressedCount || 1);
  const enough = sess.resonanceWeight > 0 && sess.resonanceCount >= 8 && coverage >= 0.12;
  const personal = sess.resonanceSpanId && sess.resonanceSpanId !== RESONANCE_POPULATION_SPAN.spanId;
  stats.push(
    { value: enough ? percent(sess.resonanceSum / sess.resonanceWeight) : '—', label: 'Resonance · ' + (personal ? 'personal' : 'default') },
    { value: enough && sess.spacingWeight > 0 ? hz(sess.spacingSum / sess.spacingWeight) : '—', label: 'Mean formant spacing' },
  );
  const scope = sess.spanChanged ? ' since the range changed' : '';
  const share = 'Live resonance was available for ' + percent(coverage) + ' of pitched frames' + scope + '.';
  const note = !enough ? share + ' For a clearer reading, record a comfortable, steady vowel.'
    : share + (coverage < 0.35 ? ' Limited evidence. Repeat the same vowel in quiet before comparing.'
      : ' Compare recordings of the same words at a similar pitch.');
  const position = positionWord(enough ? sess.resonanceSum / sess.resonanceWeight : null);
  return { stats, position, note: lowTone ? share + ' ' + lowTone : note, groups: p.total >= 30 ? p.groups() : [] };
}

function drawDistribution(groups) {
  const chart = document.getElementById('summaryDistribution');
  chart.hidden = !groups.length;
  if (!groups.length) return;
  const bars = document.getElementById('summaryBars');
  const peak = groups.reduce((a, b) => a.count >= b.count ? a : b);
  const range = g => g.low === g.high ? hz(g.low) : g.low + '–' + g.high + ' Hz';
  const frag = document.createDocumentFragment();
  for (const bin of groups) {
    const bar = document.createElement('span');
    bar.style.height = (100 * bin.count / peak.count) + '%';
    bar.title = range(bin) + ' · ' + percent(bin.fraction);
    frag.append(bar);
  }
  bars.replaceChildren(frag);
  document.getElementById('summaryLow').textContent = hz(groups[0].low);
  document.getElementById('summaryHigh').textContent = hz(groups.at(-1).high);
  document.getElementById('summaryPeak').textContent = 'Most frequent band · ' + range(peak)
    + ' (' + percent(peak.fraction) + ')';
}

export function renderSummary(sess, hasClip) {
  const { stats, position, note, groups } = liveSummary(sess);
  document.getElementById('summaryReviewBtn').hidden = !hasClip;
  const mins = Math.floor(sess.duration / 60), secs = Math.floor(sess.duration % 60);
  const duration = sess.duration < 10 ? sess.duration.toFixed(1) + ' s' : (mins ? mins + ' min ' : '') + secs + ' s';
  document.getElementById('summaryTitle').textContent = sess.fromFile ? 'File playback summary' : 'Practice summary';
  document.getElementById('summaryDuration').textContent = duration + ' total'
    + (stats.length ? ' · ' + sess.prosodySeconds.toFixed(1) + ' s pitched' : '');
  const grid = document.getElementById('summaryGrid');
  grid.textContent = '';
  grid.hidden = !stats.length;
  const fragment = document.createDocumentFragment();
  const mainStats = stats.slice(0, 2);
  if (position) mainStats.push({ label: stats[2].label + ' range', value: position });
  const details = document.getElementById('summaryNumbers');
  details.hidden = !position || position === '—';
  details.open = false;
  document.getElementById('summaryMeasurements').textContent = details.hidden ? '' :
    'Mean position ' + stats[2].value + ' along the meter.' +
    (stats[3].value === '—' ? '' : ' Mean formant spacing ' + stats[3].value + '.') +
    ' Lower, Middle and Upper refer to thirds of this range.';
  for (const s of mainStats) {
    const item = document.createElement('div');
    const value = document.createElement('dd');
    const label = document.createElement('dt');
    value.textContent = s.value;
    label.textContent = s.label;
    item.append(label, value);
    fragment.append(item);
  }
  grid.append(fragment);
  document.getElementById('summaryNote').textContent = note;
  drawDistribution(groups);
  const overlay = document.getElementById('summaryOverlay');
  overlay.classList.add('show');
  overlay.scrollTop = 0;
  document.getElementById('summaryTitle').focus?.({ preventScroll: true });
}
