// Exercise a real File, decoder, module worker, comparison and player at
// phone size. Also run this after killing the server for the PWA smoke test.
import { synthVowel } from './synth-vowel.mjs';
import wav from 'node-wav';

// Two distinct voices on separate channels. Test the actual player URLs,
// not just the selected number, including the pinned audio after another file opens.
async function checkVoiceChannel(page) {
  const tone = (hz, gain) => Float32Array.from({ length: 44100 }, (_, i) =>
    gain * Math.sin(2 * Math.PI * hz * i / 22050));
  await page.evaluate(() => {
    // The deployment CSP permits playback of blob URLs but blocks fetch
    // on them. Keep the last test blob alongside the actual URL it got.
    const pool = window.voxGame.review.urls;
    const create = pool.create;
    pool.create = function (blob, owner) {
      const url = create.call(this, blob, owner);
      window.lastReviewAudio = { blob, url };
      return url;
    };
  });
  const upload = second => page.evaluate(data => {
    const file = new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], 'two voices.wav', { type: 'audio/wav' });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const el = document.getElementById('reviewFileInput');
    el.files = transfer.files;
    el.dispatchEvent(new Event('change'));
  }, Buffer.from(wav.encode([tone(145, 0.15), second], { sampleRate: 22050, bitDepth: 16 })).toString('base64'));
  await upload(tone(221, 0.45));
  const wait = channel => page.waitForFunction(n =>
    window.voxGame.review.result?.channel === n, { timeout: 15000 }, channel);
  const check = async (hz, ref = false) => {
    await page.waitForFunction(reference => {
      const view = window.voxGame.review;
      const source = reference ? view.referencePlayer.active?.audio : view.audio;
      return source?.readyState >= 1 && source.currentSrc === window.lastReviewAudio.url;
    }, { timeout: 5000 }, ref);
    const ok = await page.evaluate(async (expected, reference) => {
      const view = window.voxGame.review;
      const { reviewAudio } = await import('/recording-review-client.js');
      const track = await reviewAudio(window.lastReviewAudio.blob);
      const chosen = reference ? view.reference.pitch : view.result.pitch.medianHz;
      const el = id => document.getElementById('review' + id);
      return track.channels === 1 && Math.abs(track.pitch.medianHz - expected) < 1 &&
        Math.abs(chosen - expected) < 1 && el('Content').scrollWidth <= el('Content').clientWidth + 1 &&
        (reference ? el('ReferenceNote').textContent.includes('Channel 1') :
          !el('Channels').hidden && el('Channel').value === String(view.result.channel));
    }, hz, ref);
    if (!ok) throw new Error('Playback or measured voice did not match ' + hz + ' Hz');
  };
  await wait(2);
  await check(221);
  await page.click('#reviewPin');
  await page.click('#reviewRetain');
  await page.select('#reviewChannel', '1');
  await page.click('#reviewUseChannel');
  await wait(1);
  if (!await page.evaluate(() => {
    const r = window.voxGame.review;
    return !r.reference && !r.retainedAudio && document.getElementById('reviewUseChannel').disabled
      && window.voxGame.getRecordingResourceSnapshot().activeObjectUrls === 1;
  })) throw new Error('A channel switch kept a different voice pinned');
  await check(145);
  await page.click('#reviewFocus');
  await page.evaluate(() => {
    document.getElementById('reviewStart').value = '0.2';
    document.getElementById('reviewEnd').value = '1.6';
  });
  await page.click('#reviewApply');
  await page.waitForFunction(() => window.voxGame.review.result?.fromSec === .2);
  await check(145);
  await page.click('#reviewWhole');
  await check(145);
  await page.click('#reviewPin');
  await page.click('#reviewRetain');
  await page.evaluate(() => window.reviewFile());
  await page.waitForFunction(() => window.voxGame.review.result?.channels === 1);
  if (!await page.$eval('#reviewChannels', el => el.hidden)) throw new Error('Mono take showed a channel picker');
  await page.click('#reviewListenRef');
  await page.waitForFunction(() => !!window.voxGame.review.referencePlayer.active?.audio);
  await check(145, true);
  await page.click('#reviewForget');
  await upload(tone(145, 0.15));
  await page.waitForFunction(() => window.voxGame.review.result?.channels === 2);
  if (!await page.evaluate(() => {
    const view = window.voxGame.review;
    return !view.pcm && window.lastReviewAudio.blob === view.sourceBlob &&
      document.getElementById('reviewChannels').hidden && !document.getElementById('reviewChannel').options.length;
  })) throw new Error('An identical second track added controls or retained another waveform');
  await page.click('#reviewClose');
  await page.evaluate(() => {
    delete window.voxGame.review.urls.create;
    delete window.lastReviewAudio;
  });
  console.log('Voice channel choice, section, whole playback and retained reference passed');
}

async function checkListening(page, duration) {
  await page.click('#reviewListenRef');
  await page.waitForFunction(expected => {
    const r = window.voxGame.review;
    const a = r.referencePlayer.active?.audio;
    return a && !a.paused && a.currentTime > 0.03 && Math.abs(a.duration - expected) < .002
      && r.audio.paused && window.voxGame.getRecordingResourceSnapshot().activeObjectUrls === 2;
  }, { timeout: 5000 }, duration);
  await page.click('#reviewListenCurrent');
  await page.waitForFunction(() => {
    const r = window.voxGame.review;
    return !r.referencePlayer.active && !r.audio.paused && r.audio.currentTime > 0.03
      && window.voxGame.getRecordingResourceSnapshot().activeObjectUrls === 1;
  }, { timeout: 5000 });
  await page.click('#reviewListenRef');
  await page.click('#reviewForget');
  if (!await page.evaluate(() => {
    const r = window.voxGame.review;
    return !r.reference && !r.retainedAudio && !r.referencePlayer.active && !r.referencePlayer.preview
      && r.audio.paused && window.voxGame.getRecordingResourceSnapshot().activeObjectUrls === 1;
  })) throw new Error('Reference playback remained active after clearing it');
}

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
  if (!await page.evaluate(() => {
    const { control, spacingHz } = window.voxGame.review.result.resonance;
    const position = control < 1 / 3 ? 'Lower' : control < 2 / 3 ? 'Middle' : 'Upper';
    const expected = Math.round(spacingHz).toLocaleString() + ' Hz';
    return document.getElementById('reviewSpacing').textContent === position &&
      document.getElementById('reviewSpacingRange').textContent === 'Default range' &&
      !document.getElementById('reviewDetails').open &&
      document.getElementById('reviewScale').textContent.includes(expected);
  })) throw new Error('Recorded cue did not match the measured spacing or range');
  if (!offline) await page.evaluate(async () => {
    // Browsers without module workers still need working cancellation
    // and the same pitch, spacing and missing frames.
    const { reviewAudio } = await import('/recording-review-client.js');
    const { sourceBlob, result } = window.voxGame.review;
    const Worker = window.Worker;
    try {
      window.Worker = undefined;
      const controller = new AbortController();
      let cancelled = false;
      try {
        await reviewAudio(sourceBlob, {
          signal: controller.signal,
          onProgress: p => { if (!p) setTimeout(() => controller.abort(), 0); },
        });
      } catch (error) {
        if (error.name !== 'AbortError') throw error;
        cancelled = true;
      }
      if (!cancelled) throw new Error('Local review blocked cancellation');
      const local = await reviewAudio(sourceBlob);
      for (const key of ['pitchTrack', 'spacingTrack']) {
        if (local[key].length !== result[key].length || local[key].some((v, i) => v !== result[key][i])) {
          throw new Error('Local review changed ' + key);
        }
      }
    } finally {
      window.Worker = Worker;
    }
  });
  await page.click('#reviewSpacingTab');
  await page.click('#reviewGraph');
  await page.focus('#reviewSeek');
  await page.keyboard.down('Shift');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.up('Shift');
  if (await page.$eval('#reviewAudio', el => el.currentTime) > 0.05) throw new Error('Coarse seek failed');
  await page.click('#reviewGraph');
  await page.click('#reviewPlay');
  await page.waitForFunction(() => {
    const a = document.getElementById('reviewAudio');
    return !a.paused && a.currentTime > 0.3;
  }, { timeout: 5000 });
  await page.click('#reviewPlay');
  await page.click('#reviewPin');
  if (!await page.evaluate(() => !window.voxGame.review.retainedAudio && !document.getElementById('reviewRetain').checked)) {
    throw new Error('Uploaded reference audio was retained without opting in');
  }
  if (!offline) await page.click('#reviewRetain');
  await page.evaluate(() => window.reviewFile());
  await ready();
  if (!await page.$eval('#reviewReferenceNote', el => el.textContent.includes('same recorder'))) {
    throw new Error('Missing advice about comparing separate audio files');
  }
  await page.click('#reviewMatch');
  const difference = await page.$eval('#reviewDifference', el => el.textContent);
  if (!difference.includes('spacing 0 Hz')) throw new Error('Comparison failed: ' + difference);
  if (offline) {
    if (!await page.$eval('#reviewListen', el => el.hidden)) throw new Error('Reference audio was available after changing files');
    await page.click('#reviewForget');
  } else {
    await checkListening(page, 2);
  }
  // Select and loop a portion, then compare two non-overlapping portions
  // of this same file. The player must physically end at the cut even if
  // background-tab timers and animation frames are suspended.
  const chart = await page.$('#reviewGraph');
  await chart.evaluate(el => el.scrollIntoView({ block: 'center' }));
  const box = await chart.boundingBox();
  await page.mouse.move(box.x + box.width * 0.85, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.35, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  if (!await page.evaluate(() => !document.getElementById('reviewMark').hidden &&
      document.getElementById('reviewEnd').valueAsNumber > document.getElementById('reviewStart').valueAsNumber)) {
    throw new Error('Reverse drag did not select a section');
  }
  const seek = async position => page.$eval('#reviewSeek', (input, pos) => {
    input.value = pos;
    input.dispatchEvent(new Event('input'));
  }, position);
  await seek(0.8);
  await page.click('#reviewStartHere');
  await seek(0.1);
  await page.click('#reviewEndHere');
  await page.click('#reviewApply');
  if (await page.$eval('#reviewSectionMessage', el => el.hidden || !el.textContent.includes('start before'))) {
    throw new Error('Invalid review bounds were accepted');
  }
  await seek(0.1);
  await page.click('#reviewStartHere');
  await seek(0.9);
  await page.click('#reviewEndHere');
  await page.click('#reviewApply');
  await page.waitForFunction(() => {
    const r = window.voxGame.review;
    return r.audio.readyState >= 1 && Math.abs(r.audio.duration - .8) < .001;
  }, { timeout: 6000 });
  await page.click('#reviewLoop');
  await page.click('#reviewPlay');
  await page.waitForFunction(() => {
    const r = window.voxGame.review;
    return r.audio.loop && !r.audio.paused && r.audio.currentTime > .06;
  }, { timeout: 5000 });
  await page.click('#reviewPlay');
  await page.click('#reviewPin');
  if (!await page.evaluate(() => document.activeElement.id === 'reviewOtherSection')) {
    throw new Error('Missing the next section action after pinning a section');
  }
  await page.click('#reviewOtherSection');
  if (!await page.evaluate(() => {
    const r = window.voxGame.review;
    return r.result === r.whole && !document.getElementById('reviewSectionForm').hidden &&
      document.getElementById('reviewStart').valueAsNumber === .9 &&
      document.getElementById('reviewEnd').valueAsNumber === 2 &&
      document.getElementById('reviewOtherSection').hidden &&
      !document.getElementById('reviewReferenceNote').textContent.includes('same recorder') &&
      document.activeElement.id === 'reviewStart' && !document.getElementById('reviewMark').hidden;
  })) throw new Error('The suggested section overlapped the reference or changed it without confirmation');
  await page.click('#reviewApply');
  await page.waitForFunction(() => window.voxGame.review.result?.fromSec === .9);
  await page.click('#reviewWhole');
  const whole = await page.evaluate(() => {
    const r = window.voxGame.review;
    return r.result === r.whole && !r.audio.loop && r.audio.paused &&
      r.reference.fromSec === .1 && r.reference.toSec === .9 &&
      document.getElementById('reviewReferenceNote').textContent.includes('overlap') &&
      document.getElementById('reviewMatchLabel').hidden &&
      window.voxGame.getRecordingResourceSnapshot().activeObjectUrls === 1;
  });
  if (!whole) throw new Error('Whole take restoration or comparison safeguard failed');
  await page.click('#reviewFocus');
  await page.evaluate(() => {
    document.getElementById('reviewStart').value = '1.1';
    document.getElementById('reviewEnd').value = '1.9';
  });
  await page.click('#reviewApply');
  await page.waitForFunction(() => !document.getElementById('reviewMatchLabel').hidden);
  if (await page.$eval('#reviewMatch', el => el.checked)) throw new Error('Reused an earlier comparison confirmation');
  await page.click('#reviewMatch');
  if (!await page.$eval('#reviewDifference', el => !el.hidden && el.textContent.includes('Formant spacing'))) {
    throw new Error('Could not compare separate sections of a take');
  }
  await page.click('#reviewHold');
  if (!await page.evaluate(() => {
    const result = window.voxGame.review.result;
    const text = document.getElementById('reviewDifference').textContent;
    return result.hold?.reason === 'ok' && !document.getElementById('reviewHoldDetails').hidden &&
      text.includes('overlap') && document.getElementById('reviewHoldValues').textContent.includes('Median spacing');
  })) throw new Error('Matched centers of a steady vowel were not compared');
  await page.click('#reviewHoldDetails summary');
  if (await page.$eval('#reviewContent', el => el.scrollWidth > el.clientWidth + 1)) {
    throw new Error('Hold measurements overflowed the review panel');
  }
  await page.click('#reviewMatch');
  if (!await page.evaluate(() => document.getElementById('reviewHoldLabel').hidden &&
    !document.getElementById('reviewHold').checked && !document.getElementById('reviewHoldDetails').open &&
    !document.getElementById('reviewHoldValues').textContent && !document.getElementById('reviewDifference').textContent)) {
    throw new Error('Removing the matching-vowel confirmation left a comparison visible');
  }
  await checkListening(page, .8);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.voxGame.review.active);
  const clean = await page.evaluate(() => {
    const g = window.voxGame;
    return !g.review.result && !g.review.reference && !g.review.audio.hasAttribute('src') &&
      !g.review.pcm && !g.review.sourceBlob && !g.review.whole && !g.review.retainedAudio &&
      !g.review.referencePlayer.active && !g.review.referencePlayer.preview &&
      g.getRecordingResourceSnapshot().activeObjectUrls === 0 && !g.isRunning;
  });
  if (!clean) throw new Error('Review retained source audio after closing');
  await checkVoiceChannel(page);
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
