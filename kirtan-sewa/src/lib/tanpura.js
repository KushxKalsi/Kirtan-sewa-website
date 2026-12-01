import { sampleFor } from './tanpuraRecordings.js';

export const SCALES = [
  { id: 0, name: 'C', harmonium: 'Safed 1' },
  { id: 1, name: 'C#', harmonium: 'Kali 1' },
  { id: 2, name: 'D', harmonium: 'Safed 2' },
  { id: 3, name: 'D#', harmonium: 'Kali 2' },
  { id: 4, name: 'E', harmonium: 'Safed 3' },
  { id: 5, name: 'F', harmonium: 'Safed 4' },
  { id: 6, name: 'F#', harmonium: 'Kali 3' },
  { id: 7, name: 'G', harmonium: 'Safed 5' },
  { id: 8, name: 'G#', harmonium: 'Kali 4' },
  { id: 9, name: 'A', harmonium: 'Safed 6' },
  { id: 10, name: 'A#', harmonium: 'Kali 5' },
  { id: 11, name: 'B', harmonium: 'Safed 7' },
];

export const STRING_NOTES = {
  pa: { label: 'Pa', ratio: 3 / 4, sample: 'pa' },
  ma: { label: 'Ma', ratio: 2 / 3, sample: 'ma' },
  ni: { label: 'Ni', ratio: 15 / 16, sample: 'pa' },
  sa: { label: 'Sa', ratio: 1, sample: 'sa-a' },
};
export const STRING_COUNTS = [4, 5, 6];
export const SPACING = { end: 'After last', first: 'After first', even: 'Even' };
export const OCTAVES = { 2: 'Low', 3: 'Medium', 4: 'High' };
export const TEMPOS = {
  slow: { label: 'Slow', cycle: 5.8 },
  normal: { label: 'Medium', cycle: 4.6 },
  fast: { label: 'Fast', cycle: 3.5 },
};
export const TONES = {
  mellow: { label: 'Mellow', presence: -4, air: -7 },
  resonant: { label: 'Resonant', presence: -1.8, air: -3 },
};

export const DEFAULTS = {
  scale: 1, octave: 3, first: 'pa', second: 'ni', strings: 4, spacing: 'end',
  tone: 'mellow', cycle: TEMPOS.normal.cycle, volume: 0.68, fine: 0,
};

const JORA = { label: 'Sa', ratio: 1 };
const KHARAJ = { label: 'Low Sa', ratio: 0.5, sample: 'low' };
const RETUNE_DELAY = 90;
const CROSSFADE = 0.36;

export function stringArrangement({ strings, first, second }) {
  const extra = strings > 4 ? [STRING_NOTES[second]] : [];
  const middle = Array.from({ length: strings - extra.length - 2 }, (_, index) => ({
    ...JORA, sample: index % 2 === 0 ? 'sa-a' : 'sa-b',
  }));
  return [STRING_NOTES[first], ...extra, ...middle, KHARAJ];
}

export function pluckOffsets(count, cycle, spacing) {
  const pause = spacing === 'end' ? count - 1 : spacing === 'first' ? 0 : -1;
  const rest = pause === -1 ? 0 : 0.65;
  const interval = cycle / (count + rest);
  return Array.from({ length: count }, (_, index) => (index + (index > pause ? rest : 0)) * interval);
}

function notesFor(settings) {
  const { scale, octave, fine } = settings;
  const sa = 440 * 2 ** ((scale - 9) / 12 + octave - 4);
  const cents = 2 ** (fine / 1200);
  return stringArrangement(settings).map(({ ratio, sample }) => {
    const { url, frequency } = sampleFor(sa, sample);
    return { url, rate: (sa * ratio * cents) / frequency };
  });
}

function sequenceKey({ scale, octave, strings, first, second, spacing, fine, cycle }) {
  return [scale, octave, strings, first, strings > 4 ? second : '', spacing, fine, cycle].join('/');
}

function fadeTo(param, value, now, seconds) {
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(now);
  else {
    const level = param.value;
    param.cancelScheduledValues(now);
    param.setValueAtTime(level, now);
  }
  param.linearRampToValueAtTime(value, now + seconds);
}

export class Tanpura {
  constructor(settings = DEFAULTS) {
    this.settings = { ...DEFAULTS, ...settings };
    this.files = new Map();
    this.buffers = new Map();
    this.run = 0;
    this.edit = 0;
    this.loopId = 0;
    this.playing = false;
    this.onVisibility = () => {
      if (document.visibilityState === 'visible' && this.playing) this.keepAwake();
    };
  }

  fetchSample(url) {
    if (!this.files.has(url)) {
      const download = fetch(url).then((response) => {
        if (!response.ok) throw new Error(`Could not load a tanpura recording (${response.status}).`);
        return response.arrayBuffer();
      });
      download.catch(() => this.files.delete(url));
      this.files.set(url, download);
    }
    return this.files.get(url);
  }

  decode(url) {
    if (!this.buffers.has(url)) {
      const decoded = this.fetchSample(url).then((data) => this.ctx.decodeAudioData(data.slice(0)));
      decoded.catch(() => this.buffers.delete(url));
      this.buffers.set(url, decoded);
    }
    return this.buffers.get(url);
  }

  prepare() {
    return Promise.all(notesFor(this.settings).map(({ url }) => this.fetchSample(url)));
  }

  setup() {
    if (this.ctx) return;
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const OfflineContext = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!AudioContext || !OfflineContext) throw new Error('This browser cannot play the tanpura.');
    try {
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
    } catch {
      // Audio session is optional.
    }
    const ctx = new AudioContext({ latencyHint: 'playback' });
    this.ctx = ctx;
    this.OfflineContext = OfflineContext;
    const lowCut = ctx.createBiquadFilter();
    lowCut.type = 'highpass';
    lowCut.frequency.value = 35;
    this.input = lowCut;
    this.presence = ctx.createBiquadFilter();
    this.presence.type = 'peaking';
    this.presence.frequency.value = 2450;
    this.presence.Q.value = 0.75;
    this.air = ctx.createBiquadFilter();
    this.air.type = 'highshelf';
    this.air.frequency.value = 4300;
    this.volume = ctx.createGain();
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -13;
    compressor.knee.value = 10;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.012;
    compressor.release.value = 0.18;
    lowCut.connect(this.presence).connect(this.air).connect(this.volume).connect(compressor).connect(ctx.destination);
    this.applyTone(0);
  }

  applyTone(smoothing = 0.06) {
    const now = this.ctx.currentTime;
    const tone = TONES[this.settings.tone];
    for (const [param, value] of [[this.presence.gain, tone.presence], [this.air.gain, tone.air], [this.volume.gain, this.settings.volume]]) {
      if (smoothing) param.setTargetAtTime(value, now, smoothing);
      else param.setValueAtTime(value, now);
    }
  }

  async render(settings) {
    const notes = await Promise.all(notesFor(settings).map(async ({ url, rate }) => ({ buffer: await this.decode(url), rate })));
    const sampleRate = this.ctx.sampleRate;
    const frames = Math.round(settings.cycle * sampleRate);
    const cycle = frames / sampleRate;
    const offsets = pluckOffsets(notes.length, cycle, settings.spacing);
    // Render two cycles of ringing before the loop. Taking the third cycle leaves the same overlap
    // at both boundaries and lets a native AudioBufferSourceNode play through a backgrounded tab.
    const warmup = 2;
    const offline = new this.OfflineContext(2, frames * (warmup + 1), sampleRate);
    for (let round = 0; round <= warmup; round++) {
      notes.forEach(({ buffer, rate }, index) => {
        const source = offline.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.value = rate;
        const gain = offline.createGain();
        const level = (index === notes.length - 1 ? 0.97 : index === 0 ? 0.82 : 0.70) * Math.sqrt(4 / notes.length);
        const at = round * cycle + offsets[index];
        gain.gain.setValueAtTime(level, at);
        source.connect(gain);
        if (offline.createStereoPanner) {
          const pan = offline.createStereoPanner();
          pan.pan.value = -0.16 + index * 0.32 / (notes.length - 1);
          gain.connect(pan).connect(offline.destination);
        } else gain.connect(offline.destination);
        source.start(at);
        if (buffer.duration / rate > cycle - 0.09) {
          gain.gain.setValueAtTime(level, at + cycle - 0.09);
          gain.gain.linearRampToValueAtTime(0, at + cycle + 0.025);
          source.stop(at + cycle + 0.025);
        }
      });
    }
    const rendered = await offline.startRendering();
    const buffer = this.ctx.createBuffer(2, frames, sampleRate);
    for (let channel = 0; channel < 2; channel++) {
      buffer.copyToChannel(rendered.getChannelData(channel).subarray(warmup * frames), channel);
    }
    return { key: sequenceKey(settings), buffer, cycle, offsets };
  }

  begin(rendered) {
    const now = this.ctx.currentTime;
    const source = this.ctx.createBufferSource();
    const gain = this.ctx.createGain();
    source.buffer = rendered.buffer;
    source.loop = true;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1, now + CROSSFADE);
    source.connect(gain).connect(this.input);
    source.onended = () => gain.disconnect();
    source.start(now);
    this.fadeOut(now);
    this.active = { ...rendered, source, gain, startedAt: now, id: ++this.loopId };
  }

  fadeOut(now) {
    if (!this.active) return;
    const { source, gain } = this.active;
    fadeTo(gain.gain, 0, now, CROSSFADE);
    source.stop(now + CROSSFADE + 0.02);
    this.active = null;
  }

  async start() {
    if (this.playing) return true;
    const run = ++this.run;
    this.setup();
    if (this.ctx.state !== 'running') await this.ctx.resume();
    while (run === this.run) {
      const rendered = await this.render(this.settings);
      if (run !== this.run) return false;
      if (rendered.key !== sequenceKey(this.settings)) continue;
      this.begin(rendered);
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
    const oldKey = sequenceKey(this.settings);
    this.settings = { ...this.settings, ...next };
    if (this.ctx && ('tone' in next || 'volume' in next)) this.applyTone();
    const key = sequenceKey(this.settings);
    if (oldKey === key) return;
    if (!this.playing) {
      this.prepare().catch(() => {});
      return;
    }
    const edit = ++this.edit;
    const run = this.run;
    if (this.active?.key === key) return;
    await new Promise((resolve) => setTimeout(resolve, RETUNE_DELAY));
    if (edit !== this.edit || run !== this.run) return;
    try {
      const rendered = await this.render(this.settings);
      if (edit === this.edit && run === this.run) this.begin(rendered);
    } catch (error) {
      if (edit === this.edit && run === this.run) throw error;
    }
  }

  playhead() {
    if (!this.active) return null;
    const { cycle, offsets, startedAt, id } = this.active;
    const elapsed = Math.max(0, this.ctx.currentTime - startedAt);
    const round = Math.floor(elapsed / cycle);
    const index = offsets.findLastIndex((offset) => offset <= elapsed - round * cycle);
    return { index, id: `${id}:${round}:${index}` };
  }

  async keepAwake() {
    if (this.wakeLock || this.wakeRequest || !navigator.wakeLock) return;
    try {
      this.wakeRequest = navigator.wakeLock.request('screen');
      const lock = await this.wakeRequest;
      if (!this.playing) { await lock.release(); return; }
      this.wakeLock = lock;
      lock.addEventListener('release', () => { if (this.wakeLock === lock) this.wakeLock = null; });
    } catch {
      // Screen wake locks are optional.
    } finally {
      this.wakeRequest = null;
    }
  }
}
