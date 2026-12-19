# Voice Analyzer Internal API Contract

This document defines the stable interface between the DSP analyzer and UI/game modes.

## Live measurements and display values

Use [measuredPitch and measuredResonance](../live-feedback.js) for the current indicators. A missing reading is `null`. The value zero is a valid resonance position. A reading requires current input, a running audio context, a usable pitch and an accepted frame. Paused feedback, a pending room check or clipping blocks a reading. A frame older than 150 ms is stale. A held ring adds no fresh measurement. [SessionController](../session-controller.js) samples at the analysis cadence, independently of rendering.

`VoiceAnalyzer.metrics` also contains values for animation and diagnostics. Some change gradually or decay after a measurement ends.

| Field | Meaning |
| --- | --- |
| `pitch`, `pitchEffort` | The same adaptive position in the pitch range, from 0 to 1. Neither estimates vocal effort. |
| `resonance` | Position in the current span from 0 to 1, or `null`. Check `resonanceHeld` before counting a new estimate. |
| `bounce`, `vowel`, `articulation` | Recent pitch variation, sustained voicing and high-frequency energy cues. |
| `energy` | Relative energy using the speaker's recent level distribution. A sustained vowel can have a value of zero. |
| `attack`, `weight` | Decaying onset cue and experimental tone proxy. Use `onsetMeasurement` for a single voiced onset. |
| `snrDb`, `snrTier`, `snrConfidence` | Smoothed voice-band signal-to-noise estimate in dB, its tier and confidence. Tiers start at 10 dB for yellow and 20 dB for green. |
| `speechLikelihood` | Optional gate score. The gate defaults to allowing all frames. |
| `resMethod`, `resSteadiness` | Legacy estimator diagnostics. The live spacing path uses the canonical LPC fit. |

The app has no tempo-variation reading. The syllable state is internal. The [practice guide](VOICE_ACOUSTICS.md) describes how to interpret current readings, windowed summaries and the separate recording analysis.

## Confidence contract

Consumers should treat the following analyzer fields as quality indicators:

- `pitchConfidence`
- `formantConfidence`
- `spectralTiltConfidence`
- `snrConfidence` (noise-relative trust; folds into the frame reliability gate)

Frame reliability is computed with `computeFrameReliability()` in `dsp-utils.js`, which now
accepts an optional `snrConfidence` (defaults to `1` = no-op for callers without an SNR
estimate). See `docs/DSP_CONTRACT.md` for the canonical feature-packet definition.

## Pitch fields and the update rate

- `currentPitch`: this frame's pitch in Hz, `0` when the frame has none. Use it for "is the
  voice pitched right now" inside analysis. Recorded review measures decoded audio separately.
- `lastPitch` is the legacy alias of `currentPitch`, including zero during silence.
- `lastVoicedHz` is held through unvoiced frames. Only for
  analysis that needs a recent F0 when the current frame has none (tilt band placement).
- `smoothPitchHz`: an EMA for display, also held. Not for statistics.
- `pitchConfidence` is `0` on every frame without pitch; it no longer carries the last voiced
  frame's value into the silence after it.
- The YIN search band is fixed (50–600 Hz). The learned `pitchProfile` range scales the pitch
  display only; it never limits what can be measured.
- Worklet packets drive analysis at 60 windows per second. The legacy polling
  fallback uses AnalysisClock to limit the update rate without repeating a snapshot.

## Room check (noise calibration)

- The first ~1 s of `update()` calls after `resetCalibration()` measure the room; then
  `isCalibrated` turns on and `noiseFloor` is set from those frames (loud outliers such as a
  cough are dropped first).
- `noiseCalibrationSpeechSuspected` is `true` when that second looked like someone talking
  (enough pitched frames and a level that moves; see `roomCheckLooksLikeSpeech` in
  `dsp-utils.js`). A voice measured as the room becomes the noise floor and hides quieter
  speech for the whole session, so the wizard offers to listen again and the app says so in
  its calibration message and on an empty session summary. `resetCalibration()` clears it.

## UI integration rules

- Use [alertValue](../live-feedback.js) for live cue thresholds. Use the clearly labeled windowed or session summaries for longer intervals.
- Do not re-normalize metrics in mode-specific renderers.
- Feature additions that need raw DSP values should be introduced via explicit analyzer fields and documented here.

## Recording ownership boundary

- `VoiceAnalyzer` owns the input `MediaStream`, `AudioContext`, source and analyser nodes for the
  session. `VoiceAnalyzer.stop()` stops tracks, disconnects the source, closes the context
  and drops the short-term waveform, spectra and analysis workspaces. A saved clip,
  the last session's summary and the reusable room calibration have separate owners.
- The recorder borrows `analyzer.stream` or receives continuous samples from
  `analyzer.capture`. For a playing file without a worklet it owns a separate
  output stream. Stopping a take leaves the shared session input running.
- The recording lifecycle owns recorder chunks, PCM fallback windows, metric snapshots, saved
  Blobs, playback elements, object URLs, recorder timers, and playback listeners. See
  [`RECORDING_LIFECYCLE.md`](./RECORDING_LIFECYCLE.md) for limits and release events.

## Module boundary

- [VoiceAnalyzer](../voice-analyzer.js) owns capture, pitch, canonical formant tracking and profile state. The export from `app.js` is retained for compatibility.
- [SessionController](../session-controller.js) owns frame sampling, session totals and windowed readouts. `VoxBallGame` extends it and owns presentation and resource disposal.
- [DSP utilities](../dsp-utils.js) implement numeric and reliability helpers. [VowelDrill](../vowel-drill.js) keeps temporary practice data separate from stored calibration.
- `resonanceVowelId` requires 300 ms of stable identity. `resonanceVowelCents` additionally needs a personal baseline for that vowel. Neither field feeds the live ring, scored history or cue thresholds.

## Sample clock and input health

On supported browsers the capture processor emits a 4,096-sample mono window and the aligned final 1,024 samples from the 2 kHz high-pass branch. Both end at the same exclusive AudioContext sample index. Hop n ends at 4096 + round(n × sampleRate / 60) relative to capture start. The first full window takes about 93 ms at 44.1 kHz or 85 ms at 48 kHz. The hop is about 16.7 ms, which differs from end-to-end latency.

The audio thread owns the rolling buffers and a pool of three transferable packets. The main thread computes the spectra and synchronous YIN from the same packet. The two main spectra share a transform and have independent linear-magnitude smoothing histories. VoiceAnalyzer.update is a no-op in this mode. Without AudioWorklet, update reads native AnalyserNodes on the caller's clock. That compatibility path has timing limitations.

VoiceAnalyzer.captureStats describes the last input. The mode is sample-clock or polling. Input and context sample rates can differ. Missing track settings stay unknown. The counters measure windows, so several clipped windows can represent one overloaded interval. A plateau at a digital rail or an over-range value suppresses current confidence. This check cannot detect every form of analog clipping. Three in-flight packets bound the queue. A skipped sequence increments `dropped`. A packet more than 100 ms late cannot supply a live reading. During an explicit worklet WAV recording, a running context can still supply contiguous samples to the [recorder](RECORDING_LIFECYCLE.md#audio-clock). The analyzer clears current evidence on suspension. The browser can suspend the audio context independently of rendering.

VoiceAnalyzer.onMeasurement(dt) runs once per completed analysis. Session pitch uses the current pitch when confidence exceeds 0.35. The display animation can interpolate independently. Pitch confidence returns to zero on an unvoiced window. Session prosody integrates eligible voiced time separately from the rolling sparkline. Guided calibration is excluded from these totals. A change of display span resets the control-scale aggregate.
