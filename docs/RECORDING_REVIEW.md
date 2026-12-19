# Recording review

Use **Review a recording** to open an existing file without starting the microphone.
For a new take, start live practice, press **Record**, then **Done**. In **Clips**,
choose **Review**. The last take is also available from the session summary.

Listen back first. Move through the graph with a pointer or the arrow keys. A gap
means there was too little evidence for a reading at that moment. The app leaves
gaps in place when you play or scrub through the audio.

## Listen to one section

Choose **Focus on a section**, move the playhead, and press **Start here**.
Move it again and press **End here**. You can also enter both times in
seconds. Choose **Review section** to zoom in and recalculate the numbers.
**Loop section** repeats just that part when you press play. Choose **Whole
recording** to return. Your original clip, its download and its entry in
**Clips** stay intact.

For a comparison, try recording the same vowel twice with a pause between
attempts. Select the first hold and choose **Use as reference**. Return to
**Whole recording** and select the second hold. Two selections from one
recording must be separate, with no overlap. The same comparison checks
apply as for two files.

The shortest selection is 0.25 seconds. Longer holds make it easier to
collect enough evidence. The analyzer uses only complete windows inside
the selection, then checks neighboring frames, coverage and overload again.
It estimates background sound from the whole file, excluding clipped windows
and detected pitch. A short passage can yield an estimate even when the full
recording contains too little vowel sound overall. Playback for a selection
uses the analyzed channel at 22.05 kHz. Its temporary audio is released
when you close review or switch files.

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
- The resonance estimate is the median **formant spacing** (ΔF) in Hz. Its range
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
For multichannel files the analyzer chooses the channel with the most signal
variation. Use one voice at a time. A louder music or noise channel can dominate.

Review pauses live measurement and delayed audio feedback. A live session can
keep the microphone open while you listen back. End the session to release it.
Clips stay in the tab. Download any audio you want to keep before deleting it,
reloading or closing. A reference keeps a small set of measurements and prompt
information in memory. Use **Clear reference** before switching clients.

## How to reproduce the measurement check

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
