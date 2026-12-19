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
    analyzer._invalidateInput('processor-error');
    handle.onGap?.();
    close();
    analyzer.capture = null;
    stats.mode = 'polling';
    console.warn('Audio processor failed. Falling back to display-timed measurements.');
  };
  let pcmToken = null;
  const lend = (reserve, token) => node.port.postMessage({ reserve, token }, reserve ? [reserve.buffer] : []);
  const handle = {
    close,
    setPcmRecording(token) {
      pcmToken = token;
      lend(token == null ? null : new Float32Array(4096 + Math.ceil(ctx.sampleRate / 2)), token);
    },
  };
  node.port.onmessage = ({ data: { samples, index, end, reserve, used, token } }) => {
    if (analyzer.capture !== handle || !analyzer.isActive) return;
    const extra = reserve && token === pcmToken ? reserve.subarray(0, used) : null;
    try {
      // Queued messages can survive a blocked main thread. Do not replay
      // stale feedback after a stall or while the audio context is suspended.
      if (ctx.state !== 'running' || ctx.currentTime - end / ctx.sampleRate > 0.1) {
        stats.dropped += index - previous;
        previous = index;
        lastEnd = 0;
        analyzer._invalidateInput('late');
        // A late packet can still contain contiguous recorded samples.
        // Suppress live measurements and never use a suspended context.
        if (pcmToken != null && ctx.state === 'running' && !analyzer.waitingForRoomCheck && !analyzer.feedbackPaused) {
          handle.onFrame?.(extra || samples.subarray(0, 4096), end, false);
        }
        return;
      }
      const gap = index - previous - 1;
      stats.dropped += gap;
      if (gap >= 3) analyzer._invalidateInput('gap');
      const dt = gap >= 3 || !lastEnd ? 1 / 60 : (end - lastEnd) / ctx.sampleRate;
      previous = index;
      lastEnd = end;
      if (analyzer.waitingForRoomCheck || analyzer.feedbackPaused) return;
      if (!analyzer.isCalibrated && end - 4096 < analyzer.roomCheckStart * ctx.sampleRate) return;
      stats.endSample = end;
      stats.frames++;
      analyzer.timeDomainData.set(samples.subarray(0, 4096));
      main.transform(samples);
      high.transform(samples, 4096);
      energy();
      formants();
      consonants();
      analyzer._analyzeFrame(dt, end / ctx.sampleRate, main.magnitude);
      handle.onFrame?.(extra || analyzer.timeDomainData, end);
    } finally {
      if (extra && token === pcmToken) lend(reserve, token);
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

// A full-scale peak alone is not evidence of clipping. Look for a plateau
// at a digital rail or values exceeding it. Cannot detect analog saturation.
export function clippedWindow(samples) {
  let flat = 0, hot = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    if (!Number.isFinite(x) || Math.abs(x) > 1.001) return true;
    if (Math.abs(x) > 0.985 && ++hot > Math.max(2, 0.005 * samples.length)) return true;
    flat = Math.abs(x) >= 0.97 && Math.abs(x - samples[i - 1]) <= 1e-4 ? flat + 1 : 0;
    if (flat >= 2) return true;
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
