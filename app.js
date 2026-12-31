import {
  buildWords,
  MODES,
  configKey,
  netWpm,
  rawWpm,
  accuracy,
  instantaneousSamples,
  consistency,
  ghostProgress,
  drillWords,
  rankFor,
  streakDays,
  CORPUS,
} from './lib/core.js';

import {
  loadSettings,
  saveSettings,
  loadHistory,
  addAttempt,
  deleteAttempt,
  clearHistory,
  bestFor,
  migrateLegacy,
  loadKeyStats,
  mergeKeyStats,
  clearKeyStats,
  summarise,
} from './lib/storage.js';

import { drawWpmChart, drawTrendChart, readThemeColors } from './lib/chart.js';
import { Sfx } from './lib/audio.js';
import { shareResult } from './lib/share.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const KEYBOARD_ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const MAX_EXTRA = 10;

/* ------------------------------------------------------------------- state */

const settings = loadSettings();
const sfx = new Sfx();
sfx.setEnabled(settings.sound);

let history = loadHistory();

const state = {
  mode: settings.mode,
  amount: settings.amount,
  caseMode: settings.caseMode,
  punct: settings.punct,
  numbers: settings.numbers,

  words: [],
  wordEls: [],
  wordIdx: 0,
  charIdx: 0,
  missedPerWord: {},
  bufferSize: 40,

  isActive: false,
  isFinished: false,
  startMs: 0,
  endMs: 0,
  elapsedMs: 0,

  stats: { correct: 0, incorrect: 0, extra: 0, missed: 0, typed: 0 },
  samples: [],
  inst: [],
  scrollLines: 0,
  lineHeight: 0,
  firstTop: 0,

  ghost: null,
  drillPool: null,

  timer: null,
  keyBuffer: {},
  lastResult: null,
};

const el = {
  words: $('#words'),
  caret: $('#caret'),
  capture: $('#capture'),
  hud: $('#hud'),
  liveWpm: $('#live-wpm'),
  liveAcc: $('#live-acc'),
  liveGhost: $('#live-ghost'),
  race: $('#race'),
  raceFill: $('#race-fill'),
  raceGhost: $('#race-ghost'),
  caps: $('#caps'),
  testPanel: $('#test-panel'),
  results: $('#results'),
  config: $('#config'),
  pbBadge: $('#pb-badge'),
  rank: $('#rank'),
  drillNote: $('#drill-note'),
  ghostBtn: $('#ghost-btn'),
  focusBtn: $('#focus-btn'),
  themeSelect: $('#theme-select'),
  themeSelect2: $('#theme-select-2'),
  toast: $('#toast'),
  announce: $('#announce'),
};

/* ----------------------------------------------------------------- helpers */

function flash(message) {
  el.toast.textContent = message;
  el.toast.classList.add('show');
  clearTimeout(flash._t);
  flash._t = setTimeout(() => el.toast.classList.remove('show'), 1900);
}

const currentWord = () => state.words[state.wordIdx];
const currentEl = () => state.wordEls[state.wordIdx];
const modeLabel = () =>
  `${state.amount}${state.mode === 'time' ? 's timed' : ' words'}${
    state.drillPool ? ' drill' : ''
  }`;
const currentConfigKey = () => (state.drillPool ? 'drill' : configKey(state));

function updateHud() {
  el.hud.textContent =
    state.mode === 'time' ? `${state.amount}s` : `0 / ${state.amount}`;
}

function fmtWhen(ts) {
  const d = new Date(ts);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/* -------------------------------------------------------------- word render */

function appendWords(list) {
  const frag = document.createDocumentFragment();
  for (const word of list) {
    const div = document.createElement('div');
    div.className = 'word';
    for (const ch of word) {
      const span = document.createElement('span');
      span.className = 'letter';
      span.textContent = ch;
      div.appendChild(span);
    }
    state.words.push(word);
    state.wordEls.push(div);
    frag.appendChild(div);
  }
  el.words.appendChild(frag);
}

function makeWords(count) {
  const pool = state.drillPool ?? CORPUS;
  return buildWords(count, {
    punct: state.drillPool ? false : state.punct,
    numbers: state.drillPool ? false : state.numbers,
    caseMode: state.drillPool ? 'lower' : state.caseMode,
    pool,
  });
}

/** Keep enough words queued so a fast typist never runs dry. */
function ensureBuffer() {
  if (state.drillPool) return;
  if (state.mode !== 'time') return;
  if (state.words.length - state.wordIdx > 25) return;
  appendWords(makeWords(state.bufferSize));
}

function measureLines() {
  const style = getComputedStyle(el.words);
  state.lineHeight = parseFloat(style.lineHeight) || 32;
  state.firstTop = state.wordEls[0] ? state.wordEls[0].offsetTop : 0;
}

/* ------------------------------------------------------------------- setup */

function applyTheme(name) {
  document.documentElement.dataset.theme = name;
  settings.theme = name;
  saveSettings(settings);
  if (el.themeSelect) el.themeSelect.value = name;
  if (el.themeSelect2) el.themeSelect2.value = name;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.content = getComputedStyle(document.body).getPropertyValue('--bg-1').trim() || '#0f0c29';
  }
}

function buildValueButtons() {
  const container = $('#value-select');
  container.innerHTML = '';
  for (const value of MODES[state.mode]) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = String(value);
    b.dataset.value = String(value);
    b.setAttribute('aria-pressed', String(state.amount === value));
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      state.amount = value;
      persistConfig();
      buildValueButtons();
      resetTest();
    });
    container.appendChild(b);
  }
}

function persistConfig() {
  Object.assign(settings, {
    mode: state.mode,
    amount: state.amount,
    caseMode: state.caseMode,
    punct: state.punct,
    numbers: state.numbers,
  });
  saveSettings(settings);
}

function syncConfigUi() {
  $$('#case-select .chip').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.case === state.caseMode)));
  $$('#mode-select .chip').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode)));
  $('#mod-select [data-mod="punct"]').setAttribute('aria-pressed', String(state.punct));
  $('#mod-select [data-mod="numbers"]').setAttribute('aria-pressed', String(state.numbers));
  $$('#value-select .chip').forEach((b) =>
    b.setAttribute('aria-pressed', String(Number(b.dataset.value) === state.amount)));
}

/* -------------------------------------------------------------- test reset */

function resetTest() {
  clearInterval(state.timer);
  state.timer = null;

  state.isActive = false;
  state.isFinished = false;
  state.startMs = 0;
  state.endMs = 0;
  state.elapsedMs = 0;
  state.stats = { correct: 0, incorrect: 0, extra: 0, missed: 0, typed: 0 };
  state.samples = [];
  state.inst = [];
  state.wordIdx = 0;
  state.charIdx = 0;
  state.missedPerWord = {};
  state.scrollLines = 0;
  state.words = [];
  state.wordEls = [];
  state.keyBuffer = {};

  el.words.querySelectorAll('.word').forEach((w) => w.remove());
  el.words.style.transform = 'translateY(0px)';

  const count = state.drillPool
    ? Math.min(60, Math.max(30, state.amount * 2))
    : state.mode === 'words'
      ? state.amount
      : 50;
  appendWords(makeWords(count));

  el.results.classList.remove('show');
  el.testPanel.hidden = false;
  el.config.style.opacity = '1';
  el.pbBadge.classList.remove('show');
  el.drillNote.hidden = !state.drillPool;
  el.liveWpm.hidden = true; // revealed by startTest()
  el.liveAcc.hidden = true;
  el.liveGhost.hidden = true;
  el.race.hidden = true;
  el.caps.style.opacity = '0';
  document.body.classList.remove('typing', 'blurred');

  state.ghost =
    settings.ghost && !state.drillPool ? bestFor(history, currentConfigKey()) : { wpm: 0 };
  if (!state.ghost?.curve?.length) state.ghost = null;

  updateHud();
  el.capture.value = '';
  measureLines();
  updateCaret();
  el.capture.focus({ preventScroll: true });
}

/* ---------------------------------------------------------------- lifecycle */

function startTest() {
  state.isActive = true;
  state.startMs = performance.now();
  state.samples = [{ chars: 0, ms: 0 }];
  if (settings.liveWpm) {
    el.liveWpm.hidden = false;
    el.liveAcc.hidden = false;
  }
  if (settings.focus) document.body.classList.add('typing');

  state.timer = setInterval(tick, 100);
}

function tick() {
  const elapsed = performance.now() - state.startMs;
  const sec = Math.floor(elapsed / 1000);

  while (state.samples.length <= sec) {
    const ms = (state.samples.length) * 1000;
    state.samples.push({ chars: state.stats.correct, ms: Math.min(ms, elapsed) });
  }

  if (state.mode === 'time') {
    const remaining = state.amount * 1000 - elapsed;
    if (remaining <= 0) return endTest();
    el.hud.textContent = `${Math.ceil(remaining / 1000)}s`;
  }

  updateLive(elapsed);
  updateGhost(elapsed / 1000);
}

function updateLive(elapsed) {
  if (!settings.liveWpm) return;
  if (elapsed < 350) return; // avoid a divide-by-tiny spike on the first key
  el.liveWpm.querySelector('b').textContent = netWpm(state.stats.correct, elapsed);
  const attempted =
    state.stats.correct + state.stats.incorrect + state.stats.extra + state.stats.missed;
  el.liveAcc.querySelector('b').textContent = attempted
    ? Math.round((state.stats.correct / attempted) * 100)
    : 100;
}

function updateGhost(elapsedSec) {
  if (!settings.ghost || !state.ghost?.curve?.length) {
    el.race.hidden = true;
    el.liveGhost.hidden = true;
    return;
  }
  const ghostChars = ghostProgress(state.ghost.curve, elapsedSec) ?? 0;
  const total = Math.max(state.ghost.curve[state.ghost.curve.length - 1], 1);
  const mine = Math.min(100, (state.stats.correct / total) * 100);
  const theirs = Math.min(100, (ghostChars / total) * 100);

  el.race.hidden = false;
  el.liveGhost.hidden = false;
  el.raceFill.style.width = `${mine}%`;
  el.raceGhost.style.left = `${theirs}%`;

  const delta = Math.round(state.stats.correct - ghostChars);
  const b = el.liveGhost.querySelector('b');
  b.textContent = delta === 0 ? 'even' : `${delta > 0 ? '+' : ''}${delta}`;
  b.className = delta >= 0 ? 'ahead' : 'behind';
}

function endTest() {
  clearInterval(state.timer);
  state.timer = null;
  if (!state.isActive) return;

  state.isActive = false;
  state.isFinished = true;
  state.endMs = performance.now();
  state.elapsedMs = Math.max(1, state.endMs - state.startMs);
  document.body.classList.remove('typing');

  // Characters still untouched in the word being typed count as missed.
  const word = currentWord();
  const node = currentEl();
  if (word && node) {
    const letters = [...node.querySelectorAll('.letter:not(.extra)')];
    for (const l of letters) {
      if (!l.classList.contains('ok') && !l.classList.contains('bad')) state.stats.missed += 1;
    }
  }

  state.samples.push({ chars: state.stats.correct, ms: state.elapsedMs });
  state.inst = instantaneousSamples(state.samples);

  const { stats } = state;
  const wpm = netWpm(stats.correct, state.elapsedMs);
  const raw = rawWpm(stats.typed, state.elapsedMs);
  const acc = accuracy(stats);
  const cons = consistency(state.inst);
  const errors = stats.incorrect + stats.extra + stats.missed;
  const key = currentConfigKey();
  const previous = bestFor(history, key);
  const isPB = !state.drillPool && wpm > previous.wpm && wpm > 0;

  const attempt = {
    wpm,
    raw,
    acc,
    cons,
    err: errors,
    modeLabel: modeLabel(),
    configKey: key,
    timestamp: Date.now(),
    durationMs: Math.round(state.elapsedMs),
    correct: stats.correct,
    typed: stats.typed,
    curve: state.samples.map((s) => s.chars),
    samples: state.inst.map((v) => Math.round(v)),
    drill: Boolean(state.drillPool),
  };

  history = addAttempt(attempt);
  mergeKeyStats(state.keyBuffer);
  state.keyBuffer = {};
  state.lastResult = { ...attempt, rank: rankFor(wpm).label, previousBest: previous.wpm };

  sfx.finish();
  renderResults({ isPB, previous });
  announce(
    `Test complete. ${wpm} words per minute, ${acc} percent accuracy, ${cons} percent consistency.`,
  );
  el.testPanel.hidden = true;
  el.results.classList.add('show');
  el.results.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/* ------------------------------------------------------------------- input */

function typeChar(ch) {
  if (state.isFinished) return;
  if (!state.isActive) startTest();

  const word = currentWord();
  const node = currentEl();
  if (!word || !node) return;

  const letters = node.querySelectorAll('.letter:not(.extra)');
  state.stats.typed += 1;

  if (state.charIdx < word.length) {
    const letter = letters[state.charIdx];
    const expected = word[state.charIdx];
    const ok = ch === expected;

    letter.classList.remove('ok', 'bad');
    letter.classList.add(ok ? 'ok' : 'bad');

    if (ok) state.stats.correct += 1;
    else state.stats.incorrect += 1;

    state.keyBuffer[expected.toLowerCase()] ??= { ok: 0, err: 0 };
    state.keyBuffer[expected.toLowerCase()][ok ? 'ok' : 'err'] += 1;

    if (!ok) sfx.error();
    else sfx.key();

    state.charIdx += 1;
  } else if (node.querySelectorAll('.extra').length < MAX_EXTRA) {
    const extra = document.createElement('span');
    extra.className = 'letter extra';
    extra.textContent = ch;
    node.appendChild(extra);
    state.charIdx += 1;
    state.stats.extra += 1;
    sfx.error();
  }

  afterKeystroke();
}

function typeSpace() {
  if (state.isFinished) return;
  if (!state.isActive || state.charIdx === 0) return;

  const word = currentWord();
  const node = currentEl();
  if (!word || !node) return;

  if (state.charIdx < word.length) {
    node.classList.add('bad');
    const missed = word.length - state.charIdx;
    state.stats.missed += missed;
    state.missedPerWord[state.wordIdx] = missed;
  }

  state.wordIdx += 1;
  state.charIdx = 0;
  state.stats.typed += 1;

  if (state.mode === 'words') {
    el.hud.textContent = `${state.wordIdx} / ${state.amount}`;
    if (state.wordIdx >= state.amount) return endTest();
  }

  ensureBuffer();
  afterKeystroke();
}

function typeBackspace() {
  if (state.isFinished) return;
  const node = currentEl();
  if (!node) return;

  if (state.charIdx > 0) {
    state.charIdx -= 1;
    const last = node.children[state.charIdx];
    if (last && last.classList.contains('extra')) {
      last.remove();
      state.stats.extra = Math.max(0, state.stats.extra - 1);
    } else if (last) {
      if (last.classList.contains('ok')) state.stats.correct = Math.max(0, state.stats.correct - 1);
      if (last.classList.contains('bad')) state.stats.incorrect = Math.max(0, state.stats.incorrect - 1);
      last.classList.remove('ok', 'bad');
    }
    afterKeystroke();
    return;
  }

  // Step back into a previous word only if it contains a mistake.
  if (state.wordIdx === 0) return;
  const prevIdx = state.wordIdx - 1;
  const prevNode = state.wordEls[prevIdx];
  if (!prevNode) return;

  const letters = [...prevNode.querySelectorAll('.letter')];
  const hasError = letters.some((l) => !l.classList.contains('ok'));
  if (!hasError) return;

  state.wordIdx = prevIdx;
  state.charIdx = letters.length;
  prevNode.classList.remove('bad');

  const missed = state.missedPerWord[prevIdx];
  if (missed) {
    state.stats.missed = Math.max(0, state.stats.missed - missed);
    delete state.missedPerWord[prevIdx];
  }
  if (state.mode === 'words') el.hud.textContent = `${state.wordIdx} / ${state.amount}`;
  afterKeystroke();
}

function afterKeystroke() {
  el.caret.classList.remove('idle');
  updateCaret();
  updateLive(performance.now() - state.startMs);
}

function updateCaret() {
  const node = currentEl();
  if (!node) return;

  const kids = node.children;
  let x = 0;
  let y = 0;

  if (state.charIdx < kids.length) {
    x = kids[state.charIdx].offsetLeft;
    y = kids[state.charIdx].offsetTop;
  } else if (kids.length) {
    const last = kids[kids.length - 1];
    x = last.offsetLeft + last.offsetWidth;
    y = last.offsetTop;
  }

  el.caret.style.transform = `translate(${x}px, ${y + 4}px)`;

  const lineIdx = Math.round((y - state.firstTop) / state.lineHeight);
  const target = Math.max(0, lineIdx - 1);
  if (target !== state.scrollLines) {
    state.scrollLines = target;
    el.words.style.transform = `translateY(-${target * state.lineHeight}px)`;
  }
}

/* -------------------------------------------------------------- key events */

function onKeydown(e) {
  if (document.querySelector('dialog[open]')) return;

  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    resetTest();
    return;
  }
  if (e.key === 'Tab') {
    // Only steal Tab while a run is in progress, so keyboard users can still
    // reach the rest of the interface when idle.
    if (state.isActive) {
      e.preventDefault();
      resetTest();
    }
    return;
  }
  if (e.key === 'Escape') {
    el.capture.blur();
    return;
  }

  if (e.getModifierState) {
    el.caps.style.opacity = e.getModifierState('CapsLock') ? '1' : '0';
  }

  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Dead', 'Unidentified'].includes(e.key)) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.key === 'Backspace') {
    e.preventDefault();
    typeBackspace();
    return;
  }
  if (e.key === ' ') {
    e.preventDefault();
    typeSpace();
    return;
  }
  if (e.key.length === 1) {
    e.preventDefault();
    typeChar(e.key);
  }
}

/** Mobile / IME fallback: the virtual keyboard often skips keydown entirely. */
function onCaptureInput() {
  const value = el.capture.value;
  el.capture.value = '';
  if (!value) return;
  for (const ch of value) {
    if (ch === ' ') typeSpace();
    else typeChar(ch);
  }
}

/* ---------------------------------------------------------------- results */

function renderResults({ isPB, previous }) {
  const r = state.lastResult;
  const { stats } = state;

  $('#r-wpm').textContent = r.wpm;
  $('#r-acc').textContent = `${r.acc}%`;
  $('#r-cons').textContent = `${r.cons}%`;
  $('#r-raw').textContent = r.raw;
  $('#r-err').textContent = r.err;
  $('#r-time').textContent = `${Math.round(state.elapsedMs / 1000)}s`;
  $('#r-mode').textContent = r.modeLabel;
  $('#r-wpm-sub').textContent = isPB ? '🏆 new personal best' : previous.wpm ? `pb ${previous.wpm} wpm` : 'net wpm';
  $('#r-acc-sub').textContent = `${stats.correct}/${stats.correct + stats.incorrect + stats.extra + stats.missed} chars`;
  $('#r-err-sub').textContent = `${stats.incorrect} wrong · ${stats.missed} missed · ${stats.extra} extra`;

  $('#r-correct').textContent = stats.correct;
  $('#r-incorrect').textContent = stats.incorrect;
  $('#r-extra').textContent = stats.extra;
  $('#r-missed').textContent = stats.missed;
  $('#r-keys').textContent = stats.typed;

  const rank = rankFor(r.wpm);
  el.rank.textContent = rank.label;
  el.pbBadge.classList.toggle('show', isPB);

  $('#ghost-legend').hidden = !(previous.curve && previous.curve.length);
  state.lastGhostSamples = previous.samples ?? [];

  requestAnimationFrame(() => {
    drawWpmChart($('#chart-wpm'), {
      you: r.samples,
      ghost: previous.samples ?? [],
      colors: readThemeColors(),
    });
  });

  renderHistory();
}

function renderHistory() {
  const body = $('#history-body');
  body.innerHTML = '';
  if (!history.length) {
    body.innerHTML = '<tr><td colspan="8" class="empty">no runs yet — finish a test to start tracking.</td></tr>';
    return;
  }

  history.slice(0, 10).forEach((row, i) => {
    const tr = document.createElement('tr');
    if (i === 0 && state.isFinished) tr.className = 'fresh';
    tr.innerHTML = `
      <td class="wpm">${row.wpm}</td>
      <td>${row.raw}</td>
      <td>${row.acc}%</td>
      <td>${row.cons}%</td>
      <td class="err">${row.err}</td>
      <td>${row.modeLabel}</td>
      <td>${fmtWhen(row.timestamp)}</td>
      <td><button class="del" data-ts="${row.timestamp}" aria-label="Delete run">×</button></td>
    `;
    body.appendChild(tr);
  });

  body.querySelectorAll('.del').forEach((btn) => {
    btn.addEventListener('click', () => {
      history = deleteAttempt(Number(btn.dataset.ts));
      renderHistory();
      renderDashboard();
      flash('run deleted');
    });
  });
}

/* -------------------------------------------------------------- dashboard */

function renderDashboard() {
  const s = summarise(history);
  $('#t-runs').textContent = s.runs;
  $('#t-avg').textContent = s.avgWpm;
  $('#t-best').textContent = s.bestWpm;
  $('#t-acc').textContent = `${s.avgAcc}%`;
  $('#t-streak').textContent = `${streakDays(history.map((r) => r.timestamp))}d`;
  $('#t-typed').textContent = s.chars.toLocaleString();

  drawTrendChart($('#chart-trend'), {
    attempts: history.slice(0, 30),
    colors: readThemeColors(),
  });

  // Personal bests, one row per configuration.
  const best = new Map();
  for (const run of history) {
    const cur = best.get(run.configKey);
    if (!cur || run.wpm > cur.wpm) best.set(run.configKey, run);
  }
  const pbBody = $('#pb-body');
  pbBody.innerHTML = '';
  const rows = [...best.values()].sort((a, b) => b.wpm - a.wpm).slice(0, 12);
  if (!rows.length) {
    pbBody.innerHTML = '<tr><td colspan="5" class="empty">no runs yet.</td></tr>';
  }
  for (const row of rows) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="wpm">${row.wpm}</td>
      <td>${row.acc}%</td>
      <td>${row.cons}%</td>
      <td>${row.modeLabel}</td>
      <td>${fmtWhen(row.timestamp)}</td>
    `;
    pbBody.appendChild(tr);
  }

  renderHeatmap();
  renderDrillList();
}

function renderHeatmap() {
  const keyStats = loadKeyStats();
  const board = $('#keyboard');
  board.innerHTML = '';
  let seen = 0;

  for (const row of KEYBOARD_ROWS) {
    const rowEl = document.createElement('div');
    rowEl.className = 'kb-row';
    for (const ch of row) {
      const stats = keyStats[ch];
      const total = stats ? stats.ok + stats.err : 0;
      const rate = total >= 3 ? stats.err / total : null;
      const key = document.createElement('div');
      key.className = 'key';
      key.textContent = ch;
      if (rate !== null) {
        seen++;
        const severity = Math.min(1, rate / 0.25);
        const hue = 140 - 140 * severity;
        key.style.background = `hsl(${hue} 85% 45% / ${0.15 + 0.5 * severity})`;
        key.style.borderColor = `hsl(${hue} 85% 55% / 0.55)`;
        key.style.color = severity > 0.45 ? '#fff' : 'var(--ok)';
        key.classList.add('cold');
        key.title = `${ch}: ${Math.round(rate * 100)}% error over ${total} presses`;
        key.setAttribute('aria-label', key.title);
      } else {
        key.title = `${ch}: not enough data yet`;
      }
      rowEl.appendChild(key);
    }
    board.appendChild(rowEl);
  }

  if (!seen) {
    $('#heat-note').textContent = '— needs a few runs before it means anything';
  } else {
    $('#heat-note').textContent = '— red keys cost you the most';
  }
}

function renderDrillList() {
  const { words, rates } = drillWords(loadKeyStats());
  const list = $('#drill-list');
  list.innerHTML = '';

  const worst = Object.entries(rates)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);

  if (!worst.length) {
    list.innerHTML = '<span>not enough data yet — type a few tests first.</span>';
    return;
  }
  for (const [ch, rate] of worst) {
    const span = document.createElement('span');
    span.innerHTML = `<b>${ch}</b> ${Math.round(rate * 100)}% miss`;
    span.style.color = rate > 0.15 ? 'var(--bad)' : 'var(--dim)';
    list.appendChild(span);
  }
  const count = document.createElement('span');
  count.innerHTML = `${words.length} drill words ready`;
  count.style.borderColor = 'transparent';
  list.appendChild(count);
}

/* ------------------------------------------------------------------ wiring */

function startDrill() {
  const { words } = drillWords(loadKeyStats());
  if (!words.length) {
    flash('type a few tests first to build key data');
    return;
  }
  state.drillPool = words.length >= 8 ? words : [...words, ...CORPUS];
  state.mode = 'words';
  state.amount = 25;
  $('#stats-dialog').close();
  syncConfigUi();
  resetTest();
  flash('drill mode — weak keys targeted');
}

function announce(message) {
  el.announce.textContent = message;
}

function wire() {
  // capture
  el.capture.addEventListener('keydown', onKeydown);
  el.capture.addEventListener('input', onCaptureInput);
  el.capture.addEventListener('focus', () => document.body.classList.remove('blurred'));
  el.capture.addEventListener('blur', () => {
    if (!state.isFinished && !document.querySelector('dialog[open]')) {
      document.body.classList.add('blurred');
    }
  });

  el.testPanel.addEventListener('mousedown', (e) => {
    if (e.target.closest('button, select')) return;
    setTimeout(() => el.capture.focus({ preventScroll: true }), 0);
  });
  $('#focus-overlay').addEventListener('click', () => el.capture.focus({ preventScroll: true }));
  document.addEventListener('keydown', (e) => {
    // Keep the hidden input focused so keystrokes always land.
    if (document.querySelector('dialog[open]')) return;
    // The capture handler already dealt with this one (this event is bubbling).
    if (e.defaultPrevented) return;

    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      resetTest();
      return;
    }
    if (e.key === 'Tab' || e.key === 'Escape') return;
    const tag = e.target?.tagName;
    if (tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (tag === 'INPUT' && e.target !== el.capture) return;

    if (state.isFinished && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      resetTest();
      return;
    }

    if (document.activeElement !== el.capture && !e.ctrlKey && !e.metaKey && !e.altKey) {
      el.capture.focus({ preventScroll: true });
    }
  });

  // config
  $('#case-select').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-case]');
    if (!btn) return;
    state.caseMode = btn.dataset.case;
    persistConfig();
    syncConfigUi();
    resetTest();
  });
  $('#mode-select').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mode]');
    if (!btn) return;
    state.mode = btn.dataset.mode;
    state.amount = MODES[state.mode][1];
    state.drillPool = null;
    persistConfig();
    buildValueButtons();
    syncConfigUi();
    resetTest();
  });
  $('#mod-select').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mod]');
    if (!btn) return;
    const which = btn.dataset.mod;
    if (which === 'punct') state.punct = !state.punct;
    else state.numbers = !state.numbers;
    persistConfig();
    syncConfigUi();
    resetTest();
  });

  $('#restart-btn').addEventListener('click', () => resetTest());
  $('#next-btn').addEventListener('click', () => resetTest());
  $('#drill-btn').addEventListener('click', startDrill);
  $('#start-drill').addEventListener('click', startDrill);

  // toggles
  const toggleGhost = () => {
    settings.ghost = !settings.ghost;
    saveSettings(settings);
    syncToggles();
    resetTest();
  };
  const toggleFocus = () => {
    settings.focus = !settings.focus;
    saveSettings(settings);
    syncToggles();
  };
  el.ghostBtn.addEventListener('click', toggleGhost);
  el.focusBtn.addEventListener('click', toggleFocus);
  $('#set-ghost').addEventListener('click', toggleGhost);
  $('#set-focus').addEventListener('click', toggleFocus);
  $('#set-sound').addEventListener('click', () => {
    settings.sound = !settings.sound;
    sfx.setEnabled(settings.sound);
    saveSettings(settings);
    syncToggles();
    if (settings.sound) sfx.key();
  });
  $('#set-live').addEventListener('click', () => {
    settings.liveWpm = !settings.liveWpm;
    saveSettings(settings);
    syncToggles();
    el.liveWpm.hidden = !settings.liveWpm || !state.isActive;
    el.liveAcc.hidden = !settings.liveWpm || !state.isActive;
  });

  // theme
  const onTheme = (e) => applyTheme(e.target.value);
  el.themeSelect.addEventListener('change', onTheme);
  el.themeSelect2.addEventListener('change', onTheme);

  // dialogs
  $('#open-stats').addEventListener('click', () => {
    renderDashboard();
    $('#stats-dialog').showModal();
  });
  $('#open-settings').addEventListener('click', () => $('#settings-dialog').showModal());
  $$('dialog').forEach((d) => {
    d.addEventListener('click', (e) => {
      if (e.target === d) d.close();
      if (e.target.closest('[data-close]')) d.close();
    });
    d.addEventListener('close', () => {
      el.capture.focus({ preventScroll: true });
    });
  });

  $('#clear-history').addEventListener('click', () => {
    if (!confirm('Delete all runs, personal bests and ghost data?')) return;
    history = clearHistory();
    renderDashboard();
    renderHistory();
    flash('history cleared');
  });
  $('#clear-keys').addEventListener('click', () => {
    if (!confirm('Delete the per-key accuracy data used for drills?')) return;
    clearKeyStats();
    renderDashboard();
    flash('key data cleared');
  });

  $('#share-btn').addEventListener('click', async () => {
    if (!state.lastResult) return;
    const outcome = await shareResult(state.lastResult);
    if (outcome === 'downloaded') flash('card downloaded');
    if (outcome === 'shared') flash('shared');
  });

  // resize: re-measure and re-draw
  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      measureLines();
      updateCaret();
      if (state.lastResult) {
        drawWpmChart($('#chart-wpm'), {
          you: state.lastResult.samples,
          ghost: state.lastGhostSamples ?? [],
          colors: readThemeColors(),
        });
      }
    }, 150);
  });

  // install prompt
  let deferredPrompt;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    const btn = $('#install-btn');
    btn.hidden = false;
    btn.addEventListener('click', async () => {
      btn.hidden = true;
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
    });
  });
}

function syncToggles() {
  $('#set-sound').setAttribute('aria-checked', String(settings.sound));
  $('#set-focus').setAttribute('aria-checked', String(settings.focus));
  $('#set-ghost').setAttribute('aria-checked', String(settings.ghost));
  $('#set-live').setAttribute('aria-checked', String(settings.liveWpm));

  el.ghostBtn.setAttribute('aria-pressed', String(settings.ghost));
  el.ghostBtn.textContent = settings.ghost ? '👻 ghost on' : '👻 ghost off';
  el.focusBtn.setAttribute('aria-pressed', String(settings.focus));
  el.focusBtn.textContent = settings.focus ? '🎧 focus on' : '🎧 focus off';
  document.body.classList.toggle('focus-mode', settings.focus);
}

/* -------------------------------------------------------------------- boot */

function boot() {
  migrateLegacy();
  history = loadHistory();

  applyTheme(settings.theme);
  syncToggles();
  buildValueButtons();
  syncConfigUi();

  // Restore the last mode/length the user picked.
  state.mode = settings.mode ?? 'time';
  state.amount = settings.amount ?? 30;
  state.caseMode = settings.caseMode ?? 'lower';
  state.punct = Boolean(settings.punct);
  state.numbers = Boolean(settings.numbers);
  buildValueButtons();
  syncConfigUi();

  wire();
  renderHistory();
  resetTest();

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

boot();
