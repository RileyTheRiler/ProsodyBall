# Phase 2 · Web pitch and voicing

Run `node tools/pitch-accuracy.mjs --check` for the detector benchmark and
`node tools/run-eval-harness.mjs` for downstream regression checks. The first
command also measures the optional speech filter on the recorded passage.
Both use local fixtures. The watch implementations need separate validation.

## Follow-up checks for weak fundamentals and low tones

The [acoustic validation report](ACOUSTIC_VALIDATION.md) adds coverage,
errors and failure cases for short words, narration, singing, mains tones
and imported audio. The Phase 2 tables below record earlier versions.

- `npm run test:pitch-harmonics` challenges the period search with loud
  third and fifth harmonics and a separate set of synthesized vowels. A
  strong third harmonic can create a convincing trough at two thirds of
  a period. Checking only integer multiples of that trough can land at
  two periods and halve the displayed pitch. The updated detector looks
  for a much deeper intermediate match and tests weak fundamentals.
- `npm run test:hum` covers both 50 and 60 Hz interference, low notes,
  background-only windows and pitched vowels. The app still admits
  pitches down to 50 Hz. It checks for a strong narrow background line,
  measures how its level compares with the quiet room and can retry the
  pitch search after removing that component. The original spectrum
  remains available to verify upper harmonics and formants.
- Recorded analysis can check adjacent windows for support. In both modes
  a stable tone can still be mistaken for voice. The room check and clip
  guidance now identify possible low-tone interference. Pitch and
  resonance can legitimately have different coverage.

## What changed

The worklet supplies fixed sample hops at 60 Hz. A shared YIN detector compares
the latest 20 ms with earlier samples at candidate periods. Only the pitch
channel is low-pass filtered. The detector locates valleys in the normalized
difference curve, refines the period on the raw difference curve and checks
for a weak fundamental before accepting a marginal octave correction.
It searches 50–600 Hz regardless of the learned display range.

Integration with Claude's branch through `379fdaf` retains its semitone
contour, room retry, transient screening and UI changes. Its display clock
limits the legacy polling fallback. A current pitch of zero clears confidence
and excludes the frame from voiced statistics. Only the separate display
and spectral reference fields can hold an earlier note. A periodic sound,
including a hum, can still produce a pitch. The speech filter is optional.

## Current glide check

The live readout now gives extra weight to the latest 14 ms **only** when
that interval covers two or more periods of the accepted note. It can move
the interpolated period by less than 0.3%. Voicing, the choice of harmonic
and confidence use the full window. Recorded reviews and the centered
voicing check for resonance keep their original time weighting.

The benchmark sweeps eight rising and falling contours through five
resonator configurations in 360 ms, sampling 17 times per contour. The
counts below include missed readings. The reference is the frequency of
the excitation at the end of the input buffer. A difference of at most
50 cents counts as agreement.

| Sample rate | Uniform weighting | Recent weighting | Agreement at a 15 ms delay, both |
|---|---:|---:|---:|
| 22.05 kHz | 445/680 | 472/680 | 676/680 |
| 44.1 kHz | 442/680 | 475/680 | 677/680 |
| 48 kHz | 437/680 | 476/680 | 674/680 |

Neither version made an error over 300 cents on these synthetic glides.
The unshifted 22.05 kHz Rainbow Passage comparison remained at 212/322,
with 3/236 false voiced frames. This change mainly affects fast glides.
The benchmark cannot establish latency on a particular microphone or phone.

## Original Phase 2 measurements

The Phase 1 column comes from a local snapshot taken before the Phase 2
detector changes. The original `be7f6cc` sweep exceeded five cents on 844
of 1,284 trials at 44.1 kHz and 792 at 48 kHz. Phase 1 fixed the direction
of interpolation. Both later versions stayed below five cents throughout.

| Test | Phase 1 | Integrated |
|---|---:|---:|
| Worst absolute error, 44.1 kHz | 0.292 cents | 0.035 cents |
| Worst absolute error, 48 kHz | 0.249 cents | 0.029 cents |
| 160→240 Hz step, 44.1 kHz | 142.9 ms | 26.2 ms |
| 160→240 Hz step, 48 kHz | 135.3 ms | 35.3 ms |
| Recorded voiced frames within 50 cents, out of 322 | 19 | 212 |
| False voiced frames, out of 236 | 77 | 3 |
| Errors over 300 cents on paired voiced readings | 81 | 0 |
| Median absolute error on paired voiced readings | 288.9 cents | 25.1 cents |

The sweep uses 4,096 samples at amplitude 0.3, every integer frequency from
80 to 400 Hz, and four starting phases. The step records the first hop
within 25 cents. It excludes device, browser scheduling and rendering latency.
All 4,320 synthetic vowel windows were within 50 cents across five vowels,
eight pitches, three rates and clean, 12 dB and 6 dB conditions. All 300
white-noise windows returned zero. These deterministic cases overlap in time.

### Recorded speech

The Rainbow Passage is one speaker. To regenerate the comparison track, run
`python tools/reference-pitch.py` with `praat-parselmouth==0.4.7`.
Praat autocorrelation and cross-correlation must agree on voicing and be
within 50 cents for voiced labels. The 5 ms grid excludes disagreements and
missing context, leaving 558 of 596 live comparisons. This is an algorithmic
reference with uncertain transitions and potential shared errors.

At the unshifted frame end, the detector found 255 of 322 voiced frames.
It missed 67 and measured 43 more outside the 50-cent tolerance. The optional
speech gate reduced correct readings to 209 and left three false positives.
Moving the reference back 25 ms yielded 220 correct versus 13 in Phase 1
before the optional gate. The best alignment over 0–250 ms moved from
215 ms to 10 ms. Selecting the best delay on this recording is exploratory.

| Direct detector, correct out of 322 | 22.05 kHz | 44.1 kHz | 48 kHz |
|---|---:|---:|---:|
| Original gain | 212 | 212 | 211 |
| Half gain | 211 | 211 | 210 |
| Quarter gain | 209 | 208 | 208 |
| 12 dB SNR | 204 | 203 | 205 |
| 6 dB SNR | 186 | 186 | 187 |

The higher rates use linear interpolation of the same file at matched
timestamps. Noise is seeded white noise relative to whole-file RMS, with
its RMS supplied as the measured pitch room floor. These tests isolate
the detector. Real room calibration, varied speakers, breathy and irregular
voices and microphone processing still need independent measurement.

## Downstream limits at Phase 2

For current resonance tests, see [voice acoustics](VOICE_ACOUSTICS.md)
and [recorded review](RECORDING_REVIEW.md).

The legacy 4,096 and 735 sample hops at 22.05 kHz represent about 186 ms
and 33 ms. The live replay alternates 367 and 368 samples. Regression bands
were updated because replacing stale pitch changes formant selection.
At the legacy 4,096 hop, formant frames fell from 11 to 3. At 735 samples
mean normalized resonance moved from about 0.42 to 0.623. The live replay
gave 368 formant frames and 0.496 mean resonance. These are change detectors,
not evidence of better resonance accuracy.

The existing resonance suite allows known failures. Live pooled precision
was 91.7% clean, 37.3% at 20 dB and 43.6% at 12 dB (previously 44.1% at
12 dB). The /ɝ/ check also remains below target. Future resonance work
should compare pitch and spectral evidence at matched times, especially
during transitions, and validate against additional labeled speakers.
