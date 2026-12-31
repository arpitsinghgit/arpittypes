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

async function bootApp(seed = {}) {
  const dom = new JSDOM(html.replace(/<script[^>]*><\/script>/g, ''), {
    url: 'https://arpittypes.test/',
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
  assert.equal(window.document.querySelectorAll('#value-select .chip').length, 5);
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
  assert.equal(doc.querySelectorAll('#value-select .chip').length, 5);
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

  assert.ok(doc.querySelector('#results').classList.contains('show'), 'results are shown');
  assert.ok(doc.querySelector('#test-panel').hidden, 'test panel is hidden');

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
  assert.match(unbeatable.querySelector('#r-wpm-sub').textContent, /pb 1000000000 wpm/);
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
  assert.ok(doc.querySelector('#results').classList.contains('show'));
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
  assert.ok(doc.querySelector('#results').classList.contains('show'));

  doc.body.dispatchEvent(
    new window.KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }),
  );

  assert.ok(!doc.querySelector('#results').classList.contains('show'), 'results cleared');
  assert.equal(doc.querySelector('#test-panel').hidden, false, 'test panel is back');
});
