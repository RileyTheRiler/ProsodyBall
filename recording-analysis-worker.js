import { analyzeRecording } from './recording-analysis.js';

self.onmessage = async ({ data: { samples, settings } }) => {
  try {
    let percent = 0;
    const review = await analyzeRecording(samples, settings, ratio => {
      const next = Math.floor(ratio * 100);
      if (next > percent) self.postMessage({ percent: (percent = next) });
    });
    const tracks = [review.pitchTrack, review.spacingTrack, review.features, ...Object.values(review.evidence)];
    self.postMessage({ review }, tracks.map(track => track.buffer));
  } catch {
    self.postMessage({ error: 'analysis' });
  }
};

self.postMessage({ ready: true });
