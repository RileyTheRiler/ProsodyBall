import { phoneLink } from './phone-link.js';

export async function drawPairingCode(canvas, url) {
  const { qrcode } = await import('./vendor/qrcode-generator.js');
  const code = qrcode(0, 'M');
  // URLs are ASCII after serialization. Keep the four-module quiet zone.
  code.addData(url.href);
  code.make();
  const modules = code.getModuleCount();
  const scale = 8;
  canvas.width = canvas.height = (modules + 8) * scale;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#070a16';
  for (let y = 0; y < modules; y++) {
    for (let x = 0; x < modules; x++) {
      if (code.isDark(y, x)) ctx.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale);
    }
  }
}

export class PhonePairing {
  constructor() {
    this.confirm = document.getElementById('phoneConfirm');
    this.panel = document.getElementById('phonePairing');
    this.title = document.getElementById('inputTitle');
    this.status = document.getElementById('inputStatus');
    this.code = document.getElementById('pairingCode');
    this.address = document.getElementById('pairingAddress');
    this.qr = document.getElementById('pairingQr');
  }

  ask(label, title, text, accept) {
    this.clear();
    this.title.textContent = title;
    this.status.textContent = text;
    this.confirm.textContent = label;
    this.confirm.hidden = false;
    this.confirm.onclick = () => {
      this.clear();
      this.status.textContent = 'Connecting to phone audio…';
      document.getElementById('cancelInput').focus();
      accept();
    };
  }

  async show(room, prefs) {
    this.clear();
    const link = this.link = phoneLink(location.href, room, prefs);
    this.title.textContent = 'Use your phone as a mic';
    this.status.textContent = 'On your phone, open the address below and enter the code. It expires in two minutes.';
    this.code.textContent = link.hash.slice(1);
    this.address.textContent = link.href.split('#')[0];
    this.panel.hidden = false;
    if (link.protocol !== 'https:' || ['127.0.0.1', 'localhost', '[::1]'].includes(link.hostname)) {
      this.status.textContent = 'For pairing across devices, open Vox Ball on an HTTPS address your phone can reach. This is a local address.';
      return;
    }
    try {
      // Draw offscreen so cancelling during module load leaves no code behind.
      const canvas = document.createElement('canvas');
      await drawPairingCode(canvas, link);
      if (this.link !== link) return;
      this.qr.width = this.qr.height = canvas.width;
      this.qr.getContext('2d').drawImage(canvas, 0, 0);
      this.qr.hidden = false;
      this.status.textContent = 'Scan within two minutes, or open this address on your phone and enter the code.';
    } catch { /* manual entry still works */ }
  }

  clear() {
    this.confirm.hidden = true;
    this.confirm.onclick = null;
    this.link = null;
    this.panel.hidden = this.qr.hidden = true;
    this.qr.width = this.qr.height = 1;
    this.code.textContent = this.address.textContent = '';
    this.title.textContent = 'Opening audio';
  }
}
