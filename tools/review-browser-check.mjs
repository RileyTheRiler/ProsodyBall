// Exercise a real File, decoder, module worker, comparison and player at
// phone size. Also run this after killing the server for the PWA smoke test.
import { synthVowel } from './synth-vowel.mjs';

export async function checkRecordingReview(page, { offline = false } = {}) {
  const expected = 1140;
  const samples = synthVowel({ f0: 150, formants: [570, 1710, 2850, 3990], seconds: 2, sampleRate: 44100 });
  const pcm = Int16Array.from(samples, v => Math.round(v * 24000));
  await page.evaluate(base64 => {
    const game = window.voxGame;
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const blob = game._encodeWAV([new Int16Array(bytes.buffer)], 44100);
    window.reviewFile = kind => {
      const input = document.getElementById('reviewFileInput');
      const files = new DataTransfer();
      files.items.add(new File([kind === 'bad' ? 'invalid' : blob], 'check.wav', { type: 'audio/wav' }));
      input.files = files.files;
      input.dispatchEvent(new Event('change'));
    };
    window.reviewFile();
  }, Buffer.from(pcm.buffer).toString('base64'));
  const ready = () => page.waitForFunction(() => {
    const r = window.voxGame.review;
    return r.active && (r.result || document.getElementById('reviewStatus').classList.contains('is-error'));
  }, { timeout: 15000 });
  await ready();
  const check = await page.evaluate(() => {
    const game = window.voxGame;
    const result = game.review.result;
    const content = document.getElementById('reviewContent');
    return {
      mic: !!game.analyzer.stream || game.isRunning,
      hz: result?.pitch?.medianHz, spacing: result?.resonance?.spacingHz,
      progress: !document.getElementById('reviewProgress').hidden,
      status: document.getElementById('reviewStatus').textContent,
      overflow: content.scrollWidth - content.clientWidth,
    };
  });
  if (check.mic || !(Math.abs(check.hz - 150) < 1) || !(Math.abs(check.spacing / expected - 1) < 0.05)
      || check.progress || check.overflow > 1) {
    throw new Error('Recorded measurements failed ' + JSON.stringify(check));
  }
  await page.click('#reviewSpacingTab');
  await page.click('#reviewGraph');
  await page.click('#reviewPlay');
  await page.waitForFunction(() => {
    const a = document.getElementById('reviewAudio');
    return !a.paused && a.currentTime > 0.3;
  }, { timeout: 5000 });
  await page.click('#reviewPlay');
  await page.click('#reviewPin');
  await page.evaluate(() => window.reviewFile());
  await ready();
  await page.click('#reviewMatch');
  const difference = await page.$eval('#reviewDifference', el => el.textContent);
  if (!difference.includes('spacing 0 Hz')) throw new Error('Comparison failed: ' + difference);
  await page.click('#reviewForget');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.voxGame.review.active);
  const clean = await page.evaluate(() => {
    const g = window.voxGame;
    return !g.review.result && !g.review.reference && !g.review.audio.hasAttribute('src') &&
      g.getRecordingResourceSnapshot().activeObjectUrls === 0 && !g.isRunning;
  });
  if (!clean) throw new Error('Review retained source audio after closing');
  await page.evaluate(() => window.reviewFile('bad'));
  await ready();
  if (!await page.$eval('#reviewStatus', el => el.classList.contains('is-error'))) {
    throw new Error('Invalid audio did not get an actionable error');
  }
  // An immediate cancel must not update a later session.
  await page.evaluate(() => {
    window.reviewFile();
    document.getElementById('reviewClose').click();
    delete window.reviewFile;
  });
  console.log('Recording review passed', { offline, hz: check.hz, spacing: check.spacing });
}
