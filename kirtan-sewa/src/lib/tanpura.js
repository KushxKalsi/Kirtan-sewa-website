import { RECORDINGS } from './tanpuraRecordings.js';

export const DEFAULTS = { recording: 'pa-csharp', volume: 0.68 };

const FADE_TIME = 0.18;

export class Tanpura {
  constructor(settings = DEFAULTS) {
    this.settings = { ...DEFAULTS, ...settings };
    this.files = new Map();
    this.buffers = new Map();
    this.run = 0;
    this.edit = 0;
    this.playing = false;
    this.onVisibility = () => {
      if (document.visibilityState === 'visible' && this.playing) this.keepAwake();
    };
  }

  prepare(id = this.settings.recording) {
    if (!this.files.has(id)) {
      const download = fetch(RECORDINGS[id].file).then((response) => {
        if (!response.ok) throw new Error(`Could not load the tanpura recording (${response.status}).`);
        return response.arrayBuffer();
      });
      download.catch(() => this.files.delete(id));
      this.files.set(id, download);
    }
    return this.files.get(id);
  }

  decode(id) {
    if (!this.buffers.has(id)) {
      const decoded = this.prepare(id).then((data) => this.ctx.decodeAudioData(data.slice(0)));
      decoded.catch(() => {
        this.buffers.delete(id);
        this.files.delete(id);
      });
      this.buffers.set(id, decoded);
    }
    return this.buffers.get(id);
  }

  setup() {
    if (this.ctx) return;
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) throw new Error('This browser cannot play the tanpura.');
    try {
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
    } catch {
      // The audio session API is optional.
    }
    this.ctx = new AudioContext({ latencyHint: 'playback' });
    this.volume = this.ctx.createGain();
    this.volume.gain.value = this.settings.volume;
    this.volume.connect(this.ctx.destination);
  }

  begin(id, buffer) {
    const now = this.ctx.currentTime;
    const source = this.ctx.createBufferSource();
    const gain = this.ctx.createGain();
    source.buffer = buffer;
    source.loop = true;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1, now + FADE_TIME);
    source.connect(gain).connect(this.volume);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
    };
    source.start(now);
    this.fadeOut(now);
    this.active = { id, source, gain };
  }

  fadeOut(now) {
    if (!this.active) return;
    const { source, gain } = this.active;
    const level = gain.gain;
    if (level.cancelAndHoldAtTime) level.cancelAndHoldAtTime(now);
    else {
      const current = level.value;
      level.cancelScheduledValues(now);
      level.setValueAtTime(current, now);
    }
    level.linearRampToValueAtTime(0, now + FADE_TIME);
    source.stop(now + FADE_TIME);
    this.active = null;
  }

  async start() {
    if (this.playing) return true;
    const run = ++this.run;
    this.setup();
    if (this.ctx.state !== 'running') await this.ctx.resume();
    while (run === this.run) {
      const id = this.settings.recording;
      let buffer;
      try {
        buffer = await this.decode(id);
      } catch (error) {
        if (run !== this.run) return false;
        if (id !== this.settings.recording) continue;
        throw error;
      }
      if (run !== this.run) return false;
      if (id !== this.settings.recording) continue;
      this.begin(id, buffer);
      this.playing = true;
      document.addEventListener('visibilitychange', this.onVisibility);
      this.keepAwake();
      return true;
    }
    return false;
  }

  stop() {
    this.run++;
    this.playing = false;
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
    if (this.ctx) this.fadeOut(this.ctx.currentTime);
  }

  async update(next) {
    const previous = this.settings.recording;
    this.settings = { ...this.settings, ...next };
    if (this.ctx && 'volume' in next) this.volume.gain.setTargetAtTime(next.volume, this.ctx.currentTime, 0.04);
    const id = this.settings.recording;
    if (id === previous) return;
    const edit = ++this.edit;
    if (!this.playing) {
      this.prepare().catch(() => {});
      return;
    }
    if (this.active?.id === id) return;
    const run = this.run;
    try {
      const buffer = await this.decode(id);
      if (edit === this.edit && run === this.run) this.begin(id, buffer);
    } catch (error) {
      if (edit === this.edit && run === this.run) throw error;
    }
  }

  async keepAwake() {
    if (this.wakeLock || this.wakeRequest || !navigator.wakeLock) return;
    try {
      this.wakeRequest = navigator.wakeLock.request('screen');
      const lock = await this.wakeRequest;
      if (!this.playing) {
        await lock.release();
        return;
      }
      this.wakeLock = lock;
      lock.addEventListener('release', () => {
        if (this.wakeLock === lock) this.wakeLock = null;
      });
    } catch {
      // Screen wake locks are optional.
    } finally {
      this.wakeRequest = null;
    }
  }
}
