/**
 * A dropdown we draw ourselves.
 *
 * A native <select> opens a list painted by the operating system: white panel,
 * system highlight, clipped labels. It cannot be themed, so the settings dialog
 * ended up with a bright white menu punched through a dark UI. This builds the
 * same control out of elements we style, with the keyboard behaviour a native
 * one gives you for free: arrows move, enter picks, escape closes.
 *
 * The panel lives inside the host, which means it inherits the theme, and it is
 * measured against the nearest dialog (or the window) so a short dialog flips it
 * upwards instead of clipping it.
 */

const CHEVRON =
  '<svg viewBox="0 0 10 6" aria-hidden="true" focusable="false"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const TICK =
  '<svg viewBox="0 0 12 10" aria-hidden="true" focusable="false"><path d="M1 5.2l3.3 3.3L11 1.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

let uid = 0;

/**
 * @param {HTMLElement} host   empty container, given the class "picker"
 * @param {object} options
 * @param {Array<{value: string, label: string, note?: string}>} options.items
 * @param {string} options.value      initially selected value
 * @param {string} [options.label]    accessible name for the listbox
 * @param {(value: string) => void} [options.onChange]  called on user choice only
 * @returns {{el: HTMLElement, value: string, setValue: Function, open: Function, close: Function, items: Array}}
 */
export function createPicker(host, { items, value, label = 'Choose an option', onChange } = {}) {
  const doc = host.ownerDocument;
  const list = Array.isArray(items) ? items : [];
  const own = `picker${++uid}`;

  host.classList.add('picker');
  host.innerHTML = '';

  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'picker-btn';
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', `${own}-list`);

  const valueBox = doc.createElement('span');
  valueBox.className = 'picker-value';

  const chev = doc.createElement('span');
  chev.className = 'picker-chev';
  chev.innerHTML = CHEVRON;

  button.append(valueBox, chev);

  const panel = doc.createElement('div');
  panel.className = 'picker-panel';
  panel.id = `${own}-list`;
  panel.setAttribute('role', 'listbox');
  panel.setAttribute('aria-label', label);
  panel.hidden = true;

  const rows = list.map((item) => {
    const row = doc.createElement('div');
    row.className = 'picker-opt';
    row.setAttribute('role', 'option');
    row.dataset.value = item.value;
    row.setAttribute('aria-selected', 'false');
    row.tabIndex = -1;

    const tick = doc.createElement('span');
    tick.className = 'picker-tick';
    tick.innerHTML = TICK;

    const text = doc.createElement('span');
    text.className = 'picker-text';

    const title = doc.createElement('span');
    title.className = 'picker-title';
    title.textContent = item.label;
    text.append(title);

    if (item.note) {
      const note = doc.createElement('span');
      note.className = 'picker-note';
      note.textContent = item.note;
      text.append(note);
    }

    row.append(tick, text);
    panel.append(row);
    return row;
  });

  host.append(button, panel);

  const current = () => list.find((i) => i.value === state.value) ?? list[0];
  const rowFor = (v) => rows.find((r) => r.dataset.value === v) ?? null;

  const state = { value: list.some((i) => i.value === value) ? value : list[0]?.value, open: false };

  function paint() {
    const item = current();
    valueBox.innerHTML = '';
    const title = doc.createElement('span');
    title.className = 'picker-title';
    title.textContent = item ? item.label : '';
    valueBox.append(title);
    if (item?.note) {
      const note = doc.createElement('span');
      note.className = 'picker-note';
      note.textContent = item.note;
      valueBox.append(note);
    }
    for (const row of rows) {
      const on = row.dataset.value === state.value;
      row.setAttribute('aria-selected', on ? 'true' : 'false');
      row.tabIndex = on ? 0 : -1;
    }
    button.setAttribute('aria-label', `${label}: ${item ? item.label : ''}`);
  }

  /** Fit the panel between the button and the edge of its dialog (or window). */
  function place() {
    const ctx = host.closest('dialog');
    const bounds = ctx ? ctx.getBoundingClientRect() : null;
    const frame = bounds && bounds.height ? bounds : { top: 0, bottom: window.innerHeight || 800 };
    const rect = button.getBoundingClientRect();
    const gap = 8;
    const below = frame.bottom - rect.bottom - gap;
    const above = rect.top - frame.top - gap;
    const flip = below < 190 && above > below;
    panel.dataset.side = flip ? 'up' : 'down';
    const room = flip ? above : below;
    panel.style.maxHeight = `${Math.max(132, Math.min(300, Math.round(room || 300)))}px`;
  }

  function open(focusIndex) {
    if (state.open || !rows.length) return;
    state.open = true;
    host.dataset.open = 'true';
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    place();
    const at = typeof focusIndex === 'number' ? rows[focusIndex] : rowFor(state.value) ?? rows[0];
    at.focus();
  }

  function close({ focusButton = false } = {}) {
    if (!state.open) return;
    state.open = false;
    host.dataset.open = 'false';
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (focusButton) button.focus();
  }

  function choose(next) {
    const row = rowFor(next);
    if (!row) return;
    const changed = state.value !== next;
    state.value = next;
    paint();
    close({ focusButton: true });
    if (changed) onChange?.(next);
  }

  function move(step) {
    if (!rows.length) return;
    const idx = rows.findIndex((r) => r === (doc.activeElement ?? rows[0]));
    const from = idx === -1 ? rows.indexOf(rowFor(state.value)) : idx;
    const next = Math.max(0, Math.min(rows.length - 1, from + step));
    rows[next].focus();
  }

  button.addEventListener('click', () => (state.open ? close() : open()));

  button.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      open();
    }
  });

  panel.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(-1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      rows[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      rows.at(-1)?.focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const row = rows.find((r) => r === doc.activeElement);
      if (row) choose(row.dataset.value);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close({ focusButton: true });
    } else if (e.key === 'Tab') {
      close();
    }
  });

  for (const row of rows) {
    row.addEventListener('click', () => choose(row.dataset.value));
  }

  // A click anywhere else, or a scroll that moves the anchor, closes the menu.
  const onOutside = (e) => {
    if (state.open && !host.contains(e.target)) close();
  };
  doc.addEventListener('pointerdown', onOutside, true);
  doc.addEventListener('click', onOutside, true);

  paint();

  return {
    el: host,
    items: list,
    get value() {
      return state.value;
    },
    setValue(next) {
      if (!list.some((i) => i.value === next)) return state.value;
      state.value = next;
      paint();
      return state.value;
    },
    open,
    close,
  };
}
