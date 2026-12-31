import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

/**
 * Every control in the interface, clicked once, with its visible effect
 * asserted. This file exists because a single null lookup used to abort the
 * rest of the wiring and take the dialogs with it: unit tests that only ever
 * touch the typing field cannot see that.
 */

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', 'index.html'), 'utf8');
const appSource = readFileSync(join(here, '..', 'app.js'), 'utf8');

const openDoms = [];
test.after(() => {
  for (const dom of openDoms) dom.window.close();
});

/** Minimal audio context so enabling sound is not a silent crash. */
function fakeAudio() {
  const param = () => ({
    value: 0,
    setValueAtTime() {},
    linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {},
    cancelScheduledValues() {},
  });
  const node = () => ({
    type: '',
    frequency: param(),
    gain: param(),
    Q: param(),
    playbackRate: param(),
    connect(n) {
      return n;
    },
    start() {},
    stop() {},
  });
  return function AudioContext() {
    return {
      currentTime: 0,
      sampleRate: 48000,
      state: 'running',
      destination: {},
      createGain: node,
      createOscillator: node,
      createBiquadFilter: node,
      createBufferSource: node,
      createBuffer: (c, f) => ({ getChannelData: () => new Float32Array(f) }),
      resume() {},
    };
  };
}

function fakeCanvas() {
  const gradient = { addColorStop() {} };
  return new Proxy(
    {
      measureText: () => ({ width: 40 }),
      createLinearGradient: () => gradient,
      createRadialGradient: () => gradient,
      getImageData: () => ({ data: [] }),
    },
    {
      get: (t, p) => (p in t ? t[p] : () => {}),
      set: () => true,
    },
  );
}

async function boot({ seed = {}, mutateHtml = (s) => s, url = 'https://arutypes.test/', serviceWorker = null } = {}) {
  const dom = new JSDOM(mutateHtml(html).replace(/<script[^>]*><\/script>/g, ''), {
    url,
    pretendToBeVisual: true,
  });
  const { window } = dom;
  openDoms.push(dom);

  window.HTMLCanvasElement.prototype.getContext = () => fakeCanvas();
  window.HTMLCanvasElement.prototype.toBlob = (cb) => cb(null);
  if (window.HTMLDialogElement) {
    window.HTMLDialogElement.prototype.showModal = function showModal() {
      this.open = true;
    };
    window.HTMLDialogElement.prototype.close = function close() {
      this.open = false;
      this.dispatchEvent(new window.Event('close'));
    };
  }

  const store = new Map(Object.entries(seed));
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
  Object.defineProperty(window, 'localStorage', { value: localStorage, configurable: true });

  // browser-only APIs the app probes for
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.defineProperty(window.document, 'fonts', {
    value: { ready: Promise.resolve() },
    configurable: true,
  });
  window.AudioContext = fakeAudio();
  window.scrollTo = () => {}; // jsdom has no scrolling and logs an error without this
  window.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  });

  if (serviceWorker) {
    Object.defineProperty(window.navigator, 'serviceWorker', {
      value: serviceWorker,
      configurable: true,
    });
  }

  const define = (name, value) =>
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define('window', window);
  define('document', window.document);
  define('localStorage', localStorage);
  define('navigator', window.navigator);
  define('getComputedStyle', window.getComputedStyle.bind(window));
  define('requestAnimationFrame', (cb) => setTimeout(() => cb(Date.now()), 0));
  define('cancelAnimationFrame', (id) => clearTimeout(id));
  define('confirm', () => true);
  define('ResizeObserver', window.ResizeObserver);

  const mod = await import(`../app.js?ui=${Math.random()}`);
  return { dom, window, doc: window.document, store, mod };
}

const click = (window, el) => {
  assert.ok(el, 'element to click exists');
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
};

/** A key pressed while some other element has focus — what a browser sends. */
const pressOn = (window, node, key, opts = {}) => {
  node.dispatchEvent(
    new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts }),
  );
};

const press = (window, key, opts = {}) => {
  const capture = window.document.querySelector('#capture');
  capture.dispatchEvent(
    new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts }),
  );
};

test('the help button opens the explanation', async () => {
  const { window, doc } = await boot();
  const dialog = doc.querySelector('#help-dialog');

  assert.equal(dialog.open, false);
  click(window, doc.querySelector('#open-help'));
  assert.equal(dialog.open, true, 'how it works opens');

  click(window, dialog.querySelector('[data-close]'));
  assert.equal(dialog.open, false, 'and closes again');
});

test('the settings dialog opens and the sound picker is populated', async () => {
  const { window, doc, store } = await boot();
  const dialog = doc.querySelector('#settings-dialog');

  click(window, doc.querySelector('#open-settings'));
  assert.equal(dialog.open, true, 'settings opens');

  const host = doc.querySelector('#set-pack');
  const rows = host.querySelectorAll('.picker-opt');
  assert.ok(rows.length >= 5, `picker has ${rows.length} packs`);

  click(window, host.querySelector('.picker-btn'));
  click(window, host.querySelector('.picker-opt[data-value="membrane"]'));
  assert.equal(JSON.parse(store.get('at.settings.v1')).soundPack, 'membrane');

  // the audition button must not throw, even with sound switched off
  assert.doesNotThrow(() => click(window, doc.querySelector('#pack-preview')));
});

test('the stats dialog opens and fills itself in', async () => {
  const { window, doc } = await boot();
  click(window, doc.querySelector('#open-stats'));

  assert.equal(doc.querySelector('#stats-dialog').open, true);
  assert.notEqual(doc.querySelector('#t-runs').textContent.trim(), '', 'run count filled');
  assert.ok(doc.querySelector('#keyboard').children.length > 0, 'keyboard heatmap drawn');
});

test('the theme picker changes the theme from both places', async () => {
  const { window, doc } = await boot();
  const footer = doc.querySelector('#theme-select');
  const inDialog = doc.querySelector('#theme-select-2');

  const pick = (host, value) => {
    click(window, host.querySelector('.picker-btn'));
    click(window, host.querySelector(`.picker-opt[data-value="${value}"]`));
  };
  const shown = (host) => host.querySelector('.picker-opt[aria-selected="true"]').dataset.value;

  pick(footer, 'ocean');
  assert.equal(doc.documentElement.dataset.theme, 'ocean');
  assert.equal(shown(inDialog), 'ocean', 'the other picker follows');

  pick(inDialog, 'paper');
  assert.equal(doc.documentElement.dataset.theme, 'paper');
  assert.equal(shown(footer), 'paper');
});

test('changing the theme in the footer never breaks typing', async () => {
  const { window, doc } = await boot();

  const footer = doc.querySelector('#theme-select');
  click(window, footer.querySelector('.picker-btn'));
  click(window, footer.querySelector('.picker-opt[data-value="ocean"]'));

  assert.equal(doc.documentElement.dataset.theme, 'ocean');
  assert.equal(
    doc.activeElement,
    doc.querySelector('#capture'),
    'the keyboard goes straight back to the typing field',
  );

  // and no shortcut has been hijacked on the way out
  const before = doc.querySelector('#words').textContent;
  press(window, 'Tab');
  assert.notEqual(doc.querySelector('#words').textContent, before, 'Tab still restarts the test');
});

test('a dropdown that keeps focus does not turn Tab into a restart', async () => {
  const { window, doc } = await boot();

  const footer = doc.querySelector('#theme-select');
  const btn = footer.querySelector('.picker-btn');
  btn.focus();
  const before = doc.querySelector('#words').textContent;

  pressOn(window, btn, 'Tab');
  assert.equal(doc.querySelector('#words').textContent, before, 'Tab moved focus, it did not restart');
});

test('an open dropdown consumes its own arrow keys and escape', async () => {
  const { window, doc } = await boot();

  const footer = doc.querySelector('#theme-select');
  click(window, footer.querySelector('.picker-btn'));
  const panel = footer.querySelector('.picker-panel');
  assert.equal(panel.hidden, false, 'open');

  const focused = doc.activeElement;
  assert.ok(panel.contains(focused), 'the menu took focus');

  pressOn(window, focused, 'ArrowDown');
  const before = doc.querySelector('#words').textContent;
  pressOn(window, doc.activeElement, 'Tab');
  assert.equal(panel.hidden, true, 'tab closes the menu');
  assert.equal(doc.querySelector('#words').textContent, before, 'and does not restart the test');
});

test('every option in the config bar responds', async () => {
  const { window, doc } = await boot();
  const pressed = (sel) => doc.querySelector(sel).getAttribute('aria-pressed');

  click(window, doc.querySelector('[data-case="mixed"]'));
  assert.equal(pressed('[data-case="mixed"]'), 'true');
  assert.equal(pressed('[data-case="lower"]'), 'false');

  click(window, doc.querySelector('[data-mod="punct"]'));
  assert.equal(pressed('[data-mod="punct"]'), 'true');

  click(window, doc.querySelector('[data-mod="numbers"]'));
  assert.equal(pressed('[data-mod="numbers"]'), 'true');

  click(window, doc.querySelector('[data-mode="words"]'));
  assert.equal(pressed('[data-mode="words"]'), 'true');
  const values = [...doc.querySelectorAll('#value-select .opt')].map((b) => b.textContent);
  assert.ok(values.length >= 3, `word lengths offered: ${values.join('/')}`);

  click(window, doc.querySelector('#value-select .opt'));
  assert.equal(doc.querySelectorAll('.word').length > 0, true, 'field rebuilt');
});

test('every button under the words works', async () => {
  const { window, doc } = await boot();

  const ghost = doc.querySelector('#ghost-btn');
  const focus = doc.querySelector('#focus-btn');
  click(window, ghost);
  assert.equal(ghost.getAttribute('aria-pressed'), 'false', 'ghost toggles off');
  click(window, ghost);
  assert.equal(ghost.getAttribute('aria-pressed'), 'true');

  click(window, focus);
  assert.equal(focus.getAttribute('aria-pressed'), 'true', 'focus toggles on');
  assert.ok(doc.body.classList.contains('focus-mode'));
  click(window, focus);
  assert.equal(doc.body.classList.contains('focus-mode'), false);

  const before = doc.querySelector('.word').textContent;
  press(window, 'q');
  click(window, doc.querySelector('#restart-btn'));
  assert.equal(doc.querySelector('#live-wpm').hidden, true, 'restart clears the run');
  assert.ok(doc.querySelector('.word').textContent, `words back (was ${before})`);
});

test('the drill button builds a drill from saved mistakes', async () => {
  const keys = {};
  for (const ch of 'abcdefghijklmnopqrstuvwxyz') keys[ch] = { ok: 20, err: 1 };
  keys.e = { ok: 3, err: 20 }; // e is the weak key
  const { window, doc } = await boot({ seed: { 'at.keys.v1': JSON.stringify(keys) } });

  click(window, doc.querySelector('#drill-btn'));
  assert.match(doc.querySelector('#mode-help').textContent, /drill/i, 'the drill explains itself');
  assert.equal(doc.querySelectorAll('.word').length > 0, true, 'drill words rendered');
});

test('sound toggles on and off without breaking the field', async () => {
  const { window, doc, store } = await boot();

  click(window, doc.querySelector('#set-sound'));
  assert.equal(JSON.parse(store.get('at.settings.v1')).sound, true);
  assert.doesNotThrow(() => press(window, 'a'), 'typing with sound on');

  click(window, doc.querySelector('#set-sound'));
  assert.equal(JSON.parse(store.get('at.settings.v1')).sound, false);
});

test('live wpm can be switched off', async () => {
  const { window, doc, store } = await boot();

  press(window, 'a');
  click(window, doc.querySelector('#set-live'));
  assert.equal(JSON.parse(store.get('at.settings.v1')).liveWpm, false);
  assert.equal(doc.querySelector('#live-wpm').hidden, true, 'live figure hidden');
});

test('clearing history and key data both work', async () => {
  const run = {
    id: 1,
    at: Date.now(),
    mode: 'time',
    amount: 15,
    caseMode: 'lower',
    punct: false,
    numbers: false,
    wpm: 60,
    raw: 62,
    acc: 97,
    cons: 80,
    timeMs: 15000,
    chars: 300,
    correct: 290,
    incorrect: 5,
    extra: 0,
    missed: 0,
    curve: [],
  };
  const { window, doc, store } = await boot({
    seed: {
      'at.history.v2': JSON.stringify([run]),
      'at.keys.v1': JSON.stringify({ a: { ok: 5, err: 1 } }),
    },
  });

  click(window, doc.querySelector('#open-stats'));
  click(window, doc.querySelector('#clear-history'));
  assert.deepEqual(JSON.parse(store.get('at.history.v2')), [], 'history cleared');

  click(window, doc.querySelector('#clear-keys'));
  assert.deepEqual(JSON.parse(store.get('at.keys.v1')), {}, 'key data cleared');
});

test('the share button never throws', async () => {
  const { window, doc } = await boot();

  // finish a run so there is something to share
  click(window, doc.querySelector('[data-mode="words"]'));
  click(window, [...doc.querySelectorAll('#value-select .opt')][0]);
  const words = [...doc.querySelectorAll('.word')].map((w) => w.textContent);
  for (const word of words) {
    for (const ch of word) press(window, ch);
    press(window, ' ');
  }
  assert.equal(doc.querySelector('#results').hidden, false);

  assert.doesNotThrow(() => click(window, doc.querySelector('#share-btn')));
  await new Promise((r) => setTimeout(r, 40));
});

test('the dialog backdrop closes, and typing gets focus back', async () => {
  const { window, doc } = await boot();
  const dialog = doc.querySelector('#settings-dialog');

  click(window, doc.querySelector('#open-settings'));
  assert.equal(dialog.open, true);

  dialog.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(dialog.open, false, 'backdrop click closes');

  assert.equal(doc.activeElement, doc.querySelector('#capture'), 'focus returns to the field');
});

test('focus stays in the field for a whole run', async () => {
  const { window, doc } = await boot();
  const capture = doc.querySelector('#capture');

  const words = [...doc.querySelectorAll('.word')].slice(0, 3).map((w) => w.textContent);
  for (const word of words) {
    for (const ch of word) {
      press(window, ch);
      assert.equal(doc.activeElement, capture, 'no keystroke steals focus');
    }
    press(window, ' ');
    assert.equal(doc.activeElement, capture, 'the space that advances does not steal focus');
  }

  assert.equal(doc.body.classList.contains('blurred'), false, 'the field is not left blurred');
});

/* -------------------------------------------------------------------------
 * Resilience: the failure that broke the last build
 * ---------------------------------------------------------------------- */

test('one missing element cannot disable the rest of the interface', async () => {
  // Simulate a mark-up/script mismatch by deleting pieces the script uses.
  const { window, doc } = await boot({
    mutateHtml: (s) =>
      s
        // a control the script binds on purpose, in the middle of the wiring
        .replace(/<button class="tbtn" id="open-stats"[^>]*>stats<\/button>/, '')
        // and decorative pieces it only reads
        .replace(/<p class="mode-help"[^>]*><\/p>/, '')
        .replace(/<div class="race"[^>]*>[\s\S]*?<\/div>\s*<\/div>/, '<div class="race" id="race"></div>'),
  });

  assert.equal(doc.querySelector('#mode-help'), null, 'the element really is gone');

  // Everything else must still be wired.
  click(window, doc.querySelector('#open-help'));
  assert.equal(doc.querySelector('#help-dialog').open, true, 'help still opens');

  click(window, doc.querySelector('#open-settings'));
  assert.equal(doc.querySelector('#settings-dialog').open, true, 'settings still opens');

  assert.doesNotThrow(() => press(window, 'a'), 'typing still works');
});

/* -------------------------------------------------------------------------
 * Where the service worker is allowed to run
 * ---------------------------------------------------------------------- */

function fakeWorker() {
  const calls = { registered: [], unregistered: 0, listeners: {} };
  return {
    calls,
    get controller() {
      return null;
    },
    register(url) {
      calls.registered.push(url);
      return Promise.resolve({ update: () => Promise.resolve() });
    },
    getRegistrations() {
      return Promise.resolve([
        {
          unregister() {
            calls.unregistered += 1;
            return Promise.resolve(true);
          },
        },
      ]);
    },
    addEventListener(type, fn) {
      calls.listeners[type] = fn;
    },
  };
}

test('the preview host never registers a service worker', async () => {
  const sw = fakeWorker();
  await boot({ url: 'https://abc123-3000.e2b.app/', serviceWorker: sw });
  await new Promise((r) => setTimeout(r, 10));

  assert.deepEqual(sw.calls.registered, [], 'nothing registered on a preview host');
  assert.equal(sw.calls.unregistered, 1, 'any old worker is removed');
});

test('localhost is treated the same way', async () => {
  const sw = fakeWorker();
  await boot({ url: 'http://localhost:3000/', serviceWorker: sw });
  await new Promise((r) => setTimeout(r, 10));

  assert.deepEqual(sw.calls.registered, []);
  assert.equal(sw.calls.unregistered, 1);
});

test('the deployed site does register one', async () => {
  const sw = fakeWorker();
  await boot({ url: 'https://arpittypes.vercel.app/', serviceWorker: sw });
  await new Promise((r) => setTimeout(r, 10));

  assert.deepEqual(sw.calls.registered, ['./sw.js'], 'production keeps offline support');
  assert.equal(sw.calls.unregistered, 0);
});

test('a run that loses the keyboard takes it back instead of stopping', async () => {
  const { window, doc } = await boot();
  const capture = doc.querySelector('#capture');

  press(window, 'a'); // the run is now active
  assert.equal(doc.activeElement, capture);

  // Simulate the field losing focus with nothing else claiming it.
  capture.blur();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(doc.activeElement, capture, 'focus is recovered');
  assert.equal(doc.body.classList.contains('blurred'), false, 'no focus overlay mid-run');

  // But a deliberate click on a control is respected.
  doc.querySelector('#ghost-btn').blur();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(doc.body.classList.contains('blurred'), false, 'still not blurred');
});

test('boot is silent: every element the script asks for exists', async () => {
  const complaints = [];
  const realWarn = console.warn;
  const realError = console.error;
  console.warn = (...args) => complaints.push(['warn', ...args]);
  console.error = (...args) => complaints.push(['error', ...args]);
  try {
    await boot();
    await new Promise((r) => setTimeout(r, 30));
  } finally {
    console.warn = realWarn;
    console.error = realError;
  }
  assert.deepEqual(complaints, [], 'boot logged problems');
});

test('every id the script queries exists in the markup', () => {
  const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  const refs = new Set([...appSource.matchAll(/\$\('#([\w-]+)'\)/g)].map((m) => m[1]));
  const missing = [...refs].filter((id) => !ids.has(id));
  assert.deepEqual(missing, [], `queried but not in index.html: ${missing.join(', ')}`);
});
