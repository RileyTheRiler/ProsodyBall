# Recording review

Use **Review a recording** to open an existing file without starting the microphone.
For a new take, start live practice, press **Record**, then **Done**. In **Clips**,
choose **Review**. The last take is also available from the session summary.

If **Clips** says the live readings had a gap, listen to the recording and
choose **Review**. The browser can keep recording when live readings fall
behind. Review checks the saved sound from the beginning. If you see **Stopped
early**, check where the clip ends before comparing two takes.

Listen when ready. Tap the graph to seek or drag across the whole recording
to select a section. Adjust the start and end before applying it. The position
slider supports fine steps with the arrow keys and one-second jumps with Shift
and an arrow key. A gap
means there was too little evidence for a reading at that moment. The app leaves
gaps in place when you play or scrub through the audio.

When a file has different audio on different channels, listen for the
voice you want. Review starts with the channel with the most variation,
which can be a louder speaker or background noise. Select **Voice channel**
and press **Use channel** to switch. Review plays and analyzes just that
channel, including sections and reference playback. A switch returns to the
whole recording and clears a reference from that file. Original audio and
downloads stay intact. If the voices share a channel, choose a section
where only one person speaks.

## Listen to one section

Choose **Focus on a section**, move the playhead, and press **Start here**.
Move it again and press **End here**. You can also enter both times in
seconds. Choose **Review section** to zoom in and recalculate the numbers.
**Loop section** repeats just that part when you press play. Choose **Whole
recording** to return. Your original clip, its download and its entry in
**Clips** stay intact.

For a comparison, try recording the same vowel twice with a pause between
attempts. Select the first hold and choose **Use as reference**. Select
**Choose another section** and adjust the suggested start and end to the
second hold. Confirm with **Review section**. Two selections from one
recording must be separate, with no overlap. The same comparison checks
apply as for two files.

The shortest selection is 0.25 seconds. Longer holds make it easier to
collect enough evidence. The analyzer uses only complete windows inside
the selection, then checks neighboring frames, coverage and overload again.
It estimates background sound from the whole file, excluding clipped windows
and detected pitch. A short passage can yield an estimate even when the full
recording contains too little vowel sound overall. Playback for a selection
uses the analyzed channel at 22.05 kHz. Its working copy is released
when you close review or switch files.

## Compare two holds of one vowel

Select **Same words or vowel, similar mic setup** only if both sounds match.
For one steady vowel on each side, also select **Compare two holds of one
vowel**. For phrases, leave the second box off. Take time to listen first.
Check **See hold measurements** if you want the two pitches, two median
spacings, the difference in Hz and how much time supported each estimate.

The comparison looks for at least half a second between the first and last
usable pitches. It trims about a tenth from each end, up to 150 ms. The
middle needs at least 0.4 seconds and 70% coverage with the same kind of
formant support. Gaps over 150 ms, clipped windows, a pitch span over two
semitones across the middle 80%, or a spacing ratio above 1.05 across the
middle half stop the comparison. The two holds must agree on use of F4
and their typical pitches must be within two semitones.

The app describes overlapping middle halves or medians within a factor of
1.03 as overlapping or close. A direction requires separate ranges and a
larger ratio. These are practical display choices. They cannot establish
that you repeated a vowel, heard a difference or changed your usual voice.
If the check declines a comparison, try a steady middle section, or use
playback on its own. You never have to force a hold to get a result.

## Compare by ear

1. Select **Use as reference** on the first take or section.
2. For two clips already in **Clips**, close Review and review the second
   clip. For two sections of one file, select **Choose another section**
   and adjust the boundaries.
3. For separate imported files, select **Keep reference audio** after
   pinning the first file, then **Choose another file**. Without that
   choice, only measurements remain available when you change files.
4. Press **Reference** or **This take** (or **This section**) to switch
   between sounds. Each starts from the beginning. Press the square to
   stop. Listen for something you want to try again before comparing
   numbers. The graph always belongs to the current take.

Imported reference audio stays in this dialog until you clear or replace
the reference or close Review. Closing leaves the measurements pinned.
The app can still play a reference from **Clips** while that clip exists.
Deleting the referenced clip clears its reference.

## Guided practice

Open **Practice** during a live session. Start with **Explore freely** or
choose a brighter or darker sound to try. The choice changes a listening
prompt. There is no correct pitch or spacing for a gender. **Exercises**
includes a steady vowel and space to type your own phrase in any language.
The text stays in the tab with that take.

Press **Record** or R, read the phrase, then press **Done** or R. The results
screen uses the recorded audio. **Play take** follows the pitch graph.
**Review & compare** opens the same analysis with more detail. The microphone
stays open while the app pauses live measurement. **Repeat** or **Next
exercise** resumes it. **Hear feedback** is available if the browser reports
an English voice that runs locally.

The ending describes the last 0.4 seconds of pitch relative to the preceding
0.8 seconds. A median change over one semitone counts as rising or falling.
This description needs at least 0.12 seconds of pitch in each window and
stops at a gap over 0.24 seconds. These are listening cues. The app cannot
verify which words were spoken, their boundaries or how clearly a consonant
was produced.

## What the numbers mean

- Pitch is the median fundamental frequency (F0) of accepted frames, in Hz. The
  pitch range covers the middle 80% of readings.
- The main resonance cue shows the lower, middle or upper third of the meter.
  **Measurements and ranges** shows median **formant spacing** (ΔF) in Hz. Its range
  covers the middle 50% of supported estimates. These intervals describe variation
  within a recording. They do not quantify measurement error.
- The supported share is the proportion of pitched time with a usable spacing
  estimate. It says how much audio contributed. A high share does not guarantee
  the estimate is correct.
- The live meter follows recent sound. Recording review measures the whole take
  again. The two displays can differ, especially in phrases with changing vowels.
  The percentage shown in details depends on the selected reference range.
  Imported files use the default range and analysis ceiling because their source
  is unknown. A clip recorded in the app keeps its settings at the time of recording.

For two takes, choose **Use as reference** on the first and review the second.
Confirm the same words or vowel and a similar microphone setup. The app checks
known prompts, analysis version, formant ceiling, whether four formants
predominated, and the median pitch of frames with spacing estimates. Each take
needs at least 35% of pitched time with spacing estimates and no more than
0.1 seconds of overloaded windows. A pitch difference over two semitones in
those frames suppresses the spacing comparison. These are practical checks.
A smaller difference can still affect the estimate.

High pitches leave larger gaps between harmonics, making individual formants
harder to locate. A change in vowel, background noise, mic processing or the
formants available can shift ΔF. Repeat comparable takes and listen to the
result before interpreting a change. See [Voice acoustics](VOICE_ACOUSTICS.md)
for sources and practice suggestions. No metric establishes gender identity,
strain, health or treatment progress.

## Data and device behavior

The file is decoded in the browser. Analysis uses a worker when available and
can yield between batches on the main thread. It works with the cached app
offline. Review needs a file the browser can decode, up to 10 minutes and 64 MiB.
If the browser cannot decode the file, try the original WAV or MP3. Use the
same recorder, settings and file type for comparisons when possible. Changing
formats can affect estimated formants. Converting a compressed recording to WAV
cannot restore the original signal. For identical channels the original file
plays without a channel picker. For distinct channels Review uses one 22.05 kHz
mono preview. A saved clip remembers the selection in this tab.

Review pauses live measurement and delayed audio feedback. A live session can
keep the microphone open while you listen back. End the session to release it.
Clips stay in the tab. Download any audio you want to keep before deleting it,
reloading or closing. A reference keeps a small set of measurements and prompt
information in memory. Use **Clear reference** before switching clients.

The [follow-up review](REVIEW_FOLLOWUP.md) gives current coverage and
failure counts. The tables below record earlier versions of the estimator.

## How to reproduce the measurement check

The [latest recorded and live results](REVIEW_FOLLOWUP.md#did-the-live-regression-recover)
include missed readings. The [acoustic checks](ACOUSTIC_VALIDATION.md) also cover
low voices, hum, spoken passages, sustained sounds and file formats.
The tables below retain historical results to show the effects of earlier changes.

The optional benchmark uses the original recordings from
[Hillenbrand, Getty, Clark and Wheeler (1995)](https://doi.org/10.1121/1.411872).
Get `h95-alldata.zip` from the
[archive hosted with the author's permission](https://github.com/santiagobarreda/hillenbrand_et_al_1995).
Keep it in the ignored `.cache` directory. Do not commit, publish or serve the
recordings. The preparation script checks the archive hash. It requires Python,
NumPy and SciPy. The analyzer itself uses the same JavaScript as the app.

```sh
python3 tools/prepare-hillenbrand-audio.py .cache/h95-alldata.zip
node tools/recording-benchmark.mjs --split=dev
node tools/recording-benchmark.mjs --split=holdout
node tools/recording-benchmark.mjs --split=holdout --snr=12 --color=white --json
node tools/recording-benchmark.mjs --live --split=holdout
node tools/recording-benchmark.mjs --live --split=holdout --snr=20 --color=pink --json
```

The development split uses 39 speakers whose numeric speaker ID has remainder 1
when divided by 4. The other 100 speakers were set aside when developing the
recording analysis. Earlier live work used measurements from the same corpus.
This is a within-corpus engineering evaluation.

Each run prepares one recording per speaker, with 12 complete American English
/hVd/ words in filename order separated by 200 ms of silence. The source is
16 kHz mono, resampled to 22.05 kHz by polyphase filtering. This tests the
analyzer with PCM input. Browser decoders, compression and microphones can change
the signal. The noise tests add deterministic synthetic noise at the stated
whole-recording RMS ratio, including the gaps.

The algorithm gets no word, timing or speaker labels. For scoring, take the
median of available readings at five 20 ms positions around the average of
the two judges’ steady-state times. The reference for pitch is the published
F0. For spacing, fit the same weighted scale to the published F1–F4 values.
Exclude the r-colored vowel and tokens without all four reference formants
from that comparison. The per-recording check compares the app's median over
supported time to a median with one vote per eligible word. The two medians
use different weighting and different sets of vowels.

The optional `--live` run upsamples the same signal to 44.1 kHz and feeds
4,096-sample windows to the live capture path at 60 updates per second. For
added noise it first calibrates on a separate draw of the same noise. It
reads the pitch and resonance indicators at each update, excluding held
values. It assigns spacing to the center of the audio window and pitch to
14 ms before its end, with no correction for subsequent tracking delay.
The center statistic uses the nearest five positions, 16.7 ms apart.
Both modes also report a median across the annotated vowel duration. This
can pick up slower responses that miss the center. It compares with the
same steady-state reference, which can differ from vowel onsets and ends.
The live take statistic is a median of fresh spacing estimates for
benchmarking. Session summaries in the app use confidence-weighted averages.

### Baseline with the recording analyzer in commit 53beec0

The 5% tolerance is an engineering criterion. The measurements share speakers
and adjacent frames, so counts are descriptive. They cannot establish clinical
accuracy or performance for spontaneous speech, other languages, or any
particular client population.

| Condition on 100 speakers | Pitch within 5% of 1,200 targets | Spacing emitted of 913 targets | Spacing within 5% of emitted | Within 5% of all 913 | Whole takes within 5% of emitted |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original recordings | 1,175 | 859 | 790 (92.0%) | 86.5% | 92 / 100 |
| 20 dB white noise | 1,174 | 779 | 707 (90.8%) | 77.4% | 91 / 100 |
| 20 dB pink noise | 1,175 | 818 | 751 (91.8%) | 82.3% | 91 / 100 |
| 12 dB white noise | 1,175 | 536 | 460 (85.8%) | 50.4% | 83 / 93 |
| 12 dB pink noise | 1,172 | 668 | 588 (88.0%) | 64.4% | 88 / 99 |

On the original recordings, median absolute relative error was 0.50% for pitch
and 0.74% for emitted spacing at the annotated positions. Errors were uneven.
For F0 of 260 Hz or higher, just 49 of 61 emitted spacing estimates were within
5%, with 7 further positions withheld. The 90th percentile error for those
61 was 19.75%. This small subset also differs in speaker and vowel composition.
It motivates caution with high pitch, without showing that pitch alone caused
the errors.

### Follow-up with a second LPC order and stronger spectral checks

These runs use the same 100 speakers. The previous results had already
been seen. Treat this as a comparison on familiar data.

| Condition | Pitch within 5% of 1,200 targets | Spacing emitted of 913 targets | Spacing within 5% of emitted | Within 5% of all 913 | Whole takes within 5% of emitted |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original recordings | 1,175 | 892 | 828 (92.8%) | 90.7% | 94 / 100 |
| 20 dB white noise | 1,174 | 807 | 737 (91.3%) | 80.7% | 92 / 100 |
| 20 dB pink noise | 1,175 | 847 | 783 (92.4%) | 85.8% | 94 / 100 |
| 12 dB white noise | 1,175 | 546 | 487 (89.2%) | 53.3% | 78 / 91 |
| 12 dB pink noise | 1,172 | 706 | 638 (90.4%) | 69.9% | 87 / 100 |

For the original recordings at F0 of 260 Hz or higher, 59 of 67 emitted
spacing readings were within 5% and one was withheld. The 90th percentile
error fell to 8.03%. Across all pitches the median remained 0.74%. Whole
takes in the two noisiest conditions were less consistent than before, even
though more individual vowels met the criterion. Which vowels contribute and
how long they last can change a whole-take result. The table measures single
recordings before the extra checks for a comparison.

Run `npm run report:recording-challenge` for a separate synthetic check.
It varies pitch, sound source, resonator frequencies, level, pitch movement
and noise across 1,620 clips. With seed 1963441, clean signals with four
or five resonators produced 154 estimates in 180 clips. Of those, 125 were
within 5% of the target. Two resonators are insufficient to establish the
three or four formants used here. The analyzer still returned a result on
15 of 180 clean two-resonator clips, 3 of 180 at 20 dB and zero at 12 dB.
Repeated agreement can occur even when the resonance assignment is wrong.
Use playback and repeated, matched recordings to interpret the result.

### Weighted prediction and background noise

Ordinary LPC at either order still takes priority when at least two
ceilings agree on a four-formant fit. Otherwise the analyzer retries both
orders with [weighted prediction](../pulse-weighting.js), adapting
[Alku and colleagues’ main excitation method](https://www.isca-archive.org/interspeech_2012/alku12_interspeech.pdf).
It locates a large local prediction error near each expected pitch cycle.
The timing is an estimate. The app has no direct measurement of glottal
closure. It uses the paper’s 0.01 minimum weight, 40% duration and 80%
position, with two-sample ramps at the analysis rate.

Each fit must predict at least half the energy of the model input, counting
the entire window at full weight. Unstable models are rejected. When the
weighted retry relies on three formants, with no background estimate and
F3 below −50 dB relative to the frame, it needs a fit quality of at least
0.5. If neither weighted order works, an ordinary three-formant fit needs
both a background check and agreement across orders within 2.5%.

When a fourth formant is missing, a broad shoulder near a stronger peak can
be mistaken for an extra resonance. If F1 and F2 are less than twice the
wider bandwidth apart, each must have a frequency at least three times
its bandwidth. This is an engineering check on how distinct the peaks are.
It can also withhold genuine close or broad formants.

For a measured background, the analyzer checks for two adjacent low
harmonics at least 6 dB above the background in narrow bands. If the
total power in 2–4.8 kHz is less than 15 dB above background power in
that band, it also adjusts the model input. The approach draws on
[spectral subtraction](https://course.ece.cmu.edu/~ece491/homework/Boll79.pdf).
The amplitude gain in each frequency bin is the estimated fraction of
power due to signal, with a floor of 0.1. This uses the original phase
and affects only the fit. Pitch, band checks, playback and downloads
use the original signal. These thresholds are engineering choices.

The following results reuse the same 100 speakers. The previous runs
informed development. These are descriptive results on familiar data.

| Condition | Pitch within 5% of 1,200 targets | Spacing emitted of 913 targets | Spacing within 5% of emitted | Within 5% of all 913 | Whole takes within 5% of emitted |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original recordings | 1,175 | 898 | 839 (93.4%) | 91.9% | 93 / 100 |
| 20 dB white noise | 1,174 | 812 | 751 (92.5%) | 82.3% | 92 / 100 |
| 20 dB pink noise | 1,175 | 853 | 797 (93.4%) | 87.3% | 91 / 100 |
| 12 dB white noise | 1,175 | 618 | 557 (90.1%) | 61.0% | 85 / 93 |
| 12 dB pink noise | 1,172 | 731 | 680 (93.0%) | 74.5% | 92 / 100 |

For clean recordings the median absolute relative error of the emitted
spacing estimates was 0.73%. At pitches of at least 260 Hz, 59 of the 67
emitted estimates were within 5%, with one withheld and a 90th percentile
error of 7.75%. This remains a harder group. Even when more individual
vowels meet the criterion, the whole-take median can change as different
parts of the recording become eligible. At 20 dB pink noise, three fewer
whole takes met the criterion than with the previous version.

On the same synthetic challenge, 140 of 154 emitted clean four- or
five-resonator estimates met the criterion, including 85 of 92 above
250 Hz. Six errors exceeded 10%. Among clean three-resonator clips,
103 of 111 estimates were within 5%. The check on broad shoulders
reduced two-resonator false readings from five to zero in the 540
fixed-seed examples. On a second seed (`623003`), one of 540 still
produced a false reading. The same change cost one clean whole-take
match and one to three accurate word readings in each noise condition.
Noise can lead to very little usable evidence. At 12 dB just 30 of
180 four- or five-resonator clips produced a reading.

Run `npm run test:recording-challenge` to check the fixed-seed engineering
bounds for useful estimates, large errors and false readings. This also
runs in `npm run test:all` and the resonance corpus CI job. Explore
a different seed with `npm run report:recording-challenge -- --seed=5142`.
