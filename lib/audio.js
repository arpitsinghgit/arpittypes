/**
 * Synthesised keystroke engine.
 *
 * No audio files at all: every sound is generated with the Web Audio API, so
 * the app stays dependency-free and works offline.
 *
 * A key press is not one sound, it is four that all fire within ~70 ms:
 *
 *   1. strike    a ~4 ms burst of high noise. This is the tick the ear reads
 *                as "a key went down", and it has to be brutally fast — a
 *                ramp longer than a few milliseconds turns it into a puff.
 *   2. ring      a narrow band of that same burst ringing at the switch's own
 *                pitch (metal spring for a clicky, almost nothing for rubber).
 *   3. body      a low thock from the plate and case, 120-260 Hz, decaying
 *                over 50-130 ms. This is the weight; without it a board sounds
 *                like a mouse click.
 *   4. release   the same three, quieter and darker, when the key comes back
 *                up ~50 ms later. Half of what "typing" sounds like is this.
 *
 * Every press is detuned and re-levelled a little, because a board where each
 * key is bit-identical sounds like a metronome, and a short convolution of a
 * synthesised room adds the space that makes it read as a real desk.
 */

export const SOUND_PACKS = [
  { id: 'cherry', label: 'Cherry MX Blue', hint: 'sharp click, light body' },
  { id: 'topre', label: 'Topre', hint: 'deep rubber thock' },
  { id: 'typewriter', label: 'Typewriter', hint: 'metal clack and bell' },
  { id: 'linear', label: 'Lubed linear', hint: 'soft, low, quiet' },
  { id: 'membrane', label: 'Membrane', hint: 'dull rubber dome' },
];

export const DEFAULT_PACK = 'cherry';

const PACK_IDS = SOUND_PACKS.map((p) => p.id);

/**
 * The four layers, per pack. `freq` is where the layer sits, `dur` is how long
 * it takes to die away, `gain` is its weight against the others — the ratios
 * are what make a clicky and a thocky sound like different keyboards.
 */
const PROFILES = {
  // MX Blue: a loud, bright, hard click over a thin plastic body.
  cherry: {
    strike: { freq: 5200, q: 0.7, dur: 0.0045, gain: 0.5 },
    ring: { freq: 3100, q: 8, dur: 0.026, gain: 0.32 },
    body: { type: 'triangle', freq: 246, bend: 0.93, dur: 0.055, gain: 0.24 },
    release: { at: 0.05, gain: 0.42, tilt: 0.9 },
  },
  // Topre: no click at all, a big round rubber-and-spring thock.
  topre: {
    strike: { freq: 2100, q: 0.7, dur: 0.007, gain: 0.18 },
    ring: { freq: 1250, q: 2.2, dur: 0.03, gain: 0.17 },
    body: { type: 'sine', freq: 152, bend: 0.9, dur: 0.125, gain: 0.46 },
    sub: { freq: 78, dur: 0.1, gain: 0.16 },
    release: { at: 0.058, gain: 0.3, tilt: 0.82 },
  },
  // Typewriter: steel on steel, a ringing clack, and the bell on enter.
  typewriter: {
    strike: { freq: 6400, q: 0.55, dur: 0.0035, gain: 0.62 },
    ring: { freq: 3600, q: 13, dur: 0.05, gain: 0.3 },
    body: { type: 'triangle', freq: 196, bend: 0.88, dur: 0.07, gain: 0.22 },
    metal: { base: 2480, partials: [1, 1.34, 1.72], dur: 0.15, gain: 0.055 },
    bell: { base: 2637, partials: [1, 1.5, 2.02], dur: 0.5, gain: 0.07 },
    carriage: { from: 1700, to: 520, dur: 0.16, gain: 0.1 },
    release: { at: 0.068, gain: 0.66, tilt: 0.94 },
  },
  // Lubed linear: the click is almost gone, what is left is a soft low thump.
  linear: {
    strike: { freq: 3000, q: 0.8, dur: 0.0035, gain: 0.2 },
    ring: { freq: 2450, q: 2.6, dur: 0.014, gain: 0.13 },
    body: { type: 'sine', freq: 205, bend: 0.92, dur: 0.085, gain: 0.34 },
    sub: { freq: 102, dur: 0.07, gain: 0.1 },
    release: { at: 0.046, gain: 0.28, tilt: 0.86 },
  },
  // Membrane: a dull, short, rubbery flap with no ring to speak of.
  membrane: {
    strike: { freq: 1450, q: 0.9, dur: 0.005, gain: 0.14 },
    ring: { freq: 820, q: 1.3, dur: 0.018, gain: 0.16 },
    body: { type: 'sine', freq: 166, bend: 0.86, dur: 0.048, gain: 0.3 },
    release: { at: 0.042, gain: 0.22, tilt: 0.84 },
  },
};

export class Sfx {
  constructor() {
    this.ctx = null;
    this.enabled = false;
    this.pack = DEFAULT_PACK;
    this.noiseBuffer = null;
    this.roomReady = false;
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
    const ctx = new Ctx();
    this.ctx = ctx;

    // A keystroke is a stack of transients; a fast compressor stops a burst of
    // fast typing from clipping while leaving the attack of each one intact.
    let out = ctx.destination;
    if (typeof ctx.createDynamicsCompressor === 'function') {
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold?.setValueAtTime(-10, 0);
      limiter.knee?.setValueAtTime(6, 0);
      limiter.ratio?.setValueAtTime(6, 0);
      limiter.attack?.setValueAtTime(0.002, 0);
      limiter.release?.setValueAtTime(0.09, 0);
      limiter.connect(ctx.destination);
      this.limiter = limiter;
      out = limiter;
    }

    this.master = ctx.createGain();
    this.master.gain.value = 0.26;
    this.master.connect(out);

    this.#buildRoom(ctx);
    return ctx;
  }

  /** A short synthetic room: an exponentially decaying noise tail. */
  #buildRoom(ctx) {
    this.roomReady = false;
    if (typeof ctx.createConvolver !== 'function' || typeof ctx.createBuffer !== 'function') return;
    const rate = ctx.sampleRate || 48000;
    const frames = Math.max(1, Math.floor(rate * 0.28));
    const buffer = ctx.createBuffer(2, frames, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < frames; i++) {
        const t = i / frames;
        // fast early reflections, long soft tail
        const decay = Math.pow(1 - t, 3.2);
        data[i] = (Math.random() * 2 - 1) * decay;
      }
    }
    const convolver = ctx.createConvolver();
    convolver.buffer = buffer;
    const send = ctx.createGain();
    send.gain.value = 0.16;
    send.connect(convolver);
    convolver.connect(this.limiter ?? ctx.destination);
    this.roomSend = send;
    this.roomReady = true;
  }

  /** 0.5 s of white noise, built once and reused for every layer. */
  #noise(ctx) {
    if (this.noiseBuffer) return this.noiseBuffer;
    const frames = Math.floor((ctx.sampleRate || 48000) * 0.5);
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate || 48000);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;
    this.noiseBuffer = buffer;
    return buffer;
  }

  /** Attach a voice to the dry bus and to the room. */
  #out(node) {
    node.connect(this.master);
    if (this.roomReady) node.connect(this.roomSend);
    return node;
  }

  /**
   * Noise burst through a filter — the strike, the ring, or the carriage.
   * The attack is deliberately under a millisecond: that edge is the keystroke.
   */
  #burst(t, { freq, q = 0.7, dur, gain, type = 'highpass', bend = 1, attack = 0.0008 }) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.#noise(ctx);

    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(Math.max(40, freq), t);
    if (bend !== 1) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, freq * bend), t + dur);
    }
    if (q) filter.Q.setValueAtTime(q, t);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, gain), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    src.connect(filter).connect(g);
    this.#out(g);
    src.start(t);
    src.stop(t + dur + 0.02);
    return { filter, gain: g };
  }

  /** A low thock: one oscillator settling into its own pitch, never sliding. */
  #thock(t, { type = 'sine', freq, bend = 1, dur, gain }) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(25, freq), t);
    if (bend !== 1) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(25, freq * bend), t + dur * 0.8);
    }

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    osc.connect(g);
    this.#out(g);
    osc.start(t);
    osc.stop(t + dur + 0.02);
    return { osc, gain: g };
  }

  /** Inharmonic partials: the metal ring of a typewriter, or its bell. */
  #partials(t, { base, partials, dur, gain }) {
    for (const ratio of partials) {
      const ctx = this.ctx;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(base * ratio, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain / partials.length), t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g);
      this.#out(g);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    }
  }

  /** The carriage sliding back on a typewriter's space bar. */
  #carriage(t, { from, to, dur, gain }) {
    this.#burst(t, {
      freq: from,
      q: 0.9,
      dur,
      gain,
      type: 'bandpass',
      bend: to / from,
      attack: 0.012,
    });
  }

  /**
   * Play one keystroke.
   * @param {'key'|'space'|'enter'} kind  space and enter land heavier and lower,
   *   which is what a real board does — a wider stabilised key has more mass.
   */
  key(kind = 'key') {
    if (!this.enabled) return;
    const ctx = this.#ensure();
    if (!ctx) return;
    this.#press(ctx.currentTime, kind);
  }

  /** One press: four layers down, then the quieter return stroke. */
  #press(t, kind) {
    const p = PROFILES[this.pack] ?? PROFILES[DEFAULT_PACK];
    const heavy = kind === 'space' || kind === 'enter';
    // Detune and re-level every press: identical clicks sound like a machine.
    const rate = (heavy ? 0.74 : 1) * (0.97 + Math.random() * 0.06);
    const level = (heavy ? 1.28 : 1) * (0.9 + Math.random() * 0.2);
    const spot = (v) => v * rate;

    // 1. the strike
    this.#burst(t, {
      ...p.strike,
      freq: spot(p.strike.freq),
      gain: p.strike.gain * level,
    });

    // 2. the ring of the switch itself
    this.#burst(t, {
      ...p.ring,
      freq: spot(p.ring.freq),
      gain: p.ring.gain * level,
      type: 'bandpass',
    });

    // 3. the body — plate and case
    this.#thock(t, { ...p.body, freq: spot(p.body.freq), gain: p.body.gain * level });
    if (p.sub) this.#thock(t, { ...p.sub, freq: spot(p.sub.freq), gain: p.sub.gain * level, bend: 0.94 });

    // typewriter only: metal overtones, the bell on enter, the carriage on space
    if (p.metal) this.#partials(t + 0.002, { ...p.metal, base: spot(p.metal.base), gain: p.metal.gain * level });
    if (p.bell && kind === 'enter') this.#partials(t + 0.012, { ...p.bell, base: spot(p.bell.base), gain: p.bell.gain * level });
    if (p.carriage && kind === 'space') {
      this.#carriage(t + 0.02, { ...p.carriage, gain: p.carriage.gain * level });
    }

    // 4. the return stroke, softer and darker
    if (p.release) {
      const r = p.release;
      const rt = t + r.at * (heavy ? 1.15 : 1);
      const tilt = r.tilt;
      this.#burst(rt, {
        ...p.strike,
        freq: spot(p.strike.freq * tilt),
        dur: p.strike.dur * 1.5,
        gain: p.strike.gain * r.gain * level * 0.8,
      });
      this.#burst(rt, {
        ...p.ring,
        freq: spot(p.ring.freq * tilt),
        dur: p.ring.dur * 1.3,
        gain: p.ring.gain * r.gain * level * 0.7,
        type: 'bandpass',
      });
      this.#thock(rt, {
        ...p.body,
        freq: spot(p.body.freq * tilt),
        dur: p.body.dur * 1.15,
        gain: p.body.gain * r.gain * level,
      });
    }
  }

  /** Low double knock for a wrong character. */
  error() {
    if (!this.enabled) return;
    const ctx = this.#ensure();
    if (!ctx) return;
    const t = ctx.currentTime;
    [[0, 172, 0.4], [0.055, 132, 0.28]].forEach(([off, freq, gain]) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t + off);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.72, t + off + 0.09);
      g.gain.setValueAtTime(0.0001, t + off);
      g.gain.exponentialRampToValueAtTime(gain, t + off + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.14);
      osc.connect(g);
      this.#out(g);
      osc.start(t + off);
      osc.stop(t + off + 0.16);
    });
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
      osc.connect(gain);
      this.#out(gain);
      osc.start(at);
      osc.stop(at + 0.34);
    });
  }

  /** Play a short audition of the current pack, even when sound is switched off. */
  preview() {
    const ctx = this.#ensure();
    if (!ctx) return;
    this.#press(ctx.currentTime, 'key');
    setTimeout(() => this.#press(this.ctx.currentTime, 'key'), 150);
    setTimeout(() => this.#press(this.ctx.currentTime, 'key'), 300);
    setTimeout(() => this.#press(this.ctx.currentTime, 'space'), 470);
  }
}
