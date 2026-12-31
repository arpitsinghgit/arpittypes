/**
 * Synthesised keystroke engine.
 *
 * No audio files at all: every sound is generated with the Web Audio API the
 * first time a key is pressed, so the app stays dependency-free and works
 * offline. Several switch "packs" are available so the typing sound can match
 * the keyboard the user actually owns.
 */

export const SOUND_PACKS = [
  { id: 'cherry', label: 'Cherry MX Blue', hint: 'sharp, clicky' },
  { id: 'topre', label: 'Topre', hint: 'deep thock' },
  { id: 'typewriter', label: 'Typewriter', hint: 'metal clack' },
  { id: 'linear', label: 'Lubed linear', hint: 'soft, quiet' },
  { id: 'membrane', label: 'Membrane', hint: 'dull rubber' },
];

export const DEFAULT_PACK = 'cherry';

const PACK_IDS = SOUND_PACKS.map((p) => p.id);

/**
 * Each profile is a noise burst (the "click") plus a short resonant tone
 * (the "body" of the switch). Frequency, filter, duration and level are what
 * make an MX Blue and a Topre sound different.
 */
const PROFILES = {
  cherry: {
    noise: { type: 'bandpass', freq: 3400, q: 2.2, dur: 0.022, gain: 0.5, sweep: 1200 },
    tone: { type: 'triangle', from: 215, to: 150, dur: 0.05, gain: 0.14 },
  },
  topre: {
    noise: { type: 'lowpass', freq: 1100, q: 0.9, dur: 0.05, gain: 0.34, sweep: 400 },
    tone: { type: 'sine', from: 125, to: 82, dur: 0.095, gain: 0.3 },
  },
  typewriter: {
    noise: { type: 'highpass', freq: 1900, q: 0.7, dur: 0.03, gain: 0.4, sweep: 900 },
    tone: { type: 'triangle', from: 330, to: 175, dur: 0.055, gain: 0.11 },
    ping: { freq: 2450, dur: 0.11, gain: 0.045 },
  },
  linear: {
    noise: { type: 'bandpass', freq: 2200, q: 0.8, dur: 0.012, gain: 0.22, sweep: 600 },
    tone: { type: 'sine', from: 205, to: 160, dur: 0.035, gain: 0.1 },
  },
  membrane: {
    noise: { type: 'lowpass', freq: 650, q: 1.2, dur: 0.045, gain: 0.3, sweep: 200 },
    tone: { type: 'sine', from: 165, to: 108, dur: 0.06, gain: 0.13 },
  },
};

export class Sfx {
  constructor() {
    this.ctx = null;
    this.enabled = false;
    this.pack = DEFAULT_PACK;
    this.noiseBuffer = null;
  }

  setEnabled(on) {
    this.enabled = Boolean(on);
    if (this.enabled) this.#ensure();
  }

  get packId() {
    return this.pack;
  }

  /** Pick a switch pack. Unknown ids fall back to the default rather than throw. */
  setPack(id) {
    this.pack = PACK_IDS.includes(id) ? id : DEFAULT_PACK;
    return this.pack;
  }

  #ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return this.ctx;
    }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    this.ctx = new Ctx();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.16;
    this.master.connect(this.ctx.destination);
    return this.ctx;
  }

  /** 0.2s of white noise, built once and reused for every click. */
  #noise(ctx) {
    if (this.noiseBuffer) return this.noiseBuffer;
    const frames = Math.floor(ctx.sampleRate * 0.2);
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;
    this.noiseBuffer = buffer;
    return buffer;
  }

  /**
   * Play one keystroke.
   * @param {'key'|'space'|'enter'} kind  space and enter get a heavier, lower
   *   version of the same switch, which is what a real board sounds like.
   */
  key(kind = 'key') {
    if (!this.enabled) return;
    this.#play(kind);
  }

  /** The actual synthesis, independent of whether sound is switched on. */
  #play(kind) {
    const ctx = this.#ensure();
    if (!ctx) return;

    const profile = PROFILES[this.pack] ?? PROFILES[DEFAULT_PACK];
    const heavy = kind === 'space' || kind === 'enter';
    const pitch = heavy ? 0.66 : 1;
    const level = heavy ? 1.3 : 1;
    const length = heavy ? 1.45 : 1;
    // Small random variation per press: identical clicks sound like a machine.
    const jitter = 0.92 + Math.random() * 0.16;
    const t = ctx.currentTime;

    const n = profile.noise;
    const src = ctx.createBufferSource();
    src.buffer = this.#noise(ctx);
    src.playbackRate.value = 1;

    const filter = ctx.createBiquadFilter();
    filter.type = n.type;
    filter.frequency.value = n.freq * pitch * jitter;
    if (n.sweep) {
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(120, n.freq * pitch * 0.45),
        t + n.dur * length,
      );
    }
    if (n.q) filter.Q.value = n.q;

    const burstGain = ctx.createGain();
    const dur = n.dur * length;
    burstGain.gain.setValueAtTime(0.0001, t);
    burstGain.gain.exponentialRampToValueAtTime(n.gain * level, t + 0.002);
    burstGain.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    src.connect(filter).connect(burstGain).connect(this.master);
    src.start(t);
    src.stop(t + dur + 0.02);

    const body = profile.tone;
    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = body.type;
    osc.frequency.setValueAtTime(body.from * pitch * jitter, t);
    osc.frequency.exponentialRampToValueAtTime(
      Math.max(40, body.to * pitch * jitter),
      t + body.dur * length,
    );
    oscGain.gain.setValueAtTime(0.0001, t);
    oscGain.gain.exponentialRampToValueAtTime(body.gain * level, t + 0.003);
    oscGain.gain.exponentialRampToValueAtTime(0.0001, t + body.dur * length);
    osc.connect(oscGain).connect(this.master);
    osc.start(t);
    osc.stop(t + body.dur * length + 0.02);

    // Typewriters ring a little after the hammer lands.
    if (profile.ping) {
      const ping = ctx.createOscillator();
      const pingGain = ctx.createGain();
      ping.type = 'sine';
      ping.frequency.value = profile.ping.freq * jitter;
      pingGain.gain.setValueAtTime(0.0001, t + 0.006);
      pingGain.gain.exponentialRampToValueAtTime(profile.ping.gain * level, t + 0.012);
      pingGain.gain.exponentialRampToValueAtTime(0.0001, t + profile.ping.dur * length);
      ping.connect(pingGain).connect(this.master);
      ping.start(t);
      ping.stop(t + profile.ping.dur * length + 0.02);
    }
  }

  /** Low thud for a wrong character. */
  error() {
    if (!this.enabled) return;
    const ctx = this.#ensure();
    if (!ctx) return;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(180, t);
    osc.frequency.exponentialRampToValueAtTime(90, t + 0.09);

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.45, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);

    osc.connect(gain).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.13);
  }

  /** Two-note chime when a test finishes. */
  finish() {
    if (!this.enabled) return;
    const ctx = this.#ensure();
    if (!ctx) return;
    const t = ctx.currentTime;

    [523.25, 783.99].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const at = t + i * 0.1;
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.35, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.32);
      osc.connect(gain).connect(this.master);
      osc.start(at);
      osc.stop(at + 0.34);
    });
  }

  /** Play a short audition of the current pack, even when sound is switched off. */
  preview() {
    if (!this.#ensure()) return;
    this.#play('key');
    setTimeout(() => this.#play('key'), 130);
    setTimeout(() => this.#play('space'), 260);
  }
}
