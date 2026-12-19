import { pitchHzToLogPosition } from './dsp-utils.js';
import { measuredPitch, measuredResonance } from './live-feedback.js';
import { canvasScale } from './voice-scene.js';

export const pitchAxis = hz => pitchHzToLogPosition(hz, 50, 600);
const SECONDS = 10;
const SPECTRUM_SECONDS = 5;
const SPECTRUM_HEIGHT = 128;
const SPECTRUM_HZ = 5000;
const SPECTRUM_WIDTH = SPECTRUM_SECONDS * 60;

const charts = {
  pitch: { ticks: [100, 200, 400], unit: ' Hz', color: '#c6a6ff', scale: pitchAxis },
  resonance: { ticks: [0, 50, 100], unit: '%', color: '#ffca89', scale: x => x },
  bounce: { ticks: [0, 50, 100], unit: '%', color: '#ff9eac', scale: x => x },
  tilt: { ticks: [-40, -20, 0], unit: ' dB', color: '#f5a7ca', scale: x => (x + 50) / 70 },
  h1h2: { ticks: [-20, 0, 20], unit: ' dB', color: '#f5a7ca', scale: x => (x + 40) / 80 },
  spectrum: { ticks: [0, 2500, 5000], unit: ' Hz' },
};
for (const key of ['attack', 'rise', 'abrupt']) {
  charts[key] = { ticks: [0, 50, 100], unit: '%', color: '#79ecd4', scale: x => x, dots: true };
}

// Store one small slice of filtered spectral energy per measurement. No raw
// waveform is needed to open the chart later. Empty or clipped windows stay blank.
function energyBins(a) {
  const data = a.frequencyData;
  const sampleRate = a.audioCtx?.sampleRate;
  if (!data?.length || !sampleRate) return null;
  const step = 2 * data.length * SPECTRUM_HZ / (sampleRate * SPECTRUM_HEIGHT);
  const bins = new Uint8ClampedArray(SPECTRUM_HEIGHT);
  for (let row = 0; row < bins.length; row++) {
    const start = Math.floor(row * step);
    const end = Math.min(data.length, Math.max(start + 1, Math.floor((row + 1) * step)));
    let level = -100;
    for (let i = start; i < end; i++) if (data[i] > level) level = data[i];
    bins[row] = (level + 95) * 3;
  }
  return bins;
}

export function sampleHistory(history, a, t) {
  const pitch = measuredPitch(a);
  const resonance = measuredResonance(a);
  const onset = pitch == null ? null : a.onsetMeasurement;
  const tone = pitch != null && a.spectralTiltConfidence > 0.2;
  history.push({
    t, pitch, resonance, epoch: a.resonanceEpoch,
    tilt: tone && a.hasBandBalance ? a.spectralTiltRawDb : null,
    h1h2: tone ? a.harmonicDifferenceDb : null,
    attack: onset,
    rise: onset != null ? a.attackRiseHardness : null,
    abrupt: onset != null ? a.attackAbruptness : null,
    bounce: pitch != null && Number.isFinite(a.metrics.bounce) ? a.metrics.bounce : null,
    spectrum: a.isSpeechFrame && !a.inputClipped ? energyBins(a) : null,
  });
  while (history.length > 640 || history[0].t < t - SECONDS) history.shift();
}

// Ordinary unvoiced frames, gaps without callbacks and changes of scale
// all break the stroke. A genuine zero is a point on the lower edge.
export function chartSegments(history, metric, now) {
  const segments = [];
  let prev = null;
  for (const p of history) {
    if (p.t < now - SECONDS || !Number.isFinite(p[metric])) {
      prev = null;
      continue;
    }
    if (charts[metric].dots || !prev || p.t - prev.t > 0.05 || (metric === 'resonance' && p.epoch !== prev.epoch)) segments.push([]);
    segments.at(-1).push(p);
    prev = p;
  }
  return segments;
}

export function sizeChart(canvas) {
  if (!canvas) return;
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const scale = canvasScale(width, height, window.devicePixelRatio);
  const w = Math.round(width * scale), h = Math.round(height * scale);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  canvas.chartScale = scale;
}

// Rasterize to a small fixed grid and scale once. Avoid reading the full
// high-DPI canvas back to the CPU to shift the chart on each paint.
const heatmap = new Uint8ClampedArray(256 * 4);
for (let i = 0; i < 256; i++) {
  const v = i / 255;
  heatmap.set([12 + 340 * v ** 2, 15 + 230 * v ** 3, 32 + 172 * Math.sin(v * 2.7), 255], i * 4);
}
let raster;
function drawEnergy(history, ctx, now, left, top, width, height) {
  if (!raster) {
    const canvas = document.createElement('canvas');
    canvas.width = SPECTRUM_WIDTH;
    canvas.height = SPECTRUM_HEIGHT;
    const context = canvas.getContext('2d');
    raster = { canvas, context, image: context.createImageData(canvas.width, canvas.height) };
  }
  const { image, canvas, context } = raster;
  const pixels = image.data;
  pixels.fill(0);
  for (const p of history) {
    if (!p.spectrum || p.t < now - SPECTRUM_SECONDS) continue;
    const x = Math.min(canvas.width - 1, Math.floor((p.t + SPECTRUM_SECONDS - now) * 60));
    for (let row = 0; row < canvas.height; row++) {
      const j = 4 * p.spectrum[row];
      const i = 4 * ((canvas.height - row - 1) * canvas.width + x);
      pixels[i] = heatmap[j];
      pixels[i + 1] = heatmap[j + 1];
      pixels[i + 2] = heatmap[j + 2];
      pixels[i + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  ctx.drawImage(canvas, left, top, width, height);
}

export function drawHistory(canvas, history, metric, now) {
  if (!canvas?.width || !canvas.height) return;
  const ctx = canvas.getContext('2d');
  const dpr = canvas.chartScale || 1;
  const w = canvas.width / dpr, h = canvas.height / dpr;
  const { color, ticks, scale, unit } = charts[metric];
  const spectrum = metric === 'spectrum';
  const duration = spectrum ? SPECTRUM_SECONDS : SECONDS;
  const font = h > 170 ? 13 : 11;
  const left = 12 + font * (unit === '%' && metric !== 'resonance' ? 2.6 : 4.3), top = 12;
  const width = w - left - 10, height = h - top - 25;
  if (width < 1 || height < 1) return;
  const Y = v => top + height * (1 - v);
  const X = t => left + width * Math.min(1, (t + duration - now) / duration);
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);
  if (spectrum) drawEnergy(history, ctx, now, left, top, width, height);
  ctx.font = font + 'px "Space Mono", monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = '#ffffff2b';
  ctx.fillStyle = '#b4bad4';
  ctx.lineWidth = 1;
  for (const tick of ticks) {
    const y = Y(spectrum ? tick / SPECTRUM_HZ : unit === '%' ? tick / 100 : scale(tick));
    const label = metric === 'resonance' ? ['Lower', 'Middle', 'Upper'][tick / 50] : tick + unit;
    ctx.fillText(label, left - 6, y);
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(left + width, y);
    ctx.stroke();
  }
  ctx.fillText('Now', left + width, h - 11);
  ctx.textAlign = 'left';
  ctx.fillText('−' + duration + 's', left, h - 11);
  if (!spectrum) {
    const segments = chartSegments(history, metric, now);
    ctx.beginPath();
    ctx.rect(left, top, width, height);
    ctx.clip();
    ctx.strokeStyle = ctx.fillStyle = document.documentElement.classList.contains('colorblind')
      ? (metric === 'resonance' ? '#f2cc4b' : '#d6ecff') : color;
    ctx.lineWidth = 2;
    ctx.lineJoin = ctx.lineCap = 'round';
    for (const points of segments) {
      ctx.beginPath();
      for (const p of points) ctx.lineTo(X(p.t), Y(scale(p[metric])));
      ctx.stroke();
      const last = points.at(-1);
      const live = now - last.t < 0.1 && last === history.at(-1);
      if (live || points.length === 1) {
        ctx.beginPath();
        ctx.arc(X(last.t), Y(scale(last[metric])), live || charts[metric].dots ? 3 : 1.2, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
  }
  ctx.restore();
}
