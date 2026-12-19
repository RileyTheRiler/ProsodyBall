# Vox Ball follow-up review

**Recommendation** — Keep these changes in review. Use live pitch and spacing for exploration. For a closer comparison, repeat the same vowel at a similar comfortable pitch, record it and examine the middle of the hold. Listen when ready. A gap means the evidence did not support a reading.

## What changed for practice

- **Charts → Compare a held vowel** sets a two-second reference for any vowel the speaker chooses. The display compares the overlapping formants, reports changes in spacing and F2 in Hz, and shows an overall shift in cents. It pauses if pitch changes by over two semitones. A new setup or session clears this temporary reference.
- **Guided resonance setup** retains vowel summaries with the calibration. Extended setup repeats five prompts three times. A suggested vowel can be wrong, particularly for a different accent or inventory. The automatic comparison requires a stable classified vowel with a personal reference. The ring, averages and alerts stay on the same range throughout.
- **Charts → LPC envelope and harmonics** plots the fitted model and measured spectrum at estimated harmonic positions. Each trace uses its own peak. Experimental tone balance is hidden by default. It cannot establish strain or vocal weight.
- **Review a recording** allows dragging in either direction to select a section. Use Shift and an arrow key on the position slider to jump one second. Selection leaves the audio intact. Review and session summaries show coverage.
- Headphone confirmation, adjustable monitoring level and sustained-tone muting reduce some feedback risks. Check the output at low volume. The detector can miss feedback or mute a held tone.
- Phone pairing discloses network services and shows matching digits on both devices. Verify them before speaking. The check depends on the user comparing the digits. The local Hue helper binds to loopback and keeps credentials outside the project. Necklace cues start disabled and require fresh, sustained evidence.

## Replay of 1,200 words from 100 speakers

The [Hillenbrand procedure](RECORDING_REVIEW.md#how-to-reproduce-the-measurement-check) uses 913 eligible spacing targets. Each cell below gives **within 5% / emitted / eligible**. Missing readings stay in the last denominator. Center comparisons use the reference time, and vowel comparisons use the median of available estimates across the vowel. This is a known regression set. No tuning used the held-out speakers in this review.

| Analysis | Pitch at center | Spacing at center | Spacing across vowel |
| --- | ---: | ---: | ---: |
| Live at `3a8751f` | 1,172 / 1,200 / 1,200 | 725 / 814 / 913 | 824 / 907 / 913 |
| Live after review | 1,174 / 1,200 / 1,200 | 720 / 813 / 913 | 823 / 906 / 913 |
| Recorded after review | 1,175 / 1,200 / 1,200 | 839 / 898 / 913 | 845 / 910 / 913 |

Recorded center results match the previously documented recording baseline. Correct spacing at the center including gaps was 91.9% recorded and 78.9% live. The strict live check **fails** by one emitted spacing and five accurate spacings. The 39-speaker development split moved in the opposite direction on accurate centers, from 282/320 emitted to 284/319 emitted out of 360 eligible. Changes to tracking and weighting affect which windows pass. These checks do not isolate a single cause or establish an overall improvement.

Run the following after preparing the local audio. The final command exits nonzero on the current live regression. The ordinary test suite works without private copies of the research audio.

```sh
node tools/holdout-eval.mjs --check
node tools/holdout-eval.mjs --live --check
```

The reserved manifest records [DiapixFL](https://doi.org/10.7488/ds/139) as a candidate for independent English and Spanish testing. Its [vowel table](https://zenodo.org/records/14411925) lists F1 through F3. Audio access, alignment and a separate scoring protocol are unresolved. No multilingual scores are claimed.

## Synthetic recordings

The fixed seed 1963441 challenge has 180 clips per table cell. Values are **emitted / within 5% / over 10% error** for valid targets. The two-resonator condition has no spacing target and counts false readings.

| Condition | Four or five resonators | Three resonators | Two resonators |
| --- | ---: | ---: | ---: |
| Clean | 158 / 141 / 6 | 113 / 105 / 5 | 0 of 180 |
| 20 dB | 78 / 72 / 1 | 39 / 39 / 0 | 0 of 180 |
| 12 dB | 37 / 34 / 0 | 10 / 10 / 0 | 0 of 180 |

The two additional seeds 5142 and 623003 produced zero readings in 1,080 two-resonator cases. Under noise, high precision among the few readings can coexist with very low coverage. A steady hold and a quieter room can help. Confidence thresholds should stay visible in the test results.

## Live pitch sweep

`node tools/held-vowel-grid.mjs --rate=48000` varies pitch from 90 to 400 Hz with fixed filters, four vowels and two tract scale factors. It scores the median after warm-up. Of 256 holds, 224 yielded readings. Of those, 218 stayed within 0.10 of the matching 130 Hz control value. Six /u/ holds at scale 1.17 exceeded that difference when F4 dropped out. All 32 /i/ holds at that scale failed the fit check even with four detected poles. Relaxing the gate could also admit wrong pole assignments. The 11,776 timed capture steps had a median of 1.67 ms and a 95th percentile of 2.90 ms in one cloud run. Device latency includes other costs.

The personal-reference arithmetic test uses the same known vowel with a uniform 6% shift, about 101 cents. It tests the formula independently of audio extraction. It cannot establish across-session repeatability. The review authors’ original E1–E12 scripts were unavailable. The repository tests and the new grid are separate experiments.

## Verification and limits

- `npm run test:all` passed after the module split, including the fixed recording challenge. The subsequent core rerun passed 673 unit tests and the audio, evaluation and pitch checks.
- Chromium and Firefox exercised small windows, keyboard controls, audio permissions, guest sessions, phone simulation, file import, playback, section selection and offline reload. At 320 × 180 and 320 × 256 the app scrolls to expose controls. A Chromium axe scan of the menu and expanded charts returned no WCAG A/AA findings for the tested states.
- C++ host checks and 15 Kotlin host tests passed. No physical Bluetooth device, Android package, watch, iOS Safari session, real microphone path or screen reader was tested in this cloud run.
- Matched-vowel changes are exploratory. Automatic switching of the main meter, continuous extra LPC solves, trajectory-based ceiling selection, corrected harmonic weighting and time-warped phrase comparison remain unvalidated. The current recording comparison retains aggregate reference data and checks pitch, coverage and comparable analysis settings.
- These tests do not measure perceived gender, comfort, vocal health or therapy outcomes. The app cannot infer a client's goals. Follow the speaker’s own description of what they want to explore.
