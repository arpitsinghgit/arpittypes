/**
 * The dropdown we draw ourselves.
 *
 * A native <select> hands its menu to the operating system, which paints it
 * white with a system highlight — it punched a bright rectangle through the
 * dark settings dialog. This checks the replacement actually behaves like a
 * listbox and not just like a styled button.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { createPicker } from '../lib/picker.js';

const openDoms = [];
after(() => {
  for (const dom of openDoms) dom.window.close();
});

const ITEMS = [
  { value: 'cherry', label: 'Cherry MX Blue', note: 'sharp click' },
  { value: 'topre', label: 'Topre', note: 'deep thock' },
  { value: 'typewriter', label: 'Typewriter', note: 'metal clack' },
];

function mount({ value = 'cherry', onChange } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="host"></div></body>', {
    url: 'https://arpittypes.test/',
  });
  openDoms.push(dom);
  const { window } = dom;
  const doc = window.document;
  globalThis.window ??= window;

  const host = doc.querySelector('#host');
  const picker = createPicker(host, { items: ITEMS, value, label: 'Sound pack', onChange });

  const btn = host.querySelector('.picker-btn');
  const panel = host.querySelector('.picker-panel');
  const rows = [...host.querySelectorAll('.picker-opt')];

  const click = (node) => node.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  const key = (node, k) =>
    node.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

  return { window, doc, host, picker, btn, panel, rows, click, key };
}

test('every option is rendered, with the current one marked', () => {
  const { host, btn, rows } = mount({ value: 'topre' });

  assert.equal(host.querySelector('select'), null, 'no native select anywhere');
  assert.equal(rows.length, ITEMS.length, 'one row per item');
  assert.deepEqual(rows.map((r) => r.dataset.value), ITEMS.map((i) => i.value));
  assert.equal(btn.querySelector('.picker-title').textContent, 'Topre', 'the button shows the choice');
  assert.equal(btn.querySelector('.picker-note').textContent, 'deep thock', 'and its hint');

  const selected = rows.filter((r) => r.getAttribute('aria-selected') === 'true');
  assert.equal(selected.length, 1, 'exactly one selection');
  assert.equal(selected[0].dataset.value, 'topre');
  assert.equal(rows[0].getAttribute('aria-selected'), 'false');
});

test('the button opens and closes the menu, and says so', () => {
  const { host, btn, panel, click } = mount();

  assert.equal(panel.hidden, true, 'closed to start');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');

  click(btn);
  assert.equal(panel.hidden, false, 'opens');
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.equal(host.dataset.open, 'true');

  click(btn);
  assert.equal(panel.hidden, true, 'and closes again');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
});

test('picking an option applies it and reports it once', () => {
  const seen = [];
  const { host, panel, rows, click, picker } = mount({ onChange: (v) => seen.push(v) });

  click(host.querySelector('.picker-btn'));
  click(rows[2]);

  assert.deepEqual(seen, ['typewriter'], 'one change, with the new value');
  assert.equal(picker.value, 'typewriter');
  assert.equal(rows[2].getAttribute('aria-selected'), 'true');
  assert.equal(rows[0].getAttribute('aria-selected'), 'false', 'the old one is cleared');
  assert.equal(panel.hidden, true, 'and the menu shuts');
});

test('picking the option that is already selected changes nothing', () => {
  const seen = [];
  const { host, rows, click } = mount({ value: 'cherry', onChange: (v) => seen.push(v) });

  click(host.querySelector('.picker-btn'));
  click(rows[0]);

  assert.deepEqual(seen, [], 'no spurious change event');
});

test('the keyboard drives it: arrows move, enter picks, escape backs out', () => {
  const seen = [];
  const { host, btn, panel, rows, click, key, window } = mount({ onChange: (v) => seen.push(v) });

  click(btn);
  const focused = () => window.document.activeElement;

  assert.equal(focused(), rows[0], 'the current option takes focus on open');

  key(focused(), 'ArrowDown');
  assert.equal(focused(), rows[1], 'down moves one');

  key(focused(), 'ArrowDown');
  key(focused(), 'ArrowDown');
  assert.equal(focused(), rows[2], 'and stops at the end');

  key(focused(), 'ArrowUp');
  assert.equal(focused(), rows[1], 'up moves back');

  key(focused(), 'Enter');
  assert.deepEqual(seen, ['topre'], 'enter picks the focused option');
  assert.equal(panel.hidden, true);
  assert.equal(focused(), btn, 'and focus returns to the button');

  click(btn);
  key(focused(), 'Escape');
  assert.equal(panel.hidden, true, 'escape closes');
  assert.equal(focused(), btn, 'without leaving the keyboard stranded');
});

test('a click somewhere else closes the menu', () => {
  const { doc, host, panel, click } = mount();

  click(host.querySelector('.picker-btn'));
  assert.equal(panel.hidden, false);

  click(doc.body);
  assert.equal(panel.hidden, true, 'clicking away closes it');
});

test('setValue is silent, so a picker can follow another control', () => {
  const seen = [];
  const { picker, btn } = mount({ onChange: (v) => seen.push(v) });

  picker.setValue('typewriter');
  assert.equal(picker.value, 'typewriter');
  assert.equal(btn.querySelector('.picker-title').textContent, 'Typewriter');
  assert.deepEqual(seen, [], 'no change event from code');

  picker.setValue('not-a-pack');
  assert.equal(picker.value, 'typewriter', 'an unknown value is ignored, not applied');
});

test('a menu near the bottom of its dialog opens upwards instead of being cut off', () => {
  const { window, btn, panel } = mount();

  // stand in for layout: a 600px dialog that ends just under the button
  const dialog = window.document.createElement('dialog');
  window.document.body.append(dialog);
  dialog.append(btn.closest('.picker'));
  dialog.getBoundingClientRect = () => ({ top: 40, bottom: 300, left: 0, right: 600, height: 260, width: 600 });
  btn.getBoundingClientRect = () => ({ top: 250, bottom: 280, left: 0, right: 200, height: 30, width: 200 });

  btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

  assert.equal(panel.dataset.side, 'up', 'flipped above the button');
  const room = Number.parseFloat(panel.style.maxHeight);
  assert.ok(room <= 210 && room >= 132, `the panel is capped to the space above (${room}px)`);
});

test('plenty of room below keeps the menu below', () => {
  const { window, btn, panel } = mount();

  const dialog = window.document.createElement('dialog');
  window.document.body.append(dialog);
  dialog.append(btn.closest('.picker'));
  dialog.getBoundingClientRect = () => ({ top: 40, bottom: 700, left: 0, right: 600, height: 660, width: 600 });
  btn.getBoundingClientRect = () => ({ top: 100, bottom: 130, left: 0, right: 200, height: 30, width: 200 });

  btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(panel.dataset.side, 'down');
});
