import { describeEffectiveDelay, diagnoseSilentOutput, outputLatencyMs, supportsOutputSelection } from './daf-engine.js';

const el = name => document.getElementById('daf' + name);

// Pick the route before connecting the microphone. If a stored output
// disappeared, keep monitoring off until a different output is chosen.
export class DelayPanel {
  constructor(game, storage) {
    this.game = game;
    this.storage = storage;
    this.serial = 0;
    this.devices = 0;
    this.timer = null;
    this.switching = false;
    this.routing = null;
    this.panel = el('Panel');
    this.toggle = el('EnableToggle');
    this.select = el('OutputSelect');
    this.hint = el('OutputHint');
    this.headphones = el('Headphones');
    this.headphones.addEventListener('change', () => {
      if (!this.headphones.checked) this.stop(true);
      else this.update();
    });
    game.daf.onFeedback = () => {
      this.headphones.checked = false;
      this.stop(true);
      const message = 'Monitoring muted after a sustained tone. Check your headphones and lower the volume.';
      this.hint.textContent = message;
      if (!this.panel.classList.contains('show')) game._showRecordingStatus?.(message);
    };
    el('Level').addEventListener('input', e => {
      game.daf.setLevel(e.target.valueAsNumber / 100);
      el('LevelValue').textContent = e.target.value + '%';
    });
    navigator.mediaDevices?.addEventListener?.('devicechange', () => {
      // A default output may have fallen back from headphones to speakers.
      // Avoid reconnecting automatically, including when playback ends.
      this.headphones.checked = false;
      const wasEnabled = game.dafEnabled;
      if (wasEnabled) this.stop(true);
      const warning = 'Audio devices changed. Check your headphones before turning monitoring back on.';
      if (wasEnabled) this.hint.textContent = warning;
      if (this.panel.classList.contains('show')) void this.refreshOutputs(wasEnabled ? warning : '');
    });
    this.toggle.addEventListener('change', () => {
      if (this.toggle.checked) void this.start();
      else this.stop(true);
    });
    el('DelaySlider').addEventListener('input', e => {
      game.dafDelayMs = e.target.valueAsNumber;
      storage.setItem('vox:daf:delayMs', e.target.value);
      game.daf.setDelayMs(game.dafDelayMs);
      this.update();
    });
    el('BassFilterToggle').addEventListener('change', e => {
      game.dafBassFilter = e.target.checked;
      storage.setItem('vox:daf:bassFilter', String(game.dafBassFilter));
      game.daf.setBassFilter(game.dafBassFilter);
    });
    this.select.addEventListener('change', () => {
      this.headphones.checked = false;
      game.dafOutputDeviceId = this.select.value;
      storage.setItem('vox:daf:outputDeviceId', this.select.value);
      if (game.dafEnabled) {
        this.stop(true);
        this.hint.textContent = 'Output changed. Confirm your headphones to restart monitoring.';
      } else {
        this.hint.textContent = 'Output chosen. Enable monitoring when your headphones are ready.';
      }
    });
    el('TestToneBtn').addEventListener('click', () => {
      if (game.isRecording || game._recordingFinalizePromise) {
        this.hint.textContent = 'Finish recording before testing the output.';
        return;
      }
      this.hint.textContent = game.daf.playTestTone({ level: .08 })
        ? 'Playing a short tone. If you hear nothing, check the selected output and headphone volume.'
        : 'Enable monitoring to test the selected output.';
    });
  }

  open() {
    this.panel.scrollTop = 0;
    el('CloseBtn').focus({ preventScroll: true });
    this.update();
    void this.refreshOutputs();
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (!this.panel.classList.contains('show')) this.close();
      else this.update();
    }, 1500);
  }

  close() {
    this.devices++;
    clearInterval(this.timer);
    this.timer = null;
  }

  update() {
    const g = this.game;
    const a = g.analyzer;
    const available = g.isRunning && !a.audioElement && !!a.source && (!a.feedbackPaused || g.dafEnabled);
    this.toggle.disabled = !this.headphones.checked || !available || (this.switching && !g.dafEnabled);
    this.toggle.checked = g.dafEnabled;
    el('Btn').classList.toggle('active', g.dafActive);
    el('DelaySlider').value = g.dafDelayMs;
    el('DelayLabel').textContent = g.dafDelayMs + ' ms';
    el('BassFilterToggle').checked = g.dafBassFilter;
    const estimate = describeEffectiveDelay(g.dafDelayMs, outputLatencyMs(a.audioCtx));
    const text = !available ? 'Monitoring is available during live microphone practice.'
      : this.switching ? 'Connecting to the selected output…'
        : g.dafEnabled && !g.dafActive ? 'Monitoring is paused.' : estimate.text;
    if (el('LatencyReadout').textContent !== text) el('LatencyReadout').textContent = text;
    el('TestToneBtn').disabled = !g.dafActive || g.isRecording || !!g._recordingFinalizePromise;
    this.select.disabled = !available || this.switching || this.select.options.length < 2;
  }

  async refreshOutputs(warning = '') {
    const ticket = ++this.devices;
    const g = this.game;
    const ctx = g.analyzer.audioCtx;
    const saved = g.dafOutputDeviceId;
    const canSelectSink = supportsOutputSelection(ctx);
    let devices = [];
    if (canSelectSink && navigator.mediaDevices?.enumerateDevices) {
      try { devices = await navigator.mediaDevices.enumerateDevices(); }
      catch { /* only a deliberate choice of system default is possible */ }
    }
    if (ticket !== this.devices || ctx !== g.analyzer.audioCtx || saved !== g.dafOutputDeviceId) return;
    const outputs = new Map([['', 'System default']]);
    for (const d of devices) {
      if (d.kind === 'audiooutput' && d.deviceId) outputs.set(d.deviceId, d.label || 'Output ' + outputs.size);
    }
    const unavailable = !outputs.has(saved);
    if (unavailable) outputs.set(saved, 'Saved output · check connection');
    this.select.replaceChildren(...[...outputs].map(([id, label]) => new Option(label, id)));
    this.select.value = saved;
    this.hint.textContent = warning || (unavailable ? 'The saved output is missing. Reconnect it or choose another device.'
      : diagnoseSilentOutput({
        canSelectSink, outputDeviceCount: outputs.size - 1,
        echoCancellation: g.analyzer.stream?.getAudioTracks?.()?.[0]?.getSettings?.()?.echoCancellation === true,
      }).text);
    this.update();
  }

  async start() {
    const g = this.game;
    const a = g.analyzer;
    const ctx = a.audioCtx, source = a.source;
    if (!this.headphones.checked || !g.isRunning || a.audioElement || a.feedbackPaused || !ctx || !source || g.dafActive || this.switching) {
      this.update();
      return false;
    }
    const id = g.dafOutputDeviceId;
    const ticket = ++this.serial;
    g.dafEnabled = true;
    this.switching = true;
    this.update();
    const valid = () => this.serial === ticket && g.isRunning && ctx === a.audioCtx &&
      source === a.source && !a.feedbackPaused && g.dafOutputDeviceId === id;
    try {
      // setSinkId can't be cancelled. A previous choice can still land after
      // disabling monitoring. Finish that switch before checking the route.
      if (this.routing?.ctx === ctx) {
        await this.routing.pending;
        if (!valid()) return false;
      }
      const current = typeof ctx.sinkId === 'string' ? ctx.sinkId : '';
      let routed = current === id;
      if (!routed) {
        const route = { ctx, pending: g.daf.setOutputDevice(id, ctx) };
        this.routing = route;
        try { routed = await route.pending; }
        finally { if (this.routing === route) this.routing = null; }
      }
      if (!valid()) return false;
      if (!routed || !g.daf.start(ctx, source)) throw new Error('Output unavailable');
      this.hint.textContent = 'Monitoring is on for this session. You can test the output below.';
      return true;
    } catch {
      if (ticket === this.serial) {
        this.stop(true);
        this.hint.textContent = 'Couldn’t connect to this output. Monitoring is off. Check your headphones or choose another output.';
      }
      return false;
    } finally {
      if (ticket === this.serial) {
        this.switching = false;
        this.update();
      }
    }
  }

  stop(disable = false) {
    this.serial++;
    this.switching = false;
    this.game.daf.stop();
    if (disable) {
      this.game.dafEnabled = false;
      this.hint.textContent = 'Monitoring is off.';
    }
    this.update();
  }

  end() {
    this.headphones.checked = false;
    this.stop(true);
    this.game.daf.setLevel(.3);
    el('Level').value = '30';
    el('LevelValue').textContent = '30%';
    this.close();
    this.select.replaceChildren();
  }
}
