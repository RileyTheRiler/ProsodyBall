import { SessionWakeLock } from './pwa.js';
import { pairingDigits, describePhoneInput, loadPhonePeer, parsePhoneCode, phoneCodeFromUrl, watchPhoneCall } from './phone-link.js';

const el = id => document.getElementById(id);
const form = el('pairForm');
const code = el('code');
const stop = el('stopBtn');
const wake = new SessionWakeLock();
let active = null;

function status(title, text, state = 'off') {
  el('status').textContent = title;
  el('msg').textContent = text;
  document.body.dataset.state = state;
}

function finish(session, message, { retry = false, focus = true } = {}) {
  if (session !== active || !session) return;
  active = null;
  session.request.abort();
  clearTimeout(session.timer);
  session.detach?.();
  session.stream?.getTracks().forEach(t => t.stop());
  try { session.call?.close(); } catch { /* already closed */ }
  try { session.peer?.destroy(); } catch { /* already closed */ }
  void wake.release();
  stop.hidden = true;
  form.hidden = false;
  el('processing').textContent = '';
  if (!retry) code.value = '';
  status('Mic off', message);
  if (focus) (code.value ? el('connectBtn') : el('status')).focus({ preventScroll: true });
}

async function connect(event) {
  event.preventDefault();
  if (active || document.hidden) return;
  const target = parsePhoneCode(code.value);
  if (!target) {
    status('Check the code', 'Enter the full code, including the extra digit after the dash if shown.');
    code.setAttribute('aria-invalid', 'true');
    code.focus();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
    status('Mic unavailable', 'Use a browser with microphone and call support. Open the HTTPS address shown on your other device.');
    return;
  }

  const session = active = { request: new AbortController() };
  form.hidden = true;
  stop.hidden = false;
  stop.textContent = 'Cancel';
  stop.focus({ preventScroll: true });
  status('Preparing', 'Connecting to the pairing service…', 'pending');
  const disconnected = () => finish(session, 'Connection ended. Start live practice again on the other device for a new code.');
  let phase = 'pairing';
  try {
    const Peer = await loadPhonePeer(session.request.signal);
    if (active !== session) return;
    phase = 'mic';
    status('Allow your mic', 'Use your browser’s microphone prompt to continue.', 'pending');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: { ideal: 1 }, ...target.preferences }, video: false,
    });
    if (active !== session) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    session.stream = stream;
    const track = stream.getAudioTracks()[0];
    if (!track || track.readyState === 'ended') return disconnected();
    track.addEventListener('ended', disconnected, { once: true });
    void wake.request();
    phase = 'network';
    stop.textContent = 'Stop microphone';
    status('Mic on · connecting', 'Tap Accept on your other device. Keep this page visible.', 'pending');
    session.timer = setTimeout(() => finish(session,
      'The other device didn’t connect. Check the network and get a new code.'), 30000);
    const peer = session.peer = new Peer();
    peer.on('error', err => {
      if (err?.type === 'peer-unavailable') {
        finish(session, 'Code not found. Check that the other device is waiting for you and try its current code.');
      } else disconnected();
    });
    peer.on('close', disconnected);
    peer.on('open', () => {
      if (session !== active || session.call) return;
      try {
        const receiver = 'vox-' + target.room.toLowerCase();
        const digits = pairingDigits(receiver, peer.id);
        status('Check ' + digits, 'Accept on the other device only if it shows the same four digits.', 'pending');
        const call = session.call = peer.call(receiver, stream);
        if (!call) return disconnected();
        session.detach = watchPhoneCall(call, () => {
          if (active !== session) return;
          clearTimeout(session.timer);
          status('Mic on · connected', 'Your audio is going to room ' + target.room + '. Keep this page open and the screen awake.', 'connected');
          el('processing').textContent = describePhoneInput(track.getSettings?.() || {});
        }, disconnected);
      } catch { disconnected(); }
    });
  } catch (err) {
    if (active !== session) return;
    if (phase === 'mic') {
      const message = err?.name === 'NotAllowedError'
        ? 'Allow microphone access in this browser’s settings and try again.'
        : 'Couldn’t open the microphone. Check whether another app is using it.';
      finish(session, message, { retry: true });
    } else if (phase === 'pairing') {
      finish(session, 'Couldn’t load phone pairing. Check your internet connection and try again.', { retry: true });
    } else disconnected();
  }
}

code.value = phoneCodeFromUrl(new URL(location.href));
if (code.value) {
  // Keep a reload or a shared browser history entry from reusing the code.
  try { history.replaceState(null, '', location.pathname); } catch { /* optional */ }
  if (parsePhoneCode(code.value)) status('Ready to pair', 'Check that the code matches the one on your other device.');
  else { code.value = ''; status('Check the code', 'Scan the current code or enter it below.'); }
}
code.addEventListener('input', () => code.removeAttribute('aria-invalid'));
form.addEventListener('submit', connect);
stop.addEventListener('click', () => finish(active, 'Microphone stopped. Use a current code to pair again.'));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) finish(active, 'The page was hidden, so the microphone stopped. Get a new code to reconnect.', { focus: false });
});
window.addEventListener('pagehide', () => finish(active, 'Pairing ended. Get a new code on the other device.', { focus: false }));
