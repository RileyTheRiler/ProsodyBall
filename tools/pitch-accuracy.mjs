import { synthVowel } from './synth-vowel.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import wav from 'node-wav';
import { runEval } from './run-eval-harness.mjs';
import { VoiceAnalyzer } from '../app.js';
import { estimatePitchYin } from '../pitch-estimator.js';

const cents = (p, hz) => Math.abs(1200 * Math.log2(p / hz));
const percentile = (xs, p) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length * p)];
const round = x => Number.isFinite(x) ? +x.toFixed(3) : null;
const check = process.argv.includes('--check');
function analyzer(rate) {
  const a = new VoiceAnalyzer();
  a.audioCtx = { sampleRate: rate };
  a.isCalibrated = true;
  a.noiseFloor = .01;
  return a;
}
function read(a, data) {
  a.timeDomainData = data;
  const hz = a.detectPitch();
  return a.pitchConfidence > 0.35 ? hz : 0;
}
function sweep(sampleRate) {
  const errors = [];
  for (let hz = 80; hz <= 400; hz++) {
    for (const phase of [0, .8, 1.6, 2.4]) {
      const x = Float32Array.from({ length: 4096 }, (_, i) => .3 * Math.sin(2 * Math.PI * hz * i / sampleRate + phase));
      const result = estimatePitchYin(x, { sampleRate });
      errors.push(cents(result.hz, hz));
    }
  }
  console.log(sampleRate, 'sweep', { n: errors.length, over5: errors.filter(e => e > 5).length,
    median: round(percentile(errors, .5)), p95: round(percentile(errors, .95)), max: round(Math.max(...errors)) });
  if (check) assert.ok(Math.max(...errors) < 0.5);
}
function steps(rate) {
  const a = analyzer(rate);
  const out = [];
  const x = Float32Array.from({ length: rate * 2 }, (_, i) => .3 * Math.sin(2 * Math.PI * (i < rate ? 160 : 240) * i / rate));
  for (let n = 0; ; n++) {
    const end = 4096 + Math.round(n * rate / 60);
    if (end > x.length) break;
    const hz = read(a, x.subarray(end - 4096, end));
    if (end >= rate) out.push([end / rate - 1, hz]);
  }
  const delay = out.find(([, hz]) => cents(hz, 240) < 25)?.[0] ?? Infinity;
  console.log(rate, 'step delay ms', round(delay * 1e3));
  if (check) assert.ok(delay <= .065);
}
function speech(sampleRate = 22050, gain = 1, snr = Infinity, gatedRows = null) {
  const file = name => fs.readFileSync(new URL('../fixtures/audio-eval/' + name, import.meta.url));
  const { sampleRate: native, channelData: [source] } = wav.decode(file('rainbow_passage.wav'));
  const rms = Math.sqrt(source.reduce((s, v) => s + v*v, 0) / source.length);
  const noiseRms = rms * gain * 10 ** (-snr / 20);
  let seed = 991;
  const x = Float32Array.from({length: Math.floor(source.length * sampleRate / native)}, (_, i) => {
    const t = i * native / sampleRate, j = Math.floor(t);
    const y = source[j] + (t - j) * ((source[j + 1] ?? source[j]) - source[j]);
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return gain * y + noiseRms * Math.sqrt(12) * (seed / 2 ** 32 - .5);
  });
  const reference = JSON.parse(file('rainbow-pitch.json'));
  const a = analyzer(sampleRate);
  a.pitchRoomFloor = noiseRms;
  const rows = gatedRows ?? [];
  for (let n = 0; !gatedRows; n++) {
    // Preserve the native fixture frame times across resampling.
    const end = Math.round((4096 + Math.round(n * native / 60)) * sampleRate / native);
    if (end > x.length) break;
    rows.push([end / sampleRate, read(a, x.subarray(end - 4096, end))]);
  }
  // Compare at equal latency for both implementations. Also report live-time
  // agreement, where transition lag counts as an error, and a delay scan.
  function compare(delay) {
    let pos = 0, neg = 0, fp = 0;
    const errors = [];
    for (const [t, hz] of rows) {
      const ref = reference[Math.round((t - delay / 1000) * 200)];
      if (ref == null) continue;
      if (ref === 0) { neg++; if (hz) fp++; continue; }
      pos++;
      if (hz) errors.push(cents(hz, ref));
    }
    const correct = errors.filter(e => e <= 50).length;
    return { delay, pos, neg, estimates: errors.length, correct, fp,
      gross: errors.filter(e => e > 300).length, median: round(percentile(errors, .5)),
      f1: round(2 * correct / (pos + errors.length + fp)) };
  }
  const live = compare(0), aligned = compare(25);
  if (gatedRows) {
    console.log('After speech gate', JSON.stringify(live));
    if (check) assert.ok(live.correct >= 190 && live.fp <= 8 && live.gross <= 3);
    return;
  }
  if (sampleRate !== native || gain !== 1 || Number.isFinite(snr)) {
    console.log('Speech stress', sampleRate, gain, snr, JSON.stringify(live));
    if (check) {
      assert.equal(live.pos, 322);
      assert.equal(live.neg, 236);
      assert.ok(live.correct >= (snr === 6 ? 175 : 195) && live.fp <= 8 && live.gross <= 3);
    }
    return;
  }
  const best = Array.from({ length: 51 }, (_, i) => compare(i * 5)).sort((a,b) => b.f1 - a.f1)[0];
  console.log('Praat comparison', JSON.stringify({live, aligned, best}));
  if (check) {
    assert.ok(live.correct >= 200 && live.fp <= 8 && live.gross <= 3);
    assert.ok(aligned.correct >= 210 && aligned.fp <= 10 && aligned.gross <= 3);
    assert.ok(best.delay <= 25 && best.median < 15);
  }
}
for (const rate of [44100, 48000]) {
  if (!process.argv.includes('--quick')) sweep(rate);
  steps(rate);
}
speech();
const gated = [];
await runEval({live: true, onPitch: (t, hz) => gated.push([t, hz])});
speech(22050, 1, Infinity, gated);
for (const rate of [22050, 44100, 48000]) {
  if (rate !== 22050) speech(rate);
  for (const gain of [.5, .25]) speech(rate, gain);
  for (const snr of [12, 6]) speech(rate, 1, snr);
}

// Independent signal classes. A zero reading is a miss on a vowel and the
// intended outcome on aperiodic sound. Count wrong notes separately.
function conditions(rate) {
  const a = analyzer(rate);
  let seed = 8128;
  const noise = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32 - .5) * Math.sqrt(12);
  for (const snr of [Infinity, 12, 6]) {
    let correct = 0, wrong = 0, missed = 0;
    for (const f0 of [65, 83, 110, 157, 201, 258, 320, 401]) {
      for (const formants of [[300,2200,3000],[530,1840,2480],[730,1090,2440],[270,870,2300],[640,1190,2390]]) {
        const a = analyzer(rate);
        const x = synthVowel({ f0, formants, seconds: .42, sampleRate: rate });
        const rms = Math.sqrt(x.reduce((s,v) => s + v*v, 0) / x.length);
        for (let i = 0; i < x.length; i++) x[i] += noise() * rms * 10 ** (-snr / 20);
        for (let n = 0; n < 12; n++) {
          const end = x.length - Math.round(n * rate / 60);
          const hz = read(a, x.subarray(end-4096,end));
          if (!hz) missed++;
          else if (cents(hz, f0) > 50) wrong++;
          else correct++;
        }
      }
    }
    console.log(rate, snr, {correct,wrong,missed});
    if (check) assert.ok(correct >= 475 && wrong <= 3);
  }
  let falseVoice = 0;
  for (let i = 0; i < 100; i++) {
    const x = Float32Array.from({length:4096}, () => noise() * .07);
    if (read(a,x)) falseVoice++;
  }
  console.log(rate, {falseVoice});
  if (check) assert.equal(falseVoice, 0);
}
for (const rate of [22050,44100,48000]) conditions(rate);
