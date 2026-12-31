/** Persistence. All local — nothing ever leaves the browser. */

const HISTORY_KEY = 'at.history.v2';
const SETTINGS_KEY = 'at.settings.v1';
const KEYS_KEY = 'at.keys.v1';
const LEGACY_KEY = 'ArpitTypes_full_history';
const HISTORY_CAP = 100;

const read = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
};

const write = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // private mode / quota
  }
};

/* --------------------------------------------------------------- settings */

export const DEFAULT_SETTINGS = {
  theme: 'neon',
  sound: false,
  soundPack: 'cherry',
  focus: false,
  ghost: true,
  liveWpm: true,
  mode: 'time',
  amount: 30,
  caseMode: 'lower',
  punct: false,
  numbers: false,
};

export function loadSettings() {
  return { ...DEFAULT_SETTINGS, ...read(SETTINGS_KEY, {}) };
}

export function saveSettings(settings) {
  write(SETTINGS_KEY, settings);
}

/* ---------------------------------------------------------------- history */

export function loadHistory() {
  const history = read(HISTORY_KEY, []);
  return Array.isArray(history) ? history : [];
}

/** Newest first, capped so storage cannot grow without bound. */
export function addAttempt(attempt) {
  const history = loadHistory();
  history.unshift(attempt);
  if (history.length > HISTORY_CAP) history.length = HISTORY_CAP;
  write(HISTORY_KEY, history);
  return history;
}

export function deleteAttempt(timestamp) {
  const history = loadHistory().filter((a) => a.timestamp !== timestamp);
  write(HISTORY_KEY, history);
  return history;
}

export function clearHistory() {
  write(HISTORY_KEY, []);
  return [];
}

export function bestFor(history, configKey) {
  return history
    .filter((a) => a.configKey === configKey)
    .reduce((best, a) => (a.wpm > best.wpm ? a : best), { wpm: 0 });
}

/* Bring across the v1 history so existing personal bests survive the upgrade. */
export function migrateLegacy() {
  const legacy = read(LEGACY_KEY, null);
  if (!Array.isArray(legacy) || legacy.length === 0) return;
  const existing = loadHistory();
  if (existing.length > 0) return; // already migrated

  const migrated = legacy.map((entry) => ({
    wpm: entry.wpm ?? 0,
    raw: entry.raw ?? 0,
    acc: entry.acc ?? 0,
    cons: entry.cons ?? 0,
    err: entry.err ?? 0,
    modeLabel: entry.modeLabel ?? 'legacy run',
    configKey: entry.configKey ?? 'legacy',
    timestamp: entry.timestamp ?? Date.now(),
    curve: [],
    legacy: true,
  }));
  write(HISTORY_KEY, migrated.slice(0, HISTORY_CAP));
}

/* -------------------------------------------------------------- key stats */

export function loadKeyStats() {
  return read(KEYS_KEY, {});
}

/**
 * Merge a buffer of { key: {ok, err} } counts into storage. The engine
 * accumulates in memory and flushes once per finished test, which keeps
 * localStorage writes off the keystroke path.
 */
export function mergeKeyStats(buffer) {
  if (!buffer || typeof buffer !== 'object') return;
  const entries = Object.entries(buffer).filter(
    ([key, v]) => key.length === 1 && v && (v.ok > 0 || v.err > 0),
  );
  if (!entries.length) return;

  const stats = loadKeyStats();
  for (const [key, v] of entries) {
    const entry = stats[key] ?? { ok: 0, err: 0 };
    entry.ok += v.ok ?? 0;
    entry.err += v.err ?? 0;
    stats[key] = entry;
  }
  write(KEYS_KEY, stats);
}

export function clearKeyStats() {
  write(KEYS_KEY, {});
}

/* -------------------------------------------------------------- aggregates */

export function summarise(history) {
  const runs = history.length;
  if (!runs) {
    return { runs: 0, avgWpm: 0, bestWpm: 0, avgAcc: 0, timeTypedMs: 0, chars: 0 };
  }
  const sum = (fn) => history.reduce((a, b) => a + fn(b), 0);
  return {
    runs,
    avgWpm: Math.round(sum((r) => r.wpm) / runs),
    bestWpm: Math.max(...history.map((r) => r.wpm)),
    avgAcc: Math.round(sum((r) => r.acc) / runs),
    timeTypedMs: sum((r) => r.durationMs ?? 0),
    chars: sum((r) => r.correct ?? 0),
  };
}
