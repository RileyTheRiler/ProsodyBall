import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import wav from 'node-wav';
import { synthVowel } from './tools/synth-vowel.mjs';
import { fitFormantScale, LPC_DEFAULT_CEILING_HZ } from './dsp-utils.js';
import { analyzeRecording, analyzeSection, REVIEW_SAMPLE_RATE as sr } from './recording-analysis.js';
import { readMono, checkRecordingSize, reviewAudio, playbackWav } from './recording-review-client.js';
import { addNoise, gaussianNoise } from './tools/frame-validity.mjs';

const poles = k => [570, 1710, 2850, 3990].map(hz => hz * k);
const vowel = (f0, k = 1, seconds = 1.2) =>
  synthVowel({ f0, formants: poles(k), seconds, sampleRate: sr });
const tone = hz => Float32Array.from({ length: sr }, (_, i) => 0.2 * Math.sin(2 * Math.PI * i * hz / sr));

test('recorded spacing follows the filter across pitch and level changes', async () => {
  for (const f0 of [95, 150, 200, 320]) {
    for (const k of [0.93, 1.07]) {
      const x = vowel(f0, k).map(sample => sample * (k < 1 ? 0.08 : 0.4));
      const r = await analyzeRecording(x);
      assert.ok(r.pitch && r.resonance, JSON.stringify({ f0, k, reason: r.reason }));
      const target = fitFormantScale(poles(k)).deltaF;
      assert.ok(Math.abs(r.pitch.medianHz / f0 - 1) < 0.01);
      assert.ok(Math.abs(r.resonance.spacingHz / target - 1) < 0.04);
      assert.ok(r.coverage > 0.5 && r.coverage <= 1);
      assert.ok(r.resonance.fourFormantSec <= r.supportedSec);
      assert.ok(r.pitch.lowHz <= r.pitch.medianHz && r.pitch.medianHz <= r.pitch.highHz);
      assert.ok(r.resonance.lowHz <= r.resonance.spacingHz && r.resonance.spacingHz <= r.resonance.highHz);
    }
  }
});

test('retuning the display span changes only control, without prior-take carryover', async () => {
  const x = vowel(155);
  const before = await analyzeRecording(x);
  await analyzeRecording(vowel(215, 0.9));
  const after = await analyzeRecording(x, { span: { min: 0.3, max: 0.55 }, ceilingHz: null });
  assert.equal(before.resonance.spacingHz, after.resonance.spacingHz);
  assert.notEqual(before.resonance.control, after.resonance.control);
  assert.deepEqual(before.spacingTrack, after.spacingTrack);
  assert.equal(after.ceilingHz, LPC_DEFAULT_CEILING_HZ);
});

test('short, silent, invalid, noisy and clipped clips cannot earn a resonance reading', async () => {
  const x = vowel(200, 1, 0.36);
  const clipped = tone(207).map(y => Math.max(-1, Math.min(1, 18 * y)));
  for (const data of [new Float32Array(0), new Float32Array(750), new Float32Array(sr),
    new Float32Array(sr).fill(NaN), gaussianNoise(sr, 0.13, 971), x, clipped]) {
    const result = await analyzeRecording(data);
    assert.equal(result.resonance, null);
    assert.ok(result.spacingTrack.every(v => v === 0));
    assert.ok(Number.isFinite(result.coverage));
    if (data === clipped) assert.equal(result.reason, 'clipped');
    if (data === x) assert.equal(result.reason, 'short');
  }
});

test('pure tones at low and high pitch do not acquire formants', async () => {
  for (const f0 of [90, 180, 260, 410, 550]) {
    const result = await analyzeRecording(tone(f0));
    assert.ok(Math.abs(result.pitch.medianHz - f0) < 1);
    assert.equal(result.resonance, null);
    assert.equal(result.supportedSec, 0);
  }
});

test('a phrase with pauses reports real supported audio, leaving time-aligned gaps intact', async () => {
  const x = new Float32Array(4 * sr);
  x.set(vowel(125, 0.93), 0);
  x.set(vowel(210, 1.07), 2 * sr);
  const progress = [];
  const r = await analyzeRecording(x, {}, async p => progress.push(p));
  assert.equal(r.duration, 4);
  assert.ok(r.pitch.lowHz < 130 && r.pitch.highHz > 205);
  assert.ok(r.supportedSec <= r.voicedSec && r.voicedSec < 2.6);
  assert.ok(r.pitchTrack.every((hz, i) => {
    const t = i * r.stepSec + r.startSec;
    return !(t > 1.3 && t < 1.9) || (hz === 0 && r.spacingTrack[i] === 0);
  }));
  assert.ok(progress.length > 2 && progress.every((v, i) => i === 0 || v > progress[i - 1]));
});

test('connected speech has usable evidence and gaps without assuming reference formant values', async () => {
  const x = wav.decode(readFileSync('fixtures/audio-eval/rainbow_passage.wav'));
  assert.equal(x.sampleRate, sr);
  const r = await analyzeRecording(x.channelData[0]);
  assert.ok(r.voicedSec > 3 && r.voicedSec < r.duration);
  assert.ok(r.supportedSec > 1.5 && r.supportedSec < r.voicedSec);
  assert.ok(r.pitch && r.resonance);
  assert.equal(r.pitchTrack.length, r.spacingTrack.length);
  assert.ok(r.spacingTrack.every((hz, i) => !hz || r.pitchTrack[i] > 0));
});

test('each review section uses its own vowel, overload, gaps and sample-aligned grid', async () => {
  const x = new Float32Array(5 * sr);
  x.set(vowel(125, 0.93), 0);
  x.fill(1, Math.round(sr * 1.8), Math.round(sr * 2.3));
  x.set(vowel(210, 1.07), 3 * sr);
  const r = await analyzeRecording(x);
  const a = analyzeSection(r, .11, 1.11), b = analyzeSection(r, 3.1, 4.1);
  assert.ok(Math.abs(a.pitch.medianHz - 125) < 1 && Math.abs(b.pitch.medianHz - 210) < 1);
  assert.ok(a.resonance.spacingHz < 1110 && b.resonance.spacingHz > 1190);
  assert.ok(a.toSec <= b.fromSec);
  assert.equal(a.clippedSec + b.clippedSec, 0);
  const gap = analyzeSection(r, 1.2, 1.8);
  assert.equal(gap.voicedSec + gap.clippedSec, 0);
  assert.equal(gap.pitch, null);
  assert.equal(gap.resonance, null);
  assert.equal(analyzeSection(r, 1.8, 2.3).reason, 'clipped');
  assert.equal(analyzeSection(r, 3.15, 3.40).resonance, null);
  const first = a.fromSec + a.startSec;
  assert.ok(Math.abs(first - (.12 + r.startSec)) < 1e-10);
  const last = first + (a.pitchTrack.length - 1) * a.stepSec;
  assert.ok(last + r.startSec <= a.toSec && last + r.startSec + a.stepSec > a.toSec);
  assert.deepEqual(analyzeSection(r, 0, 5).resonance, r.resonance);
  for (const [start, end] of [[.2,.2], [1,.1], [-.1,1], [1,5.1], [NaN,2], [0,Infinity]]) {
    assert.throws(() => analyzeSection(r, start, end), RangeError);
  }
});

test('selection recalculates coverage and supporting neighbors even if the full graph was withheld', async () => {
  const audio = new Float32Array(10 * sr);
  const plain = tone(160);
  for (let i = 1; i < 10; i++) audio.set(plain, i * sr);
  audio.set(vowel(160, 1, .72));
  const r = await analyzeRecording(audio);
  assert.equal(r.resonance, null);
  assert.ok(r.spacingTrack.every(x => !x));
  const section = analyzeSection(r, 0, .7);
  assert.ok(section.resonance && section.coverage > .8);
  assert.ok(r.spacingTrack.every(x => !x));
  // A lone window has no neighbor inside this interval.
  assert.equal(analyzeSection(r, 0, .1).voicedSec, 0);
  assert.equal(analyzeSection(r, .24, .29).pitchTrack.length, 0);
});

test('a softer pitched vowel cannot be used as the room noise profile', async () => {
  const x = new Float32Array(3 * sr);
  const sound = vowel(150, 1, 1);
  x.set(sound.map(v => v * .03));
  x.set(sound, 2 * sr);
  const full = await analyzeRecording(x);
  const soft = analyzeSection(full, 0, 1);
  const loud = analyzeSection(full, 2, 3);
  assert.ok(soft.coverage > .8 && loud.coverage > .8);
  assert.ok(Math.abs(soft.resonance.spacingHz - loud.resonance.spacingHz) < 1);
});

test('section preview physically contains just the chosen mono samples', async () => {
  const raw = new DataView(new ArrayBuffer(sr * 2));
  for (let i = 0; i < sr; i++) raw.setInt16(i * 2, i - 2000, true);
  const wavClip = playbackWav(new Blob([raw]), .1, .3);
  const result = wav.decode(Buffer.from(await wavClip.arrayBuffer()));
  assert.equal(result.sampleRate, sr);
  const [samples] = result.channelData;
  assert.equal(samples.length, Math.round(sr * .2));
  assert.ok(Math.abs(samples[0] - (2205 - 2000) / 32768) < 1e-5);
  assert.ok(Math.abs(samples.at(-1) - (6614 - 2000) / 32768) < 1e-5);
});

test('mono selection avoids DC, silent channels and polarity cancellation', () => {
  const x = tone(160);
  const channels = [new Float32Array(sr).fill(0.6), x, x.map(v => -v)];
  const result = readMono({
    length: x.length, sampleRate: sr, numberOfChannels: channels.length,
    getChannelData: index => channels[index],
  });
  assert.equal(result.channel, 2);
  assert.deepEqual(result.samples, x);
  assert.notEqual(result.samples.buffer, x.buffer);
});

test('channel selection finds a sustained vowel whose period equals a regular subsampling stride', () => {
  const length = 50000 * 80;
  const weak = Float32Array.from({ length }, (_, i) => Math.sin(i) * .001);
  const strong = Float32Array.from({ length }, (_, i) => Math.sin(2 * Math.PI * (i % 80) / 80) * .1);
  assert.equal(readMono({
    length, sampleRate: sr, numberOfChannels: 2,
    getChannelData: i => i ? strong : weak,
  }).channel, 2);
});

test('review enforces limits and cancels before allocating a decoder', async () => {
  assert.throws(() => checkRecordingSize(new Blob()), /empty/);
  assert.throws(() => checkRecordingSize({ size: 64 * 1024 * 1024 + 1 }), /64 MB/);
  assert.throws(() => checkRecordingSize({ size: 10000 }, 605), /10 minutes/);
  assert.throws(() => readMono({ length: 602 * sr, sampleRate: sr }), /10 minutes/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(reviewAudio(new Blob(['a']), { signal: controller.signal }), { name: 'AbortError' });
});

test('recorded ceiling retry recovers higher pitch at two gains without a speaker profile', async () => {
  for (const f0 of [260, 310, 350, 390, 415]) {
    for (const k of [0.9, 1, 1.12]) {
      const target = fitFormantScale(poles(k)).deltaF;
      for (const level of [0.008, 0.35]) {
        const r = await analyzeRecording(vowel(f0, k, 1).map(v => v * level / 0.35));
        assert.ok(r.resonance, JSON.stringify({ f0, k, level, reason: r.reason }));
        assert.ok(Math.abs(r.resonance.spacingHz / target - 1) < 0.05, JSON.stringify({ f0, k, level, target }));
      }
    }
  }
});

test('clean periodic sounds with missing formants cannot get spacing from a few lines', async () => {
  for (const f0 of [85, 160, 200, 255, 292, 320, 400, 450, 520]) {
    const sparse = Float32Array.from({ length: sr }, (_, i) => {
      const a = 2 * Math.PI * f0 * i / sr;
      return 0.16 * Math.cos(a) + 0.07 * Math.cos(3 * a) + 0.035 * Math.cos(7 * a) + 0.02 * Math.cos(11 * a);
    });
    const onlyTwo = synthVowel({ f0, formants: [530, 1350], sampleRate: sr, seconds: 1 });
    for (const x of [sparse, onlyTwo]) {
      const r = await analyzeRecording(x);
      assert.equal(r.resonance, null, 'unsupported fit at ' + f0);
      assert.ok(r.spacingTrack.every(value => value === 0));
    }
  }
});

test('a room profile cannot turn separated harmonics into vowels', async () => {
  for (const f0 of [185, 227]) {
    const sparse = new Float32Array(2 * sr);
    const held = new Float32Array(2 * sr);
    held.set(vowel(f0, 1, 1), sr / 2);
    for (let i = 0; i < sr; i++) {
      const phase = 2 * Math.PI * i * f0 / sr;
      sparse[sr / 2 + i] = .23 * Math.sin(phase) + .1 * Math.cos(3 * phase)
        + .055 * Math.sin(7 * phase) + .04 * Math.cos(11 * phase);
    }
    for (const color of ['pink', 'white']) {
      const noisy = x => addNoise(x, 12, 2341 + f0, color).signal;
      const r = await analyzeRecording(noisy(sparse));
      assert.ok(Math.abs(r.pitch.medianHz - f0) < 1);
      assert.equal(r.resonance, null);
      const v = await analyzeRecording(noisy(held));
      assert.ok(Math.abs(v.resonance.spacingHz / 1140 - 1) < .05);
    }
  }
});
