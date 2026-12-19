import { sectionAudio, playbackWav } from './recording-review-client.js';

// A listening reference has its own transport so switching does not
// move the current recording's graph. Keep no object URL while stopped.
export class ReferencePlayer {
  constructor(urls, notify, createAudio = () => new Audio()) {
    this.urls = urls;
    this.notify = notify;
    this.createAudio = createAudio;
    this.active = null;
    this.preview = null;
  }

  async play(blob, section = null) {
    this.stop();
    const job = this.active = { controller: new AbortController() };
    const current = () => this.active === job;
    try {
      // A section or single channel of a saved clip can be pinned during
      // an earlier review. Rebuild that exact selection only on demand.
      if (section) {
        if (this.preview?.section !== section) {
          this.notify('Preparing the reference…');
          const pcm = await sectionAudio(blob, section, job.controller.signal);
          if (!current()) return;
          this.preview = { section, blob: playbackWav(pcm, section.fromSec ?? 0, section.toSec ?? section.duration) };
        }
        blob = this.preview.blob;
      }
      const audio = job.audio = this.createAudio();
      const fail = () => {
        if (current()) this.stop('Couldn’t play the reference. Try reviewing the original clip.');
      };
      audio.onended = () => { if (current()) this.stop(); };
      audio.onerror = fail;
      audio.onpause = () => { if (current() && audio.paused) this.stop(); };
      audio.src = job.url = this.urls.create(blob, 'review-reference');
      this.notify('');
      await audio.play();
    } catch (error) {
      if (!current()) return;
      this.stop(error?.name === 'NotAllowedError'
        ? 'Press Reference again to start playback.'
        : 'Couldn’t play the reference. Try reviewing the original clip.');
    }
  }

  stop(message = '') {
    const job = this.active;
    if (!job) return;
    this.active = null;
    job.controller.abort();
    const audio = job.audio;
    if (audio) {
      audio.onpause = audio.onended = audio.onerror = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    if (job.url) this.urls.release(job.url);
    this.notify(message);
  }

  clear() {
    this.stop();
    this.preview = null;
  }
}
