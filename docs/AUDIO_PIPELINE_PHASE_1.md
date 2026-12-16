# Phase 1 • Audio pipeline and measurement accuracy

Work on codex/audio-pipeline, based on be7f6cc. This report supersedes the capture, timing and calibration findings in PROGRAM_REVIEW.md. Scope is one active practice session.

## What changed

1. **Input.** Local and phone capture prefer mono and default to processing off. The browser may negotiate other settings. Settings → Input Source → Input diagnostics exposes the context rate, available track settings and window counters. A remote track describes what reaches the receiver. The sending phone checks its own processing settings. The file path avoids the room prompt and closes the session at end of playback. The hosting policy allows local blob audio.
2. **Timing.** A small AudioWorklet captures aligned source and high-pass audio. A 4,096-sample window advances at 60 hops per second with three reusable packets. Overloaded clients account for missed hops. Late packets, clipping and suspension invalidate feedback. The display reads completed measurements. See ANALYZER_API.md for the fallback and timing details.
3. **Analysis.** Pitch and spectra now use one source window. The former worker returned a previous pitch asynchronously and could repeat it indefinitely. Synchronous YIN retains the tested octave correction. A reversed parabolic interpolation sign was corrected in both web implementations and the three device ports. The main spectrum and formant view share one Blackman transform with independent smoothing.
4. **Calibration.** The welcome prompt no longer contributes to room measurements. Median and scaled median absolute deviation replace mean and standard deviation. A detected burst discards the contaminated spectral sum and the UI recommends repeating the room check. Ambient spectral tilt is no longer subtracted as microphone response. Articulation uses one high-frequency baseline. Guided vowel holds reject duplicate and clipped frames. A failed or cancelled setup restores its previous ceiling and span configuration.
5. **Consumers.** The session counts completed analysis windows, excludes wizard activity and separates pitch measurements from animation smoothing. The pitch summary accepts a confident steady vowel even when adaptive energy approaches its median. The bounded chart and full voiced-time average have separate storage. A new display span starts a new control-scale aggregate. WAV capture consumes the unseen portion of each window. See RECORDING_LIFECYCLE.md for endpoint and interruption behavior.

## Evidence

| Check | Result |
|---|---|
| 137 sine frequencies from 80 to 420 Hz, 2.5 Hz steps | Maximum standalone web error fell from 33.21 to 0.28 cents at 44.1 kHz and 29.38 to 0.25 cents at 48 kHz. The live estimator and standalone estimator both stayed within 0.5 cents on the sweep. |
| Original and revised analyzer on the same Rainbow Passage windows | Before interpolation correction, 115 of the original 210 confident frames had fresh detections at 735-sample hops. All 115 detections matched. The remaining 95 carried a prior value. At 4,096-sample hops the split was 19 fresh and 12 stale. The regression ranges now count fresh detections. |
| Browser-generated 180 Hz stream | Chrome and Firefox returned within 0.01 Hz in the sampled run. Both passed suspend, resume and silence checks. |
| Two-second 220 Hz WAV, 44.1 kHz, repository media policy | Session means on the final browser run were 220.010 Hz in Chrome and 220.000 Hz in Firefox, up from about 215 Hz with the animated readout. Both released audio at EOF. |
| Fixed synthetic pitch glide and silence | Identical sequences of pitch, confidence and energy for simulated 30, 60 and 120 Hz paints. A forced late packet was discarded. |
| PCM and gap accounting | Worklet ring tests recovered every sample across 61 windows at both rates. A 4,896-sample recording round-tripped through WAV without duplicates. Consumer stall exhausted the three buffers and produced an observable sequence gap. |
| Room transient | Twelve RMS readings at 0.003 plus one at 0.1 produce a 0.010 scalar floor and discard the contaminated spectrum. |
| Session average | Four simulated minutes split evenly between scores 1 and 0 produce a mean of 0.5 with only 240 chart points retained. |

The configured test:all command completed with the project's existing quarantine flags. A later full Node run passed 452 tests. Two additional tests for stale calibration windows and display-rate independence passed separately. Browser smoke passed in Chrome and Firefox. The T-Watch and necklace C++ host suites passed using a temporary Zig C++ compiler with M_PI defined on Windows. T-Watch returned 120.007 Hz and 220.055 Hz in its tone tests. The Wear OS implementation was edited but not built. No physical microphones, watches, phone links or necklaces were tested. Chrome also logged an intermittent manifest icon warning.

## Remaining accuracy risks

**Noisy resonance remains unreliable.** The synthetic live pooled precision was 91.7% clean, 37.3% at 20 dB SNR and 44.1% at 12 dB SNR. The latter two figures are slightly below the pre-change 37.4% and 44.6%. At 6 dB the analyzer abstained on every frame. The /ɝ/ vowel still had no correct classifications at 110, 130 or 180 Hz. Both strict checks remain below their existing thresholds. Do not interpret a successful aggregate CI run as accurate resonance in noise.

The two-rate recorded-speech harness uses mock spectra. Its regression bands do not establish perceptual accuracy. The browser probes exercise actual Web Audio with known tones. Neither test establishes accuracy across real speakers and microphones. Fixed sample windows span different durations at different sample rates. The capture thread is bounded, but the FFT and YIN still compete with UI work on the main thread. The legacy polling fallback remains sensitive to render timing. A digital clipping check cannot identify all analog distortion. A sustained contaminant can defeat a robust room estimate.

## Reproduce and extend

Run npm ci, npm run test:all, then npm run test:browser-smoke in each installed browser. Use the BROWSER environment variable to select firefox. Run npm run test:resonance-validity and npm run test:resonance-rhotic separately to expose the strict failures. Five command-line tools now compare normalized file URLs so a Windows path with spaces actually runs the checks.

The next measurement study should compare independent frame-level F0 labels on connected speech, including breath, consonant transitions, pitch jumps, low and high voices, room noise and phone compression. Report cents error on voiced frames, octave mistakes, false voicing, missing readings, onset delay and recovery time separately. Test the same source through direct PCM, speaker-to-microphone, and phone paths. Use the counters to decide whether moving computation off the main thread is necessary. No cross-session storage is needed for these checks.
