# ProsodyBall engineering review

Reviewed main at be7f6cc on December 15, 2026. Scope is accuracy during a single practice session. Saved profiles, longitudinal progress and migration are deferred. This is a review and proposed design. No application changes were made.

## Decision

Reconstruct the audio timing and session layers in stages. Keep the current web app as the comparison implementation. The first milestone is a trustworthy answer to “Did my voice change, or did the measurement change?” A UI rewrite by itself leaves the largest measured errors intact.

## 1. Live resonance and vowel identification — highest priority

I ran the strict frame-validity check. It uses synthetic vowels with known formant spacing (ΔF), a 5% error tolerance, five vowels, three tract scales and four pitch settings. Each condition has 4,020 target frames. Precision measures correct readings among emitted readings. The other columns use all target frames. Rounding is independent.

| Condition | Precision | Correct | Wrong | No reading |
|---|---:|---:|---:|---:|
| Clean | 91.7% | 79.3% | 7.1% | 13.6% |
| 20 dB SNR | 37.4% | 29.1% | 48.7% | 22.3% |
| 12 dB SNR | 44.6% | 20.5% | 25.5% | 54.0% |
| 6 dB SNR | Undefined | 0% | 0% | 100% |

At 20 dB the live path gives a wrong answer more often than a correct one. At 12 dB it gives no correct answers for /i/ or /u/. The higher precision at 12 dB coincides with much lower coverage. Track all three outcomes together. Even clean /u/ is wrong on 21% of target frames. These figures describe this synthetic benchmark only.

The strict rhotic test also failed. The live classifier got zero /ɝ/ frames right at 110, 130 and 180 Hz. At 180 Hz /ɛ/ and /ɑ/ also had no correct frames. The intermediate rhotic detector and final assigned vowel have separate results. Log both so an improvement at one stage cannot hide a failure downstream.

The real-speaker benchmark passed its regression checks. On 1,668 vowel tokens from 139 speakers the shipped templates classified 50.9% correctly and the alternative templates reached 69.6%. That benchmark works from measured formants. It does not establish microphone-to-screen accuracy. The 95% result on two population means is a poor guide to individual performance.

**Work sequence**

1. Save diagnostic output per frame in a test run only. Include input timestamp, reference F0 and formants where available, estimated peaks, assignment, rejection reason, pooled value and displayed result. Find the first stage at which clean and noisy versions diverge.
2. Evaluate assignment and templates independently with reference formants. Then repeat through the actual estimator. Test the F3 lower bound with and without rhotic evidence. The real-speaker benchmark places 64.5% of /ɝ/ F3 values below 2 kHz. A global threshold change needs checks for competing peaks in live audio.
3. Split training and evaluation by speaker. Hold out speakers, microphones and noise types. Add connected speech with independently checked segments, including transitions, breath and unvoiced consonants. Measure false feedback during silence separately.
4. Require the existing strict checks to pass without quarantine. At 20 and 12 dB the current checks require at least 80% precision and at most 20% wrong output, alongside coverage checks. Retain clean baselines. Report uncertainty and time to recover after an invalid segment. Treat these gates as a minimum for engineering, not a claim about real-world users.

Sources include tools/frame-validity.mjs, tools/rho-rhotic.mjs, tools/real-speaker-benchmark.mjs, resonance-metric.js and .github/workflows/ci.yml.

**Status, December 17, 2026 (noise).** Per-frame diagnostics (tools/resonance-noise-diagnostics.mjs) found the first divergence at F3. At the nominal 20 dB white-noise SNR the F3 band of /i/, /ɑ/, /u/ and /ʌ/ lies 1–18 dB under the noise, because the synthesized vowels have no energy above F3 and white noise is flat. LPC still returns a pole there. Noise widened the true pole past the bandwidth limit, or a noise pole took the F3 slot, and the scale was then fitted from F1 and F2 alone and shown. Two changes followed. F3 and F4 are withheld when their band of the unsubtracted spectrum is within 3 dB of the calibrated room profile, and the app reports `formants-masked-by-noise`. A tract scale is never shown without F3 or F4. The checks now count precision and wrong output over every frame, and coverage only over frames whose true F3-band SNR is at least 0 dB. They also add a pink-noise condition.

| Condition | Precision | Wrong (all frames) | Correct / no reading (eligible frames) |
|---|---:|---:|---:|
| Clean | 95.0% (was 91.7%) | 4.2% (was 7.1%) | 79.2% / 16.6% |
| 20 dB white | 87.3% (was 37.3%) | 3.1% (was 48.7%) | 42.3% / 48.4% |
| 20 dB pink | 88.0% (was 61.7%) | 3.8% (was 29.9%) | 68.5% / 24.1% |
| 12 dB white | 38.3% (was 43.6%) | 3.9% (was 25.9%) | 0% / 100% |
| 12 dB pink | 90.1% (was 49.0%) | 0.5% (was 26.4%) | 10.1% / 84.3% |

20 dB passes strictly in both noise colours and is no longer quarantined. 12 dB still fails and stays quarantined by decision. Counting near-total abstention as a pass there would mean waiving coverage floors as well. The quarantine should be lifted only by a measurement change: a test set whose vowels carry energy above F3 (F4/F5 resonators), or an estimator that places F3 within 5% at 0–6 dB band SNR. A threshold change must not lift it. Single-frame LPC places F3 within 5% on only 15–20% of stimuli whose F3 band is 0–6 dB above the noise. No 12 dB white stimulus has an F3 band more than 3 dB above it. The rhotic failure is mostly separate: the classifier never names /ɝ/ by design, and only the fixed 2000 Hz F3 floor is shared.

**Status, December 17, 2026 (rhotics).** Per-frame diagnostics (tools/rhotic-diagnostics.mjs) over the live /ɝ/ check found four separate faults. Each fix has a regression test that fails on the code before it.

1. *The test fixture misplaced /ɝ/'s F4.* The live stimuli set F4 to 3.5·ΔF of each vowel's own fit. For non-rhotic vowels that rule lands within 0.88–1.05 of the Hillenbrand men's mean F4. For /ɝ/ it gave about 2457 Hz, where real men have 3347 Hz. The stimuli now take F4 from the Hillenbrand men's means (tools/rhotic-stimuli.mjs, pinned by rhotic-stimuli.test.mjs). This alone changed no verdict: /ɝ/ was still named on 0% of frames.
2. *A harmonic-locked F1 was discarded.* At F0 180 the LPC returns /ɑ/'s and /ɛ/'s F1 at the right frequency but only 20–30 Hz wide, and the admission floor (`bw > 30`) dropped it. /ɑ/ then took F2 as F1 on every frame and read as /æ/, and /ɛ/ had no F1. Narrow poles are now admitted to the F1 slot only.
3. *Nothing could name /ɝ/.* The template classifier has no /ɝ/ axis without an F3, and the standard assignment cannot see an F3 below 2000 Hz. A band rule now names /ɝ/ when three conditions hold: the rhotic-capable F3 lies in [1500, 2000) Hz, F3/F2 ≤ 1.6, and the standard pass found no F3 between 2000 and 3000 Hz. Both numbers come from Hillenbrand's 139 speakers: no non-rhotic token has F3 in that band, and /ɝ/ F3/F2 never exceeds 1.48.
4. */ɝ/ moved the shown scale.* Its own fit entered the pool, and the pooled ΔF rose 8–32% over a held /ɝ/. Rhotic frames now add nothing to the pool, so the shown scale holds.

| Live check (rho-rhotic) | F0 110 | F0 130 | F0 180 |
|---|---:|---:|---:|
| /ɝ/ correct, before → after | 0 → 100% | 0 → 100% | 0 → 100% |
| All vowels correct, before → after | 86.9 → 96.9% | 86.6 → 96.7% | 64.2 → 95.2% |
| ρ detector false positives, before → after | 6 → 0% | 5 → 0% | 15.9 → 0.5% |

"Before" is on the corrected fixture. No non-rhotic frame of the check is named /ɝ/. The strict check now passes and is out of quarantine. In tools/frame-validity.mjs, clean precision rose from 95.0% to 96.5% and wrong output fell from 4.2% to 2.9%. The 20 dB white results are unchanged. At 20 dB pink, precision over all frames is 87.8% (was 88.0%), wrong output is 3.8% either way, and eligible frames are unchanged. Only the 12 dB conditions fail, as before. The ρ detector (`rhoticDetected`) is still reported and not displayed.

Limits: every /ɝ/ above is synthetic. On the Rainbow Passage the app now names /ɝ/ on 11 of 129 frames; these have not been checked against the words. Applied to Hillenbrand's reference formants, the band rule names 35 of 40 men's /ɝ/ tokens, 31 of 40 women's, 7 of 26 boys' and 1 of 18 girls'. Here each token's F4 stands in for the standard pass's F3. Four of the men's misses have F4 below 3000 Hz, so the standard-F3 guard rejects them. Most other misses have F3 at or above 2000 Hz: 9 women, 18 boys and 17 girls. That is outside the band, so the template classifier, not the band rule, has to name them. Recorded rhotics remain the Phase 5 measurement.

**Status, December 17, 2026 (vowel templates).** The vowel templates and their SDs are now P&B and Hillenbrand averaged with equal weight per corpus. Held out by speaker on Hillenbrand's 139 speakers, the classifier is 61.2% correct (was 50.9%), 29.1% wrong (was 39.0%) and abstains on 9.7% (was 10.1%). Hillenbrand-only templates score 69.6% but fail the live synthetic check on /ɛ/ and /æ/, because this mostly Michigan corpus raises /æ/ onto /ɛ/. The speaker-scatter constant keeps its P&B definition, restated in the new SD units (0.195 → 0.2098; gate 0.585 → 0.629). /æ/ remains weak at 17%. The template change exposed a tracker fault: the canonical Kalman filters overshot every vowel change by 14–18% of the step, which put /ʌ/ after /u/ past the moved /ʌ/–/ɑ/ boundary (/ʌ/ about 96% → 86% at F0 110 and 130 Hz). The filters now drop their velocity once the estimate passes the measurement it is moving toward; the overshoot falls to 2–4% with rise time and glide tracking unchanged. Live accuracy is now 97.5 / 97.2 / 96.1% at F0 110 / 130 / 180 (was 96.9 / 96.7 / 95.2%), and the live check now requires every vowel to be right on at least 90% of its frames. Frame-validity still passes at clean and 20 dB, within a frame or two of before. Details are in docs/RESONANCE_REDESIGN.md, §5, Phase 5 follow-up. On real recordings (tools/real-audio-benchmark.mjs, all 139 Hillenbrand speakers, audio not committed) the displayed scale is within 1.6% median of each speaker's reference. Vowel identity was 45.5% of frames, mostly because the tracker carried the vowel before a pause into the next one; restarting a formant's tracker after more than 4 unmeasured frames raised it to 50.8% (59.5% of tokens). The classifier's own ceiling, about 58% even on the corpus's published formants, is the open item: /i/–/ɪ/, /u/–/ʊ/ and /æ/–/ɛ/ need duration or formant-movement cues.

**Status, December 18, 2026 (vowel pairs).** Re-measured with tools/vowel-cue-diagnostics.mjs. The biggest live pair error, /i/ read as /ɪ/ on 45% of tokens, came from the /i/ template, not from a missing cue: the blend put /i/ halfway to P&B's low F1, and real voices and the live LPC measure it as Hillenbrand does. /i/ is now Hillenbrand's alone, and the SDs and scatter follow by their definitions. Real recordings: 49.8 → 52.1% of frames and 59.6 → 61.4% of tokens, /i/→/ɪ/ 45 → 22%. The live synthetic check, frame-validity and the scale are unchanged within a frame or two; P&B's female /æ/ norm, which was on the edge, now reads /ɝ/. Duration and movement were not applied: duration needs the vowel's end and inverts a hold, and most of the /u/–/ʊ/ movement is the /d/ of the recording. Details: docs/RESONANCE_REDESIGN.md §5.

## 2. Capture, pitch and timing

The analyzer has a pitch worker and a fallback. The game still calls analyzer.update from requestAnimationFrame, caps elapsed time at 50 ms and derives session duration from wall time (app.js 7739–7804). A hidden tab can suspend animation callbacks. The hidden branch cannot guarantee continuous analysis. A stalled display also underreports elapsed time to the FPS monitor.

Use audio sample indices as the measurement clock. A small AudioWorklet should collect fixed hops into a bounded queue. Run expensive analysis in a worker and timestamp every result. Mark dropped intervals explicitly. Let the canvas draw the latest result independently. Keep rendering interpolation separate from scoring.

Test pitch first with clean tones, missing fundamentals, octave leaps, glides, soft speech and room noise. Compare worker and fallback on identical samples at 44.1 and 48 kHz. Report cents error, octave errors, false voicing, dropout and latency. Replay the same input under 30, 60 and 120 Hz displays plus deliberate stalls. Require equivalent measured events for the same audio and report any dropped samples. The existing two-rate aggregate check passes but can hide short errors.

## 3. Calibration, scoring and game behavior

- Guided resonance setup requires an active session. While the wizard runs, the main loop skips one analyzer call but continues gameplay, alerts and statistics. A successful calibration changes span. The existing sum continues and takes the latest span ID (app.js 7540–7579, 7745–7752, 7796–7841). This can count exercises as practice and combine incompatible scales within one session. Pause scoring, recording and alerts during setup. On success start a new score segment. On cancellation restore the prior segment. Test both paths.
- “Avg Prosody” averages the final 240 half-second samples kept for the graph (app.js 7835–7841, 8859–8866). A four-minute session with a strong first half can display only the weaker half. Maintain separate time-weighted totals for eligible speech and a bounded chart. Test a four-minute trace with equal durations at 100% and 0%. The overall mean should be 50% even when the chart shows 0%.
- The README describes five training dimensions. The composite directly weights bounce 50%, vowel 30% and articulation 20% (dsp-utils.js 7–19). Tempo and separation have no explicit terms. Explain the score and show one actionable cue at a time. Validate each cue against labeled examples before changing weights.
- The score smoothing factor is per draw and has a nonzero floor even at zero confidence (app.js 8001–8002). For full confidence a constant step reaches roughly 90% after 19 frames, about 633 ms at 30 Hz versus 158 ms at 120 Hz. Use a time constant and skip ineligible observations. Test that changing refresh rate cannot change a goal outcome.
- Phrase coaching uses pitch range and duration heuristics (phrase-coach.js). Test identical pitch spans with opposite contours, pauses inside words and one octave outlier. Show “insufficient speech” when evidence is sparse. Keep game rewards separate from judgments about a person's voice.

## 4. Recording, playback, phone and delayed feedback

**Reproduced in Chrome.** Serving the repository CSP from _headers blocked blob audio with a media-src violation. Imported audio and clip playback use object URLs (app.js 634, 4948–4997). Add an explicit media-src 'self' blob: directive. Exercise a valid audio file and recorded clip under the deployed headers. Local static smoke alone misses this.

File audio begins playing before the first calibration wizard runs. The input track ended handler only displays a message and the analyzed file lacks a corresponding end-of-file transition (app.js 698–708, 6310–6336). A short file can finish before practice starts. Use a separate file analysis path, begin at sample zero and finalize exactly once at EOF. Handle track loss by ending or pausing capture and offering a working retry.

The recorder already bounds memory and duration. MediaRecorder receives the stream while the fallback writes timer-sampled windows with a local speech decision (app.js 4478–4538). Clip metrics use a local RMS/pitch rule distinct from the analyzer gate. Compare waveform duration and voiced intervals under load. Derive review metrics from the same timestamped events as live coaching. Clearly distinguish raw recording from voice-only measurement.

Phone pairing has a 120-second timeout. The cleanup callback becomes available only after the stream arrives (app.js 6091–6149, 6220–6240). Give pending pairing an immediate cancel action. Reject late connections after cancellation. Test disconnect during recording. Include camera, phone, mic, wake lock and delayed feedback in explicit teardown testing. For delayed feedback, measure actual input-to-output delay separately from the selected delay on wired and wireless equipment.

## 5. Interface, accessibility and offline behavior

At 390 × 844 the initial view shows two Start controls, recording, playback, DAF and teleprompter controls above a mostly empty playfield. “Speak to control the ball, then press Start” reverses the interaction. Use one primary Start action, a short explanation of what to watch, and a visible listening or unavailable state. Introduce advanced controls after the first useful reading. Settings contains 52 inputs, selects and buttons including conditionally hidden controls. Group by practice task and keep measurement diagnostics accessible.

Preserve the dialog manager and existing live regions. Verify keyboard focus after calibration, accessible names at mobile widths, reduced motion and non-color distinctions for silence, uncertainty and target attainment. Test screen readers on a device before calling accessibility complete.

Blocking storage access prevented window.voxGame initialization in Chrome. Start with in-memory defaults so measurement works even if storage is inaccessible. Service worker activation deletes every other cache on the origin (service-worker.js 33–39). Restrict cleanup to owned cache names. Smoke also logged a manifest icon error. Verify installation and offline restart separately.

## 6. Bulbs, necklace, watch and native code

The necklace and orb firmware declare PROPERTY_WRITE. The browser chooses writeValueWithoutResponse by method presence (necklace-controller.js 124, bulb-controller.js 462, both firmware characteristic declarations). Method availability does not establish device support. Select using characteristic properties, prefer acknowledged writes for calibration, and verify the resulting device state. The necklace test button currently checks connection only. This mismatch needs physical verification.

Wear OS sets listening immediately after engine.start while MicEngine can fail initialization and clear running independently (MainActivity.kt 135, 288 and MicEngine.kt 113–137). Publish engine state and errors to the UI. Compare shared pitch and gate behavior on identical fixtures across web, Kotlin and ESP32. Treat spectral brightness and formant-based resonance as distinct measurements. Check haptic timing, battery and disconnect behavior on hardware. No physical device results are implied.

## 7. Engineering and verification

The first Node run passed 379 tests and failed to load four suites before node-wav was installed. After npm installation those four suites passed all 61 tests. Three audio fixture frames passed. Chrome smoke passed with the icon warning. Strict validity and rhotic checks failed as detailed above. The real-speaker regression check passed. This was targeted verification, not a complete release matrix.

Windows-specific problems reproduced here

- pnpm frozen install rejected the missing node-wav entry. Pick one package manager or keep both locks checked.
- The constants check reported three files drifting. Normalizing CRLF to LF in memory made all three pass. Pin generated text to LF.
- tools/run-eval-harness.mjs 272 returned success without running because its file URL comparison fails on this Windows path. Correcting the entry URL in memory ran both passes successfully. Use pathToFileURL and require a nonzero case count. Four related scripts use the same comparison.
- The typecheck script aliases syntax checking. Add actual type checking at measurement boundaries. Replace wall-clock wizard waits in unit tests with controlled time while keeping one real browser timing test.

## 8. How the system should fit together

One session controller should own acquiring, calibrating, practicing, paused, finishing and error states. Each audio source supplies samples on the same timeline. Each analysis event carries sample interval, validity, confidence, scale and calibration segment. Only eligible events reach the score, clip review and alerts. A display may ease a transition, but a held value never counts as fresh evidence. Simulate silence, lost inputs and device reconnects in a single end-to-end test.

| Option | Benefit | Cost and decision |
|---|---|---|
| Repair current JavaScript in place | Fastest for specific defects | Do now for playback, scoring and test execution. Shared ownership in the 10,060-line app.js remains. |
| Staged TypeScript reconstruction | Independent measurement engine, testable session logic, reusable UI | Recommended. Keep working DSP and fixtures as comparisons. Migrate one complete practice flow first. |
| Full native or Rust/WASM rewrite | Potentially useful for device integration or measured CPU limits | Defer until profiling or platform tests show a blocker. A language change preserves incorrect assumptions and loses the current comparison path if replaced all at once. |

Use Vite and TypeScript for the proposed web build. Svelte is a reasonable choice for declarative controls and dialogs once the engine boundary exists. Keep per-frame canvas work outside component updates. No framework dependency is needed for measurement.

**Order of work** — Make the checks trustworthy, establish single-session reference traces, correct noise and vowel errors, separate capture from rendering, then rebuild one practice flow from Start through summary. Compare the old and new paths on identical inputs. Extend to phrase coaching, recording, devices and the wider interface only after those comparisons pass. Defer all cross-session work.
