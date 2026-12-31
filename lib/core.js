/**
 * Pure logic for AruTypes — no DOM, no storage.
 * Everything here is deterministic when given a seeded RNG, which is what the
 * unit tests rely on.
 */

/* ------------------------------------------------------------------ corpus */

/** 200 high-frequency English words. No filler words by design. */
export const CORPUS = [
  'the', 'be', 'and', 'of', 'a', 'in', 'to', 'have', 'it', 'i',
  'that', 'for', 'you', 'he', 'with', 'on', 'do', 'say', 'this', 'they',
  'at', 'but', 'we', 'his', 'from', 'not', 'by', 'she', 'or', 'as',
  'what', 'go', 'their', 'can', 'who', 'get', 'if', 'would', 'her', 'all',
  'my', 'make', 'about', 'know', 'will', 'up', 'one', 'time', 'there', 'year',
  'so', 'think', 'when', 'which', 'them', 'some', 'me', 'people', 'take', 'out',
  'into', 'just', 'see', 'him', 'your', 'come', 'could', 'now', 'than', 'like',
  'other', 'how', 'then', 'its', 'our', 'two', 'more', 'these', 'want', 'way',
  'look', 'first', 'also', 'new', 'because', 'day', 'use', 'no', 'man', 'find',
  'here', 'thing', 'give', 'many', 'well', 'only', 'those', 'tell', 'very', 'even',
  'back', 'any', 'good', 'woman', 'through', 'us', 'life', 'child', 'work', 'down',
  'may', 'after', 'should', 'call', 'world', 'over', 'school', 'still', 'try', 'last',
  'ask', 'need', 'too', 'feel', 'three', 'state', 'never', 'become', 'between', 'high',
  'really', 'something', 'most', 'another', 'much', 'family', 'own', 'leave', 'put', 'old',
  'while', 'mean', 'keep', 'student', 'seem', 'let', 'great', 'same', 'big', 'group',
  'begin', 'country', 'help', 'talk', 'where', 'turn', 'problem', 'every', 'start', 'hand',
  'might', 'show', 'part', 'against', 'place', 'such', 'again', 'few', 'case', 'week',
  'company', 'system', 'each', 'right', 'program', 'hear', 'question', 'during', 'play', 'run',
  'small', 'number', 'off', 'always', 'move', 'night', 'live', 'point', 'believe', 'hold',
  'today', 'bring', 'happen', 'next', 'without', 'before', 'large', 'must', 'home', 'under',
];

export const SENTENCE_END = ['.', '?', '!'];
export const INNER_PUNCT = [',', ';', ':', '-'];

/* -------------------------------------------------------------------- rng */

/** Small deterministic PRNG so word generation is testable. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (arr, rng) => arr[Math.floor(rng() * arr.length) % arr.length];

/* ---------------------------------------------------------------- generator */

/**
 * Build a list of word tokens.
 *
 * @param {number} count
 * @param {object} opts
 * @param {() => number} opts.rng
 * @param {boolean} [opts.punct]      attach realistic punctuation
 * @param {boolean} [opts.numbers]    occasionally emit numeric tokens
 * @param {string}  [opts.caseMode]   'lower' | 'mixed'
 * @param {string[]} [opts.pool]      custom word pool (drill mode)
 */
export function buildWords(count, opts = {}) {
  const {
    rng = Math.random,
    punct = false,
    numbers = false,
    caseMode = 'lower',
    pool = CORPUS,
    // The word this batch continues from, if any. A queue that is topped up
    // mid-run must read as one paragraph: no forced full stop at the seam, and
    // the first new word follows the old one's sentence state.
    continueFrom = null,
  } = opts;

  const words = [];
  let capitaliseNext = continueFrom ? /[.?!]$/.test(continueFrom) : false;
  const continuesSentence = continueFrom !== null && punct && !capitaliseNext;

  for (let i = 0; i < count; i++) {
    let token;

    if (numbers && rng() < 0.12) {
      // 12% numeric tokens: 1-4 digits, never a leading zero.
      const digits = 1 + Math.floor(rng() * 4);
      let n = String(1 + Math.floor(rng() * 9));
      for (let d = 1; d < digits; d++) n += String(Math.floor(rng() * 10));
      token = n;
      capitaliseNext = false;
    } else {
      token = pick(pool, rng).toLowerCase();

      if (capitaliseNext) {
        token = token.charAt(0).toUpperCase() + token.slice(1);
        capitaliseNext = false;
      } else if (caseMode === 'mixed' && rng() < 0.33) {
        token = token.charAt(0).toUpperCase() + token.slice(1);
      }

      // Never open a continuation mid-sentence with a capital.
      if (continuesSentence && i === 0) token = token.toLowerCase();

      if (punct && rng() < 0.18) {
        const end = rng() < 0.55;
        token += end ? pick(SENTENCE_END, rng) : pick(INNER_PUNCT, rng);
        capitaliseNext = end;
      }
    }

    words.push(token);
  }

  // A punctuated run should read like text, so close the last sentence — but
  // only when this batch is the end of the text, not a mid-run top-up.
  if (punct && words.length && continueFrom === null) {
    const last = words[words.length - 1];
    if (!/[.?!,;:-]$/.test(last)) words[words.length - 1] = last + '.';
  }

  return words;
}

/* -------------------------------------------------------------------- stats */

/** Net WPM: correct characters only, five chars to a word. */
export function netWpm(correctChars, elapsedMs) {
  const minutes = elapsedMs / 60000;
  if (minutes <= 0) return 0;
  return Math.max(0, Math.round((correctChars / 5) / minutes));
}

/** Raw WPM: every character produced, right or wrong, spaces included. */
export function rawWpm(typedChars, elapsedMs) {
  const minutes = elapsedMs / 60000;
  if (minutes <= 0) return 0;
  return Math.max(0, Math.round((typedChars / 5) / minutes));
}

/**
 * Accuracy over all attempted characters:
 * correct / (correct + incorrect + extra + missed).
 */
export function accuracy({ correct, incorrect, extra, missed }) {
  const attempted = correct + incorrect + extra + missed;
  if (attempted <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((correct / attempted) * 100)));
}

/**
 * Turn cumulative-correct snapshots into instantaneous per-second WPM.
 * `samples` is [{chars, ms}] ordered by time; the first sample has no
 * predecessor so it is dropped.
 */
export function instantaneousSamples(samples) {
  const out = [];
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1];
    const cur = samples[i];
    const dtMs = cur.ms - prev.ms;
    if (dtMs <= 0) continue;
    const deltaChars = Math.max(0, cur.chars - prev.chars);
    out.push((deltaChars / 5) / (dtMs / 60000));
  }
  return out;
}

/**
 * Consistency: 100 minus the coefficient of variation of the per-second WPM
 * samples. Low variance = high consistency. This is only meaningful because
 * the samples are instantaneous rather than cumulative averages.
 */
export function consistency(samples) {
  const vals = samples.filter((v) => Number.isFinite(v));
  if (vals.length < 2) return 100;
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  if (mean <= 0) return 0;
  const variance = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length;
  const cv = (Math.sqrt(variance) / mean) * 100;
  return Math.max(0, Math.min(100, Math.round(100 - cv)));
}

/* -------------------------------------------------------------------- ghost */

/**
 * Cumulative correct-character count of a stored run at `elapsedSec`.
 * Used to race your own personal best.
 */
export function ghostProgress(curve, elapsedSec) {
  if (!Array.isArray(curve) || curve.length === 0) return null;
  if (elapsedSec <= 0) return 0;
  const i = Math.floor(elapsedSec);
  if (i >= curve.length - 1) return curve[curve.length - 1];
  const t = elapsedSec - i;
  return curve[i] + (curve[i + 1] - curve[i]) * t;
}

/* ------------------------------------------------------------------- drills */

/**
 * Rank the corpus by how badly the typist performs on its letters, so the
 * drill mode targets the keys that actually cost accuracy.
 *
 * @param {Record<string, {ok: number, err: number}>} keyStats
 * @param {string[]} [pool]
 */
export function drillWords(keyStats = {}, pool = CORPUS, limit = 60) {
  const rate = (ch) => {
    const s = keyStats[ch];
    if (!s) return null;
    const total = s.ok + s.err;
    if (total < 3) return null; // not enough evidence yet
    return s.err / total;
  };

  const scored = pool.map((word) => {
    const rates = [...word].map(rate).filter((r) => r !== null);
    const score = rates.length
      ? rates.reduce((a, b) => a + b, 0) / rates.length
      : 0;
    return { word, score, evidence: rates.length };
  });

  const withEvidence = scored.filter((s) => s.evidence > 0 && s.score > 0);
  if (withEvidence.length === 0) return { words: [], rates: {} };

  withEvidence.sort((a, b) => b.score - a.score || a.word.localeCompare(b.word));

  const rates = {};
  for (const [ch, s] of Object.entries(keyStats)) {
    const total = s.ok + s.err;
    if (total >= 3) rates[ch] = s.err / total;
  }

  return {
    words: withEvidence.slice(0, limit).map((s) => s.word),
    rates,
  };
}

/* ------------------------------------------------------------------ helpers */

export const MODES = {
  time: [15, 30, 60, 120, 180],
  words: [10, 25, 50, 100, 200],
};

export function configKey({ mode, amount, punct, numbers, caseMode }) {
  return [
    mode,
    amount,
    `p${punct ? 1 : 0}`,
    `n${numbers ? 1 : 0}`,
    caseMode,
  ].join('_');
}

export function rankFor(wpm) {
  if (wpm >= 140) return { label: 'inhuman', tone: 'legend' };
  if (wpm >= 110) return { label: 'elite', tone: 'elite' };
  if (wpm >= 85) return { label: 'fast', tone: 'fast' };
  if (wpm >= 65) return { label: 'solid', tone: 'solid' };
  if (wpm >= 45) return { label: 'average', tone: 'average' };
  if (wpm >= 25) return { label: 'warming up', tone: 'warm' };
  return { label: 'beginner', tone: 'warm' };
}

/** Longest run of consecutive days that contain at least one attempt. */
export function streakDays(timestamps = []) {
  if (!timestamps.length) return 0;
  const days = new Set(
    timestamps.map((t) => {
      const d = new Date(t);
      return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    }),
  );
  const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

  const cursor = new Date();
  if (!days.has(dayKey(cursor))) {
    // Allow a streak that ended yesterday to still count.
    cursor.setDate(cursor.getDate() - 1);
    if (!days.has(dayKey(cursor))) return 0;
  }

  let streak = 0;
  while (days.has(dayKey(cursor))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}
