# Voice acoustics for practice and review

Start with the sound the client wants to explore. Ask how it felt and what they
noticed on playback. A higher or lower reading can serve different goals.
[ASHA’s guidance](https://www.asha.org/practice-portal/professional-issues/gender-affirming-voice-and-communication/)
emphasizes individual goals, language and privacy. [Research with trans women](https://pubmed.ncbi.nlm.nih.gov/38503674/)
and [research on transmasculine voices](https://pubmed.ncbi.nlm.nih.gov/40673777/)
show that listeners use several cues and can weigh them differently. No meter
here determines gender, voice health or success.

The [short guide](PRACTICE_GUIDE.md) and [one-page handout](../output/pdf/Vox-Ball-practice-guide.pdf)
cover both ways to compare a vowel. Choose an easy starting sound and take
breaks. Stop and rest for pain, strain, hoarseness or fatigue. If symptoms
persist, talk to a doctor. See [NIDCD voice care](https://www.nidcd.nih.gov/health/taking-care-your-voice).
The optional two-minute warm-up and the live session reminder at 15-minute
intervals are prompts. Let comfort guide the length of practice.

## Set up the microphone and personal range

Choose **Check room** in quiet. A steady “ah” checks that the microphone
can hear a vowel. You can skip this and try again under **Settings →
Calibration**. If a voice was present during the room measurement, choose
**Listen again**. A high noise floor can cause quiet speech to disappear.
If a steady low tone is flagged, listen for a fan or electrical hum and
try another spot. A steady voice can trigger this check too. A room check
in quiet helps distinguish a background hum from a low voice.

For a personal meter, choose **Guided resonance setup** in the same section.
Read each prompt before starting. Hold each vowel comfortably for about two
seconds. A missed vowel can be retried or skipped. The app needs at least
three usable holds to try a personal range. Next, read the same sentence
in your usual voice, then with a slightly brighter and a slightly darker
sound. Press **Finish reading** after each pass. There is no need to push
for a particular contrast. If the English prompts aren’t a good fit, the
default range and recording review are available without this step.

During setup, live session timing and delayed playback pause. Cancelling
resonance setup before completion keeps the previous range. A completed
setup changes the scale of the ring and meter and can pause older
resonance alerts. Changing a scale does not itself establish a change
in how a voice sounds.

## Compare a vowel in your language

Open **Charts → Compare a held vowel**. Choose any comfortable vowel and
select **Set baseline**. Hold it comfortably for two seconds and rest.
Choose **Compare a second hold** and repeat the same sound. Keep your
microphone position and pitch similar. **Compare again** keeps the baseline.
A missed repeat leaves the last good pair labeled **Previous comparison**.

The two holds need steady sound and similar pitch. When the middle halves
of the spacing estimates overlap, or the larger median is within 3% of the
smaller, the app describes them as overlapping or close. A direction
describes the measurements only. The 3% margin has no established
perceptual meaning. Under **See measurements**, a positive change in F2
means the second formant moved higher. The shift in cents combines matching
formants. Either direction can fit your goals.

The app cannot verify that you repeated the vowel. If the display stays
blank, use **Record** and review the middle of a steady vowel. Compare
repeated takes by ear when a spacing measurement is missing or unstable.
Clear the reference before changing speakers. It clears on exit and setup.
If live updates fell behind, **Review** can still analyze the recording.
**Stopped early** means the recording itself ended unexpectedly. Listen to
the saved part before comparing.

Guided resonance setup can also remember vowel summaries with the calibration.
**Three rounds of vowels** repeats five vowels three times. The label in Charts is an
estimate and may be wrong, especially across accents and languages. Use the
manual comparison if the suggested vowel does not fit.

## Listen through headphones

With a live microphone, open **Tools → Audio delay**. Connect headphones,
start at low volume and confirm the output before enabling monitoring.
Playback starts at 30% of the app’s gain range. A sustained narrow tone can
mute monitoring. This safeguard can miss feedback or respond to a held note.
The delay slider sets the delay added by the app. Where available the panel also
shows the browser’s [estimate of output latency](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/outputLatency).
Input and processing time add to that number. A setting of zero still
leaves some delay.

Monitoring pauses for setup and playback and turns off at the end of
practice. A reported device change also switches it off. Browsers differ
in whether they detect changes and [allow output selection](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/setSinkId).
Turn monitoring off before disconnecting headphones. If the selected output
is missing, choose another one or check the device’s audio settings.

## Compare two takes

1. Use one voice in a quiet space. Keep the microphone, distance and input
   settings the same. During the room check, let the mic hear the room alone.
2. Hold a comfortable vowel such as “eh” in “bed” for two or three seconds.
   Pause, then repeat it at a similar pitch and volume. Choose a familiar
   vowel in the client’s language. For speech practice, repeat the same phrase.
3. In **Review**, select a section and press **Use as reference**. Select
   **Choose another section**, check the suggested times and review the second
   sound. For two holds of one vowel, confirm the match and choose
   **Compare two holds of one vowel**. For phrases leave that box unchecked.
   [Recording review](RECORDING_REVIEW.md#compare-two-holds-of-one-vowel)
   explains the extra evidence checks.
4. Listen back. Compare the middle of each vowel, then the whole phrase.
   Look for a change that repeats across takes. A small difference can come
   from the microphone, the vowel or measurement variation.
5. A blank means there was too little usable evidence. If only pitch appears,
   try recording a longer, steady vowel. Move back or reduce input gain if the
   sound clips. If the reading stays uncertain, use playback and the client’s
   impressions.

## Read the feedback

**Pitch** estimates fundamental frequency (F0) in hertz. The vocal tract
reinforces certain frequencies, called formants. **Resonance** on this meter
estimates their spacing (ΔF). Moving the tongue or lips can shift the meter
even at a steady pitch. [Anikin and colleagues](https://link.springer.com/article/10.3758/s13428-023-02288-x)
explain why comparing matched vowels matters and why the estimate cannot
establish anatomical vocal tract length.

At higher pitches the harmonics lie farther apart. A strong harmonic can
pull the estimated formant away from the actual resonance, a bias seen in
[physical vocal tract models](https://pmc.ncbi.nlm.nih.gov/articles/PMC10858790/).
The optional experimental tone balance display is also an indirect cue. [Vowel shape affects harmonic
levels](https://pubmed.ncbi.nlm.nih.gov/17471742/) and [nasalization affects
cepstral prominence](https://pmc.ncbi.nlm.nih.gov/articles/PMC6767134/).
Neither establishes vocal effort or strain.

The ball's hue can follow the pitch marker, the resonance marker or a blend.
The blend averages both positions on their displayed scales and fades if
either measurement is missing. Older settings that selected perceived
gender open in this blend mode. Changing the practice direction leaves
the colors for the same measurements unchanged.

## End a session

Choose **End** to release the microphone. The summary shows median pitch
and the middle 80% of readings from that session. A distribution of rounded
pitch measurements includes the full session, so a brief high or low reading
can appear at the edge of the chart without defining the typical range.
The session clock skips setup, review and playback. The pitched time counts only
accepted measurements.

**See resonance measurements** shows the percentage along the selected
range and spacing in Hz. Both use the same confidence weights as the live
meter. A change of range restarts these two averages and their
coverage count. The app withholds the averages when fewer than eight fresh
readings contributed or they cover less than 12% of pitched frames. Use
**Review last take** to look at an individual clip with the separate
recording analyzer.

## Set a practice target

Open **Tools → Targets & alerts** during practice. Enter limits in Hz for
pitch or percent of the current resonance scale. **Use recent voice** fills
in the middle 80% of clear readings from the last ten seconds. Review those
numbers, adjust them if you like and select **Add range**. You can also add
one limit and switch it on when ready. There is no universal target.

Brackets mark active limits on the meters. Alerts are optional. They use
current measurements even when the numbers on the meters show an average.
An excursion must last about 160 ms for a pitch or resonance alert. Gaps
reset that timer. A phone may vibrate if the device and browser allow it.
Conflicting limits pause alerts for that measurement. Check your resonance
limits again after changing your calibrated range.

## Explore the live charts

Select a meter to enlarge it. **Charts** opens the other views and the
readout options. The dots on the two meters follow the latest accepted
pitch and resonance. The figures default to a three-second average. Select
**Live** to read individual measurements. The pitch range in semitones
needs a timed window. A single pitch has no range to report.

- Pitch follows a logarithmic scale from 50 to 600 Hz. The pitch span uses
  the lowest and highest admitted frequencies in the window.
- Resonance shows **Lower**, **Middle** or **Upper**, the thirds of the
  current meter. Its details include position as a percentage and estimated
  spacing in Hz. Both use the same confidence weights. Averages can
  remain briefly during a pause. The graph leaves gaps between readings.
- Optional screen-reader announcements name the time window, pitch unit,
  resonance position and missing readings. Live cues can pause while an
  alert or another announcement has priority.
- The voice map pairs simultaneous measurements. It displays up to 900
  recent pairs, their medians and a one-standard-deviation ellipse. The
  colors show resonance position. Any target box comes from your alerts.
- The vowel plot shows two formant estimates and example English vowels.
  The spectrogram shows filtered energy from 0 to 5 kHz. It cannot
  identify formants by color alone.
- Inflection tracks recent pitch movement. Voice onset gives one estimate
  for each detected voiced start. Microphone distance and consonants can
  change both the level and timing of the rise.
- Experimental tone balance starts hidden and offers two comparisons in dB.
  High / low compares A-weighted
  power in 2.5–5 kHz with power in the region of the first few harmonics.
  H1–H2 compares the first two harmonic levels without correcting for vocal
  tract filtering. Use both as listening prompts for matched sounds.

## How the estimates work

- **Live analysis.** A [YIN-based pitch estimate](https://pubmed.ncbi.nlm.nih.gov/12002874/)
  follows recent audio. A separate voicing check targets the center of the
  4,096-sample formant window. [Linear predictive coding](../formant-estimator.js)
  (LPC) estimates formants F1–F4. The app checks their order, bandwidth,
  continuity, model fit and noise exposure. A fresh fit requires upper-formant
  evidence from F3 or F4. An r-colored vowel can lower F3 enough to mislead
  the fit, so detected rhotic frames add no new spacing evidence.
- **Widely spaced harmonics.** On a steady higher pitch, a strong harmonic
  can take the place of a formant in the model. The live and guided vowel
  paths use a lighter version of the [weighted prediction](../pulse-weighting.js)
  described below. They require a reliable pitch and a repeating waveform
  at both one and four periods. The effect ramps up from 160 to 225 Hz.
  At full strength the fit uses 75% of the recording model’s attenuation
  and a Gaussian lag window with a width of one eighth of the pitch,
  capped at 60 Hz. These are engineering settings. The live analyzer
  searches for roots of just one polynomial at the selected ceiling.
- **Room noise.** The room check and pause updates read each window's
  spectrum before temporal smoothing. Otherwise a word can linger in the
  first silent frames and raise the apparent noise level. A pitched frame
  above the voicing threshold cannot update this spectral background.
  Formant checks compare the same unsmoothed spectrum with the room.
- **Noise conditioning.** When the 2–4.8 kHz band is less than 10 dB above
  calibrated room power, a reliable pitch can enable an extra check. If the
  waveform repeats over up to four periods, the solver lowers the low-pass
  cutoff before downsampling. A second check lets it average up to five
  aligned cycles, reduce pre-emphasis and apply a Gaussian window of up to 60 Hz to
  the autocorrelations, adapted from [G.729, equation 6](https://course.ece.cmu.edu/~ece796/documents/g729.pdf#page=13).
  After averaging, the original spectrum must also support harmonics near
  each accepted upper formant.
- **Live display.** The [weighted fit](../dsp-utils.js) estimates ΔF from
  `Fᵢ ≈ (i − 0.5) × ΔF`. The [analyzer](../voice-analyzer.js) normally pools
  8–100 fresh fits using a weighted median. During startup four consecutive
  fits can suffice if all four peaks are present, the raw and tracked
  spacings agree and the upper peaks are stable. A gap longer than 0.2 seconds, or four fits
  showing a consistent shift in F2, F3 and spacing relative to an earlier
  stretch, reduces the influence of older fits on the meter. The vowel
  classifier keeps the longer context. One isolated estimate cannot
  dominate the new median. A fourth peak can briefly be inferred from
  prior support when the current upper assignment is ambiguous. That guard
  expires after 60 ms or a gap. Brief display holds add no new evidence.
  The pool expires after 0.6 seconds without a fresh fit. The meter still
  responds to vowel shape, so repeat the same sounds when comparing takes.
- **Recorded review.** The [clip analyzer](../recording-analysis.js) checks
  three upper frequency limits for LPC. At least two estimates must agree,
  with support from a neighboring frame. If four corroborated formants
  are unavailable, the analyzer tries a model with one fewer pole pair.
  If neither order confirms four formants, a [weighted prediction](../pulse-weighting.js)
  retry gives less influence to likely excitation peaks, adapting a
  [method by Alku and colleagues](https://www.isca-archive.org/interspeech_2012/alku12_interspeech.pdf).
  When quiet, unpitched audio provides a background estimate, the analyzer
  can attenuate noisy frequencies before fitting. It always checks the
  original spectrum for evidence of the formants it reports.
  Each model needs its own agreement. It checks spectral energy around
  candidate formants and rejects certain broad peaks split into adjacent
  harmonics. [Vallabha and Tuller](https://www.sciencedirect.com/science/article/abs/pii/S0167639301000498)
  discuss the effects of pitch, prediction order and neighboring formants
  on estimates. The thresholds here are engineering choices.
  Reporting median spacing requires
  at least 0.32 seconds of supported estimates covering at least 12% of
  pitched time. This independent analysis can differ from the live display.

The [absolute scale](../dsp-utils.js) divides spacing by twice a fixed
1,078 Hz reference derived from [Peterson and Barney’s vowels](https://doi.org/10.1121/1.1906875).
The [control scale](../resonance-metric.js) maps that value into the personal
or default span and clips it to 0–100%. Changing the span can change the
percentage for identical audio. Compare spacing in Hz across matched takes.
Zero is a valid meter position. Missing readings remain separate.

See [Recording review](RECORDING_REVIEW.md) for file limits, the comparison workflow
and the speech recording benchmark.

## Reproduce a live check

Run from the repository root after installing dependencies.

```sh
node --test formant-estimator.test.mjs resonance-noise.test.mjs resonance-freshness.test.mjs
node tools/frame-validity.mjs --capture --rate=48000 --seed=3 --check
```

In the second command’s synthetic 12 dB white-noise condition, 92.5% of
displayed readings were within 5% of the generated spacing. The analyzer
withheld 88.7% of all frames. Only 335 of 4,020 frames had enough F3 energy
to count toward eligible recall, all on /ɛ/. It gave an accurate reading on
61.2% of those frames. These are engineering checks on overlapping windows.
[Published live LPC usability work](https://www.isca-archive.org/interspeech_2025/mcallister25_interspeech.html)
supports the feasibility of visual feedback. Clinical accuracy and benefits
for this app remain unestablished.

### Current replay

The [review report](REVIEW_FOLLOWUP.md) compares the updated and previous
builds on the same 100 speakers. The updated live system returned spacing
at 840 of 913 eligible centers. Of these, 757 were within 5% of reference.
Recorded analysis returned 903 estimates, of which 846 met that criterion.
Counting gaps, those results are 82.9% live and 92.7% recorded. The test
uses labeled vowels in short English words. It does not measure a listener's
impression, arbitrary conversation or a change between sessions.

### Live replay of labeled speech in earlier builds

Follow the [data and scoring instructions](RECORDING_REVIEW.md#how-to-reproduce-the-measurement-check)
and run `node tools/recording-benchmark.mjs --live --split=holdout`.
The table counts estimates within 5% of the reference, out of estimates
available. There are 1,200 pitch targets and 913 eligible spacing targets
from 100 speakers. A missing estimate is a gap. For example, the revised
clean run missed 99 centers and 6 whole vowels. The comparison starts
with commit 9dcef2a, before the live weighting, timing and room changes.
It uses the same replay harness for both versions.

| Condition | Pitch at center | Spacing at center | Median spacing across vowel | Median spacing error across emitted vowels |
| --- | ---: | ---: | ---: | ---: |
| Earlier clean replay | 1,172 / 1,200 | 327 / 627 | 532 / 900 | 3.88% |
| Revised clean replay | 1,172 / 1,200 | 725 / 814 | 824 / 907 | 0.94% |
| Added white noise, 20 dB | 1,171 / 1,200 | 607 / 715 | 779 / 882 | 1.27% |
| Added white noise, 12 dB | 1,170 / 1,200 | 278 / 361 | 576 / 710 | 1.82% |

The result depends on when the measurement is sampled. A median over a
vowel can be accurate even if the live indicator was still warming up at
the steady-state center. At F0 of at least 260 Hz, 58 of 67 available
clean vowel medians were within 5%, out of 68 targets. With 12 dB white
noise this fell to 38 of 51. The 90th-percentile error reached 22.9%
in this smaller noisy group. Use playback and compare repeated sounds.
These results describe this corpus of isolated words and the replay
settings. They cannot predict a particular client's voice, microphone
or conversational speech.
