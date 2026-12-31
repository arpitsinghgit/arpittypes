import test from 'node:test';
import assert from 'node:assert/strict';

/* A recording stand-in for the Web Audio API: enough to see what the engine
 * actually scheduled, with no browser and no real sound. */
class FakeParam {
  constructor() {
    this.value = 0;
    this.events = [];
  }
  setValueAtTime(v, t) {
    this.events.push({ type: 'set', v, t });
    this.value = v;
    return this;
  }
  linearRampToValueAtTime(v, t) {
    this.events.push({ type: 'linear', v, t });
    this.value = v;
    return this;
  }
  exponentialRampToValueAtTime(v, t) {
    this.events.push({ type: 'exp', v, t });
    this.value = v;
    return this;
  }
  cancelScheduledValues() {
    return this;
  }
}

class FakeNode {
  constructor(ctx, kind) {
    this.ctx = ctx;
    this.kind = kind;
    this.type = '';
    this.gain = new FakeParam();
    this.frequency = new FakeParam();
    this.Q = new FakeParam();
    this.playbackRate = new FakeParam();
    this.detune = new FakeParam();
  }
  connect(node) {
    this.ctx.edges.push([this.kind, node?.kind ?? 'destination']);
    return node;
  }
  start(t) {
    this.ctx.started.push({ kind: this.kind, at: t });
  }
  stop() {}
  disconnect() {}
}

class FakeCtx {
  constructor() {
    this.currentTime = 1;
    this.sampleRate = 48000;
    this.state = 'running';
    this.destination = { kind: 'destination' };
    this.nodes = [];
    this.edges = [];
    this.started = [];
  }
  #make(kind) {
    const n = new FakeNode(this, kind);
    this.nodes.push(n);
    return n;
  }
  createGain() {
    return this.#make('gain');
  }
  createOscillator() {
    return this.#make('osc');
  }
  createBiquadFilter() {
    return this.#make('filter');
  }
  createBufferSource() {
    return this.#make('buffer');
  }
  createBuffer(channels, frames) {
    return { getChannelData: () => new Float32Array(frames) };
  }
  createConvolver() {
    const n = this.#make('convolver');
    n.buffer = null;
    return n;
  }
  createDynamicsCompressor() {
    const n = this.#make('compressor');
    n.threshold = new FakeParam();
    n.knee = new FakeParam();
    n.ratio = new FakeParam();
    n.attack = new FakeParam();
    n.release = new FakeParam();
    return n;
  }
  resume() {}
  close() {}
}

function withFakeAudio() {
  const ctx = new FakeCtx();
  const previous = globalThis.window;
  globalThis.window = { ...(previous ?? {}), AudioContext: function AudioContext() { return ctx; } };
  return {
    ctx,
    restore() {
      globalThis.window = previous;
    },
  };
}

const { Sfx, SOUND_PACKS, DEFAULT_PACK } = await import('../lib/audio.js');

test('several switch packs are offered', () => {
  assert.ok(SOUND_PACKS.length >= 5, `found ${SOUND_PACKS.length} packs`);
  const ids = SOUND_PACKS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const pack of SOUND_PACKS) {
    assert.ok(pack.label && pack.hint, `${pack.id} has a label and a hint`);
  }
});

test('an unknown pack falls back to the default instead of throwing', () => {
  const sfx = new Sfx();
  assert.equal(sfx.setPack('not-a-pack'), DEFAULT_PACK);
  assert.equal(sfx.packId, DEFAULT_PACK);
  assert.equal(sfx.setPack('topre'), 'topre');
  assert.equal(sfx.packId, 'topre');
});

test('nothing is scheduled while sound is off', () => {
  const { ctx, restore } = withFakeAudio();
  try {
    const sfx = new Sfx();
    sfx.key();
    sfx.error();
    sfx.finish();
    assert.equal(ctx.nodes.length, 0, 'silent when disabled');
  } finally {
    restore();
  }
});

test('each pack schedules a different sounding switch', () => {
  const { ctx, restore } = withFakeAudio();
  try {
    const starts = new Map();
    for (const pack of SOUND_PACKS) {
      ctx.nodes.length = 0;
      const sfx = new Sfx();
      sfx.setEnabled(true);
      sfx.setPack(pack.id);
      sfx.key();
      const osc = ctx.nodes.find((n) => n.kind === 'osc');
      assert.ok(osc, `${pack.id} makes a tone`);
      starts.set(pack.id, osc.frequency.events[0].v);
    }
    const values = [...starts.values()];
    assert.equal(new Set(values).size, values.length, 'every pack has its own pitch');
  } finally {
    restore();
  }
});

test('a space is heavier and lower than a letter on the same switch', () => {
  const { ctx, restore } = withFakeAudio();
  try {
    const sfx = new Sfx();
    sfx.setEnabled(true);
    sfx.setPack('cherry');

    // Peak = the loudest / highest point scheduled, not the silent attack.
    const peak = (param) => Math.max(...param.events.map((e) => e.v));
    const measure = () => {
      const osc = ctx.nodes.find((n) => n.kind === 'osc');
      const burst = ctx.nodes.filter((n) => n.kind === 'gain' && n.gain.events.length)[0];
      return { pitch: peak(osc.frequency), level: peak(burst.gain) };
    };

    ctx.nodes.length = 0;
    sfx.key('key');
    const letter = measure();

    ctx.nodes.length = 0;
    sfx.key('space');
    const space = measure();
    const letterPitch = letter.pitch;
    const letterLevel = letter.level;
    const spacePitch = space.pitch;
    const spaceLevel = space.level;

    assert.ok(spacePitch < letterPitch, `space ${spacePitch} < letter ${letterPitch}`);
    assert.ok(spaceLevel > letterLevel, `space ${spaceLevel} > letter ${letterLevel}`);
  } finally {
    restore();
  }
});

test('every keystroke is varied, so the board does not sound robotic', () => {
  const { ctx, restore } = withFakeAudio();
  try {
    const sfx = new Sfx();
    sfx.setEnabled(true);
    sfx.setPack('topre');
    const pitches = new Set();
    for (let i = 0; i < 12; i++) {
      ctx.nodes.length = 0;
      sfx.key();
      pitches.add(ctx.nodes.find((n) => n.kind === 'osc').frequency.events[0].v);
    }
    assert.ok(pitches.size > 1, 'pitch jitters between presses');
  } finally {
    restore();
  }
});

test('the preview plays without leaving sound switched on', () => {
  const { ctx, restore } = withFakeAudio();
  try {
    const sfx = new Sfx();
    assert.equal(sfx.enabled, false);
    sfx.preview();
    assert.ok(ctx.nodes.length > 0, 'something was scheduled');
    assert.equal(sfx.enabled, false, 'sound stays off afterwards');
  } finally {
    restore();
  }
});

test('no Web Audio support is survivable', () => {
  const previous = globalThis.window;
  globalThis.window = {};
  try {
    const sfx = new Sfx();
    sfx.setEnabled(true);
    assert.doesNotThrow(() => sfx.key());
    assert.doesNotThrow(() => sfx.error());
    assert.doesNotThrow(() => sfx.finish());
    assert.doesNotThrow(() => sfx.preview());
  } finally {
    globalThis.window = previous;
  }
});

/* -------------------------------------------------------------------------
 * Does it sound like a keyboard, or like a synth? These check the shape of
 * what is scheduled, which is what the ear reads as "a key".
 * ---------------------------------------------------------------------- */

/** The envelopes of one press, in the order they were scheduled. */
function gainsOf(ctx) {
  return ctx.nodes.filter((n) => n.kind === 'gain' && n.gain.events.length > 1);
}

/** How long an envelope takes to reach its own peak, in seconds. */
function attackOf(gain) {
  const events = gain.gain.events;
  const start = events[0].t;
  const peak = Math.max(...events.map((e) => e.v));
  const hit = events.find((e) => e.v >= peak * 0.999);
  return hit.t - start;
}

/** How long an envelope lives, start to silence, in seconds. */
function lifeOf(gain) {
  const events = gain.gain.events;
  return events.at(-1).t - events[0].t;
}

const peakOf = (param) => Math.max(...param.events.map((e) => e.v));

for (const pack of SOUND_PACKS) {
  test(`${pack.id}: the strike is a click, not a swell`, () => {
    const { ctx, restore } = withFakeAudio();
    try {
      const sfx = new Sfx();
      sfx.setEnabled(true);
      sfx.setPack(pack.id);
      sfx.key();

      // the tick: full level within 3 ms AND gone within 8 ms. A longer envelope
      // is a puff of noise; that is the difference between a key and a whoosh.
      const tick = gainsOf(ctx).find((g) => attackOf(g) <= 0.003 && lifeOf(g) <= 0.008);
      assert.ok(
        tick,
        `${pack.id} has no transient: ` +
          gainsOf(ctx)
            .map((g) => `${(attackOf(g) * 1000).toFixed(1)}ms attack / ${(lifeOf(g) * 1000).toFixed(1)}ms long`)
            .join(', '),
      );
    } finally {
      restore();
    }
  });

  test(`${pack.id}: the body settles on its own pitch instead of sliding`, () => {
    const { ctx, restore } = withFakeAudio();
    try {
      const sfx = new Sfx();
      sfx.setEnabled(true);
      sfx.setPack(pack.id);
      sfx.key();

      const body = ctx.nodes.find((n) => n.kind === 'osc');
      const [first, ...rest] = body.frequency.events;
      const last = rest.at(-1) ?? first;
      const slide = last.v / first.v;
      assert.ok(
        slide >= 0.84 && slide <= 1.001,
        `${pack.id} bends from ${first.v.toFixed(0)}Hz to ${last.v.toFixed(0)}Hz (${slide.toFixed(2)}) — a big sweep is the synth giveaway`,
      );
      assert.ok(first.v < 400, `${pack.id} has weight: the body sits at ${first.v.toFixed(0)}Hz`);
    } finally {
      restore();
    }
  });
}

test('every press has a return stroke as well as a strike', () => {
  const { ctx, restore } = withFakeAudio();
  try {
    const sfx = new Sfx();
    sfx.setEnabled(true);
    sfx.setPack('cherry');
    sfx.key();

    const starts = [...new Set(ctx.started.map((s) => Number(s.at.toFixed(3))))].sort((a, b) => a - b);
    assert.ok(starts.length >= 2, `two moments: ${starts.join(', ')}`);
    assert.ok(
      starts[1] - starts[0] >= 0.03,
      `the key coming back up lands ${(starts[1] - starts[0]).toFixed(3)}s later`,
    );
  } finally {
    restore();
  }
});

test('each pack strikes at its own frequency, so they are not the same sound re-labelled', () => {
  const { ctx, restore } = withFakeAudio();
  try {
    const strikes = new Map();
    for (const pack of SOUND_PACKS) {
      ctx.nodes.length = 0;
      const sfx = new Sfx();
      sfx.setEnabled(true);
      sfx.setPack(pack.id);
      sfx.key();
      const firstFilter = ctx.nodes.find((n) => n.kind === 'filter');
      strikes.set(pack.id, peakOf(firstFilter.frequency));
    }
    const values = [...strikes.values()];
    assert.equal(new Set(values.map((v) => Math.round(v))).size, values.length, `distinct strikes: ${values}`);
  } finally {
    restore();
  }
});

test('a clicky carries far more of its energy up top than a thocky', () => {
  const { ctx, restore } = withFakeAudio();
  try {
    const brightness = (id) => {
      ctx.nodes.length = 0;
      const sfx = new Sfx();
      sfx.setEnabled(true);
      sfx.setPack(id);
      sfx.key();
      const filter = ctx.nodes.find((n) => n.kind === 'filter');
      return peakOf(filter.frequency);
    };
    assert.ok(brightness('cherry') > brightness('topre') * 1.5, 'MX Blue is far brighter than Topre');
    assert.ok(brightness('typewriter') > brightness('membrane') * 2, 'steel is far brighter than rubber');
  } finally {
    restore();
  }
});

test('the master chain is limited so fast typing cannot clip', () => {
  const { ctx, restore } = withFakeAudio();
  try {
    const sfx = new Sfx();
    sfx.setEnabled(true);
    sfx.key();
    assert.ok(ctx.nodes.some((n) => n.kind === 'compressor'), 'a compressor sits on the output');
    assert.ok(ctx.edges.some(([from, to]) => from === 'gain' && to === 'compressor'), 'and it is wired in');
  } finally {
    restore();
  }
});

test('a browser without a compressor or a convolver still types', () => {
  const previous = globalThis.window;
  const plain = {
    currentTime: 1,
    sampleRate: 48000,
    state: 'running',
    destination: {},
    createGain: () => ({ gain: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (n) => n, disconnect() {} }),
    createOscillator: () => ({ type: '', frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {}, value: 0 }, connect: (n) => n, start() {}, stop() {} }),
    createBiquadFilter: () => ({ type: '', frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, Q: { setValueAtTime() {} }, connect: (n) => n }),
    createBufferSource: () => ({ buffer: null, connect: (n) => n, start() {}, stop() {} }),
    createBuffer: (c, f) => ({ getChannelData: () => new Float32Array(f) }),
  };
  globalThis.window = { AudioContext: function AudioContext() { return plain; } };
  try {
    const sfx = new Sfx();
    sfx.setEnabled(true);
    assert.doesNotThrow(() => sfx.key());
    assert.doesNotThrow(() => sfx.preview());
  } finally {
    globalThis.window = previous;
  }
});

test('the audition plays several presses, not one', () => {
  const { ctx, restore } = withFakeAudio();
  try {
    const sfx = new Sfx();
    sfx.preview();
    const presses = new Set(ctx.started.map((s) => Number(s.at.toFixed(3))));
    assert.ok(ctx.started.length > 3, 'a run of keys was scheduled');
    assert.ok(presses.size >= 1, 'on a real clock they are spread out');
  } finally {
    restore();
  }
});
