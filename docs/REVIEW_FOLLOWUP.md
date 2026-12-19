# Vox Ball follow-up review

The reviewed app code ends at `2f08f0b`. The earlier GitHub comparison build is `voice-feedback-review` at `3a8751f`. The checks below ran in the cloud. They do not cover a deployed site or a client session.

## Recommendation for this review build

Use pitch and spacing for exploration. For a comparison, repeat the same sound at a comfortable pitch and listen to both takes. Review a recording if the live signal is patchy. A gap means there was too little usable evidence. The app cannot establish perceived gender, anatomy, vocal health or treatment progress.

[Practice guide](PRACTICE_GUIDE.md) · [Printable guide](../output/pdf/Vox-Ball-practice-guide.pdf) · [Detailed acoustic checks](ACOUSTIC_VALIDATION.md) · [Recording instructions](RECORDING_REVIEW.md)

## What the two reviews changed

- **Gaps during a recording.** A delay in live analysis can leave the browser's microphone recorder running. In that case the app continues the recording, hides incomplete live averages and directs the speaker to Review. A WAV recording has a short backup buffer. If the actual samples are missing, the app tries to save the audio up to the gap and labels the shortened clip **Stopped early**.
- **Live practice.** In **Charts → Compare a held vowel**, set a two-second baseline, rest, then select **Compare a second hold**. Choose your own vowel in any language. The app cannot verify that the vowels match. It checks steadiness, similar pitch and comparable formant support. The last successful pair stays labeled if a repeat fails. Changing setup or ending practice clears the baseline.
- **Recorded practice.** Record two holds with a pause between them. Drag across the first or enter times. Choose **Use as reference** and **Choose another section**. Adjust the suggested boundaries before applying them. Confirm the match and select **Compare two holds of one vowel**. This checks the middle of both selections. It explains why a pair may be hard to compare. For phrases keep the extra hold option off.
- **Choosing a speaker.** For distinct audio channels, choose the one with the voice you want. Review plays and measures that same channel in the full take, excerpts and pinned comparison. A switch clears the reference from that file. Mono and identical tracks need no channel controls. Use the same recorder and file type when possible.
- **Understanding the display.** Lower, Middle and Upper are thirds of the selected range. Details show physical measurements and the scale in use. The ball and meters use consistent colors. Optional screen-reader announcements distinguish live readings, timed summaries and gaps. An alert has priority over a routine cue.
- **Personal setup.** Three optional rounds repeat five vowel prompts. A suggested vowel can be wrong across speakers and languages. Automatic comparisons require a stable classification and a personal example of that sound. The main meter and alerts keep their selected scale. Changing that scale can change the meter on identical audio.
- **Comfort and privacy.** Feedback is goal-neutral. The optional warm-up, live rest reminders and end-of-session comfort check support speaker choice. Tone balance starts hidden. Headphone confirmation, gain control and sustained-tone muting reduce some monitoring risks. Check the output at low volume. The detector can miss feedback or mute a held tone.
- **Connected devices.** Phone pairing describes the network services and shows digits for the user to compare before speaking. The Hue helper binds to loopback and keeps credentials outside the project. Necklace cues start disabled. Local practice and tests serve only the offline app assets. A guest session keeps separate preferences and clears clips on reload. Downloads remain on the device.

## Did the live regression recover?

Yes on the known benchmark. The [Hillenbrand recordings](https://doi.org/10.1121/1.411872) include short English words from 100 evaluation speakers, 12 words each. The app received audio without speaker or word labels. Each table entry gives **within 5% / readings issued / eligible targets**. A withheld reading stays in the final denominator. See the [scoring procedure](RECORDING_REVIEW.md#how-to-reproduce-the-measurement-check).

| Build and mode | Pitch at center | Spacing at center | Median spacing across vowel |
| --- | ---: | ---: | ---: |
| Live, original review branch `3a8751f` | 1,172 / 1,200 / 1,200 | 725 / 814 / 913 | 824 / 907 / 913 |
| Live, interim `c9cb250` | 1,174 / 1,200 / 1,200 | 720 / 813 / 913 | 823 / 906 / 913 |
| Live, updated | 1,174 / 1,200 / 1,200 | **757 / 840 / 913** | 828 / 904 / 913 |
| Recorded, interim `c9cb250` | 1,175 / 1,200 / 1,200 | 839 / 898 / 913 | 845 / 910 / 913 |
| Recorded, updated | 1,175 / 1,200 / 1,200 | **846 / 903 / 913** | 847 / 911 / 913 |

The updated live center score is **82.9% including gaps** and 90.1% among issued estimates. The recorded score is **92.7% including gaps** and 93.7% among issued estimates. The original review branch issued 898 recorded estimates, of which 839 were within 5% of the reference. Both checks passed against the unchanged thresholds in the [original manifest](../fixtures/holdout/manifest.json). This is a regression check on familiar material. Development used a separate group of 39 speakers.

There are tradeoffs. Three fewer live vowel medians were available than on the original branch. The whole-take median agreed within 5% for 92 of 100 speakers in both modes. Recorded whole-take agreement was previously 93 of 100. These whole-take medians give more weight to sounds that provide longer usable readings.

**R-colored vowels are separate.** Among 100 such words, 19 lacked complete reference formants. Live analysis issued 12 of the other 81 center estimates, with 3 more than 0.10 of the meter range from the label-derived value. Recorded analysis issued 39, with 4 that far away. Those numbers are outside the 913-target comparison. A speaker can get a valid pitch and no usable spacing on these sounds.

## What improved the readings

1. A strong upper harmonic could move pitch to a multiple of the true period. The detector checks for a stronger intermediate match. It reuses the same sample arithmetic across four lags for speed.
2. A room tone around 50 or 60 Hz could masquerade as a low voice. The live path uses the measured background to decide when to retry. Recorded analysis can also use neighboring frames. Genuine low voices remain possible. A steady tone can still trigger the caution.
3. A constant tolerance in Hz rejected some vowels when the entire filter pattern was scaled up. Complete four-peak fits can now scale their tolerance. Incomplete fits keep the stricter fixed test. A short, corroborated four-peak sequence can start live feedback earlier. An ambiguous fourth peak has at most 60 ms of support from a preceding fit.
4. In recordings, a broad peak can split into two apparent resonances. Extra checks on bandwidth, peak overlap and alternate fits reduce that error. More audio can still improve evidence, especially when there is a quiet interval.

## What remains uncertain

No automatic gender score or universal target follows from these results. The automatic comparison never substitutes a population mean for a missing personal baseline. A cents change combines formants and can vary with pitch or vowel choice. It does not measure perceived change. A single vowel also cannot represent a speaker’s conversation.

Synthetic tests, English vowels, three narrators and sustained singing cover different questions. None supplies an independent trial with gender-affirming voice clients. There is no new multilingual formant validation. [DiapixFL](https://doi.org/10.7488/ds/139) remains a candidate for separate English and Spanish checks. The [associated vowel table](https://zenodo.org/records/14411925) covers F1 through F3. Suitable recording access, alignment and scoring are unresolved.

The reviewers’ original E1-E12 scripts were unavailable. The repository checks are separate experiments. Unverified proposals include changing the main meter automatically by vowel, running additional live LPC orders every frame, time-aligning different readings of a phrase and using a neural formant tracker. Validate accuracy, time and failure behavior before using any of these to guide a client.

## What was exercised

- The [CI workflow](../.github/workflows/ci.yml) splits the full suite into three groups. The final check ran these groups in a clean copy with Node 22. They include 722 unit tests, generated constants, audio fixtures, pitch checks, resonance evaluations and the fixed recording challenge. The new `npm run test:practice` group covers paired holds, high pitches, strong harmonics and mains hum. Run `npm run test:all` for all three groups. See [timings](ACOUSTIC_VALIDATION.md#timing-and-numerical-checks) for the remaining slow frames.
- Chromium and Firefox passed `npm run test:browser-matrix` in a clean checkout. Tests include input cancellation, guest mode, the simulated phone link, local files, playback, selected channels, keyboard input, zoomed layouts and offline reload. The channel tests included duplicate and separate tracks. Both browsers also recovered a 240 Hz segment from a recording made during a gap in the live callback stream.
- Chromium and Firefox layout checks included viewports down to 320 × 180 and a 280-pixel-wide case, with regular and doubled text. The app uses scrolling when space is short. The axe checks returned no violations on the tested welcome, settings, live charts and recording states at 320 × 568. Linux WebKitGTK also exercised held-vowel review, channel changes and the tested short layouts.
- Earlier C++ host checks and 15 Kotlin host tests passed. No physical microphone path, iPhone Safari, Android device, Bluetooth accessory, watch or real screen reader was tested in this cloud environment. Device timing, network pairing outside the simulator and user experience with assistive technology remain open.
