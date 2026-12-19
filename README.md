# Vox Ball

Vox Ball is a browser-based voice practice tool. Follow pitch and resonance
while speaking, listen to recordings and compare matched takes. Choose changes
that fit your own goals. Start with the [practice guide](docs/PRACTICE_GUIDE.md)
or its [one-page printable version](output/pdf/Vox-Ball-practice-guide.pdf).
[Voice acoustics for practice and review](docs/VOICE_ACOUSTICS.md) explains how
to read the feedback and where it can go wrong.

## Quick start

- **Start live practice** uses the microphone. Do the room check in quiet.
  Try changing pitch, holding a vowel, or making a crisp consonant.
- **Charts → Compare a held vowel** works with a vowel in any language.
  Choose **Set baseline**, hold for two seconds, then rest. Choose
  **Compare a second hold** and repeat at a similar, comfortable pitch.
  **See measurements** shows spacing, F2 and a shift in cents.
  See [the follow-up review](docs/REVIEW_FOLLOWUP.md) for limitations.
- **Record** and **Done** save a take in this tab. **Clips** lets you listen,
  review, download or delete.
- **Practice** opens guided exercises. Pick **Explore freely** or a resonance
  prompt. **Exercises** lets you jump to a steady vowel or enter your own
  words. **Done** analyzes your recording and **Repeat** keeps the prompt.
- **Review a recording** opens a file directly, without a mic. Use
  **Focus on a section** to loop a vowel or compare two parts of a take.
  Choose **Use as reference**, then **Choose another section**. Check the
  boundaries and confirm the match. For steady vowels, choose **Compare
  two holds of one vowel**. If the speakers are on separate tracks,
  **Voice channel** controls which one Review plays and measures. For two
  imported files, check **Keep reference audio** before choosing the
  second file. Closing Review releases that audio. The
  [recording guide](docs/RECORDING_REVIEW.md) covers comparisons, gaps,
  measurement limitations and the reproducible speech benchmark.
- **Play a file with the ball** gives feedback as an audio file plays.
- **Tools → Teleprompter** shows the Rainbow Passage or your own text.
  Start a new line for a separate prompt. Tap the words or press Space
  with the passage focused. The arrow buttons step back and forward.
- **Tools → Audio delay** lets you hear your mic through headphones. Start
  at low volume and check the output each time. Monitoring starts off in
  every session.

## Privacy and storage

Voice analysis runs locally in the browser. Recordings are held in memory
for the current tab, up to 10 minutes and 64 MiB each, with up to 20 clips
or 256 MiB total. Download a clip before deleting it, reloading or closing.
On shared devices, choose **Guest session** from the welcome screen. This
reloads the tab with an empty clip list and separate in-memory preferences.
Use **Manage guest** for a fresh session between clients or to return to
saved settings. A reload discards clips and pinned comparisons. Downloads
remain on the device. Guest mode does not restrict access to other tabs,
downloaded files or the regular profile on the device.

Settings and calibrations can persist on this device. Check them before
using a shared device with another client.

The main app includes its fonts locally. The
[pitch and voicing benchmark](docs/PITCH_ACCURACY_PHASE_2.md) describes the live pitch detector.

## Optional phone microphone

Open the HTTPS app on a computer, select **Settings → Microphone → Phone
microphone**, then start live practice. Scan the QR code or use the displayed
address and code within two minutes. Confirm the code on the phone before
turning on the mic and accept the incoming connection on your computer.
Hiding the phone page turns off its mic. **Stop microphone** ends the
connection. Start again on the computer for a new code and room check.

The QR code is generated locally. This feature needs internet access and
uses a locally bundled PeerJS client, 0.peerjs.com and Google STUN. [PeerJS](https://peerjs.com/client/getting-started)
sets up the one-way WebRTC call. Audio travels between devices and may pass
through a relay. Keep pairing codes private. Network encoding and microphone
processing can affect acoustic readings. For close comparisons, use one
device with the same mic, room and settings across takes.

## Improvement backlog

See [`IMPROVEMENT_SUGGESTIONS.md`](./IMPROVEMENT_SUGGESTIONS.md) for a prioritized list of UX, signal-accuracy, and product iteration ideas.

## Technical Details

- Pitch detection via YIN analysis on time-domain audio data
- High-pass filtering at 2 kHz for a high-frequency sound cue
- Adaptive energy thresholds for detecting syllable onsets
- Sustained voicing duration tracking for vowel elongation measurement

For live pitch and optional spectral brightness cues on a Wear OS watch,
see [the native watch app](wear/README.md). Use the browser for recording
review and formant spacing.

## Analyzer architecture notes

For local practice, run `npm start` with Node.js 22 or newer and open
`http://127.0.0.1:3000`. You can set `PORT` to choose a different port.
The local server serves the offline app assets on loopback. Keep research
audio, credentials and development files out of any site you publish.

- Shared analyzer normalization and reliability gating helpers live in `dsp-utils.js`.
- Internal analyzer/UI contract is documented in [`docs/ANALYZER_API.md`](./docs/ANALYZER_API.md).
- Recording ownership, limits, and cleanup are documented in
  [`docs/RECORDING_LIFECYCLE.md`](./docs/RECORDING_LIFECYCLE.md).

## Regression harness

- Run `npm run test:audio-fixtures` to validate reference analyzer frame fixtures.
- Run `npm run test:all` for unit tests, fixtures, pitch, live resonance, the
  recorded spacing challenge and the practice checks.
- Run `npm run test:browser-matrix` for Chromium and Firefox, including offline use.
- Run `npm run test:practice` for just the generated audio checks on paired
  holds, pitch changes, strong harmonics, interference and pauses. The
  [review report](docs/REVIEW_FOLLOWUP.md) covers file formats, recorded
  speech, within-note comparisons, coverage and unresolved errors.
- `npm run test:eval-pipeline` runs the full audio→features pipeline over the Rainbow Passage
  at **two frame rates**: the historical 93 ms chunked walk and the app's real
  60 Hz hop. They are different operating points — every EMA rate and
  steady-state tolerance in the analyzer is per frame — so both are asserted. The app drives
  the analyzer at exactly that 60 Hz rate whatever the display refreshes at
  (`analysis-clock.js`); `analysis-clock.test.mjs` checks the metrics agree at 30–144 fps.

### Resonance validity and reliability

`resonance-reliability.test.mjs` drives the real analyzer over **synthesized** vowels whose
F1/F2/F3 are known by construction, so the resonance score has a ground truth rather than a
frozen previous output to be checked against. It pins:

- **Validity** — resonance rises monotonically with vocal-tract shortening; measured ΔF
  recovers the synthesized tract length within 15%; each estimator lands within its recorded
  bias of the hand-computed true score; a wider [pitch sweep](docs/REVIEW_FOLLOWUP.md) also found
  cases where pitch changes shifted the estimate or prevented a reading.
- **Reliability** — the four estimators agree within 0.20 of the 0–1 scale (0.12 for the three
  the SNR ladder can auto-select); every estimator clears the confidence gates that admit a
  frame to the readout; identical input gives byte-identical output; a held vowel reads steady.

**Pitch and formant spacing.** Synthetic vowels separate pitch from the
known filter applied to the signal. In recorded speech, widely separated
harmonics can pull a formant estimate toward the nearest harmonic. The
effect is often larger at higher pitches. Compare the same phrase at
a similar pitch before interpreting a difference in spacing.

**Scope.** Spacing depends on articulation, the vowel and measurement
conditions. These cues cannot establish anatomy, effort, strain or
gender. See the [practice and acoustics guide](docs/VOICE_ACOUSTICS.md)
for sources, examples and limitations.

**How to read the ring.** The ring, resonance marker and vibration rules use
`resonanceControl`, the position inside a default reference range or a range
measured in guided setup. Lower, Middle and Upper refer to thirds of that
range. The ring fades during a gap. Window averages can
briefly retain earlier measurements. The recording comparison uses spacing
in Hz across similar takes.

**Alerts.** A change in the resonance measurement or calibration can pause
an existing threshold. Confirm the threshold on the current scale before use.
Pitch and resonance alerts require a current signal. Tempo alerts are inactive
because the analyzer currently has no tempo-variation measurement.

See [`docs/DSP_CONTRACT.md`](./docs/DSP_CONTRACT.md) for the measured per-estimator accuracy
table and the cross-port golden-vector status.


## Accessibility and device ergonomics

- **Settings → Color & motion** offers reduced motion and an alternate blue and yellow palette.
- In **Settings → Live readings**, choose the averaging window and display units before you start. The same choices appear in **Charts** during a session. They leave the acoustic analysis unchanged.
- Choose **Tools → Targets & alerts** to mark your own pitch or resonance range. Alerts are optional.

## Test and release confidence

Use the [device checklist](docs/ANDROID_TEST_CHECKLIST.md) for a hands-on
pass with client equipment, audio routing, guest privacy and assistive technology.

- `npm run test:unit` covers utility/reliability/calibration unit tests.
- `npm run test:audio-fixtures` validates analyzer fixture drift checks.
- `npm run test:browser-matrix` runs smoke checks across real Chrome + Firefox engine runs.
- CI workflow in `.github/workflows/ci.yml` runs quality + fixture + browser smoke jobs on push/PR.


If a live input gets suspended, use **Resume** in the status strip. If a
microphone disconnects, check the selected device and start a new session.
The phone browser test simulates the transport and uses a real Web Audio
stream. A two-device call still needs a check on the intended network.
