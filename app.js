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

import { createPicker } from './lib/picker.js';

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
import { Sfx, SOUND_PACKS } from './lib/audio.js';
import { shareResult } from './lib/share.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

/**
 * Bind a listener, but never let one missing element take the whole app down.
 *
 * A single null lookup used to abort the rest of the wiring, so every control
 * declared after it went dead: no dialogs, no sound picker, no help. A missing
 * node should cost exactly one feature — loudly, in the console.
 */
function on(target, type, handler, opts) {
  const node = typeof target === 'string' ? $(target) : target;
  if (!node) {
    console.warn(`[arutypes] cannot bind "${type}": no element for`, target);
    return null;
  }
  node.addEventListener(type, handler, opts);
  return node;
}

const KEYBOARD_ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const MAX_EXTRA = 10;

/* ------------------------------------------------------------------- state */

const settings = loadSettings();
const sfx = new Sfx();
sfx.setEnabled(settings.sound);
// store the resolved pack id so an unknown/removed id cannot linger
settings.soundPack = sfx.setPack(settings.soundPack);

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
  scrollY: 0,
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
  // the fixed, clipping window the words scroll inside
  wordsBox: $('#words-box'),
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
  viewTest: $('#test-panel'),
  viewResults: $('#results'),
  backBtn: $('#back-btn'),
  config: $('#config'),
  pbBadge: $('#pb-badge'),
  rank: $('#rank'),
  modeHelp: $('#mode-help'),
  ghostBtn: $('#ghost-btn'),
  focusBtn: $('#focus-btn'),
  themeSelect: $('#theme-select'),
  themeSelect2: $('#theme-select-2'),
  packSelect: $('#set-pack'),
  packPreview: $('#pack-preview'),
  packHint: $('#pack-hint'),
  verdict: $('#r-verdict'),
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

/* ------------------------------------------------------------ view router */

const VIEW_HASH = { test: '#/', results: '#/results' };
let booting = true;

function currentView() {
  return window.location.hash === VIEW_HASH.results ? 'results' : 'test';
}

/**
 * The typing view and the results view are separate screens, not sections of
 * one page. They are display-swapped and mirrored into the URL, so the browser
 * back button behaves.
 */
function showView(name, { push = true } = {}) {
  if (name === 'results' && !state.lastResult) name = 'test';

  el.viewTest.hidden = name !== 'test';
  el.viewResults.hidden = name !== 'results';
  document.body.dataset.view = name;

  const node = name === 'results' ? el.viewResults : el.viewTest;
  node.classList.remove('enter');
  void node.offsetWidth; // restart the entrance animation
  node.classList.add('enter');

  if (push && !booting && window.location.hash !== VIEW_HASH[name]) {
    window.history.pushState({ view: name }, '', VIEW_HASH[name]);
  }

  window.scrollTo({ top: 0, behavior: 'auto' });
  syncFocusUi(); // the hint belongs to the test view only

  if (name === 'test') {
    measureLines();
    updateCaret();
    if (!document.querySelector('dialog[open]')) el.capture.focus({ preventScroll: true });
  } else {
    el.capture.blur();
  }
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

function makeWords(count, continueFrom = null) {
  const pool = state.drillPool ?? CORPUS;
  return buildWords(count, {
    punct: state.drillPool ? false : state.punct,
    numbers: state.drillPool ? false : state.numbers,
    caseMode: state.drillPool ? 'lower' : state.caseMode,
    pool,
    continueFrom,
  });
}

/**
 * Keep enough words queued that the field can never run dry.
 *
 * This used to bail out for drills and for non-time modes, and was only called
 * when a space was typed. A fast typist (or anyone on a drill) could reach the
 * end of the queue: currentWord()/currentEl() then returned undefined, typing
 * silently stopped and the timer ran down on a frozen field. Words mode is the
 * only mode that is *meant* to end on a word count, so it is the only bail-out.
 */
function ensureBuffer() {
  if (state.mode === 'words') return;
  if (state.words.length - state.wordIdx > 30) return;
  // Continue the paragraph rather than starting a fresh one at the seam.
  appendWords(makeWords(state.bufferSize, state.words[state.words.length - 1] ?? null));
  measureLines();
}

function measureLines() {
  const style = getComputedStyle(el.words);
  state.lineHeight = parseFloat(style.lineHeight) || 0;
  state.firstTop = state.wordEls[0] ? state.wordEls[0].offsetTop : 0;
}

/* ------------------------------------------------------------------- setup */

/**
 * Offline support belongs to the deployed site, not to preview or dev hosts.
 *
 * A service worker in front of a page that is still being edited is exactly how
 * you end up serving a new index.html together with yesterday's app.js. On
 * those hosts the worker is not registered, and any old one is unregistered.
 */
const PREVIEW_HOST = /(^|\.)e2b\.app$/;

function setupServiceWorker() {
  if (!('serviceWorker' in navigator) || window.location.protocol === 'file:') return;

  const host = window.location.hostname;
  const isDev =
    host === 'localhost' || host === '127.0.0.1' || host === '' || PREVIEW_HOST.test(host);

  if (isDev) {
    Promise.resolve(navigator.serviceWorker.getRegistrations?.())
      .then((regs) => (regs ?? []).forEach((reg) => reg.unregister()))
      .catch(() => {});
    return;
  }

  // A worker was already in charge, so a new one taking over means this page
  // was loaded with the previous build. Reload once so the document and the
  // script always come from the same version.
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    window.location.reload();
  });

  navigator.serviceWorker
    // updateViaCache: never let the worker script itself come from HTTP cache
    .register('./sw.js', { updateViaCache: 'none' })
    .then((reg) => reg.update())
    .catch(() => {}); // blocked or offline; the app still works
}

/** The dropdowns we draw ourselves, built once in boot(). */
const pickers = { theme: [], pack: null };

const THEMES = [
  { value: 'neon', label: 'Neon Synth', note: 'cyan on deep violet' },
  { value: 'hacker', label: 'Terminal Hacker', note: 'green on black' },
  { value: 'sunset', label: 'Cyber Sunset', note: 'amber on plum' },
  { value: 'dracula', label: 'Dracula', note: 'lilac on charcoal' },
  { value: 'ocean', label: 'Deep Ocean', note: 'aqua on midnight' },
  { value: 'paper', label: 'Paper', note: 'blue ink on warm white' },
];

/** Point every theme dropdown at the same value without re-firing changes. */
function syncThemePickers(name) {
  for (const picker of pickers.theme) picker.setValue(name);
}

/** Keep the settings hint honest about what is currently audible. */
function updatePackHint() {
  if (!el.packHint) return;
  const pack = SOUND_PACKS.find((p) => p.id === sfx.packId) ?? SOUND_PACKS[0];
  el.packHint.textContent = `${pack.label} — ${pack.hint}${settings.sound ? '' : ' · sound is off'}`;
  if (pickers.pack) pickers.pack.setValue(sfx.packId);
}

function applyTheme(name) {
  document.documentElement.dataset.theme = name;
  settings.theme = name;
  saveSettings(settings);
  syncThemePickers(name);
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
    b.className = 'opt';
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
  $$('#case-select .opt').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.case === state.caseMode)));
  $$('#mode-select .opt').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode)));
  $('#mod-select [data-mod="punct"]').setAttribute('aria-pressed', String(state.punct));
  $('#mod-select [data-mod="numbers"]').setAttribute('aria-pressed', String(state.numbers));
  $$('#value-select .opt').forEach((b) =>
    b.setAttribute('aria-pressed', String(Number(b.dataset.value) === state.amount)));
  // drill is a mode you enter and leave, so it has to look like one
  const drill = $('#drill-btn');
  if (drill) {
    drill.setAttribute('aria-pressed', String(Boolean(state.drillPool)));
    drill.title = state.drillPool
      ? 'Drilling the keys you miss — click again for normal words'
      : 'Build a test from the keys you miss most';
  }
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
  state.words = [];
  state.wordEls = [];
  state.keyBuffer = {};
  state.scrollY = 0;

  el.words.querySelectorAll('.word').forEach((w) => w.remove());
  el.words.style.transform = 'translateY(0px)';

  const count = state.drillPool
    ? Math.min(60, Math.max(30, state.amount * 2))
    : state.mode === 'words'
      ? state.amount
      : 50;
  appendWords(makeWords(count));

  showView('test');
  el.config.style.opacity = '1';
  el.pbBadge.classList.remove('show');
  updateModeHelp();
  el.liveWpm.hidden = true; // revealed by startTest()
  el.liveAcc.hidden = true;
  el.liveGhost.hidden = true;
  el.race.classList.remove('on');
  el.caps.style.opacity = '0';
  document.body.classList.remove('typing', 'blurred');

  state.ghost =
    settings.ghost && !state.drillPool ? bestFor(history, currentConfigKey()) : { wpm: 0 };
  if (!state.ghost?.curve?.length) state.ghost = null;

  updateHud();
  updateModeHelp();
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
  // Always set: focus mode can be toggled on and off mid-run.
  document.body.classList.add('typing');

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

  ensureBuffer();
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
    el.race.classList.remove('on');
    el.liveGhost.hidden = true;
    return;
  }
  const ghostChars = ghostProgress(state.ghost.curve, elapsedSec) ?? 0;
  const total = Math.max(state.ghost.curve[state.ghost.curve.length - 1], 1);
  const mine = Math.min(100, (state.stats.correct / total) * 100);
  const theirs = Math.min(100, (ghostChars / total) * 100);

  el.race.classList.add('on');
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
  showView('results');
}

/* ------------------------------------------------------------------- input */

function typeChar(ch) {
  if (state.isFinished) return;
  if (!state.isActive) startTest();

  const word = currentWord();
  const node = currentEl();
  if (!word || !node) {
    // Never leave the field dead: top up and retry on the next keystroke.
    ensureBuffer();
    return;
  }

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
  if (settings.sound) sfx.key('space');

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

  /*
   * Scroll by measuring the row the caret is actually on.
   *
   * The old code multiplied a reset-time `lineHeight` by a row index derived
   * from `offsetTop`. Every extra line added another chance for that rounding
   * to disagree with the real layout, and once the queue grew (or the font
   * swapped) whole rows landed between clip boundaries and overlapped each
   * other. `offsetTop` and `offsetHeight` come from the same layout pass, so
   * the shift can never drift: the active row is always the second of three.
   */
  const rowH = node.offsetHeight || state.lineHeight || 0;
  const rowTop = node.offsetTop || 0;
  /*
   * Measure the *window*, not the moving text.
   *
   * #words is the element that gets translated, so asking it how tall it is
   * describes the whole paragraph, not the three rows you can see. The window
   * is the separate .words-box, which never moves. (Without the box, fall back
   * to three rows so an old cached index.html still scrolls correctly.)
   */
  const viewport = el.wordsBox?.clientHeight || 0;
  const rows = rowH
    ? Math.max(1, Math.round((viewport || rowH * 3) / rowH))
    : 3;
  const keepRow = Math.max(0, Math.floor((rows - 1) / 2));
  const shift = rowH ? Math.max(0, rowTop - keepRow * rowH) : 0;
  if (shift !== state.scrollY) {
    state.scrollY = shift;
    // Only #words moves. .words-box stays put, so the words can never ride up
    // over the timer and the options above them.
    el.words.style.transform = `translateY(${-shift}px)`;
  }
}

/* -------------------------------------------------------------- key events */

/**
 * One keystroke can arrive twice.
 *
 * A desktop browser sends `keydown` only — the handler preventDefaults it, so
 * no `input` event follows. Android is not so tidy: Gboard sends `keydown` for
 * the key *and* an `input` event for the same character, and because the input
 * is a real field it also autocapitalises and autocorrects whole words. That
 * produced exactly what the phone screenshot showed: every word drawn twice,
 * the second copy in red and capitalised.
 *
 * So: whichever path arrives first keeps the keystroke, the other is dropped,
 * and a chunk longer than one character is treated as the keyboard talking
 * rather than the typist, and ignored.
 */
const lastKey = { ch: '', at: 0 };
const KEY_ECHO_MS = 400;

function insertChar(ch) {
  if (ch === ' ') typeSpace();
  else typeChar(ch);
  lastKey.ch = ch;
  lastKey.at = Date.now();
}

function onKeydown(e) {
  if (document.querySelector('dialog[open]')) return;

  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    resetTest();
    return;
  }
  if (e.key === 'Tab') {
    if (e.shiftKey) return; // shift+tab is how you leave the field
    e.preventDefault();
    resetTest();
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
    insertChar(' ');
    return;
  }
  if (e.key.length === 1) {
    e.preventDefault();
    insertChar(e.key);
  }
}

/** Mobile / IME path: the virtual keyboard often skips keydown entirely. */
function onCaptureInput(event) {
  const value = el.capture.value;
  el.capture.value = '';
  if (!value) return;
  // Mid-composition the field holds a draft the keyboard is still rewriting.
  if (event?.isComposing) return;
  // More than one character can only be a corrected word, not a keystroke.
  if (value.length > 1) return;

  // The same key already landed through keydown: count it once.
  if (lastKey.ch && lastKey.ch.toLowerCase() === value.toLowerCase() && Date.now() - lastKey.at < KEY_ECHO_MS) {
    lastKey.ch = '';
    return;
  }

  lastKey.ch = '';
  if (value === ' ') typeSpace();
  else typeChar(value);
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
  // the badge already says "personal best"; this line is the comparison
  $('#r-wpm-sub').textContent = previous.wpm ? `best ${previous.wpm} wpm` : 'first at these settings';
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

  // one sentence that says what the number means, instead of leaving the
  // reader to compare a column of figures themselves
  const prev = Number(previous?.wpm) || 0;
  const done = history.filter((h) => Number.isFinite(h.wpm));
  const avg = done.length ? Math.round(done.reduce((sum, h) => sum + h.wpm, 0) / done.length) : r.wpm;
  const delta = r.wpm - avg;
  let verdict;
  if (isPB && prev > 0) {
    verdict = `a personal best — ${r.wpm - prev} wpm faster than your last best at these settings`;
  } else if (isPB) {
    verdict = 'first run at these settings — that is the number to beat from now on';
  } else if (prev > 0) {
    verdict = `${Math.max(0, prev - r.wpm)} wpm off your best of ${prev} at these settings`;
  } else if (delta === 0) {
    verdict = `right on your average of ${avg} wpm`;
  } else {
    verdict = `${Math.abs(delta)} wpm ${delta > 0 ? 'over' : 'under'} your average of ${avg}`;
  }
  if (el.verdict) el.verdict.textContent = verdict;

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

/**
 * Enter the drill — or, with `toggle`, leave it again.
 *
 * Drill used to be a one-way door: the only way back to ordinary words was to
 * reload or change a setting. The button now means the same thing in both
 * directions, which is what a button that lights up should do.
 */
/**
 * Leave the drill, whatever asked for it — the button, a case change, or a
 * punctuation toggle. It puts the test back the way the drill interrupted it,
 * so no route out leaves you in a drill-length word test with time buttons.
 */
function clearDrill() {
  if (!state.drillPool) return false;
  state.drillPool = null;
  if (state.preDrill) {
    state.mode = state.preDrill.mode;
    state.amount = state.preDrill.amount;
    state.preDrill = null;
  }
  buildValueButtons();
  return true;
}

function startDrill({ toggle = false } = {}) {
  if (toggle && state.drillPool) {
    clearDrill();
    syncConfigUi();
    resetTest();
    flash('back to normal words');
    return;
  }

  const { words } = drillWords(loadKeyStats());
  if (!words.length) {
    flash('type a few tests first to build key data');
    return;
  }
  // snapshot the test we are interrupting — but only when not already drilling,
  // so re-entering never overwrites it with the drill's own settings
  if (!state.drillPool) state.preDrill = { mode: state.mode, amount: state.amount };
  state.drillPool = words.length >= 8 ? words : [...words, ...CORPUS];
  state.mode = 'words';
  state.amount = 25;
  $('#stats-dialog').close();
  buildValueButtons();   // the length row has to match the mode the drill uses
  syncConfigUi();
  resetTest();
  flash('drill mode — click drill again to leave');
}

/**
 * One plain-language line saying what the non-obvious modes are currently doing.
 * Ghost and drill are the two things people ask about, so they explain
 * themselves in the interface rather than in a doc somewhere.
 */
function updateModeHelp() {
  if (!el.modeHelp) return;
  const bits = [];

  if (state.drillPool) {
    bits.push(
      '<b>drill</b>: built from the keys you miss most — not scored against your best · click drill again to leave',
    );
  }

  // Drills never race a ghost, so do not promise one there.
  if (settings.ghost && !state.drillPool) {
    bits.push(
      state.ghost
        ? `<b>ghost</b>: your best run here (${state.ghost.wpm} wpm) racing you live`
        : '<b>ghost</b>: finish a test to set a best run, then it races you',
    );
  }

  el.modeHelp.innerHTML = bits.join('<br>');
  // Reserve the space instead of removing the box: toggling a mode must not
  // shift the words you are looking at.
  el.modeHelp.style.visibility = bits.length ? 'visible' : 'hidden';
}

function announce(message) {
  el.announce.textContent = message;
}

/**
 * The "click here or press any key to focus" overlay.
 *
 * It used to be decided by a deferred blur callback that guessed where focus
 * had gone. #capture lives outside #test-panel, so the guess said "focus left
 * the panel" and re-added the class *after* the field had already been
 * refocused — the hint then sat over the words while typing worked perfectly,
 * and nothing ever cleared it. So: never infer. Recompute from the truth.
 */
function fieldFocused() {
  const active = document.activeElement;
  return active === el.capture || (active && active.id === 'capture');
}

function syncFocusUi() {
  const dialogOpen = Boolean(document.querySelector('dialog[open]'));
  const shouldShow =
    !dialogOpen &&
    !el.viewTest.hidden &&
    !state.isActive &&
    !state.isFinished &&
    !fieldFocused();
  document.body.classList.toggle('blurred', shouldShow);
  return shouldShow;
}

function wire() {
  // capture
  on(el.capture, 'keydown', onKeydown);
  on(el.capture, 'input', onCaptureInput);
  // A composition that ends without a plain input event still has to be flushed,
  // and its draft must never be typed as if the user had pressed those keys.
  on(el.capture, 'compositionend', () => onCaptureInput());
  on(el.capture, 'focus', () => syncFocusUi());
  on(el.capture, 'blur', () => {
    // Defer one tick so the new focus target is known, then decide from the
    // real state instead of assuming focus went somewhere it did not.
    setTimeout(() => {
      if (document.querySelector('dialog[open]')) return;

      const active = document.activeElement;
      const lost = !active || active === document.body || active === document.documentElement;

      // Mid-run the field owns the keyboard: take focus back rather than
      // stopping the test under a "click here to focus" overlay.
      if (state.isActive && lost) {
        el.capture.focus({ preventScroll: true });
        return;
      }
      syncFocusUi();
    }, 0);
  });

  // Anything that changes what the field should be doing re-checks the hint:
  // starting, finishing, leaving for the results page, or returning to the tab.
  window.addEventListener('focus', () => syncFocusUi());
  document.addEventListener('visibilitychange', () => syncFocusUi());

  let reMeasure = 0;
  const scheduleMeasure = () => {
    cancelAnimationFrame(reMeasure);
    reMeasure = requestAnimationFrame(() => {
      measureLines();
      updateCaret();
    });
  };
  window.addEventListener('resize', scheduleMeasure);
  window.addEventListener('orientationchange', scheduleMeasure);
  if (document.fonts?.ready) document.fonts.ready.then(scheduleMeasure);
  if ('ResizeObserver' in window) new window.ResizeObserver(scheduleMeasure).observe(el.words);

  window.addEventListener('popstate', (e) => {
    // Trust the entry's own state first: forward/back can be mid-flight in some
    // browsers when the event fires.
    const v = e.state && e.state.view;
    showView(v === 'results' || v === 'test' ? v : currentView(), { push: false });
  });
  window.addEventListener('hashchange', () => showView(currentView(), { push: false }));
  on(el.viewTest, 'mousedown', (e) => {
    if (e.target.closest('button, select, a, .picker')) return;
    setTimeout(() => el.capture.focus({ preventScroll: true }), 0);
  });
  on($('#focus-overlay'), 'click', () => el.capture.focus({ preventScroll: true }));
  document.addEventListener('keydown', (e) => {
    // Keep the hidden input focused so keystrokes always land.
    if (document.querySelector('dialog[open]')) return;
    // The capture handler already dealt with this one (this event is bubbling).
    if (e.defaultPrevented) return;
    // A keystroke proves the keyboard is here: drop the hint immediately.
    if (document.body.classList.contains('blurred')) syncFocusUi();

    // An open dropdown is navigating itself; leave its keys alone.
    const openMenu = document.querySelector('.picker[data-open="true"]');
    if (openMenu && e.target && typeof openMenu.contains === 'function' && openMenu.contains(e.target)) return;
    // A closed dropdown that still has focus must not turn Tab into "restart".
    const inPicker = e.target && typeof e.target.closest === 'function' && e.target.closest('.picker');
    if (inPicker && e.key === 'Tab') return;

    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      resetTest();
      return;
    }
    if (e.key === 'Tab') {
      if (e.shiftKey) return;
      const t = e.target?.tagName;
      if (t !== 'SELECT' && t !== 'TEXTAREA' && t !== 'INPUT') {
        e.preventDefault();
        resetTest();
      }
      return;
    }
    if (e.key === 'Escape') {
      if (currentView() === 'results') {
        e.preventDefault();
        showView('test');
      }
      return;
    }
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
  on($('#case-select'), 'click', (e) => {
    const btn = e.target.closest('[data-case]');
    if (!btn) return;
    state.caseMode = btn.dataset.case;
    clearDrill();
    persistConfig();
    syncConfigUi();
    resetTest();
  });
  on($('#mode-select'), 'click', (e) => {
    const btn = e.target.closest('[data-mode]');
    if (!btn) return;
    state.mode = btn.dataset.mode;
    state.amount = MODES[state.mode][1];
    // an explicit mode choice is not "leaving a drill": honour the click
    state.drillPool = null;
    state.preDrill = null;
    persistConfig();
    buildValueButtons();
    syncConfigUi();
    resetTest();
  });
  on($('#mod-select'), 'click', (e) => {
    const btn = e.target.closest('[data-mod]');
    if (!btn) return;
    const which = btn.dataset.mod;
    if (which === 'punct') state.punct = !state.punct;
    else state.numbers = !state.numbers;
    clearDrill();
    persistConfig();
    syncConfigUi();
    resetTest();
  });

  on($('#restart-btn'), 'click', () => resetTest());
  on($('#next-btn'), 'click', () => resetTest());
  on($('#drill-btn'), 'click', () => startDrill({ toggle: true }));
  on($('#start-drill'), 'click', () => startDrill()); // the stats dialog always starts one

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
    if (!state.isFinished) el.capture.focus({ preventScroll: true });
  };
  on(el.ghostBtn, 'click', toggleGhost);
  on(el.focusBtn, 'click', toggleFocus);
  on($('#back-btn'), 'click', () => resetTest());
  on($('#set-sound'), 'click', () => {
    settings.sound = !settings.sound;
    sfx.setEnabled(settings.sound);
    saveSettings(settings);
    syncToggles();
    if (settings.sound) sfx.key();
    updatePackHint();
  });
  on($('#set-live'), 'click', () => {
    settings.liveWpm = !settings.liveWpm;
    saveSettings(settings);
    syncToggles();
    el.liveWpm.hidden = !settings.liveWpm || !state.isActive;
    el.liveAcc.hidden = !settings.liveWpm || !state.isActive;
  });

  // Themes: the same list in the footer and in settings, both drawn by us, so a
  // native white popup can never punch through the dark UI again.
  for (const host of [el.themeSelect, el.themeSelect2]) {
    if (!host) continue;
    pickers.theme.push(
      createPicker(host, {
        items: THEMES,
        value: settings.theme,
        label: 'Theme',
        onChange: (value) => {
          applyTheme(value);
          // picking in the footer means you are on the typing page: hand the
          // keyboard back so the next keystroke types instead of navigating
          if (!host.closest('dialog')) el.capture?.focus({ preventScroll: true });
        },
      }),
    );
  }

  // sound packs: built from the engine's own list, so they cannot drift apart
  if (el.packSelect) {
    pickers.pack = createPicker(el.packSelect, {
      items: SOUND_PACKS.map((pack) => ({ value: pack.id, label: pack.label, note: pack.hint })),
      value: sfx.packId,
      label: 'Keystroke sound pack',
      onChange: (value) => {
        settings.soundPack = sfx.setPack(value);
        saveSettings(settings);
        updatePackHint();
        sfx.preview();
      },
    });
  }
  on(el.packPreview, 'click', () => sfx.preview());

  // dialogs
  on($('#open-stats'), 'click', () => {
    renderDashboard();
    $('#stats-dialog').showModal();
  });
  on($('#open-settings'), 'click', () => {
    updatePackHint();
    $('#settings-dialog').showModal();
  });
  on($('#open-help'), 'click', () => $('#help-dialog').showModal());
  $$('dialog').forEach((d) => {
    d.addEventListener('click', (e) => {
      if (e.target === d) d.close();
      if (e.target.closest('[data-close]')) d.close();
    });
    d.addEventListener('close', () => {
      el.capture.focus({ preventScroll: true });
    });
  });

  on($('#clear-history'), 'click', () => {
    if (!confirm('Delete all runs, personal bests and ghost data?')) return;
    history = clearHistory();
    renderDashboard();
    renderHistory();
    flash('history cleared');
  });
  on($('#clear-keys'), 'click', () => {
    if (!confirm('Delete the per-key accuracy data used for drills?')) return;
    clearKeyStats();
    renderDashboard();
    flash('key data cleared');
  });

  on($('#share-btn'), 'click', async () => {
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
  $('#set-live').setAttribute('aria-checked', String(settings.liveWpm));

  // ghost/focus live on the typing screen only — one place per setting
  el.ghostBtn.setAttribute('aria-pressed', String(settings.ghost));
  el.ghostBtn.setAttribute('aria-label', `Ghost race ${settings.ghost ? 'on' : 'off'}`);
  el.focusBtn.setAttribute('aria-pressed', String(settings.focus));
  el.focusBtn.setAttribute('aria-label', `Focus mode ${settings.focus ? 'on' : 'off'}`);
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

  updatePackHint();
  showView(currentView(), { push: false });
  booting = false;

  setupServiceWorker();
}

boot();
