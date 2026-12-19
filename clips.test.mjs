import test from 'node:test';
import assert from 'node:assert/strict';
import { clipReadout, clipSummary } from './clips.js';

const metrics = {
  pitchAvgHz: 158.9, resonanceAvg: 0, resonanceSamples: 10, voicedRatio: 0.8, sampleCount: 100,
};

test('live clip numbers require current voice and adequate evidence, including at zero', () => {
  assert.equal(clipReadout({ metrics }), 'Live averages · 159 Hz pitch · 0% resonance');
  assert.match(clipReadout({ metrics: { ...metrics, resonanceAvg: null } }), /— resonance/);
  assert.match(clipReadout({ metrics: { ...metrics, resonanceSamples: 9 } }), /— resonance/);
  assert.match(clipReadout({ metrics: { ...metrics, resonanceSamples: 4, sampleCount: 5 } }), /— resonance/);
  assert.match(clipReadout({}), /no clear live pitch/i);
});

test('review updates the clip with measured scalars and never retains the decoded tracks', () => {
  const reviewed = clipSummary({ pitch: { medianHz: 145 }, resonance: { spacingHz: 980 },
    duration: 5.22, coverage: 0.81, pitchTrack: [100, 200], spacingTrack: [990], name: 'private', blob: {} });
  assert.deepEqual(reviewed, { pitch: 145, spacing: 980, duration: 5.22, coverage: 0.81 });
  assert.equal(clipReadout({ reviewed, metrics }), 'Median pitch 145 Hz · Spacing 980 Hz (81% coverage)');
});

test('a missing recording measurement cannot fall back to an unrelated live value', () => {
  assert.equal(clipReadout({ metrics, reviewed: clipSummary({}) }), 'Review found too little clear pitch.');
  assert.equal(clipReadout({ metrics, reviewed: clipSummary({ pitch: { medianHz: 175 } }) }),
    'Median pitch 175 Hz · No spacing estimate');
});

test('a gap in live analysis directs the listener to the independently measured recording', () => {
  const clip = { metrics, liveAnalysisGap: true };
  assert.match(clipReadout(clip), /gap.*Review/);
  assert.doesNotMatch(clipReadout(clip), /Hz|%/);
  clip.reviewed = clipSummary({ pitch: { medianHz: 180 } });
  assert.match(clipReadout(clip), /180 Hz/);
  assert.doesNotMatch(clipReadout(clip), /gap/);
});

test('a shortened take stays labeled even after review replaces the live estimates', () => {
  const clip = { metrics, interrupted: true, liveAnalysisGap: true };
  assert.match(clipReadout(clip), /^Stopped early.*saved part/);
  clip.reviewed = clipSummary({ pitch: { medianHz: 179 } });
  assert.match(clipReadout(clip), /^Stopped early.*179 Hz/);
});

test('a multichannel clip identifies which voice was measured when reopened', () => {
  const reviewed = clipSummary({ channels: 2, channelChoice: true, channel: 1, pitch: { medianHz: 142.2 } });
  assert.equal(reviewed.channel, 1);
  assert.match(clipReadout({ reviewed }), /Channel 1 .*142 Hz/);
  assert.match(clipReadout({ reviewed: clipSummary({ channels: 2, channelChoice: true, channel: 2 }) }), /Channel 2 .*too little/);
  assert.ok(!('channel' in clipSummary({ channel: 1, channels: 1 })));
});
