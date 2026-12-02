import { recordingFor } from './tanpuraRecordings.js';

export const DEFAULTS = { scale: 1, tuning: 'pa', recordingSet: 'youtube', volume: 0.45 };

const FADE_TIME = 0.24;
const DECODED_RECORDING_LIMIT = 6;

function sameRecording(previous, next) {
  return previous.scale === next.scale && previous.tuning === next.tuning && previous.recordingSet === next.recordingSet;
}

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

  prepare({ id, file } = recordingFor(this.settings)) {
    if (!this.files.has(id)) {
      const download = fetch(file).then((response) => {
        if (!response.ok) throw new Error(`Could not load the tanpura recording (${response.status}).`);
        return response.arrayBuffer();
      });
      download.catch(() => this.files.delete(id));
      this.files.set(id, download);
    }
    return this.files.get(id);
  }

  decode(recording) {
    const { id } = recording;
    const cached = this.buffers.get(id);
    if (cached) {
      this.buffers.delete(id);
      this.buffers.set(id, cached);
      return cached;
    }
    const decoded = this.prepare(recording).then((data) => this.ctx.decodeAudioData(data.slice(0)));
    this.buffers.set(id, decoded);
    if (this.buffers.size > DECODED_RECORDING_LIMIT) this.buffers.delete(this.buffers.keys().next().value);
    decoded.catch(() => {
      if (this.buffers.get(id) !== decoded) return;
      this.buffers.delete(id);
      this.files.delete(id);
    });
    return decoded;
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
    // Roll off room rumble below the lowest Sa and soften the brightest attacks.
    this.input = this.ctx.createBiquadFilter();
    this.input.type = 'highpass';
    this.input.frequency.value = 40;
    this.input.Q.value = -3;
    const tone = this.ctx.createBiquadFilter();
    tone.type = 'highshelf';
    tone.frequency.value = 2200;
    tone.gain.value = -6;
    this.volume = this.ctx.createGain();
    this.volume.gain.value = this.settings.volume;
    this.input.connect(tone).connect(this.volume).connect(this.ctx.destination);
  }

  begin(settings, buffer, rate) {
    const now = this.ctx.currentTime;
    const source = this.ctx.createBufferSource();
    const gain = this.ctx.createGain();
    source.buffer = buffer;
    source.loop = true;
    source.playbackRate.value = rate;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1, now + FADE_TIME);
    source.connect(gain).connect(this.input);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
    };
    source.start(now);
    this.fadeOut(now);
    this.active = { settings, source, gain };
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
      const settings = this.settings;
      const recording = recordingFor(settings);
      let buffer;
      try {
        buffer = await this.decode(recording);
      } catch (error) {
        if (run !== this.run) return false;
        if (!sameRecording(settings, this.settings)) continue;
        throw error;
      }
      if (run !== this.run) return false;
      if (!sameRecording(settings, this.settings)) continue;
      this.begin(settings, buffer, recording.rate);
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
    const previous = this.settings;
    const settings = { ...previous, ...next };
    this.settings = settings;
    if (this.ctx && 'volume' in next) this.volume.gain.setTargetAtTime(next.volume, this.ctx.currentTime, 0.04);
    if (sameRecording(previous, settings)) return;
    const edit = ++this.edit;
    if (!this.playing) {
      this.prepare().catch(() => {});
      return;
    }
    if (this.active && sameRecording(this.active.settings, settings)) return;
    const run = this.run;
    const recording = recordingFor(settings);
    try {
      const buffer = await this.decode(recording);
      if (edit === this.edit && run === this.run) this.begin(settings, buffer, recording.rate);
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
