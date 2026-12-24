export async function registerPwa() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return null;
  try {
    return await navigator.serviceWorker.register('./service-worker.js', { scope: './' });
  } catch (error) {
    console.warn('Offline support could not be registered:', error);
    return null;
  }
}

export class SessionWakeLock {
  constructor() {
    this.lock = null;
    this.pending = null;
    this.wanted = false;
    this._onVisibility = () => {
      if (this.wanted && document.visibilityState === 'visible') this.request();
    };
    document.addEventListener('visibilitychange', this._onVisibility);
  }

  async request() {
    this.wanted = true;
    if (!navigator.wakeLock || document.visibilityState !== 'visible' || this.lock || this.pending) return false;
    const ticket = this.pending = {};
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (this.pending !== ticket || !this.wanted || document.visibilityState !== 'visible') {
        await lock.release();
        return false;
      }
      this.lock = lock;
      lock.addEventListener('release', () => {
        if (this.lock === lock) this.lock = null;
      }, { once: true });
      return true;
    } catch {
      return false;
    } finally {
      if (this.pending === ticket) this.pending = null;
    }
  }

  async release() {
    this.wanted = false;
    this.pending = null;
    const lock = this.lock;
    this.lock = null;
    if (lock) await lock.release().catch(() => {});
  }

  destroy() {
    this.release();
    document.removeEventListener('visibilitychange', this._onVisibility);
  }
}
