import { Spectrum } from './audio-spectrum.js';

// Capture owns the measurement clock. The renderer and wizard only read the
// latest complete measurement. A stalled UI cannot allocate an unbounded queue.
export async function attachCapture(analyzer, highPass) {
  const ctx = analyzer.audioCtx;
  if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') return null;
  await ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
  if (ctx !== analyzer.audioCtx) throw new Error('Capture was stopped');
  const node = new AudioWorkletNode(ctx, 'prosody-capture', {
    numberOfInputs: 2, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit',
  });
  const main = new Spectrum(4096), high = new Spectrum(1024);
  const energy = main.view(analyzer.analyser.smoothingTimeConstant, analyzer.frequencyData);
  const formants = main.view(analyzer.analyserFormant.smoothingTimeConstant, analyzer.formantFreqData);
  const consonants = high.view(analyzer.analyserHF.smoothingTimeConstant, analyzer.hfFrequencyData);
  const stats = analyzer.captureStats;
  let previous = -1, lastEnd = 0;
  const interrupted = () => {
    if (ctx.state === 'running' || ctx.state === 'closed') return;
    stats.interruptions++;
    analyzer._invalidateInput('interrupted');
    handle.onGap?.();
  };
  const close = () => {
    ctx.removeEventListener('statechange', interrupted);
    node.port.onmessage = null;
    node.port.close();
    try { analyzer.source.disconnect(node); } catch {}
    try { highPass.disconnect(node); } catch {}
  };
  node.onprocessorerror = () => {
    if (analyzer.capture !== handle) return;
    handle.onGap?.();
    close();
    analyzer.capture = null;
    stats.mode = 'polling';
    console.warn('Audio processor failed. Falling back to display-timed measurements.');
  };
  const handle = { close };
  node.port.onmessage = ({ data: { samples, index, end } }) => {
    if (analyzer.capture !== handle || !analyzer.isActive) return;
    try {
      // Queued messages can survive a blocked main thread. Do not replay
      // stale feedback after a stall or while the audio context is suspended.
      if (ctx.state !== 'running' || ctx.currentTime - end / ctx.sampleRate > 0.1) {
        stats.dropped += index - previous;
        previous = index;
        lastEnd = 0;
        analyzer._invalidateInput('late');
        return;
      }
      const gap = index - previous - 1;
      stats.dropped += gap;
      if (gap) analyzer._invalidateInput('gap');
      const dt = gap || !lastEnd ? 1 / 60 : (end - lastEnd) / ctx.sampleRate;
      previous = index;
      lastEnd = end;
      if (analyzer.waitingForRoomCheck) return;
      if (!analyzer.isCalibrated && end - 4096 < analyzer.roomCheckStart * ctx.sampleRate) return;
      stats.endSample = end;
      stats.frames++;
      analyzer.timeDomainData.set(samples.subarray(0, 4096));
      main.transform(samples);
      high.transform(samples, 4096);
      energy();
      formants();
      consonants();
      analyzer._analyzeFrame(dt, end / ctx.sampleRate);
      handle.onFrame?.(analyzer.timeDomainData, end);
    } finally {
      node.port.postMessage(samples, [samples.buffer]);
    }
  };
  try {
    analyzer.source.connect(node, 0, 0);
    highPass.connect(node, 0, 1);
    ctx.addEventListener('statechange', interrupted);
    stats.mode = 'sample-clock';
    return handle;
  } catch (error) {
    close();
    throw error;
  }
}

// Median absolute deviation limits the influence of short bursts during a
// room check. Keep low-level background variation, including quantization.
export function ambientEstimate(samples, multiplier) {
  if (!samples.length) return { floor: 0, contaminated: false };
  const median = xs => {
    xs.sort((a, b) => a - b);
    return (xs[(xs.length - 1) >> 1] + xs[xs.length >> 1]) / 2;
  };
  const center = median([...samples]);
  const sigma = 1.4826 * median(samples.map(x => Math.abs(x - center)));
  const limit = center + Math.max(6 * sigma, center, 0.002);
  return { floor: center + multiplier * sigma, contaminated: samples.some(x => x > limit) };
}

// A full-scale peak alone is not evidence of clipping. Look for a plateau
// at a digital rail or values exceeding it. Cannot detect analog saturation.
export function clippedWindow(samples) {
  let flat = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    if (!Number.isFinite(x) || Math.abs(x) > 1.001) return true;
    flat = Math.abs(x) >= 0.9999 && x === samples[i - 1] ? flat + 1 : 0;
    if (flat >= 3) return true;
  }
  return false;
}

// Exactly the unseen suffix of each overlapping window. Never fill an
// unrecoverable gap with repeated samples or quietly shorten a recording.
export function captureSuffix(window, previousEnd, end) {
  const count = end - previousEnd;
  if (count > window.length) return null;
  return window.subarray(window.length - Math.max(0, count));
}
