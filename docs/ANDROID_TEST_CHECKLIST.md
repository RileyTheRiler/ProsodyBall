# Device checks before a client session

Use practice audio you can discard. Start with a compact phone, then a larger
phone, a tablet and a desktop. Include portrait and landscape. Try the browsers
clients use, including Android Chrome, Samsung Internet and iOS Safari. Repeat
in an installed window if that is how clients open the app.

Record the device, OS, browser, mic, connection type, test phrase and anything
unexpected. Leave names and client recordings out of the test notes.

## Layout and accessibility

- Open **Settings**, **Help**, **Clips**, **Practice**, **Charts**, **Targets &
  alerts**, **Teleprompter**, **Audio delay** and **Review a recording**.
  Reach the last action and the close control with browser controls visible.
- Open a number field and a custom phrase while the keyboard is visible. Rotate
  and confirm the field and the close or submit control are still reachable.
- Enlarge text and display scaling. Try 200% zoom on desktop and a narrow
  split-screen window on tablet. Check that key readings and actions stay legible.
- Navigate by keyboard. Check focus inside dialogs, Escape, restoration to the
  opener and the arrow keys in the review graph. With a screen reader, check
  button names, the current review time, setup instructions and error messages.
- Enable reduced motion, then test the blue and yellow palette. With system
  colors forced, check graph lines, playback cursors, distribution bars
  and the triangle and square shapes on the playback button.

## Live input

- Deny, grant, revoke and restore microphone access. Confirm each failure
  gives a readable next step. Stop during the permission prompt, then allow
  access. The canceled session should leave the microphone off.
- Run a quiet room check and try one with speech. Retry from calibration
  settings. In guided resonance setup, retry a vowel and cancel once before
  completing. Confirm cancellation preserves the previous range.
- Hold a comfortable sound, pause and start another sound. A quiet gap
  should have no fresh pitch or resonance marker and no new vibration.
  Compare **Live** with a timed average. The average can linger through a gap.
- Repeat with a quiet voice, a higher pitch and background sound. Listen
  back before interpreting a change. A blank estimate can be appropriate.
- In **Charts → Compare a held vowel**, set a baseline, pause and compare.
  Confirm the last completed comparison stays labeled if a repeat fails.
  Clear it, change the input and end practice. Confirm a new session has
  no baseline. A clipped or interrupted sound should give no new result.
- With spoken readings enabled, change the averaging interval. Confirm
  the time window, units and missing readings make sense without looking.
  Check that spoken alerts and feedback stay clear of recorded takes.
- Use a personal target first without alerts and then with vibration enabled.
  Check a brief excursion and a sustained one. Recheck thresholds after
  changing the resonance range. Verify vibration on actual hardware.
- Try a headset or USB mic, switch audio routes and disconnect the device.
  Check recovery or the prompt to restart. With headphones on and low
  volume, verify audio delay pauses during playback and starts off next session.
- Background the app for 30 seconds and return. Check **Resume** if prompted.
  Where supported, verify the wake lock releases after stopping. Start and end
  several sessions and check the OS mic indicator after every **End**.

## Recordings and guest privacy

- Open an existing file from the welcome screen. Review should work with
  mic permission denied. Try an unsupported file, cancellation and a retry.
- Record a phrase twice. Play both takes. Select and loop one vowel. Switch
  between reference and current audio and check that only one plays at a time.
  Clear the reference. Verify that the full original audio still downloads.
- Compare matched words at similar pitch and then a different prompt. Check
  the explanation when no comparison is available. Listen through a pause
  while watching for gaps in the trace.
- Record two held vowels with a pause. Select **Use as reference** on the
  first. Select **Choose another section** and adjust the suggested times.
  Confirm the match and select **Compare two holds of one vowel**. Repeat
  with a short or interrupted section and check the explanation.
- Open a file with different voices on separate channels. Switch channels
  and check that the selected voice is the one heard and measured. Repeat
  for a section and reference playback. Switching channels in that file
  should clear its earlier reference. A duplicate channel needs no picker.
- Check **End**, **Review last take** and deletion from **Clips**. Reopen the
  app in airplane mode after one complete online load and repeat local practice.
- On a busy device, check that Review plays the full saved phrase even
  if the live display briefly falls behind. If the audio source disconnects,
  verify that a shortened recording is identified before comparing it.
- In a **Guest session**, change settings, calibrate, record and pin a reference.
  Start a fresh guest session. Confirm no earlier clips, custom text, targets,
  calibrations or references appear. Exit guest mode and verify saved settings
  return. Downloads stay on the device and need separate handling.
- Export and import a test settings file. Check that bulb credentials and
  recordings are absent. Treat voice goals and calibration values as personal.

## Optional second devices

- Pair a phone microphone using both QR and manual entry. Check expiry,
  matching digits on both screens, computer approval, denied permission
  and retry. Hide the phone page and check that its mic turns off. Reconnect
  and confirm the meter responds to speech through the phone. Disconnect
  mid-recording, then reconnect and check the room again. Verify that
  **Stop microphone** on the phone releases the mic. Test on the intended network.
- On a [Wear OS watch](../wear/README.md), check that **Voice** starts with
  the mic off. Verify Start and Stop fit on the round screen. Check both
  cue switches, room sampling, the test patterns, a pause and leaving the
  activity. Keep watch brightness separate from browser formant spacing.

## Automated coverage

The browser smoke test covers compact viewports, orientation, dialog focus,
permission races, Web Audio capture, review, guest isolation, installation of
the offline cache and offline playback. Chromium also checks system-color
overrides. The phone test simulates transport. These checks cannot establish
real microphone routing, physical vibration, mobile keyboard behavior, or
a successful call across devices.
