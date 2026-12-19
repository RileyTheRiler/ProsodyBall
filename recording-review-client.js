// Keep the recording in this tab. Only mono samples cross the worker boundary.
// No URL, filename, device ID or microphone permission is needed for analysis.
import { analyzeRecording, REVIEW_SAMPLE_RATE } from './recording-analysis.js';
import { RECORDING_LIMITS, monoWav } from './recording-lifecycle.js';

const MAX_SECONDS = RECORDING_LIMITS.maxDurationMs / 1000;
const MAX_BYTES = RECORDING_LIMITS.maxActiveAudioBytes;
const limitMessage = 'Choose a recording up to 10 minutes and 64 MB.';
const decodeMessage = 'This browser couldn’t read that recording. Try a WAV or MP3 file.';

function ensureActive(signal) {
  if (signal?.aborted) throw new DOMException('Review cancelled', 'AbortError');
}

export function checkRecordingSize(blob, duration = null) {
  if (!blob?.size) throw new Error('This recording is empty. Choose another file.');
  if (blob.size > MAX_BYTES || (Number.isFinite(duration) && duration > MAX_SECONDS + 1)) {
    throw new Error(limitMessage);
  }
}

// Pick the strongest channel instead of summing stereo into silence on
// opposite-polarity microphones. Use variance so DC bias cannot win.
// copyFromChannel returns an independently transferable buffer.
export function readMono(buffer, channel) {
  if (buffer.length > REVIEW_SAMPLE_RATE * (MAX_SECONDS + 1)) throw new Error(limitMessage);
  if (!buffer.length || !buffer.numberOfChannels || buffer.sampleRate !== REVIEW_SAMPLE_RATE) {
    throw new Error(decodeMessage);
  }
  if (channel != null && (!Number.isInteger(channel) || channel < 1 || channel > buffer.numberOfChannels)) {
    throw new Error('This channel is unavailable. Open the recording again.');
  }
  // Some recorders duplicate a mono microphone on two tracks. Leave the
  // controls and original playback alone when the decoded samples match.
  let channelChoice = false;
  if (buffer.numberOfChannels > 1) {
    const first = buffer.getChannelData(0);
    for (let c = 1; c < buffer.numberOfChannels && !channelChoice; c++) {
      const next = buffer.getChannelData(c);
      for (let i = 0; i < first.length; i++) {
        if (first[i] !== next[i]) { channelChoice = true; break; }
      }
    }
  }
  let best = (channel ?? 1) - 1, max = -1;
  if (channel == null && channelChoice) {
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const input = buffer.getChannelData(c);
      let sum = 0, squares = 0;
      // A regular stride can land on the same point each period of a
      // sustained vowel or miss a short sound in a long recording.
      for (let i = 0; i < input.length; i++) {
        const x = input[i];
        sum += x;
        squares += x * x;
      }
      const variance = squares / input.length - (sum / input.length) ** 2;
      if (variance > max) {
        max = variance;
        best = c;
      }
    }
  }
  const samples = new Float32Array(buffer.length);
  if (buffer.copyFromChannel) buffer.copyFromChannel(samples, best);
  else samples.set(buffer.getChannelData(best));
  return { samples, channel: best + 1, channels: buffer.numberOfChannels, channelChoice };
}

async function decode(blob, signal, channel) {
  const Context = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!Context) throw new Error('Audio review needs a browser with Web Audio support.');
  let audio;
  try {
    const context = new Context(1, 1, REVIEW_SAMPLE_RATE);
    const bytes = await blob.arrayBuffer();
    ensureActive(signal);
    // Support browsers implementing either decodeAudioData signature.
    audio = await new Promise((resolve, reject) => {
      context.decodeAudioData(bytes, resolve, reject)?.then(resolve, reject);
    });
  } catch {
    ensureActive(signal);
    throw new Error(decodeMessage);
  }
  ensureActive(signal);
  return readMono(audio, channel);
}

// A section decode can reuse its input. A multichannel review still needs
// the original float samples for measurement, before worker transfer.
function pcmPreview(samples, preserve = false) {
  const size = samples.length * 2;
  const pcm = preserve ? new DataView(new ArrayBuffer(size)) : new DataView(samples.buffer, samples.byteOffset, size);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    pcm.setInt16(i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return new Blob([pcm]);
}

// Some MediaRecorder files cannot seek accurately and a timer that pauses
// a player can overshoot a vowel. Decode once on first section playback.
// Keep at most one mono PCM16 preview (~25 MiB at 10 minutes) in the dialog,
// never in the recording list, analysis result or reference.
export async function sectionAudio(blob, whole, signal) {
  ensureActive(signal);
  checkRecordingSize(blob, whole.duration);
  const { samples, channel } = await decode(blob, signal, whole.channel);
  ensureActive(signal);
  if (channel !== whole.channel || samples.length !== Math.round(whole.duration * REVIEW_SAMPLE_RATE)) {
    throw new Error(decodeMessage);
  }
  return pcmPreview(samples);
}

export function playbackWav(pcm, from, to) {
  const byte = seconds => Math.round(seconds * REVIEW_SAMPLE_RATE) * 2;
  return monoWav(pcm.slice(byte(from), byte(to)), REVIEW_SAMPLE_RATE);
}

async function analyzeLocally(samples, settings, signal, progress) {
  let last = -Infinity, percent = 0;
  return analyzeRecording(samples, settings, async ratio => {
    ensureActive(signal);
    // Full model retries cost more than silence. Use a time budget to
    // keep input and Cancel responsive on slower devices, without a
    // timer for every few frames of an otherwise quick recording.
    if (performance.now() - last < 8) return;
    const next = Math.floor(ratio * 100);
    if (next > percent) progress(percent = next);
    // A prioritized continuation can run ahead of input-independent
    // timers for the entire review. Give ordinary page tasks a turn.
    await new Promise(resolve => setTimeout(resolve, 0));
    ensureActive(signal);
    last = performance.now();
  });
}

// Wait for a ready signal before transferring ownership. Browsers that
// reject module workers (or an unavailable offline worker script) can
// still use precisely the same solver without a second copy of the audio.
function analyzeInWorker(samples, settings, signal, progress) {
  return new Promise((resolve, reject) => {
    let worker, timer;
    let sent = false, done = false;
    const finish = (error, review) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      worker?.terminate();
      if (error) reject(error);
      else resolve(review);
    };
    const abort = () => finish(new DOMException('Review cancelled', 'AbortError'));
    const fail = () => finish(sent ? new Error('Analysis stopped. Try a shorter recording.') : null, null);
    try {
      worker = new Worker(new URL('./recording-analysis-worker.js', import.meta.url), { type: 'module' });
      signal?.addEventListener('abort', abort, { once: true });
      timer = setTimeout(fail, 5000);
      worker.onerror = worker.onmessageerror = event => {
        event.preventDefault?.();
        fail();
      };
      worker.onmessage = ({ data }) => {
        if (done) return;
        if (data?.ready && !sent) {
          clearTimeout(timer);
          try {
            worker.postMessage({ samples, settings }, [samples.buffer]);
            sent = true;
          } catch { fail(); }
        } else if (data?.review) finish(null, data.review);
        else if (Number.isFinite(data?.percent)) progress(data.percent);
        else fail();
      };
    } catch { fail(); }
  });
}

export async function reviewAudio(blob, {
  settings, signal, duration, onProgress = () => {}, channel: requested, onChannelAudio,
} = {}) {
  ensureActive(signal);
  checkRecordingSize(blob, duration);
  const { samples, channel, channels, channelChoice } = await decode(blob, signal, requested);
  ensureActive(signal);
  onProgress(0);
  ensureActive(signal);
  if (channelChoice && onChannelAudio) onChannelAudio(pcmPreview(samples, true));
  let result;
  if (typeof Worker === 'function') {
    result = await analyzeInWorker(samples, settings, signal, onProgress);
  }
  ensureActive(signal);
  if (!result) result = await analyzeLocally(samples, settings, signal, onProgress);
  ensureActive(signal);
  onProgress(100);
  return { ...result, channel, channels, channelChoice };
}
