# Vox Ball for Wear OS

The watch app is a standalone Kotlin and Compose app for Wear OS 3 and later
(minimum API 30). See [the installation guide](SETUP.md) for sideloading.
The browser app has [recording review and comparison](../docs/RECORDING_REVIEW.md).
Use the watch for live practice. It has its own microphone and signal processing.

## Start a session

1. Open **Vox Ball** and choose **Start**. Grant microphone access when asked.
2. **Voice** shows pitch and a ring. Equal musical intervals move the ring by
   equal amounts. While waiting for pitch, the ring shows input level.
3. **Cues** shows pitch and spectral brightness. Scroll down to choose your own
   ranges and optionally enable either vibration. Return to the top for **Stop**.
4. **Photo** shows an image with the same microphone controls. Enabled vibrations
   continue while this view is on screen.
5. Tap **Stop** to release the microphone. Leaving the activity also ends capture.
   The app processes audio on the watch, with no recording files or network upload.
   Settings and a successful room check are saved on the watch.

For a room check, start the mic, choose **Cues**, scroll to **Check room** and
stay quiet for two seconds. Keep the watch in the position you plan to use.
Repeat after changing rooms or moving the mic. A failed check keeps the previous
setting. Speech or sustained background sound can interfere with this step.

## Choose feedback

Both automatic cues start **off**, including after upgrading from a build with
always-on alerts. Existing saved ranges are retained. The initial editable values
of 130–200 Hz and 30–70% are placeholders. Choose ranges that support your own
practice. Pitch can be shown in Hz, note names, or semitones from the geometric
middle of your selected range. Choose **Test pitch cue** or **Test brightness
cue** to try each below-range pattern without speaking.

| Mode | Feedback |
| --- | --- |
| Discreet | One short tap for either metric in either direction |
| Practice, pitch below or above | Three taps with the longer one last or first |
| Practice, brightness below or above | Four short taps or one longer vibration |

If both cues are enabled, pitch takes priority. The same direction must persist
for at least 160 ms. Cues pause during room checks and when pitch is missing or
unclear. A repeated cue for one metric has a 600 ms cooldown. A calibrated
signal less than 10 dB above the room level suppresses cues. In Practice mode
the 10–20 dB range reduces intensity one step where possible. Some watches only
support a single intensity.

## What the watch measures

The mic supplies mono 16 kHz PCM. The analyzer advances by 40 ms and uses up
to 64 ms of recent samples. The pitch detector estimates 50–600 Hz. It checks
for a weak fundamental under stronger harmonics and clears the reading on a gap.

**Spectral brightness** depends on the vowel, pitch, mic placement and room.
The LPC, harmonic and cepstral methods combine two spectral peaks with tilt
and centroid. Estimated F1 and F2 are optional, approximate peak labels. The
centroid method uses centroid and tilt alone. Compare the same sound with the
same method, mic and position. A low number has no implied value judgment.

The web app uses a different measure, [formant spacing](../docs/VOICE_ACOUSTICS.md).
Keep watch brightness separate from the web resonance readings. Neither scale
identifies gender or evaluates vocal health.

## Build and test

The [Wear workflow](../.github/workflows/wear-build.yml) runs JVM tests and
builds a debug APK. From a successful run of **Build Wear OS APK**, download
the artifact named `vox-ball-wear-debug-apk` and unzip it.

For a local build with JDK 17, Gradle 8.7 and Android SDK 34, run from the
repository root.

```bash
cd wear
gradle :app:testDebugUnitTest :app:assembleDebug
```

The APK is `app/build/outputs/apk/debug/app-debug.apk` under this directory.
To customize Photo, replace `app/src/main/res/drawable-nodpi/screen_image.jpg`
with an image using the same resource name and rebuild.

### Optional pitch replay

Get the original Hillenbrand et al. (1995) archive as described in
[the recording benchmark](../docs/RECORDING_REVIEW.md#how-to-reproduce-the-measurement-check).
Keep all audio private and outside published assets. From the repository root,
prepare the 16 kHz PCM and run the optional test.

```bash
python3 tools/prepare-hillenbrand-audio.py .cache/h95-alldata.zip --wear
export VOX_WEAR_REPLAY="$PWD/.cache/h95-recordings/wear-replay.bin"
cd wear
gradle :app:testDebugUnitTest --tests '*WordReplayTest' --rerun-tasks --info
```

The same 100 speakers used for the web check contribute 1,200 isolated words.
The pitch window is centered nominally 14 ms before the last sample. The first
test places that center at the mean of the two published vowel marks. The second
uses the nearest scheduled update from the streaming analyzer. It includes
clipping checks and counts a gap as a miss even if a nearby value was available.

| Native pitch check | Readings | Within 5% of reference | Errors over 20% |
| --- | ---: | ---: | ---: |
| Centered window | 1,186 | 1,153 | 13 |
| Streaming | 1,166 | 1,116 | 20 |

These are JVM checks on familiar American English recordings. They do not
validate brightness, vibration timing on hardware, speech in conversation,
or any clinical outcome. Check microphone behavior, fit on the round screen,
battery use and feedback on a physical watch before a client session.
