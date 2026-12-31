import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CORPUS,
  buildWords,
  mulberry32,
  netWpm,
  rawWpm,
  accuracy,
  instantaneousSamples,
  consistency,
  ghostProgress,
  drillWords,
  configKey,
  streakDays,
  rankFor,
} from '../lib/core.js';

test('corpus is 200 unique, lowercase, letter-only words', () => {
  assert.equal(CORPUS.length, 200);
  assert.equal(new Set(CORPUS).size, 200, 'corpus must not repeat a word');
  for (const w of CORPUS) {
    assert.match(w, /^[a-z]+$/, `${w} should be a plain lowercase word`);
  }
});

test('corpus no longer contains the old filler words', () => {
  for (const filler of ['apple', 'ball', 'cat', 'dog', 'elephant', 'forest', 'guitar']) {
    assert.ok(!CORPUS.includes(filler), `${filler} should be gone`);
  }
});

test('corpus words are short enough for a typing test', () => {
  const avg = CORPUS.join('').length / CORPUS.length;
  assert.ok(avg > 3 && avg < 5.6, `average word length was ${avg}`);
  assert.ok(Math.max(...CORPUS.map((w) => w.length)) <= 9);
});

test('buildWords respects count and stays deterministic under a seed', () => {
  const a = buildWords(50, { rng: mulberry32(42) });
  const b = buildWords(50, { rng: mulberry32(42) });
  assert.deepEqual(a, b);
  assert.equal(a.length, 50);
});

test('buildWords is lowercase-only without modifiers', () => {
  const words = buildWords(200, { rng: mulberry32(7) });
  for (const w of words) assert.match(w, /^[a-z]+$/);
});

test('numbers modifier emits numeric tokens', () => {
  const words = buildWords(200, { rng: mulberry32(3), numbers: true });
  const digits = words.filter((w) => /^\d+$/.test(w));
  assert.ok(digits.length > 0, 'expected some numeric tokens');
  for (const d of digits) {
    assert.ok(d.length >= 1 && d.length <= 4);
    assert.ok(!d.startsWith('0'), 'no leading zeroes');
  }
});

test('punctuation modifier capitalises after sentence ends and closes the run', () => {
  const words = buildWords(300, { rng: mulberry32(11), punct: true });
  assert.match(words[words.length - 1], /[.?!]$/, 'last word is closed');
  let sawCapitalAfterEnd = false;
  for (let i = 1; i < words.length; i++) {
    if (/[.?!]$/.test(words[i - 1]) && /^[A-Z]/.test(words[i])) {
      sawCapitalAfterEnd = true;
      break;
    }
  }
  assert.ok(sawCapitalAfterEnd, 'sentence start should be capitalised');
});

test('mixed case only capitalises the first letter', () => {
  const words = buildWords(200, { rng: mulberry32(5), caseMode: 'mixed' });
  const caps = words.filter((w) => /^[A-Z]/.test(w));
  assert.ok(caps.length > 0);
  for (const w of caps) assert.match(w, /^[A-Z][a-z]*$/);
});

test('net wpm uses correct chars over five', () => {
  // 150 correct chars in 30s = 30 words in 0.5 min = 60 wpm
  assert.equal(netWpm(150, 30000), 60);
  assert.equal(netWpm(0, 30000), 0);
  assert.equal(netWpm(150, 0), 0, 'guards against divide-by-zero');
});

test('raw wpm counts every typed character', () => {
  assert.equal(rawWpm(300, 60000), 60);
  assert.ok(rawWpm(300, 60000) > netWpm(150, 60000), 'raw exceeds net when corrected');
});

test('accuracy includes missed and extra characters in the denominator', () => {
  assert.equal(accuracy({ correct: 100, incorrect: 0, extra: 0, missed: 0 }), 100);
  assert.equal(accuracy({ correct: 50, incorrect: 50, extra: 0, missed: 0 }), 50);
  // skipping half a word must be penalised, not ignored
  assert.equal(accuracy({ correct: 50, incorrect: 0, extra: 0, missed: 50 }), 50);
  assert.equal(accuracy({ correct: 0, incorrect: 0, extra: 0, missed: 0 }), 0);
});

test('instantaneous samples are deltas, not cumulative averages', () => {
  const samples = [
    { chars: 0, ms: 0 },
    { chars: 10, ms: 1000 }, // 10 chars in 1s -> 120 wpm
    { chars: 20, ms: 2000 }, // 10 chars in 1s -> 120 wpm
    { chars: 25, ms: 3000 }, //  5 chars in 1s ->  60 wpm
  ];
  const inst = instantaneousSamples(samples);
  assert.deepEqual(inst.map(Math.round), [120, 120, 60]);
});

test('a steady run scores 100 consistency, a spiky run scores lower', () => {
  assert.equal(consistency([60, 60, 60, 60]), 100);
  const spiky = consistency([20, 120, 20, 120]);
  assert.ok(spiky < 60, `spiky consistency was ${spiky}`);
  assert.equal(consistency([5]), 100, 'single sample is not punished');
  assert.equal(consistency([]), 100);
});

test('ghost progress interpolates between samples', () => {
  const curve = [0, 10, 20, 30];
  assert.equal(ghostProgress(curve, 0), 0);
  assert.equal(ghostProgress(curve, 1), 10);
  assert.equal(ghostProgress(curve, 1.5), 15);
  assert.equal(ghostProgress(curve, 99), 30, 'clamps at the end of the curve');
  assert.equal(ghostProgress([], 5), null);
});

test('drill words surface the corpus words made of weak keys', () => {
  const keyStats = {
    k: { ok: 1, err: 9 }, // one of the worst keys
    q: { ok: 2, err: 8 },
    e: { ok: 40, err: 1 },
  };
  const { words } = drillWords(keyStats);
  assert.ok(words.length > 0);
  assert.ok(
    words.some((w) => w.includes('k') || w.includes('q')),
    'drills should contain the weak keys',
  );
});

test('drill words are empty when there is not enough evidence', () => {
  const { words } = drillWords({ a: { ok: 1, err: 1 } });
  assert.deepEqual(words, [], 'needs at least 3 samples per key');
});

test('drill words fall back gracefully with no stats at all', () => {
  assert.deepEqual(drillWords({}).words, []);
});

test('config keys separate every modifier', () => {
  const base = { mode: 'time', amount: 30, punct: false, numbers: false, caseMode: 'lower' };
  assert.notEqual(configKey(base), configKey({ ...base, punct: true }));
  assert.notEqual(configKey(base), configKey({ ...base, numbers: true }));
  assert.notEqual(configKey(base), configKey({ ...base, caseMode: 'mixed' }));
  assert.notEqual(configKey(base), configKey({ ...base, amount: 60 }));
  assert.equal(configKey(base), configKey({ ...base }));
});

test('streak counts consecutive days and tolerates a gap of one day', () => {
  const now = Date.now();
  const day = 86400000;
  assert.equal(streakDays([]), 0);
  assert.equal(streakDays([now]), 1);
  assert.equal(streakDays([now, now - day, now - 2 * day]), 3);
  assert.equal(streakDays([now - day, now - 2 * day]), 2, 'yesterday still counts');
  assert.equal(streakDays([now - 5 * day]), 0, 'long-lapsed streak resets');
});

test('ranks are ordered', () => {
  assert.equal(rankFor(20).label, 'beginner');
  assert.equal(rankFor(50).label, 'average');
  assert.equal(rankFor(70).label, 'solid');
  assert.equal(rankFor(90).label, 'fast');
  assert.equal(rankFor(120).label, 'elite');
  assert.equal(rankFor(200).label, 'inhuman');
});

test('a mid-run top-up continues the sentence instead of restarting it', () => {
  const fixed = () => 0.5; // deterministic: no inner punctuation, no numbers

  const afterStop = buildWords(6, {
    rng: fixed,
    punct: true,
    caseMode: 'lower',
    continueFrom: 'river.',
  });
  assert.equal(
    /^[A-Z]/.test(afterStop[0]),
    true,
    `first word after a full stop is capitalised (got "${afterStop[0]}")`,
  );

  const midSentence = buildWords(6, {
    rng: fixed,
    punct: true,
    caseMode: 'lower',
    continueFrom: 'river',
  });
  assert.equal(
    /^[a-z]/.test(midSentence[0]),
    true,
    `first word mid-sentence stays lowercase (got "${midSentence[0]}")`,
  );
  assert.equal(
    /[.?!]$/.test(midSentence[midSentence.length - 1]),
    false,
    'a top-up does not force a full stop onto its last word',
  );

  // The cold-start behaviour is unchanged: the text still ends cleanly.
  const standalone = buildWords(6, { rng: fixed, punct: true });
  assert.equal(/[.?!]$/.test(standalone[standalone.length - 1]), true);
});
