// Optional one-way phone microphone. The room lives in the link fragment,
// so a normal request for phone.html doesn't include it. Accept earlier links
// using ?room=... while the other device may still have an older app shell.
const flags = ['echoCancellation', 'noiseSuppression', 'autoGainControl'];

export function phoneCode(room, options) {
  const mask = flags.reduce((value, name, i) => value | (options[name] === true ? 1 << i : 0), 0);
  return room.toUpperCase() + (mask ? '-' + mask : '');
}

export function parsePhoneCode(text) {
  const match = /^([A-Z0-9]{13}|[A-Z0-9]{6})(?:-([0-7]))?$/i.exec(text.trim());
  if (!match) return null;
  const preferences = Object.fromEntries(flags.map((name, i) => [name, !!(Number(match[2]) & (1 << i))]));
  return { room: match[1].toUpperCase(), preferences };
}

export function phoneCodeFromUrl(url) {
  if (url.hash) return url.hash.slice(1);
  const params = url.searchParams;
  const room = params.get('room') || '';
  if (!/^[a-z0-9]{6}$/i.test(room)) return '';
  return phoneCode(room, Object.fromEntries(flags.map((name, i) =>
    [name, params.get(['ec', 'ns', 'ag'][i]) === '1'])));
}

export function phoneLink(base, room, options) {
  const url = new URL('phone.html', base);
  url.hash = phoneCode(room, options);
  return url;
}

export function describePhoneInput(settings) {
  const labels = ['echo cancellation', 'noise suppression', 'automatic gain'];
  const active = [], unknown = [];
  flags.forEach((key, i) => {
    if (settings[key] === true) active.push(labels[i]);
    else if (settings[key] !== false) unknown.push(labels[i]);
  });
  return [
    active.length ? 'Your phone reports ' + active.join(', ') + ' on.' : '',
    unknown.length ? 'Your phone didn’t report ' + unknown.join(', ') + '.' : '',
    'Network audio can change the sound. For close comparisons, record directly in Vox Ball on one device.',
  ].filter(Boolean).join(' ');
}

export function loadPhonePeer(signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (window.Peer) return Promise.resolve(window.Peer);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const done = error => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      script.onload = script.onerror = null;
      script.remove();
      if (error || !window.Peer) reject(error || new Error('Couldn’t load phone pairing. Check your connection.'));
      else resolve(window.Peer);
    };
    const cancel = () => done(signal.reason);
    const timer = setTimeout(() => done(new Error('Phone pairing didn’t load. Check your connection.')), 15000);
    signal.addEventListener('abort', cancel, { once: true });
    script.src = new URL('./vendor/peerjs.min.js', import.meta.url).href;
    script.integrity = 'sha384-nlUQ8ZqCbvStErob+biJNzSgltf6urV3VGqhfIfzhmg9RXmpeRm76ELw0pYnKlTR';
    script.crossOrigin = 'anonymous';
    script.referrerPolicy = 'no-referrer';
    script.onload = () => done();
    script.onerror = () => done(new Error('Couldn’t load phone pairing. Check your connection.'));
    document.head.appendChild(script);
  });
}

// A one-way caller never receives a return stream. Wait for transport
// readiness instead. A track announcement alone can precede a failed call.
export function watchPhoneCall(call, connected, lost) {
  const pc = call.peerConnection;
  let open = false, ended = false;
  const close = () => {
    ended = true;
    pc?.removeEventListener?.('connectionstatechange', update);
  };
  function end() {
    if (ended) return;
    close();
    lost();
  }
  function update(ice) {
    if (ended) return;
    const state = pc?.connectionState || ice;
    if (['disconnected', 'closed', 'failed'].includes(state)) end();
    else if (!open && (state === 'connected' || state === 'completed')) {
      open = true;
      connected();
    }
  }
  call.on('close', end);
  call.on('error', end);
  call.on('iceStateChanged', update);
  pc?.addEventListener?.('connectionstatechange', update);
  update(pc?.iceConnectionState);
  return close;
}

// A visual cross-check for accidental pairing. This is not authentication
// of the remote device. The random room name remains the invitation secret.
export function pairingDigits(receiver, caller) {
  const ids = JSON.stringify([receiver, caller]);
  let hash = 2166136261;
  for (const ch of ids) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619);
  return String((hash >>> 0) % 10000).padStart(4, '0');
}

export async function receivePhone({ signal, ready, approve, lost }) {
  const Peer = await loadPhonePeer(signal);
  if (signal.aborted) throw signal.reason;
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(13));
  const code = Array.from(bytes, n => alphabet[n % alphabet.length]).join('');
  return new Promise((resolve, reject) => {
    const peer = new Peer('vox-' + code.toLowerCase());
    let stream, call, detach;
    let closed = false, connected = false, delivered = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      detach?.();
      if (!delivered) stream?.getTracks().forEach(track => track.stop());
      try { call?.close(); } catch { /* already closed */ }
      try { peer.destroy(); } catch { /* already closed */ }
    };
    const fail = error => {
      if (closed) return;
      cleanup();
      if (delivered) lost();
      else reject(error);
    };
    const abort = () => fail(signal.reason);
    const ended = () => fail(new Error('Phone disconnected. Start again to get a new code.'));
    const timer = setTimeout(() => fail(new Error('Pairing expired. Start again for a new code.')), 120000);
    signal.addEventListener('abort', abort, { once: true });
    const deliver = () => {
      if (closed || delivered || !connected || !stream) return;
      delivered = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      resolve({ stream, cleanup });
    };
    peer.on('open', () => { if (!closed && !delivered) ready(code); });
    peer.on('error', () => fail(new Error('Couldn’t pair the phone. Check the network and try again.')));
    peer.on('close', ended);
    peer.on('call', incoming => {
      if (closed || call) {
        incoming.close();
        return;
      }
      call = incoming;
      call.on('stream', media => {
        if (media === stream) return;
        if (closed || delivered || stream) {
          media.getTracks().forEach(track => track.stop());
          return;
        }
        const track = media.getAudioTracks()[0];
        if (!track || track.readyState === 'ended') {
          media.getTracks().forEach(t => t.stop());
          ended();
          return;
        }
        stream = media;
        track.addEventListener('ended', ended, { once: true });
        deliver();
      });
      // A guessed or reused room ID must not automatically start a session.
      call.on('close', ended);
      call.on('error', ended);
      approve(() => {
        if (closed || delivered || detach) return;
        try {
          call.answer();
          detach = watchPhoneCall(call, () => { connected = true; deliver(); }, ended);
        } catch { ended(); }
      }, pairingDigits(peer.id, call.peer));
    });
  });
}
