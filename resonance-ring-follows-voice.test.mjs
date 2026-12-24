// The ring's scale follows a brighter vocal tract instead of under-reporting it.
//
// The shown resonance (formantScaleHz → resonanceAbsolute → the ring) is fitted from LPC formants.
// With the analysis ceiling fixed at 5.5 kHz and fixed limits on poles (5 kHz), F3 (4.5 kHz) and
// F4 (4.8 kHz), a voice whose formants all rise was under-reported: Praat's "Change gender" +16%
// moved the ring only ~7% on LibriSpeech sentences. The ring now has its own formant pass whose
// ceiling follows the pooled scale and whose limits scale with that ceiling; vowel naming keeps the
// fixed pass. This test plays the Rainbow passage as if spoken by a shorter vocal tract (resampled
// so every frequency rises by the factor), twice so the pool has settled, and scores the second
// pass. Before the change ×1.16 read 1.086 and ×1.32 read 1.160; with it 1.105 and 1.200.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { MockAudioContext } from './tools/run-eval-harness.mjs'; // eslint-disable-line no-unused-vars
import { resample } from './tools/real-audio-benchmark.mjs';
import wav from 'node-wav';

const { VoiceAnalyzer } = await import('./app.js');

const SR = 44100, W = 4096, HOP = 735, DT = HOP / SR;
const rainbow = wav.decode(fs.readFileSync(new URL('./fixtures/audio-eval/rainbow_passage.wav', import.meta.url)));

async function settledScale(factor) {
  const once = resample(rainbow.channelData[0], rainbow.sampleRate * factor, SR);
  const x = new Float32Array(2 * once.length);
  x.set(once); x.set(once, once.length);
  const a = new VoiceAnalyzer();
  await a.start(null, { deviceId: 'mock' });
  a.audioCtx.sampleRate = SR;
  a.isCalibrated = true; a.noiseFloor = 0.005; a.hfNoiseFloor = 0.001; a.micTiltBaselineDb = 0;
  a.resonanceMethod = 'lpc';
  const v = [];
  for (let i = 0; i + W <= x.length; i += HOP) {
    a.audioCtx._currentChunk = x.subarray(i, i + W);
    a.update(DT);
    if (i > x.length / 2 && a.formantScaleHz > 0) v.push(a.formantScaleHz);
  }
  v.sort((p, q) => p - q);
  return v[v.length >> 1];
}

test('a uniformly brighter voice moves the ring by most of the shift', async () => {
  const base = await settledScale(1);
  const up16 = (await settledScale(1.16)) / base;
  const up32 = (await settledScale(1.32)) / base;
  assert.ok(up16 >= 1.095, `+16% formant shift read as ×${up16.toFixed(3)} (fixed ceiling read ×1.086)`);
  assert.ok(up32 >= 1.18, `+32% formant shift read as ×${up32.toFixed(3)} (fixed ceiling read ×1.160)`);
});
