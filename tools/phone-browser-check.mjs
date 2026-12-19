// Stub signaling and transport only. The receiver still uses the browser
// MediaStream, AudioContext, worklet, pitch estimator and recorder.
function stubTransport() {
  class Channel {
    constructor() { this.listeners = {}; }
    on(event, fn) { (this.listeners[event] ??= []).push(fn); }
    emit(event, value) { for (const fn of this.listeners[event] || []) fn(value); }
    close() { this.emit('close'); }
  }
  class Call extends Channel {
    constructor() {
      super();
      this.peerConnection = new EventTarget();
      this.peerConnection.connectionState = 'connecting';
    }
    answer() { this.answered = true; }
    transition(state) {
      this.peerConnection.connectionState = state;
      this.peerConnection.dispatchEvent(new Event('connectionstatechange'));
    }
  }
  window.Peer = class extends Channel {
    constructor() {
      super();
      this.id = arguments[0] || 'test-phone';
      window.peer = this;
      queueMicrotask(() => this.emit('open'));
    }
    call(name) {
      this.target = name;
      return window.call = new Call();
    }
    receive(stream) {
      const call = window.call = new Call();
      call.peer = 'test-phone';
      this.emit('call', call);
      if (call.answered) throw new Error('phone call answered without approval');
      return call;
    }
    destroy() { this.destroyed = true; this.close(); }
  };
  window.synthStream = async () => {
    const ctx = new AudioContext();
    const tone = ctx.createOscillator(), gain = ctx.createGain();
    const target = ctx.createMediaStreamDestination();
    tone.frequency.value = 185;
    gain.gain.value = .1;
    tone.connect(gain).connect(target);
    tone.start();
    await ctx.resume();
    const track = target.stream.getAudioTracks()[0];
    return { ctx, track, stream: target.stream };
  };
}

export async function checkPhone(browser, base) {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 320, height: 568 });
    await page.goto(new URL('phone.html#T3STAB-5', base).href, { waitUntil: 'domcontentloaded' });
    await page.evaluate(stubTransport);
    await page.evaluate(() => {
      if (location.hash || document.getElementById('code').value !== 'T3STAB-5')
        throw new Error('room missing or retained in address bar');
      navigator.mediaDevices.getUserMedia = async options => {
        window.lastConstraints = options;
        const input = window.input = await window.synthStream();
        return new Promise(resolve => { window.permitMic = () => resolve(input.stream); });
      };
    });
    await page.click('#connectBtn');
    await page.waitForFunction(() => window.permitMic);
    await page.click('#stopBtn');
    await page.evaluate(() => window.permitMic());
    await page.waitForFunction(() => window.input.track.readyState === 'ended');
    if (!await page.evaluate(() => !window.peer)) throw new Error('phone called after cancellation');
    await page.evaluate(async () => {
      await window.input.ctx.close();
      document.getElementById('code').value = 'T3STAB-5';
      navigator.mediaDevices.getUserMedia = async options => {
        window.lastConstraints = options;
        window.input = await window.synthStream();
        return window.input.stream;
      };
    });
    await page.click('#connectBtn');
    await page.waitForFunction(() => window.call);
    await page.evaluate(() => {
      const a = window.lastConstraints.audio;
      if (!a.echoCancellation || a.noiseSuppression || !a.autoGainControl ||
          window.peer.target !== 'vox-t3stab' || document.body.dataset.state === 'connected')
        throw new Error('wrong room, input processing or premature connected state');
      if (!/Check [0-9]{4}/.test(document.body.innerText)) throw new Error('no check digits on phone');
      // No return stream in a one-way call.
      window.call.transition('connected');
    });
    await page.waitForSelector('body[data-state="connected"]');
    if (!await page.evaluate(() => document.getElementById('stopBtn').offsetHeight >= 44 &&
        document.body.scrollWidth <= innerWidth + 1 && !document.body.innerText.includes('Raw mic')))
      throw new Error('phone connected screen unusable');
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
      if (!document.body.innerText.includes('microphone stopped')) throw new Error('missing stop notice');
    });
    await page.waitForFunction(() => window.input.track.readyState === 'ended' && window.peer.destroyed);

    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.evaluate(stubTransport);
    await page.evaluate(() => {
      window.voxGame.micInputPreferences.deviceId = 'phone-mic';
      navigator.mediaDevices.getUserMedia = async () => { throw new Error('receiver asked for local microphone'); };
    });
    for (const step of ['cancel', 'decline', 'live', 'retry']) {
      await page.click('#playBtn');
      await page.waitForSelector('#inputDialog[open] #phoneConfirm:not([hidden])');
      await page.click('#phoneConfirm');
      await page.waitForFunction(() => document.querySelector('#inputDialog[open] #pairingCode')?.textContent);
      if (!await page.$eval('#pairingCode', el => /^[A-Z2-9]{13}(-[0-7])?$/.test(el.textContent)))
        throw new Error('wrong pairing code length');
      if (step === 'decline') {
        await page.evaluate(() => { window.peer.receive(); });
        await page.click('#cancelInput');
        if (!await page.evaluate(() => window.peer.destroyed && !window.call.answered)) throw new Error('unapproved phone');
        continue;
      }
      if (step === 'cancel') {
        await page.click('#cancelInput');
        if (!await page.evaluate(() => window.peer.destroyed && !window.voxGame._isStarting &&
            !document.getElementById('pairingCode').textContent)) throw new Error('stale pairing');
        continue;
      }
      await page.evaluate(async () => {
        const input = window.input = await window.synthStream();
        window.peer.receive(input.stream);
        if (!/Check [0-9]{4}/.test(document.getElementById('inputStatus').textContent)) throw new Error('missing check digits');
      });
      await page.click('#phoneConfirm');
      await page.evaluate(() => {
        const call = window.call;
        if (!call.answered) throw new Error('approved call did not open');
        call.emit('stream', window.input.stream);
        if (window.voxGame.analyzer.audioCtx) throw new Error('began measuring before transport was ready');
        call.transition('connected');
      });
      await page.waitForSelector('#calibrationOverlay.show');
      if (step === 'retry') {
        // Even with the same anonymous input, new pairings recheck the room.
        await page.evaluate(() => window.call.close());
        await page.waitForFunction(() => !window.voxGame._isStarting && !window.voxGame.analyzer.audioCtx &&
          window.input.track.readyState === 'ended' && !document.querySelector('#calibrationOverlay.show'));
        continue;
      }
      await page.click('#calSkipBtn');
      await page.waitForFunction(() => window.voxGame.isRunning && Math.abs(window.voxGame.analyzer.lastPitch - 185) < 1 &&
        document.getElementById('liveSource').textContent === 'Phone');
      await page.click('#voiceRecBtn');
      await page.waitForFunction(() => window.voxGame._recordingAttempt?.metricSamples.length >= 24);
      await page.evaluate(() => window.call.transition('disconnected'));
      await page.waitForFunction(() => !window.voxGame.isRunning && !window.voxGame._stopping);
      if (!await page.evaluate(() => {
        const g = window.voxGame;
        return window.peer.destroyed && !g.analyzer.audioCtx && !g.isRecording && window.input.track.readyState === 'ended' &&
          g.recordings.length === 1 && g.recordings[0].blob.size > 0 && g.recordings[0].interrupted &&
          Math.abs(g.recordings[0].metrics.pitchAvgHz - 185) < 1;
      })) throw new Error('phone disconnect lost audio or left tracks running');
      await page.evaluate(async () => {
        await window.input.ctx.close();
        document.getElementById('summaryBackBtn').click();
      });
    }
    console.log('Phone pairing, late permission, one-way connection, 185 Hz stream, disconnect during recording and retry passed');
  } finally {
    await page.close();
  }
}
