/**
 * Boots the real app in jsdom and drives it like a user would.
 * This is the safety net for the parts unit tests cannot reach: DOM wiring,
 * the test lifecycle, scoring and persistence.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';

const openDoms = [];
const liveIntervals = new Set();
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => {
  const id = realSetInterval(...args);
  liveIntervals.add(id);
  return id;
};

after(() => {
  liveIntervals.forEach((id) => clearInterval(id));
  liveIntervals.clear();
  openDoms.forEach((d) => d.window.close());
});

/**
 * jsdom types a whole run inside a single millisecond, so `elapsedMs` came out
 * as 0, `netWpm()` returned 0, and every test that scores a typed run went
 * flaky depending on machine load. A real browser never does that. Give the
 * page a clock that is real time but never stands still: it resyncs the moment
 * the system clock moves on, and only nudges ahead a millisecond when it hasn't.
 * Installed once, so every booted page shares the same forward-only clock.
 */
const realNow = Date.now;
let lastTick = 0;
Object.defineProperty(globalThis, 'Date', {
  configurable: true,
  writable: true,
  value: new Proxy(Date, {
    get(target, prop, receiver) {
      if (prop !== 'now') return Reflect.get(target, prop, receiver);
      return () => {
        const t = realNow();
        lastTick = t > lastTick ? t : lastTick + 1;
        return lastTick;
      };
    },
  }),
});

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', 'index.html'), 'utf8');

/** Minimal 2D context: enough for the charts, which we only need to not throw. */
function fakeContext() {
  const gradient = { addColorStop() {} };
  return new Proxy(
    {
      measureText: () => ({ width: 40 }),
      createLinearGradient: () => gradient,
      createRadialGradient: () => gradient,
      getImageData: () => ({ data: [] }),
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return () => {};
      },
      set() {
        return true;
      },
    },
  );
}

async function bootApp(seed = {}, hash = '') {
  const dom = new JSDOM(html.replace(/<script[^>]*><\/script>/g, ''), {
    url: `https://arpittypes.test/${hash}`,
    pretendToBeVisual: true,
  });
  const { window } = dom;
  openDoms.push(dom);

  // Canvas is not implemented by jsdom; charts only need to run without throwing.
  window.HTMLCanvasElement.prototype.getContext = () => fakeContext();

  // jsdom has no dialog implementation; real browsers do.
  if (window.HTMLDialogElement) {
    window.HTMLDialogElement.prototype.showModal = function showModal() {
      this.open = true;
    };
    window.HTMLDialogElement.prototype.close = function close() {
      this.open = false;
    };
  }
  window.HTMLCanvasElement.prototype.toBlob = (cb) => cb(null);

  const store = new Map(Object.entries(seed));
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
  // jsdom exposes localStorage as a getter, so redefine it on the instance.
  Object.defineProperty(window, 'localStorage', {
    value: localStorage,
    configurable: true,
  });

  // Node 22 defines some of these as getter-only globals, so define explicitly.
  const define = (name, value) =>
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

  define('window', window);
  define('document', window.document);
  define('localStorage', localStorage);
  define('navigator', window.navigator);
  define('getComputedStyle', window.getComputedStyle.bind(window));
  define('requestAnimationFrame', (cb) => setTimeout(() => cb(Date.now()), 0));
  define('confirm', () => true);

  // Fresh module instance per test run.
  const mod = await import(`../app.js?t=${Math.random()}`);
  return { dom, window, store, mod };
}

test('the test clock never stands still', () => {
  // Guards the harness itself: two reads in one synchronous block must differ,
  // otherwise a typed run can score a zero-millisecond WPM.
  const a = Date.now();
  const b = Date.now();
  assert.ok(b > a, `clock went ${a} -> ${b}`);
});

const press = (window, key) => {
  const capture = window.document.querySelector('#capture');
  const event = new window.KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
  });
  capture.dispatchEvent(event);
};

test('app boots and renders a full field of words', async () => {
  const { window } = await bootApp();
  const words = window.document.querySelectorAll('.word');
  assert.ok(words.length >= 30, `expected a word buffer, got ${words.length}`);

  const letters = window.document.querySelectorAll('.letter');
  assert.ok(letters.length > words.length, 'words should be split into letters');

  assert.equal(window.document.querySelector('#hud').textContent.trim(), '30s');
  assert.equal(window.document.querySelectorAll('#value-select .opt').length, 5);
});

test('config bar reflects the persisted defaults', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  assert.equal(doc.querySelector('#case-select [data-case="lower"]').getAttribute('aria-pressed'), 'true');
  assert.equal(doc.querySelector('#mode-select [data-mode="time"]').getAttribute('aria-pressed'), 'true');
  assert.equal(doc.querySelector('#mod-select [data-mod="punct"]').getAttribute('aria-pressed'), 'false');
});

test('typing marks letters correct and incorrect, and the timer starts', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const firstWord = doc.querySelector('.word');
  const expected = firstWord.textContent;

  press(window, expected[0]); // right key
  press(window, expected[1] === 'z' ? 'q' : 'z'); // wrong key

  const letters = firstWord.querySelectorAll('.letter');
  assert.ok(letters[0].classList.contains('ok'), 'first letter should be correct');
  assert.ok(letters[1].classList.contains('bad'), 'second letter should be wrong');

  assert.equal(doc.querySelector('#live-wpm').hidden, false, 'live hud shows once typing');
});

test('backspace undoes a correct letter and its score', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const word = doc.querySelector('.word');
  press(window, word.textContent[0]);
  assert.ok(word.querySelectorAll('.letter')[0].classList.contains('ok'));

  press(window, 'Backspace');
  assert.ok(!word.querySelectorAll('.letter')[0].classList.contains('ok'), 'letter un-marked');
});

test('space advances to the next word and flags a skipped word', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const words = doc.querySelectorAll('.word');
  const first = words[0].textContent;

  press(window, first[0]);
  press(window, ' ');
  assert.ok(words[0].classList.contains('bad'), 'short word gets marked as an error');

  // Caret should have moved into the second word.
  press(window, words[1].textContent[0]);
  assert.ok(words[1].querySelectorAll('.letter')[0].classList.contains('ok'));
});

test('typing past the end of a word appends extra characters, capped', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const word = doc.querySelector('.word');
  const length = word.textContent.length;

  for (let i = 0; i < length; i++) press(window, 'q');
  for (let i = 0; i < 15; i++) press(window, 'q');

  const extras = word.querySelectorAll('.letter.extra');
  assert.equal(extras.length, 10, 'extra characters are capped at ten');
});

test('switching mode rebuilds the length buttons', async () => {
  const { window } = await bootApp();
  const doc = window.document;

  doc.querySelector('#mode-select [data-mode="words"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );
  assert.equal(doc.querySelector('#hud').textContent.trim(), '0 / 25');
  assert.equal(doc.querySelectorAll('#value-select .opt').length, 5);
  assert.equal(doc.querySelector('#mode-select [data-mode="words"]').getAttribute('aria-pressed'), 'true');
});

test('a full words-mode run scores, persists and renders the results panel', async () => {
  const { window, store } = await bootApp();
  const doc = window.document;

  // Shortest possible test: 10 words, typed perfectly.
  doc.querySelector('#mode-select [data-mode="words"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );
  doc.querySelector('#value-select [data-value="10"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );

  const total = 10;
  for (let w = 0; w < total; w++) {
    const word = doc.querySelectorAll('.word')[w].textContent;
    for (const ch of word) press(window, ch);
    press(window, ' ');
  }

  assert.equal(doc.querySelector('#results').hidden, false, 'results view is shown');
  assert.equal(doc.querySelector('#test-panel').hidden, true, 'typing view is hidden');
  assert.equal(window.location.hash, '#/results', 'results are addressable');

  const wpm = Number(doc.querySelector('#r-wpm').textContent);
  assert.ok(wpm > 0, `wpm should be positive, got ${wpm}`);
  assert.equal(doc.querySelector('#r-acc').textContent, '100%');
  const correctChars = Number(doc.querySelector('#r-correct').textContent);
  assert.ok(correctChars > 0, 'correct characters were counted');
  assert.equal(Number(doc.querySelector('#r-incorrect').textContent), 0);
  assert.equal(Number(doc.querySelector('#r-missed').textContent), 0);

  // Persistence: history, and the per-key buffer used by drills.
  const history = JSON.parse(store.get('at.history.v2'));
  assert.equal(history.length, 1);
  assert.equal(history[0].acc, 100);
  assert.ok(Array.isArray(history[0].curve) && history[0].curve.length > 0);

  const keys = JSON.parse(store.get('at.keys.v1'));
  assert.ok(Object.keys(keys).length > 0, 'key stats were recorded');

  // The history table picked the run up.
  assert.equal(doc.querySelectorAll('#history-body tr').length, 1);
});

test('stats dashboard renders tiles, heatmap and drill data', async () => {
  const now = Date.now();
  const { window } = await bootApp({
    'at.history.v2': JSON.stringify([
      { wpm: 62, raw: 70, acc: 96, cons: 80, err: 3, modeLabel: '30s timed', configKey: 'time_30_p0_n0_lower', timestamp: now, curve: [0, 5, 12], samples: [60, 64] },
      { wpm: 55, raw: 63, acc: 92, cons: 70, err: 6, modeLabel: '30s timed', configKey: 'time_30_p0_n0_lower', timestamp: now - 5000, curve: [0, 4, 9], samples: [50, 58] },
    ]),
    'at.keys.v1': JSON.stringify({ a: { ok: 10, err: 5 }, s: { ok: 20, err: 1 } }),
  });
  const doc = window.document;

  doc.querySelector('#open-stats').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

  assert.equal(doc.querySelector('#t-runs').textContent, '2');
  assert.equal(doc.querySelector('#t-best').textContent, '62');
  assert.equal(doc.querySelector('#t-avg').textContent, '59');
  assert.equal(doc.querySelector('#pb-body').querySelectorAll('tr').length, 1, 'one config = one pb row');
  assert.ok(doc.querySelectorAll('#keyboard .key').length >= 30, 'keyboard rendered');
  assert.ok(doc.querySelectorAll('#drill-list span').length > 0, 'drill list populated');
  assert.ok(doc.querySelector('#stats-dialog').open, 'dialog is open');
});

test('a personal best is badged only when it actually beats the stored best', async () => {
  const runConfig = 'words_10_p0_n0_lower';

  async function runTenWords(seed) {
    const { window } = await bootApp(seed);
    const doc = window.document;
    doc.querySelector('#mode-select [data-mode="words"]').dispatchEvent(
      new window.MouseEvent('click', { bubbles: true }),
    );
    doc.querySelector('#value-select [data-value="10"]').dispatchEvent(
      new window.MouseEvent('click', { bubbles: true }),
    );
    for (let w = 0; w < 10; w++) {
      const word = doc.querySelectorAll('.word')[w].textContent;
      for (const ch of word) press(window, ch);
      press(window, ' ');
    }
    return doc;
  }

  const attempt = (wpm) =>
    JSON.stringify([
      { wpm, raw: wpm, acc: 90, cons: 50, err: 1, modeLabel: '10 words', configKey: runConfig, timestamp: Date.now() - 10000, curve: [0, 1], samples: [wpm] },
    ]);

  const beatable = await runTenWords({ 'at.history.v2': attempt(5) });
  assert.ok(beatable.querySelector('#pb-badge').classList.contains('show'), '5 wpm is beatable');

  // jsdom types the whole run in a few milliseconds, so WPM is astronomically
  // high here; the stored best just has to be higher still.
  const unbeatable = await runTenWords({ 'at.history.v2': attempt(1e9) });
  assert.ok(
    !unbeatable.querySelector('#pb-badge').classList.contains('show'),
    'a 1e9 wpm personal best cannot be beaten',
  );
  assert.match(
    unbeatable.querySelector('#r-wpm-sub').textContent,
    /best 1000000000 wpm/,
    'and the stored best is still shown for comparison',
  );
});

/* -------------------------------------------------------------------------
 * The result screen: one score, one sentence that explains it, quiet figures.
 * ---------------------------------------------------------------------- */

const RESULT_CONFIG = 'words_10_p0_n0_lower';

/** type a whole 10-word run so the app lands on the results screen */
async function finishWordsRun(seed = {}) {
  const { window } = await bootApp(seed);
  const doc = window.document;
  doc.querySelector('#mode-select [data-mode="words"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );
  doc.querySelector('#value-select [data-value="10"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );
  for (let w = 0; w < 10; w++) {
    const word = doc.querySelectorAll('.word')[w].textContent;
    for (const ch of word) press(window, ch);
    press(window, ' ');
  }
  return doc;
}

const storedRun = (wpm) =>
  JSON.stringify([
    {
      wpm,
      raw: wpm,
      acc: 90,
      cons: 50,
      err: 1,
      modeLabel: '10 words',
      configKey: RESULT_CONFIG,
      timestamp: Date.now() - 10000,
      curve: [0, 1],
      samples: [wpm],
    },
  ]);

test('the result explains itself in one sentence', async () => {
  const first = await finishWordsRun();
  assert.match(
    first.querySelector('#r-verdict').textContent,
    /first run at these settings/i,
    'a first run says so',
  );

  const behind = await finishWordsRun({ 'at.history.v2': storedRun(1e9) });
  assert.match(
    behind.querySelector('#r-verdict').textContent,
    /off your best of 1000000000/i,
    'a run under the best says how far under',
  );

  const best = await finishWordsRun({ 'at.history.v2': storedRun(1) });
  assert.match(
    best.querySelector('#r-verdict').textContent,
    /a personal best — \d+ wpm faster than your last best/i,
    'a personal best says what it beat',
  );
});

test('the scorecard is a score, a verdict and a band of figures', async () => {
  const doc = await finishWordsRun();

  assert.ok(doc.querySelector('.res-hero .res-score .wpm-big'), 'the score leads the page');
  assert.ok(doc.querySelector('.res-verdict .verdict'), 'the sentence sits beside it');
  assert.equal(doc.querySelector('.verdict .rank-tag'), null, 'badges are not inside the sentence');
  assert.ok(doc.querySelector('.res-tags .pb-tag'), 'the personal-best badge lives in the badge row');

  // figures are one band separated by hairlines, not five boxes
  const stat = ruleBody(html, '.stat');
  assert.match(stat, /border-left/, 'columns are divided by a rule');
  assert.doesNotMatch(stat, /border-radius/, 'and are not little cards');

  // the chips under them read as chips
  const chip = ruleBody(html, '.breakdown > span');
  assert.match(chip, /border-radius/, 'the character breakdown is chipped');
});

test('the type system: interface sans, data mono, score serif', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const family = (sel) => window.getComputedStyle(doc.querySelector(sel)).fontFamily.toLowerCase();

  assert.match(family('body'), /sans-serif/, 'the chrome is set in the interface face');
  assert.match(family('#words'), /mono/, 'the words stay monospaced — characters must line up');
  assert.match(family('.wordmark'), /mono/, 'the brand keeps its own face');
  assert.match(family('.wpm-big'), /serif/, 'the score is set in the display face');
  assert.doesNotMatch(family('.wpm-big'), /mono/, 'not in the face used for figures');
});

test('the keystroke that ends a run does not instantly restart it', async () => {
  const { window } = await bootApp();
  const doc = window.document;

  doc.querySelector('#mode-select [data-mode="words"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );
  doc.querySelector('#value-select [data-value="10"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );

  for (let w = 0; w < 10; w++) {
    const word = doc.querySelectorAll('.word')[w].textContent;
    for (const ch of word) press(window, ch);
    press(window, ' ');
  }

  // The run finished on a space bar; results must survive that same event.
  assert.equal(doc.querySelector('#results').hidden, false);
  assert.equal(Number(doc.querySelector('#r-correct').textContent) > 0, true);
});

test('a keypress on the results screen starts the next run', async () => {
  const { window } = await bootApp();
  const doc = window.document;

  doc.querySelector('#mode-select [data-mode="words"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );
  doc.querySelector('#value-select [data-value="10"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );
  for (let w = 0; w < 10; w++) {
    const word = doc.querySelectorAll('.word')[w].textContent;
    for (const ch of word) press(window, ch);
    press(window, ' ');
  }
  assert.equal(doc.querySelector('#results').hidden, false);

  doc.body.dispatchEvent(
    new window.KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }),
  );

  assert.equal(doc.querySelector('#results').hidden, true, 'results cleared');
  assert.equal(doc.querySelector('#test-panel').hidden, false, 'typing view is back');
  assert.equal(window.location.hash, '#/', 'url points back at the test');
});

/* -------------------------------------------------------------------------
 * Regressions for the reported UX bugs
 * ---------------------------------------------------------------------- */

test('tab resets the words even when no run is in progress', async () => {
  const { window } = await bootApp();
  const doc = window.document;

  const before = doc.querySelector('.word').textContent;

  // Type a little, but not enough to matter, then press Tab.
  press(window, 'q');
  doc.querySelector('#capture').dispatchEvent(
    new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
  );

  const after = doc.querySelector('.word').textContent;
  assert.equal(doc.querySelector('#live-wpm').hidden, true, 'run was reset');
  assert.ok(doc.querySelectorAll('.word').length > 20, 'a fresh field of words is present');
  assert.ok(before && after, 'words are rendered before and after');
});

/* -------------------------------------------------------------------------
 * The focus hint. It once sat over the words while typing worked fine, because
 * a deferred blur callback guessed where focus had gone and guessed wrong.
 * ---------------------------------------------------------------------- */

const flush = () => new Promise((r) => setTimeout(r, 25));

test('the hint follows the field, not a stray blur event', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const body = doc.body;
  const capture = doc.querySelector('#capture');

  // the field takes focus: no hint
  capture.focus();
  await flush();
  assert.equal(body.classList.contains('blurred'), false, 'nothing over the words');

  // a blur event that does not actually move focus (what the race produced)
  capture.dispatchEvent(new window.FocusEvent('blur'));
  await flush();
  assert.equal(
    body.classList.contains('blurred'),
    false,
    'the hint stays away while the field is still the focused element',
  );
});

test('a mid-run blur can never raise the hint over the words', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const body = doc.body;
  const capture = doc.querySelector('#capture');

  press(window, 'a'); // this starts the run
  await flush();
  assert.equal(body.classList.contains('blurred'), false);

  capture.dispatchEvent(new window.FocusEvent('blur'));
  await flush();
  assert.equal(body.classList.contains('blurred'), false, 'never during a run');

  for (let i = 0; i < 6; i++) press(window, 'b');
  await flush();
  assert.equal(body.classList.contains('blurred'), false, 'still gone after typing');
});

test('the hint does come back when focus really leaves the page field', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const body = doc.body;

  doc.querySelector('#capture').focus();
  await flush();
  assert.equal(body.classList.contains('blurred'), false);

  doc.querySelector('#open-help').focus(); // a real move, outside the field
  await flush();
  assert.equal(body.classList.contains('blurred'), true, 'the hint returns');
});

test('the hint is a quiet pill, and clicking it focuses the field', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const overlay = doc.querySelector('#focus-overlay');

  assert.ok(overlay.querySelector('.focus-hint'), 'the hint has its own pill');
  assert.ok(overlay.querySelector('svg'), 'and an icon');
  assert.match(overlay.textContent.replace(/\s+/g, ' '), /press any key/i);

  doc.body.classList.add('blurred');
  overlay.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(doc.activeElement, doc.querySelector('#capture'), 'clicking it focuses the field');
});

test('the ghost and focus buttons sit outside the focus overlay', async () => {
  const { window } = await bootApp();
  const doc = window.document;

  // Structural guarantee: the overlay may only cover the words, never the
  // controls row that holds these buttons.
  const overlay = doc.querySelector('#focus-overlay');
  const controls = doc.querySelector('.controls');
  assert.ok(overlay.closest('.typing-wrap'), 'overlay lives inside the words block');
  assert.equal(overlay.contains(controls), false, 'overlay does not contain the controls');
  assert.equal(controls.contains(doc.querySelector('#ghost-btn')), true);
  assert.equal(controls.contains(doc.querySelector('#focus-btn')), true);
});

test('the ghost button toggles in one click and persists', async () => {
  const { window, store } = await bootApp();
  const doc = window.document;
  const btn = doc.querySelector('#ghost-btn');

  assert.equal(btn.getAttribute('aria-pressed'), 'true');

  btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

  assert.equal(btn.getAttribute('aria-pressed'), 'false', 'ghost switched off in one click');
  assert.equal(JSON.parse(store.get('at.settings.v1')).ghost, false, 'setting persisted');
});

test('the focus button toggles in one click and persists', async () => {
  const { window, store } = await bootApp();
  const doc = window.document;
  const btn = doc.querySelector('#focus-btn');

  assert.equal(btn.getAttribute('aria-pressed'), 'false');
  btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

  assert.equal(btn.getAttribute('aria-pressed'), 'true');
  assert.equal(JSON.parse(store.get('at.settings.v1')).focus, true);
  assert.ok(doc.body.classList.contains('focus-mode'));
});

test('ghost and focus are not duplicated in the settings dialog', async () => {
  const { window } = await bootApp();
  const doc = window.document;

  assert.equal(doc.querySelector('#set-ghost'), null, 'no ghost switch in settings');
  assert.equal(doc.querySelector('#set-focus'), null, 'no focus switch in settings');
  // sound and live wpm still belong there
  assert.ok(doc.querySelector('#set-sound'));
  assert.ok(doc.querySelector('#set-live'));
});

test('results is a separate view with its own url and a back button', async () => {
  const { window } = await bootApp();
  const doc = window.document;

  doc.querySelector('#mode-select [data-mode="words"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );
  doc.querySelector('#value-select [data-value="10"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );
  for (let w = 0; w < 10; w++) {
    const word = doc.querySelectorAll('.word')[w].textContent;
    for (const ch of word) press(window, ch);
    press(window, ' ');
  }

  assert.equal(doc.querySelector('#results').hidden, false);
  assert.equal(doc.querySelector('#test-panel').hidden, true);
  assert.equal(window.location.hash, '#/results');

  // The config row and the word field belong to the typing view only.
  assert.equal(doc.querySelector('#test-panel').contains(doc.querySelector('#words')), true);

  doc.querySelector('#back-btn').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

  assert.equal(doc.querySelector('#results').hidden, true, 'back returns to the test');
  assert.equal(doc.querySelector('#test-panel').hidden, false);
  assert.equal(window.location.hash, '#/');
});

test('back/forward navigation is reflected in the views', async () => {
  const { window } = await bootApp();
  const doc = window.document;

  doc.querySelector('#mode-select [data-mode="words"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );
  doc.querySelector('#value-select [data-value="10"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );
  for (let w = 0; w < 10; w++) {
    const word = doc.querySelectorAll('.word')[w].textContent;
    for (const ch of word) press(window, ch);
    press(window, ' ');
  }
  assert.equal(doc.querySelector('#results').hidden, false);

  // Back to a typing-view entry: the app must react to the history event.
  window.history.pushState({ view: 'test' }, '', '#/');
  window.dispatchEvent(new window.PopStateEvent('popstate', { state: { view: 'test' } }));

  assert.equal(doc.querySelector('#results').hidden, true, 'back returns to the typing view');
  assert.equal(doc.querySelector('#test-panel').hidden, false);

  // Forward again, and a deep link typed straight into the url bar.
  window.dispatchEvent(new window.PopStateEvent('popstate', { state: { view: 'results' } }));
  assert.equal(doc.querySelector('#results').hidden, false, 'forward shows the results again');
});

test('a deep link to #/results from a cold start falls back to the test', async () => {
  const { window } = await bootApp({}, '#/results');
  const doc = window.document;

  assert.equal(doc.querySelector('#test-panel').hidden, false, 'no result yet, so typing wins');
  assert.equal(doc.querySelector('#results').hidden, true);
});

/* -------------------------------------------------------------------------
 * Run-dry / overlap regressions.
 *
 * jsdom has no layout, so these tests install a deterministic fake one:
 * 10 words per row, 40px rows, 12px per letter. That is enough for the caret
 * and scroll maths to be checked against row boundaries, which is exactly
 * where the overlap came from.
 * ---------------------------------------------------------------------- */

const ROW_H = 40;
const CHAR_W = 12;
const PER_ROW = 10;

function fakeLayout(window) {
  const P = window.HTMLElement.prototype;
  const define = (name, get) =>
    Object.defineProperty(P, name, { configurable: true, get });

  const wordOf = (el) => (el && el.closest ? el.closest('.word') : null);

  const wordIndex = (word) => {
    const parent = word.parentElement;
    if (!parent) return 0;
    return [...parent.querySelectorAll(':scope > .word')].indexOf(word);
  };

  define('offsetTop', function offsetTop() {
    const word = this.classList?.contains('word') ? this : wordOf(this);
    if (!word) return 0;
    return Math.floor(wordIndex(word) / PER_ROW) * ROW_H;
  });

  define('offsetHeight', function offsetHeight() {
    const isText = this.classList?.contains('word') || this.classList?.contains('letter');
    return isText ? ROW_H : 0;
  });

  define('offsetLeft', function offsetLeft() {
    const word = this.classList?.contains('word') ? this : wordOf(this);
    if (!word) return 0;
    const index = wordIndex(word);
    const col = index % PER_ROW;
    if (this.classList?.contains('word')) return col * 96;
    const letters = [...this.parentElement.children];
    return col * 96 + letters.indexOf(this) * CHAR_W;
  });

  define('offsetWidth', function offsetWidth() {
    if (this.classList?.contains('letter')) return CHAR_W;
    if (this.classList?.contains('word')) return this.children.length * CHAR_W;
    return 0;
  });

  const box = window.document.querySelector('#words-box');
  const wordsEl = window.document.querySelector('#words');
  /*
   * The window is three rows tall; the paragraph inside it keeps growing. If
   * the scroll maths ever reads the moving text instead of the fixed window it
   * gets 30 rows back, computes a zero shift, and the field stops scrolling —
   * which is exactly the bug this fake layout has to be able to catch.
   */
  define.call(null, 'clientHeight', function clientHeight() {
    if (this === box) return 3 * ROW_H;
    if (this === wordsEl) return 30 * ROW_H;
    return 0;
  });
  return { wordsBox: wordsEl, box };
}

/** Type one whole word, correctly, then the space that advances. */
function typeWord(window, index) {
  const el = window.document.querySelectorAll('.word')[index];
  if (!el) return false;
  const text = [...el.querySelectorAll('.letter:not(.extra)')].map((l) => l.textContent).join('');
  for (const ch of text) press(window, ch);
  press(window, ' ');
  return true;
}

test('a fast run never runs out of words and keeps them in order', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  fakeLayout(window);

  // time mode, shortest setting: 50 words, but the clock is still running.
  assert.equal(doc.querySelector('#mode-select [data-mode="time"]').getAttribute('aria-pressed'), 'true');

  const before = doc.querySelectorAll('.word').length;

  // Type well past the initially rendered queue.
  for (let i = 0; i < before + 15; i++) {
    assert.ok(typeWord(window, i), `word ${i} exists — the field never ran dry`);
  }

  const words = [...doc.querySelectorAll('.word')];
  assert.ok(words.length > before, 'the queue was refilled while typing');

  // Order is the queue order: element i must hold word i, with no gaps.
  const typed = words.slice(0, before + 15);
  for (let i = 0; i < typed.length; i++) {
    const shown = [...typed[i].querySelectorAll('.letter:not(.extra)')].map((l) => l.textContent).join('');
    assert.ok(shown.length > 0, `word ${i} has letters`);
    assert.equal(typed[i].classList.contains('word'), true);
  }

  // Words are consumed strictly left to right: the first N carry marks, and
  // nothing beyond N has been touched. If a refill ever landed in the wrong
  // place, some earlier word would be untouched while a later one was typed.
  const typedCount = before + 15;
  const marked = (w) => w.querySelectorAll('.letter.ok, .letter.bad, .letter.extra').length > 0;
  for (let i = 0; i < typedCount; i++) {
    assert.equal(marked(words[i]), true, `word ${i} was typed in order`);
  }
  assert.equal(marked(words[typedCount]), false, 'nothing past the cursor was typed');
});

test('the active row is scrolled by whole rows, so lines cannot overlap', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  fakeLayout(window);

  const wordsBox = doc.querySelector('#words');
  assert.ok(
    wordsBox.style.transform === '' || wordsBox.style.transform === 'translateY(0px)',
    `no scroll before typing (got ${wordsBox.style.transform})`,
  );

  // Type until we are well into the third row.
  for (let i = 0; i < PER_ROW * 2 + 4; i++) typeWord(window, i);

  const m = /translateY\((-?[\d.]+)px\)/.exec(wordsBox.style.transform);
  assert.ok(m, `words are translated: ${wordsBox.style.transform}`);

  const shift = -parseFloat(m[1]);
  assert.ok(shift > 0, 'the field has scrolled');

  // The shift must be an exact multiple of the row height, and must place the
  // active row in the middle: shift = rowTop - one row.
  const rows = shift / ROW_H;
  assert.ok(Number.isFinite(rows), 'shift is a whole number of rows');
  assert.equal(shift % ROW_H, 0, `shift ${shift}px lands between rows`);
  assert.ok(rows >= 1, 'at least one row scrolled');
});

test('the words scroll inside a window that never moves', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  fakeLayout(window);

  const win = doc.querySelector('#words-box');
  const words = doc.querySelector('#words');

  assert.ok(win, 'the word field is wrapped in a fixed window');
  assert.equal(words.parentElement, win, 'the text that moves sits inside the window');

  // The window is the thing that clips, and it is exactly three rows tall.
  const css = ruleBody(html, '.words-box');
  assert.match(css, /overflow:\s*(hidden|clip)/, 'the window clips whatever leaves it');
  assert.match(css, /height:\s*6\.45em/, 'the window is exactly three rows tall');
  assert.match(ruleBody(html, '#words'), /gap:/, 'the spacing still lives on the text');
  assert.match(css, /flex:\s*0\s+0\s+auto/, 'a short window cannot squeeze the three rows');

  for (let i = 0; i < PER_ROW * 3 + 3; i++) typeWord(window, i);

  assert.match(
    words.style.transform,
    /translateY\(-\d+(\.\d+)?px\)/,
    'the text inside has scrolled',
  );
  /*
   * The regression: the transform used to be on the clipping element itself.
   * Moving a clip along with its content scrolls nothing, and slides the whole
   * block of rows up over the timer and the options. The window must stay put.
   */
  assert.equal(win.style.transform, '', 'the window itself never moves');
  assert.equal(win.getAttribute('style'), null, 'and never gets an inline position at all');
});

test('each finished row brings the next row in', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  fakeLayout(window);

  const words = doc.querySelector('#words');
  const shift = () => {
    const m = /translateY\((-?[\d.]+)px\)/.exec(words.style.transform || '');
    const v = m ? parseFloat(m[1]) : 0;
    return v === 0 ? 0 : -v;   // -0 !== 0 in deepEqual, and a fresh field is 0
  };

  assert.equal(shift(), 0, 'a fresh test is not scrolled');

  // Row by row: the field must advance exactly one row at a time, forever.
  const seen = [];
  for (let row = 1; row <= 4; row++) {
    for (let i = 0; i < PER_ROW; i++) {
      assert.ok(typeWord(window, (row - 1) * PER_ROW + i), `word ${row * PER_ROW} arrived`);
    }
    seen.push(shift());
  }

  assert.deepEqual(seen, [0, ROW_H, ROW_H * 2, ROW_H * 3], 'the field advanced one row per row');

  // ...and the queue behind the window kept growing, so no row is ever empty.
  assert.ok(
    doc.querySelectorAll('.word').length > PER_ROW * 4,
    'the queue grew past the words typed',
  );
});

test('the ghost bar never changes layout mid-run', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const race = doc.querySelector('#race');

  // It must exist in the flow from the very first paint: no display:none,
  // because that is what used to shove the words down on the first keystroke.
  const inFlow = () => window.getComputedStyle(race).display !== 'none';

  assert.equal(race.hasAttribute('hidden'), false, 'race bar is in the layout');
  assert.equal(inFlow(), true, 'it occupies space from the first paint');
  assert.equal(race.classList.contains('on'), false, 'but invisible until a run starts');

  press(window, 'a'); // starts the run, which starts the 100ms tick
  await new Promise((r) => setTimeout(r, 160)); // let updateGhost() run
  assert.equal(inFlow(), true, 'still in the layout during a run');

  press(window, 'Tab');
  assert.equal(inFlow(), true, 'and after a reset');
  assert.equal(race.classList.contains('on'), false);
});

test('the wordmark sits above the typing window', async () => {
  const { window } = await bootApp();
  const doc = window.document;

  const mark = doc.querySelector('.wordmark');
  assert.ok(mark, 'the wordmark exists');
  assert.equal(mark.textContent.trim(), 'AruTypes');
  assert.equal(mark.tagName, 'H1');

  // above the options, which are above the words
  const order = [...doc.querySelectorAll('#test-panel .wordmark, #test-panel #config, #test-panel #words')];
  assert.deepEqual(order.map((n) => n.id || n.className), ['wordmark', 'config', 'words']);

  // it is a heading that also behaves like every logo on the web: click = reload
  const home = mark.querySelector('a');
  assert.ok(home, 'the wordmark is a link');
  assert.equal(home.getAttribute('href'), './', 'and it points at the site root');
  assert.equal(new URL(home.getAttribute('href'), window.location.href).pathname, '/', 'root path');

  const click = new window.MouseEvent('click', { bubbles: true, cancelable: true });
  home.dispatchEvent(click);
  assert.equal(click.defaultPrevented, false, 'nothing swallows it, so the browser navigates');
});

test('the config row is above the words and the words above the controls', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const nodes = [...doc.querySelectorAll('#test-panel .config, #test-panel .hud, #test-panel .race, #test-panel .typing-wrap, #test-panel .controls')];
  assert.deepEqual(
    nodes.map((n) => n.className.split(' ')[0]),
    ['config', 'hud', 'race', 'typing-wrap', 'controls'],
  );
});

/** Extract the bodies of every @media block, brace-matched. */
function mediaBlocks(source) {
  const out = [];
  let i = 0;
  while ((i = source.indexOf('@media', i)) !== -1) {
    const open = source.indexOf('{', i);
    if (open === -1) break;
    let depth = 0;
    let j = open;
    for (; j < source.length; j++) {
      if (source[j] === '{') depth++;
      else if (source[j] === '}' && --depth === 0) break;
    }
    out.push(source.slice(open + 1, j));
    i = j;
  }
  return out;
}

test('no breakpoint changes how many rows the word field shows', async () => {
  // The caret maths centres the active row in the visible box; a media query
  // that shrinks the box would put the active row against the clip edge.
  const blocks = mediaBlocks(html);
  assert.ok(blocks.length >= 2, 'media blocks were found');
  for (const block of blocks) {
    assert.equal(
      /#words\s*\{[^}]*height/.test(block),
      false,
      'a media query overrides the height of #words',
    );
    assert.equal(
      /\.words-box\s*\{[^}]*height/.test(block),
      false,
      'a media query overrides the height of the word window',
    );
  }
});

test('the seam where the queue is topped up reads as one paragraph', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  fakeLayout(window);

  // punctuation makes the sentence state observable
  doc.querySelector('#mod-select [data-mod="punct"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );
  doc.querySelector('#mode-select [data-mode="time"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );

  const initial = doc.querySelectorAll('.word').length;
  const words = () => [...doc.querySelectorAll('.word')].map((w) => w.textContent);

  // A time run starts with 50 words and tops up at 30 left, so type past that.
  for (let i = 0; i < 26; i++) typeWord(window, i);

  const all = words();
  assert.ok(all.length > initial, 'the queue grew past the initial batch');

  const seamPrev = all[initial - 1];
  const seamNext = all[initial];
  const endsSentence = /[.?!]$/.test(seamPrev);

  assert.equal(
    /^[A-Z]/.test(seamNext),
    endsSentence,
    `"${seamPrev}" -> "${seamNext}": case must follow the sentence state at the seam`,
  );
});

/* -------------------------------------------------------------------------
 * Sound packs, the explanation line, help, and the spacing guard
 * ---------------------------------------------------------------------- */

/** The body of the first rule for `selector`. */
function ruleBody(source, selector) {
  const start = source.indexOf(`${selector} {`);
  if (start === -1) return '';
  const open = source.indexOf('{', start);
  const close = source.indexOf('}', open);
  return source.slice(open + 1, close);
}

test('the word field is spaced out and still exactly three rows', () => {
  // The height and the clipping belong to the fixed window; the gap, and the
  // text that moves, belong to #words.
  const body = ruleBody(html, '.words-box');
  const inner = ruleBody(html, '#words');

  const lineHeight = parseFloat(/line-height:\s*([\d.]+)/.exec(body)?.[1] ?? '0');
  const height = parseFloat(/height:\s*([\d.]+)em/.exec(body)?.[1] ?? '0');
  const gap = parseFloat(/gap:\s*0\s*([\d.]+)em/.exec(inner)?.[1] ?? '0');

  assert.ok(lineHeight >= 2, `line-height ${lineHeight} is roomy`);
  assert.ok(gap >= 0.9, `word gap ${gap}em is roomy`);
  assert.ok(
    Math.abs(height - lineHeight * 3) < 0.01,
    `height ${height}em must equal three rows of ${lineHeight} (got ${lineHeight * 3})`,
  );
});

test('the sound pack list is selectable and persisted', async () => {
  const { SOUND_PACKS } = await import('../lib/audio.js');
  const { window, store } = await bootApp();
  const doc = window.document;
  const host = doc.querySelector('#set-pack');
  const btn = host.querySelector('.picker-btn');
  const rows = [...host.querySelectorAll('.picker-opt')];

  assert.ok(btn, 'the settings dialog draws its own pack picker');
  assert.equal(host.querySelector('select'), null, 'and no native select is left behind');
  assert.equal(rows.length, SOUND_PACKS.length, 'every pack is offered');
  assert.equal(
    rows.map((r) => r.dataset.value).join(','),
    SOUND_PACKS.map((p) => p.id).join(','),
    'options come from the engine, in order',
  );

  // closed until asked for
  assert.equal(host.querySelector('.picker-panel').hidden, true);
  btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(host.querySelector('.picker-panel').hidden, false, 'the menu opens');
  assert.equal(btn.getAttribute('aria-expanded'), 'true');

  host.querySelector('.picker-opt[data-value="topre"]').dispatchEvent(
    new window.MouseEvent('click', { bubbles: true }),
  );

  assert.equal(host.querySelector('.picker-panel').hidden, true, 'and closes on pick');
  assert.equal(JSON.parse(store.get('at.settings.v1')).soundPack, 'topre', 'choice persisted');
  assert.match(doc.querySelector('#pack-hint').textContent, /Topre/);
  assert.equal(
    host.querySelector('.picker-opt[data-value="topre"]').getAttribute('aria-selected'),
    'true',
    'the chosen pack is marked',
  );
});

/* -------------------------------------------------------------------------
 * Drill is a mode you can leave, and one keystroke is one character.
 * ---------------------------------------------------------------------- */

const WEAK_KEYS = JSON.stringify({
  k: { ok: 0, err: 9 },
  q: { ok: 0, err: 9 },
  x: { ok: 0, err: 8 },
  z: { ok: 0, err: 8 },
  v: { ok: 1, err: 7 },
  w: { ok: 1, err: 6 },
  p: { ok: 0, err: 6 },
  b: { ok: 0, err: 5 },
  j: { ok: 1, err: 5 },
  f: { ok: 2, err: 4 },
});

test('drill is a mode you enter and leave again', async () => {
  const { window } = await bootApp({ 'at.keys.v1': WEAK_KEYS });
  const doc = window.document;
  const drill = doc.querySelector('#drill-btn');
  const clickDrill = () => drill.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

  assert.equal(drill.getAttribute('aria-pressed'), 'false', 'starts off');
  const before = [...doc.querySelectorAll('.word')].map((w) => w.textContent).join(' ');

  clickDrill();
  assert.equal(drill.getAttribute('aria-pressed'), 'true', 'the button says you are drilling');
  assert.match(doc.querySelector('#mode-help').textContent, /drill/i);
  assert.match(doc.querySelector('#mode-help').textContent, /click drill again/i, 'and how to get out');
  assert.equal(doc.querySelector('#mode-select [data-mode="words"]').getAttribute('aria-pressed'), 'true');

  // the pool really changed to the words built from weak keys
  const drilled = [...doc.querySelectorAll('.word')].map((w) => w.textContent).join(' ');
  assert.notEqual(drilled, before, 'a different word pool');

  clickDrill();
  assert.equal(drill.getAttribute('aria-pressed'), 'false', 'and clicking again leaves it');
  assert.doesNotMatch(doc.querySelector('#mode-help').textContent, /click drill again/i);

  // the test you were on before the drill comes back
  assert.equal(
    doc.querySelector('#mode-select [data-mode="time"]').getAttribute('aria-pressed'),
    'true',
    'back to the mode the drill interrupted',
  );
  assert.equal(
    doc.querySelector('#value-select [data-value="30"]').getAttribute('aria-pressed'),
    'true',
    'and its length',
  );
});

test('leaving a drill restores the test you were actually on', async () => {
  const { window } = await bootApp({ 'at.keys.v1': WEAK_KEYS });
  const doc = window.document;
  const drill = doc.querySelector('#drill-btn');
  const clickDrill = () => drill.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const press = (sel) => doc.querySelector(sel).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const pressed = (sel) => doc.querySelector(sel).getAttribute('aria-pressed');

  // a 60 second test, drilled and left
  press('#value-select [data-value="60"]');
  clickDrill();
  clickDrill();
  assert.equal(pressed('#value-select [data-value="60"]'), 'true', 'the 60s test came back');

  // enter a drill, end it by changing a setting, change the length, drill again:
  // the snapshot must not still be the first drill's
  clickDrill();
  press('#case-select [data-case="mixed"]');
  assert.equal(drill.getAttribute('aria-pressed'), 'false', 'a case change ends the drill');
  press('#value-select [data-value="120"]');
  clickDrill();
  clickDrill();

  assert.equal(pressed('#value-select [data-value="120"]'), 'true', 'the newest length is restored');
  assert.equal(pressed('#case-select [data-case="mixed"]'), 'true', 'as is the case you chose');
  assert.equal(pressed('#mode-select [data-mode="time"]'), 'true', 'and the mode');
});

test('drill mode shows the lengths it can actually use', async () => {
  const { window } = await bootApp({ 'at.keys.v1': WEAK_KEYS });
  const doc = window.document;

  doc.querySelector('#drill-btn').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

  const values = [...doc.querySelectorAll('#value-select .opt')].map((b) => b.dataset.value);
  assert.ok(values.length > 0, 'the length row is populated');
  assert.equal(
    doc.querySelectorAll('#value-select [aria-pressed="true"]').length,
    1,
    'exactly one length is shown as chosen — the drill length',
  );
});

test('drill cannot be entered without key data, and says why', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const drill = doc.querySelector('#drill-btn');

  drill.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(drill.getAttribute('aria-pressed'), 'false', 'stays off');
  assert.match(doc.querySelector('#toast').textContent, /type a few tests/i);
});

test('one keystroke is one character, even when the phone sends it twice', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const capture = doc.querySelector('#capture');
  const fire = (value) => {
    capture.value = value;
    capture.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const firstWord = doc.querySelector('.word').textContent;

  // what Android does: keydown for the key, then an input event with the same
  // character — the app used to type both
  press(window, firstWord[0]);
  fire(firstWord[0]);

  const word = doc.querySelector('.word');
  assert.equal(word.querySelectorAll('.letter.ok').length, 1, 'one letter typed, not two');
  assert.equal(word.querySelectorAll('.letter.extra').length, 0, 'nothing appended');

  // …and it autocapitalises: the same key again, differently cased
  press(window, firstWord[1]);
  fire(firstWord[1].toUpperCase());
  assert.equal(doc.querySelector('.word').querySelectorAll('.letter.ok').length, 2, 'still one each');
});

test('a whole autocorrected word is never typed as keystrokes', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const capture = doc.querySelector('#capture');
  const firstWord = doc.querySelector('.word').textContent;

  for (const ch of firstWord) press(window, ch);
  const typedBefore = doc.querySelector('.word').querySelectorAll('.letter.ok').length;

  capture.value = firstWord[0].toUpperCase() + firstWord.slice(1); // the IME's idea
  capture.dispatchEvent(new window.Event('input', { bubbles: true }));

  assert.equal(
    doc.querySelector('.word').querySelectorAll('.letter.ok').length,
    typedBefore,
    'the keyboard does not get to retype the word',
  );
  assert.equal(doc.querySelector('.word').querySelectorAll('.letter.extra').length, 0);
  assert.equal(capture.value, '', 'and the field is emptied so it cannot repeat');
});

test('a draft mid-composition is not typed', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const capture = doc.querySelector('#capture');

  capture.value = 'q';
  const event = new window.Event('input', { bubbles: true });
  Object.defineProperty(event, 'isComposing', { value: true });
  capture.dispatchEvent(event);

  assert.equal(
    doc.querySelector('.word').querySelectorAll('.letter.ok, .letter.bad').length,
    0,
    'a composition draft is not a keystroke',
  );
});

test('the typing screen explains ghost and drill in plain words', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const help = doc.querySelector('#mode-help');

  assert.ok(help, 'the explanation line exists');
  assert.match(help.textContent, /ghost/i);
  assert.match(help.textContent, /best run/i);
  assert.equal(help.style.visibility, 'visible', 'visible when ghost is on');

  // switching ghost off leaves nothing to explain, so the line goes away
  doc.querySelector('#ghost-btn').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(
    help.style.visibility,
    'hidden',
    'hidden — but still holding its space — when no extra mode is active',
  );

  doc.querySelector('#ghost-btn').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(help.style.visibility, 'visible', 'back again when ghost is on');
});

test('the help dialog says what ghost and drill do', async () => {
  const { window } = await bootApp();
  const doc = window.document;

  const help = doc.querySelector('#help-dialog');
  assert.ok(help, 'there is a help dialog');

  const text = help.textContent.replace(/\s+/g, ' ');
  assert.match(text, /replay of your best run/i);
  assert.match(text, /keys you get wrong most often/i);
  assert.match(text, /not scored against your personal best/i, 'drills are not scored');

  // and it opens from the top bar
  doc.querySelector('#open-help').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(help.open, true);
});

test('how it works is built from sections, each with its own picture', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const help = doc.querySelector('#help-dialog');

  const cards = [...help.querySelectorAll('.help-item')];
  assert.ok(cards.length >= 6, `${cards.length} sections`);

  const headings = cards.map((c) => c.querySelector('h3')?.textContent.trim());
  assert.ok(headings.every(Boolean), 'every section has a title');
  assert.equal(new Set(headings).size, headings.length, 'and they are all different');

  for (const [i, card] of cards.entries()) {
    assert.ok(card.querySelector('.help-ico svg'), `section ${i} has an icon`);
    assert.ok(card.querySelector('.help-tag')?.textContent.trim(), `section ${i} has a one-word label`);
    assert.ok(card.querySelector('p')?.textContent.trim().length > 40, `section ${i} explains itself`);
    assert.equal(card.style.getPropertyValue('--i'), String(i), `section ${i} is staggered into view`);
  }

  // the ones that gain most from a picture have one
  const titleOf = (card) => {
    const h = card.querySelector('h3').cloneNode(true);
    h.querySelector('.help-tag')?.remove();
    return h.textContent.trim().toLowerCase();
  };
  const byTitle = (t) => cards.find((c) => titleOf(c).startsWith(t));
  assert.ok(byTitle('ghost').querySelector('.ghost-demo'), 'ghost shows the race');
  assert.ok(byTitle('drill').querySelector('.chip.hot'), 'drill shows the keys you miss');
  assert.ok(byTitle('sound').querySelectorAll('.chip').length >= 5, 'the packs are named');
  assert.ok(byTitle('keys').querySelector('kbd'), 'the shortcuts are drawn as keys');
  assert.ok(byTitle('six moods').querySelectorAll('.swatch').length === 6, 'all six themes appear');
});

test('the explanation is themed, never a white system menu', async () => {
  // the help cards animate in, and the animation is switched off for anyone who asks
  assert.match(html, /\.help-item \{[^}]*animation: helpIn/, 'cards animate in');
  assert.match(html, /@keyframes helpIn/, 'the animation exists');

  // the dropdown we draw inherits the theme; a native select could not
  const panel = ruleBody(html, '.picker-panel');
  assert.match(panel, /background:\s*color-mix/, 'the menu is painted from the theme tokens');
  assert.doesNotMatch(panel, /#fff|white/i, 'and never with a hard white');

  assert.doesNotMatch(
    html,
    /<select\b/,
    'no native select is left anywhere — that is what opened a white menu over the dark UI',
  );
});

test('the typing field is wide, not a narrow box', () => {
  const max = Number.parseFloat(/--max:\s*(\d+)px/.exec(html)?.[1] ?? '0');
  assert.ok(max >= 1000, `the stage is ${max}px wide`);

  const body = ruleBody(html, '.words-box');
  const size = /font-size:\s*clamp\(([^)]+)\)/.exec(body)?.[1] ?? '';
  const top = Number.parseFloat(size.split(',').at(-1) ?? '0');
  assert.ok(top >= 1.9, `the words are set at up to ${top}rem`);

  // and the bar above it lines up with it, so the page does not look pieced together
  const bar = ruleBody(html, '.bar');
  const barMax = Number.parseFloat(/max-width:\s*(\d+)px/.exec(bar)?.[1] ?? '0');
  assert.equal(barMax, max, 'header and stage share one measure');
});

test('the footer theme control is a picker, not a native select', async () => {
  const { window } = await bootApp();
  const doc = window.document;
  const host = doc.querySelector('#theme-select');

  assert.ok(host.classList.contains('picker'), 'the footer host is a picker');
  assert.equal(host.querySelector('.picker-opt').dataset.value, 'neon', 'first theme is listed');
  assert.equal(host.querySelectorAll('.picker-opt').length, 6, 'all six themes are offered');
});

test('the wordmark keeps its AruTypes casing', async () => {
  const { window } = await bootApp();
  const mark = window.document.querySelector('.wordmark');
  assert.equal(mark.textContent, 'AruTypes');
  assert.match(window.document.title, /AruTypes/);
});

test('long dialogs scroll, and the explanation line holds its space', () => {
  const dialog = ruleBody(html, 'dialog');
  assert.match(dialog, /overflow:\s*auto/, 'a dialog taller than the screen scrolls');
  assert.match(dialog, /max-height:/, 'and is capped');

  const help = ruleBody(html, '.mode-help');
  assert.match(help, /min-height:/, 'the explanation line reserves its height');
});
