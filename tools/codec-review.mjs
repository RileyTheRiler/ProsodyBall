// Optional diagnostic. Generate the same 45 single-voice holds and import
// them through each browser's file decoder, Review worker and section logic.
// No user audio or prior recordings are read. Requires FFmpeg and Puppeteer.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import wav from 'node-wav';
import { startLocalApp } from './local-app.mjs';
import { synthVowel } from './synth-vowel.mjs';

const browserName = process.env.BROWSER || 'chrome';
if (!['chrome', 'firefox'].includes(browserName)) throw new Error('Use BROWSER=chrome or firefox');
const formats = {
  wav: [], flac: ['flac'], mp3: ['libmp3lame', '96k'], m4a: ['aac', '96k'],
  ogg: ['libvorbis', '96k'], webm: ['libopus', '64k'],
};
const sampleRate = 44100;
const vowels = [[270,2290,3010], [530,1840,2480], [730,1090,2440], [450,850,2410], [300,870,2240]];
const inputs = [], tracks = [];
// Two identical holds and one with uniformly raised filter frequencies.
// Sample the middle 1.3 s, leaving margin for fades and codec padding.
for (const peaks of vowels) for (const f0 of [120, 200, 260]) {
  for (const scale of [1, 1, 1.06]) {
    const start = tracks.length * 2;
    const hold = synthVowel({ sampleRate, seconds: 1.8, f0,
      formants: [...peaks,3400,4500].map(f => scale * f) });
    const block = new Float32Array(2 * sampleRate);
    for (let i = 0; i < hold.length; i++) {
      block[4410 + i] = hold[i] * Math.min(1, i / 882, (hold.length - 1 - i) / 882);
    }
    tracks.push(block);
    inputs.push({ f0, start: start + 0.35, end: start + 1.65 });
  }
}

function encode(dir) {
  const joined = new Float32Array(tracks.length * 2 * sampleRate);
  tracks.forEach((block, i) => joined.set(block, i * block.length));
  const base = join(dir, 'holds.wav');
  writeFileSync(base, wav.encode([joined], { sampleRate, bitDepth: 16 }));
  for (const [ext, [codec, rate]] of Object.entries(formats)) {
    if (!codec) continue;
    execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', base, '-c:a', codec,
      ...(rate ? ['-b:a', rate] : []), join(dir, 'holds.' + ext)]);
  }
}

async function measure(sections, wavReferences) {
  const view = window.voxGame.review;
  if (!view.whole) return { error: document.getElementById('reviewStatus').textContent };
  const { analyzeSection } = await import('/recording-analysis.js');
  const { referenceFor, compareHeldVowels, compareTakes } = await import('/recording-review.js');
  const results = { duration: +view.whole.duration.toFixed(3), pitchWithin5: 0, spacing: [],
    references: [], ...(wavReferences ? { vsWav: { neutral: 0, direction: 0, withheld: 0,
      takeDifferences: 0, takeAbove5Pct: 0 } } : {}),
    repeated: { neutral: 0, direction: 0, withheld: 0 }, raised: { higher: 0, other: 0, withheld: 0 } };
  let reference;
  for (const [i, { f0, start, end }] of sections.entries()) {
    const r = analyzeSection(view.whole, start, end);
    if (Math.abs(r.pitch?.medianHz / f0 - 1) <= 0.05) results.pitchWithin5++;
    results.spacing.push(r.resonance?.spacingHz ?? null);
    if (!wavReferences) results.references.push(referenceFor(r, 'wav', '', view.whole));
    else {
      // Compare the very same sound with and without the codec. Examine
      // both displays, which have different evidence requirements.
      const wav = wavReferences[i];
      const { direction } = compareHeldVowels(wav, r, '');
      results.vsWav[!direction ? 'withheld' : ['lower', 'higher'].includes(direction) ? 'direction' : 'neutral']++;
      if (compareTakes(wav, r, '').includes('Formant spacing ')) {
        results.vsWav.takeDifferences++;
        if (Math.abs(r.resonance.spacingHz / wav.spacing - 1) > 0.05) results.vsWav.takeAbove5Pct++;
      }
    }
    if (i % 3 === 0) {
      reference = referenceFor(r, 'base', '', view.whole);
    } else {
      const { direction } = compareHeldVowels(reference, r, '');
      if (i % 3 === 1) {
        results.repeated[!direction ? 'withheld' : ['lower', 'higher'].includes(direction) ? 'direction' : 'neutral']++;
      } else {
        results.raised[!direction ? 'withheld' : direction === 'higher' ? 'higher' : 'other']++;
      }
    }
  }
  return results;
}

async function run(dir, page) {
  await page.waitForFunction(() => !!window.voxGame);
  const rows = [];
  let wavSpacing, wavReferences;
  for (const ext of Object.keys(formats)) {
    await page.evaluate(() => window.voxGame.review.close());
    const fileInput = await page.$('#reviewFileInput');
    await fileInput.uploadFile(join(dir, 'holds.' + ext));
    await page.waitForFunction(() => !!window.voxGame.review.result ||
      document.getElementById('reviewStatus').classList.contains('is-error'), { timeout: 120000 });
    const { error, spacing, references, ...stats } = await page.evaluate(measure, inputs, wavReferences);
    if (error) {
      if (ext === 'wav' || !error.includes('couldn’t read')) throw new Error(ext + ' ' + error);
      rows.push({ ext, error });
      continue;
    }
    if (ext === 'wav') {
      wavSpacing = spacing;
      wavReferences = references;
    }
    const diffs = spacing.flatMap((hz, i) =>
      hz && wavSpacing[i] ? [100 * Math.abs(hz / wavSpacing[i] - 1)] : []);
    rows.push({ ext, ...stats, issued: spacing.filter(Boolean).length, overlapWithWav: diffs.length,
      within5OfWav: diffs.filter(p => p <= 5).length,
      maxChangePct: diffs.length ? +Math.max(...diffs).toFixed(2) : null });
  }
  return rows;
}

const dir = mkdtempSync(join(tmpdir(), 'vox-ball-codec-'));
let browser, server;
try {
  encode(dir);
  server = await startLocalApp();
  browser = await puppeteer.launch({ browser: browserName, headless: true,
    executablePath: process.env['PUPPETEER_' + browserName.toUpperCase() + '_EXECUTABLE_PATH'],
    args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/index.html');
  const results = { browser: await browser.version(), sections: inputs.length, rows: await run(dir, page) };
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser?.close();
  server?.close();
  rmSync(dir, { recursive: true, force: true });
}
