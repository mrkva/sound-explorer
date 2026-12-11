/**
 * The Regions list in the inspector: one row per region with its name, range
 * and actions. Used by both apps.
 *
 * SOURCE OF TRUTH: shared/js/regions.js (synced into both apps by scripts/sync-shared.mjs).
 *
 *   const list = new RegionList(listElement, {
 *     show(i), exportWav(i), remove(i), rename(i, name)
 *   });
 *   list.render([{ name, range, clock, detail }]);   // strings, already formatted
 *   list.rename(i);                                  // put row i's name into edit mode
 *
 * Adding a region is the same everywhere: the app creates it from the selection
 * with a default name, renders, and calls rename() on the new row so the user
 * can type a name straight away (Enter keeps it, Escape keeps the default).
 */

export class RegionList {
  constructor(el, handlers) {
    this.el = el;
    this.h = handlers;
    this.items = [];
    el.classList.add('region-list');
    el.addEventListener('click', (e) => this._onClick(e));
    el.addEventListener('keydown', (e) => {
      // Typing in the list must never trigger the app's single-key shortcuts
      if (e.target.tagName === 'INPUT') e.stopPropagation();
    });
  }

  render(items) {
    this.items = items;
    this.el.textContent = '';
    if (items.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'region-empty';
      empty.textContent = 'No regions yet. Select a time range, then press M or "Add region".';
      this.el.appendChild(empty);
      return;
    }
    items.forEach((item, i) => {
      const row = document.createElement('div');
      row.className = 'region-item';
      row.dataset.index = i;

      const name = document.createElement('button');
      name.type = 'button';
      name.className = 'region-name';
      name.textContent = item.name;
      name.title = 'Rename';
      row.appendChild(name);

      const range = document.createElement('div');
      range.className = 'region-range';
      range.textContent = item.range;
      if (item.clock) {
        const clock = document.createElement('span');
        clock.className = 'region-clock';
        clock.textContent = item.clock;
        range.appendChild(clock);
      }
      row.appendChild(range);

      if (item.detail) {
        const detail = document.createElement('div');
        detail.className = 'region-detail';
        detail.textContent = item.detail;
        detail.title = item.detail;
        row.appendChild(detail);
      }

      const actions = document.createElement('div');
      actions.className = 'region-actions';
      for (const [act, label] of [['show', 'Go to'], ['exportWav', 'Export WAV'], ['remove', 'Delete']]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.act = act;
        b.textContent = label;
        actions.appendChild(b);
      }
      row.appendChild(actions);
      this.el.appendChild(row);
    });
  }

  /** Replace row i's name with a text field. */
  rename(i) {
    const row = this.el.querySelector(`.region-item[data-index="${i}"]`);
    const button = row?.querySelector('.region-name');
    if (!button) return;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'region-name-input';
    input.value = this.items[i].name;
    input.setAttribute('aria-label', 'Region name');
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const value = input.value.trim();
      if (save && value && value !== this.items[i].name) this.h.rename(i, value);   // the app re-renders
      else if (input.isConnected) input.replaceWith(button);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    button.replaceWith(input);
    row.scrollIntoView({ block: 'nearest' });
    input.focus();
    input.select();
  }

  _onClick(e) {
    const row = e.target.closest('.region-item');
    if (!row) return;
    const i = Number(row.dataset.index);
    if (e.target.closest('.region-name')) return this.rename(i);
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) {
      if (e.target.tagName !== 'INPUT') this.h.show(i);
      return;
    }
    if (act !== 'remove') return this.h[act](i);
    // Delete asks once, on the button itself
    const b = e.target.closest('[data-act]');
    if (b.dataset.confirm) return this.h.remove(i);
    b.dataset.confirm = 'yes';
    b.textContent = 'Sure?';
    b.classList.add('confirm');
    setTimeout(() => {
      if (!b.isConnected) return;
      delete b.dataset.confirm;
      b.textContent = 'Delete';
      b.classList.remove('confirm');
    }, 2000);
  }
}

/** The name a new region gets until the user types one: "Region 1", "Region 2", … */
export function nextRegionName(existingNames) {
  let n = existingNames.length + 1;
  const taken = new Set(existingNames);
  while (taken.has(`Region ${n}`)) n++;
  return `Region ${n}`;
}
