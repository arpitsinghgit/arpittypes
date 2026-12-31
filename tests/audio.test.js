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
