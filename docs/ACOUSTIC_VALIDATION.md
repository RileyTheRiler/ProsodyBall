# How the voice feedback was checked

The [review summary](REVIEW_FOLLOWUP.md) gives the main results. This page separates accuracy against published labels, agreement with another algorithm, repeatability on human recordings, synthetic tests with known inputs and browser compatibility. Each answers a different question.

**Interpretation.** Estimated formant spacing (ΔF) depends on articulation, pitch, signal quality and which peaks the model can resolve. A consistent estimate can still be wrong. A missing estimate can hide an especially difficult sound. Report both the number issued and the number of possible measurements. [Anikin and colleagues](https://link.springer.com/article/10.3758/s13428-023-02288-x) discuss bias in formant-based estimates. [Physical-model measurements](https://pmc.ncbi.nlm.nih.gov/articles/PMC10858790/) illustrate the difficulty of locating a formant among widely spaced harmonics. [Research on English rhotics](https://pmc.ncbi.nlm.nih.gov/articles/PMC5313169/) describes the unusually low third formant on r-colored sounds.

## Short English words

Follow [recording preparation and scoring](RECORDING_REVIEW.md#how-to-reproduce-the-measurement-check). Keep the research files local. No Hillenbrand audio is included in the project. The speaker number determines the split. Numbers congruent to 1 modulo 4 are for development, with 39 speakers, 468 pitch targets and 360 eligible spacing targets. The remaining 100 speakers have 1,200 pitch and 913 spacing targets. They provide a known regression test. The two commands below check the frozen thresholds for center pitch agreement, center spacing coverage and center spacing agreement.

```sh
node tools/holdout-eval.mjs --check
node tools/holdout-eval.mjs --live --check
```

The [main results table](REVIEW_FOLLOWUP.md#did-the-live-regression-recover) counts every eligible word, even if the app returned nothing. In the development tests below, counts show **within 5% / issued**. Each row still has 360 spacing targets. The center statistic uses the median of readings in five adjacent positions. The vowel statistic uses the median across the labeled vowel. Both compare against the same labeled steady-state peak pattern.

| Development condition | Spacing at center | Spacing across vowel |
| --- | ---: | ---: |
| Clean, recorded | 341 / 357 | 339 / 359 |
| Clean, live | 294 / 330 | 326 / 355 |
| Live, reordered words, rotation 3 | 300 / 337 | 331 / 357 |
| Live, rotation 6 and 0.85 s gaps | 227 / 238 | 322 / 347 |
| Live, 20 dB white noise | 257 / 297 | 307 / 348 |
| Live, 12 dB pink noise | 157 / 177 | 271 / 314 |

Longer gaps clear the history used to start the live meter. For short words, the center can pass before a reading appears. Noise remains particularly difficult on r-colored vowels. Of five live readings on those vowels with white noise, four were over 0.10 of the meter range from the label-based control. With pink noise, three of four were outside. The app cannot determine which individual readings are wrong.

```sh
node tools/recording-benchmark.mjs --split=dev --live --rotation=3
node tools/recording-benchmark.mjs --split=dev --live --rotation=6 --gap=0.85
node tools/recording-benchmark.mjs --split=dev --live --snr=20 --color=white
node tools/recording-benchmark.mjs --split=dev --live --snr=12 --color=pink
```

## Low voices and mains interference

The [noise generator](../tools/mains-fixture.mjs) adds a drifting 50 or 60 Hz line, harmonics and pink noise at 12 dB signal-to-noise over the entire signal, including pauses. The live replay uses a separate background sample for room calibration. The recorded analyzer only gets the take. The earlier detector is the version before the background-specific retry in `2fda98f`. Center counts are **within 5% / issued** out of the same 468 development targets. Pause counts are all pitch readings in windows wholly inside inserted silent gaps with noise added.

| Condition | Earlier pitch | Updated pitch | Earlier pause readings | Updated pause readings |
| --- | ---: | ---: | ---: | ---: |
| 60 Hz recorded | 387 / 464 | 457 / 467 | 2,466 / 2,535 | 7 / 2,535 |
| 50 Hz recorded | 446 / 466 | 460 / 467 | 847 / 2,535 | 10 / 2,535 |
| 60 Hz live | 391 / 468 | 457 / 468 | 0 / 3,043 | 0 / 3,043 |
| 50 Hz live | 450 / 468 | 459 / 468 | 0 / 3,043 | 0 / 3,043 |

Run `node tools/recording-benchmark.mjs --split=dev --snr=12 --color=hum60`. Repeat with `--color=hum50`, then add `--live` to each. These are controlled additions to word recordings. Real fans, automatic gain control and codec processing can behave differently.

`npm run test:hum` adds independent synthetic checks. On the first recording grid, 77 of 80 clip medians were within 5%, with 79 issued. The other grid had 160 of 160 within 5%. Pitch appeared in 210 of 7,280 and 84 of 14,560 noise-only windows respectively. Neither grid reported spacing in those gaps. **Very low pitch remains difficult.** The first grid at or below 70 Hz had 27 of 30 medians within 5% and accounted for 193 of the 210 pause readings.

In live replay of 52 synthetic clips per rate, 2,433 of 2,496 scored vowel frames were within 5% of the pitch target at each rate. At 44.1 kHz the app issued 2,433 pitch and 2,223 spacing readings. At 48 kHz it issued 2,434 pitch and 2,173 spacing readings. All issued spacings met the 5% criterion in this particular pattern. There were no pitch or spacing readings in the 5,044 noise-only frames at either rate.

## Spoken passages

The [preparation script](../tools/prepare-narration.sh) downloads three audio excerpts and their source notes, then verifies the hashes. The [librosa data snapshot](https://github.com/librosa/data/tree/d151e0470d92f6bd3c8822e0f255e4376bdf6184/audio) credits [LibriSpeech SLR12](https://www.openslr.org/12/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The narrators are Heather Barnett, *Sense and Sensibility*, chapter 18, Anders Lankford, *The Age of Chivalry*, chapter 18, and Garth Comira, *Ashiel Mystery*, chapter 2. The script decodes these excerpts to 16 kHz mono PCM and creates local comparison tracks. It requires FFmpeg, curl, sha256sum and Python with `praat-parselmouth==0.4.7`.

```sh
bash tools/prepare-narration.sh
node tools/narration-check.mjs
node tools/narration-check.mjs --floor=50
```

The [reference script](../tools/reference-pitch.py) uses Praat autocorrelation and cross-correlation at 5 ms steps with a 550 Hz ceiling. A voiced label requires agreement within 50 cents. An unvoiced label requires agreement on no pitch. Disagreements and missing context are excluded. Replay uses the same nominal sample times as the word test. These approximately 45 seconds give an algorithm comparison without hand-verified pitch, voicing or spacing. Adjacent frames overlap.

| Reference floor and path | Within 50 cents / issued / voiced labels | Over 300 cents | Pitch on unvoiced labels | Excluded frames |
| --- | ---: | ---: | ---: | ---: |
| 60 Hz live | 1,244 / 1,278 / 1,425 | 16 | 28 / 986 | 304 |
| 60 Hz recorded | 1,006 / 1,049 / 1,201 | 8 | 27 / 833 | 228 |
| 50 Hz live | 1,269 / 1,317 / 1,482 | 13 | 4 / 955 | 278 |
| 50 Hz recorded | 1,011 / 1,065 / 1,230 | 9 | 13 / 796 | 236 |

Changing the reference floor changes which frames are labeled. Both runs use the same app readings. The background retry reduced recorded pitch on unvoiced labels from 60 to 27 at the 60 Hz floor and from 46 to 13 at 50 Hz. It also added **one disagreement over 300 cents** at each floor. The live counts were unchanged. A pitch-like low sound can be speech, background or both. No single threshold resolves all cases.

## Two sections of a sustained human vowel

The [VocalSet v1.2 recordings](https://zenodo.org/records/1442513) are by Wilkins, Seetharaman, Wahl and Pardo (2018). The [pinned source and attribution](https://raw.githubusercontent.com/mblackman/vocalset-vowel-voicebanks/c48ab544e94e9788fec11be52b365026bb4a017c/source/ATTRIBUTION.md) provide 100 original sustained straight-vowel files under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The test uses five vowels per singer, about 985 seconds in total. It resamples only for the recorded path. The optional preparation script checks the combined file digest and keeps the audio and credits in the ignored cache. The same Python dependency as the narration check is required.

```sh
bash tools/prepare-vocalset.sh
node tools/vocalset-check.mjs --split=dev
node tools/vocalset-check.mjs --split=dev --live
node tools/vocalset-check.mjs --split=check
node tools/vocalset-check.mjs --split=check --live
```

**Selection.** The [check](../tools/vocalset-check.mjs) separates singers by even and odd singer number within the original filename groups. Identifiers never enter the estimator. The even group has 9 singers and 45 files. The second group has 11 singers and 55 files. It was run after specifying the scoring procedure, without adjusting the estimator on those results.

Praat agreement as above uses a wider 50–800 Hz search here. Only these reference labels select notes. Bridge at most 50 ms of missing labels. Split at pitch steps over two semitones. A run needs 1.70 seconds. Take two central 0.70-second sections separated by 0.10 seconds. Require voiced agreement on at least 90% of each section, a combined middle-80% span of at most two semitones and section medians at most one semitone apart.

The first group yielded 123 long runs, of which 3 were unsettled and 17 outside the app's pitch range. The second yielded 131, with 13 unsettled and 20 out of range. Neither path produced a section-level pitch or spacing reading in any of the 74 out-of-range sections. This check cannot detect every brief wrong frame.

For recordings, analyze the entire file and then use the app's section and paired-hold functions. For live replay at 44.1 kHz use a fresh analyzer with its standard test noise floor and no measured room sample. Section medians require at least 160 ms of measured pitch or 320 ms of spacing. A live row describes the track, without invoking the two-second live exercise. The **difference** between positive spacing medians is 100 times the larger divided by the smaller, minus 100. Median and 90th percentile use only pairs with two estimates.

| Group and mode | Pitch within 5% / issued / sections | Spacing issued / sections | Both spacings / notes | Median difference | 90th percentile |
| --- | ---: | ---: | ---: | ---: | ---: |
| First, live | 206 / 206 / 206 | 162 / 206 | 70 / 103 | 0.96% | 6.88% |
| First, recorded | 206 / 206 / 206 | 174 / 206 | 81 / 103 | 1.45% | 18.31% |
| Second, live | 195 / 195 / 196 | 136 / 196 | 59 / 98 | 0.53% | 13.17% |
| Second, recorded | 196 / 196 / 196 | 157 / 196 | 72 / 98 | 0.93% | 7.83% |

**Paired-hold output.** The more selective recorded comparison used 35 of 103 pairs in the first group. It described 34 as overlapping or close and one as higher. The median difference was 0.64%, with a 90th percentile of 1.74%. In the second group it used 40 of 98 pairs. Of these, 38 were close or overlapping, one lower and one higher. The median was 0.62% and the 90th percentile 1.82%. Of the remaining 58, 29 had long gaps, 18 too little support, 10 variable spacing and one failed a between-take check.

**Limits.** Selection changes both the population and the summary statistic. The two sections can differ in real production. There is no reference spacing, independently verified formant shift or listener judgment for these recordings. Repeatability on a long sung note cannot establish repeatability across separate attempts, conversation or clients. High pitches deserve particular caution. In the second group above 260 Hz the live 90th percentile difference reached 19.42% among the 39 pairs with two estimates out of 63 eligible notes.

## Synthetic challenges

Each fixed-seed condition below has 180 generated recordings. Counts for valid targets are **issued / within 5% / over 10% error**. With two resonators there is no valid target for the three- or four-formant measure. Each issued spacing in that column would be a false reading.

| Signal, seed 1963441 | Four or five resonators | Three resonators | Two resonators |
| --- | ---: | ---: | ---: |
| Clean | 152 / 142 / 4 | 114 / 109 / 2 | 0 / 180 |
| 20 dB | 76 / 72 / 0 | 39 / 39 / 0 | 0 / 180 |
| 12 dB | 37 / 34 / 0 | 10 / 10 / 0 | 0 / 180 |

`npm run test:recording-challenge` also checked 270 extra pulse cases with two resonators. All gave pitch and none gave spacing. Running `node tools/recording-challenge.mjs --seed=5142` and repeating with `--seed=623003` gave no spacing on 1,080 two-resonator recordings. Some clean pulse cases overlap the extra check, so do not sum them as independent trials. Availability can be poor with noise. For example, only 9 of 180 three-resonator examples gave a reading at 12 dB with seed 623003, including one error over 10%.

- **Fixed filters.** `npm run test:held-grid` spans pitch from 90 to 400 Hz in 10 Hz steps, four vowel shapes and scale factors 1 and 1.17. It skips startup and compares each hold with the same filter at 130 Hz. All 256 medians per mode stayed within 0.10 of that control on the meter. All 11,776 scored frames at each live rate and 10,240 recorded frames were measured and within that margin. The interim 48 kHz check had 224 readings and 218 in range. A wrong but stable peak assignment can pass this test.
- **Paired holds.** `npm run test:holds` uses five vowel shapes, three pitches, and five comparisons at each pitch. These are unchanged, pitch up or down one semitone and filter frequencies up or down 6%. All 75 comparisons at each live rate and 75 in recording review yielded the expected direction or neutral result. The size of the shift in cents is less dependable. For the +6% change, 10 of 15 live estimates at each rate were within 15 cents of the intended shift. For the -6% change the counts were 10 of 15 at 44.1 kHz and 9 of 15 at 48 kHz.
- **Pitch.** `npm run test:pitch-harmonics` directly exercises the pitch detector. Strong third and fifth harmonic cases produced 1,670 estimates within 3% out of 1,671 issued and 1,680 targets, up from 813 within 3%. A separate unbandlimited pulse grid yielded 25,354 within 50 cents out of 25,515, up from 25,291. Aliasing in the source and high pitches at 22.05 kHz limit interpretation.

### Timing and numerical checks

The live hum check times capture replay, analysis and the reading of both indicators. On this cloud machine a run before the last speed change yielded 95th percentiles of 1.77 ms at 44.1 kHz and 1.78 ms at 48 kHz on the clean, warmed-up hold grid. In the same batch the hum grid took 4.17 and 4.64 ms respectively at the 95th percentile. Other jobs shared the machine.

For low notes, the estimator now reuses the window weights and advances phase by rotation when measuring harmonic power. The [unit test](../pitch-estimator.test.mjs) compares those powers with direct sine and cosine sums. A separate paired replay compared the versions before and after this change. The same 18,200 updates produced identical tracked values, including pitch and spacing. Pitch and confidence also matched exactly on 8,400 randomized windows at seven input rates from 16 to 96 kHz.

| Live hum replay | Median before | Median after | 95th percentile before | 95th percentile after |
| --- | ---: | ---: | ---: | ---: |
| 44.1 kHz | 1.74 ms | 1.53 ms | 3.26 ms | 3.08 ms |
| 48 kHz | 1.91 ms | 1.72 ms | 3.31 ms | 3.36 ms |

The median improved in that run. Slow updates still exceeded the proposed 3 ms target. In a busier run of the updated code the hum replay reached 6.55 and 4.84 ms at the 95th percentile. These are descriptive Node timings. They exclude microphone, device scheduling, rendering and playback latency.

## Recording while the display falls behind

`npm run test:browser-matrix` exercises a microphone stream generated with Web Audio. During the second offline take, the test skips 20 live recording callbacks and places a 240 Hz segment in a 180 Hz tone. Chromium and Firefox kept recording. The decoded pitch track in each included at least three frames within 4 Hz of 240 Hz. The app marks the live estimates as incomplete.

The WAV path has no independent encoder. In a separate browser check, a 220 Hz file played while the main thread paused during a WAV recording. Each duration below was exercised once in each browser. The earlier version stopped during a 250 ms pause. The updated version kept recording during pauses of 180, 250 and 400 ms. All six recovered clips measured within 2 Hz of 220 Hz by counting upward zero crossings. At 720 ms both browsers saved only the initial part. At a width of 320 pixels, each browser showed **Stopped early** in Clips, in Review and again after closing Review for a shortened take. For a recovered take, a live-gap note gave way to the independently measured 220 Hz median. The amount of recoverable delay depends on scheduling.

The [worklet tests](../audio-capture.test.mjs) compare the individual samples after a simulated quarter-second stall at 44.1, 48 and 96 kHz. They also check cancellation, a clock discontinuity and overflow. See [recording limits](RECORDING_LIFECYCLE.md#audio-clock). These tests cannot verify continuity through a physical microphone or an operating system interruption.

## Imported recording formats

The [codec check](../tools/codec-review.mjs) makes 90 seconds of single-channel audio. It covers five synthetic vowel shapes at 120, 200 and 260 Hz, two identical holds per condition and a hold with the formants 6% higher. It encodes the entire file and measures the middle 1.3 seconds of each hold in the browser. FFmpeg needs FLAC, MP3 (libmp3lame), AAC, Vorbis and Opus encoders. The test uses 96 kb/s for MP3, AAC and Vorbis and 64 kb/s for Opus. The WebM path includes resampling.

```sh
node tools/codec-review.mjs
BROWSER=firefox node tools/codec-review.mjs
```

Chromium and Firefox used the file input, decoder, worker and section comparison. A separate Linux WebKitGTK check used the same generated files through the review dialog's open method and the same analysis functions. It does not establish Safari behavior. The reference for spacing is the same section of the original WAV in that browser. Each entry shows **within 5% of WAV / issued**, out of 45 sections. The WAV itself is a coverage check.

| Source | Chromium | Firefox | WebKitGTK |
| --- | ---: | ---: | ---: |
| WAV | 45 / 45 | 45 / 45 | 45 / 45 |
| FLAC | 45 / 45 | 45 / 45 | 45 / 45 |
| MP3 | 45 / 45 | 45 / 45 | 45 / 45 |
| M4A with AAC | 45 / 45 | 45 / 45 | 34 / 39 |
| Ogg with Vorbis | 43 / 45 | 43 / 45 | 43 / 45 |
| WebM with Opus | 43 / 45 | 45 / 45 | 45 / 45 |

All 810 section pitch medians were within 5% of the generated pitch. Some spacings shifted more than 6% after encoding and decoding. When comparing the identical underlying sections of each other format against WAV, the extra held-vowel check described 632 of 675 as overlapping or close, withheld 43, and gave no directions. This includes repeated measurements of the same 45 sounds. The general take comparison showed a spacing difference on 637 of 675 pairs. None of those 637 differed by over 5% from WAV.

The check also withheld real changes in the synthetic signal. When the second hold had filter frequencies 6% higher, the recorded comparison described 13 of 15 WAV pairs as higher in each browser. For M4A in WebKitGTK it described 9 of 15 as higher and withheld the other six. Neither container support nor an accurate pitch establishes reliable formants. Keep the same original recording format and microphone when possible.

## Validation priorities

1. Test on-device mic capture, headphones, device changes, speech cues during playback and the experience of stopping a session on real phones. Exercise VoiceOver, TalkBack, NVDA and keyboard-only navigation with users of those tools.
2. Collect consented repeated sounds in a separate validation protocol with different speakers, days, languages, registers and microphone conditions. Specify the split by speaker before analysis. Keep personal calibration apart from evaluation. Report how often the app provides an answer alongside every error estimate.
3. Use independently checked pitch and formants where feasible. Keep listener judgments, personal preference and comfort separate. A detector can be accurate on an acoustic measure while giving an unhelpful cue. Ask participants which cue, if any, helps them explore their own goals.
