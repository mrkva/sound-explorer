/**
 * Command registry shared by the desktop and web apps.
 *
 * SOURCE OF TRUTH: shared/js/commands.js (synced into both apps by scripts/sync-shared.mjs).
 *
 * One list of commands (label + shortcut) and one menu structure feed:
 *   - the keyboard handler in both apps,
 *   - every button in the page that carries a `data-cmd` attribute,
 *   - the native application menu on desktop,
 *   - the in-app menu bar on the web,
 *   - the keyboard-shortcuts dialog in both.
 *
 * Each app only supplies behaviour: `registry.bind(id, { run, enabled, checked })`.
 * A command an app does not bind is left out of its menus and shortcuts, so the
 * two apps cannot drift apart on naming or keys — only on what they implement.
 */

/** Shortcut syntax: modifiers in the order shift, mod, ctrl, alt, then the key.
 *  `mod` is Cmd on macOS and Ctrl elsewhere. Keys are lower-case `KeyboardEvent.key`
 *  names ("f", "arrowleft", "home", "escape"), with "space" for the space bar. */
export const COMMANDS = {
  'file.openFiles':        { label: 'Open files…', keys: ['mod+o'] },
  'file.openFolder':       { label: 'Open folder…', keys: ['shift+mod+o'] },
  'file.exportWav':        { label: 'Export selection as WAV…', keys: ['mod+e'] },
  'file.exportWavSpeed':   { label: 'Export at current speed…' },
  'file.exportImage':      { label: 'Export spectrogram image…', keys: ['shift+mod+e'] },
  'file.liveInput':        { label: 'Live input' },
  'file.record':           { label: 'Record live input' },
  'file.saveRecording':    { label: 'Save recording as WAV…' },

  'edit.clearSelection':   { label: 'Clear selection', keys: ['escape'] },
  'edit.goTo':             { label: 'Go to time…', keys: ['g'] },

  'view.zoomIn':           { label: 'Zoom in', keys: ['=', '+'] },
  'view.zoomOut':          { label: 'Zoom out', keys: ['-'] },
  'view.zoomFit':          { label: 'Zoom to fit', keys: ['f'] },
  'view.zoomSelection':    { label: 'Zoom to selection', keys: ['s'] },
  'view.focusSelection':   { label: 'Trim view to selection', keys: ['t'] },
  'view.showAll':          { label: 'Restore full view', keys: ['u'] },
  'view.brighter':         { label: 'Spectrogram brighter', keys: ['arrowup'] },
  'view.darker':           { label: 'Spectrogram darker', keys: ['arrowdown'] },
  'view.files':            { label: 'Files', keys: ['b'] },
  'view.inspector':        { label: 'Inspector', keys: ['i'] },
  'view.annotations':      { label: 'Regions' },
  'view.metadata':         { label: 'Metadata' },
  'view.display':          { label: 'Display settings' },
  'view.spectrum':         { label: 'Analyzer' },
  'view.meter':            { label: 'Level meter' },
  'view.darkTheme':        { label: 'Dark theme' },

  'transport.playPause':   { label: 'Play / pause', keys: ['space'] },
  'transport.stop':        { label: 'Stop' },
  'transport.start':       { label: 'Go to start', keys: ['home'] },
  'transport.end':         { label: 'Go to end', keys: ['end'] },
  'transport.back1':       { label: 'Back 1 second', keys: ['arrowleft'] },
  'transport.forward1':    { label: 'Forward 1 second', keys: ['arrowright'] },
  'transport.back10':      { label: 'Back 10 seconds', keys: ['shift+arrowleft'] },
  'transport.forward10':   { label: 'Forward 10 seconds', keys: ['shift+arrowright'] },
  'transport.loop':        { label: 'Loop selection', keys: ['l'] },

  'annotations.add':       { label: 'Add region from selection…', keys: ['m'] },
  'annotations.exportAll': { label: 'Export all regions as WAV…' },
  'annotations.save':      { label: 'Save region list…' },
  'annotations.load':      { label: 'Load region list…' },

  'process.normalize':     { label: 'Normalize…' },

  'help.shortcuts':        { label: 'Keyboard shortcuts', keys: ['?', 'shift+/'] },
  'help.help':             { label: 'Help' },
};

/** Menu structure. '-' is a separator. */
export const MENUS = [
  { id: 'file', label: 'File', items: ['file.openFiles', 'file.openFolder', '-', 'file.exportWav', 'file.exportWavSpeed', 'file.exportImage', '-', 'file.liveInput', 'file.record', 'file.saveRecording'] },
  { id: 'edit', label: 'Edit', items: ['edit.clearSelection', 'edit.goTo'] },
  { id: 'view', label: 'View', items: ['view.zoomIn', 'view.zoomOut', 'view.zoomFit', 'view.zoomSelection', '-', 'view.focusSelection', 'view.showAll', '-', 'view.brighter', 'view.darker', '-', 'view.files', 'view.inspector', 'view.meter', '-', 'view.annotations', 'view.metadata', 'view.display', 'view.spectrum', '-', 'view.darkTheme'] },
  { id: 'transport', label: 'Transport', items: ['transport.playPause', 'transport.stop', '-', 'transport.start', 'transport.end', 'transport.back1', 'transport.forward1', 'transport.back10', 'transport.forward10', '-', 'transport.loop'] },
  { id: 'annotations', label: 'Regions', items: ['annotations.add', '-', 'annotations.exportAll', 'annotations.save', 'annotations.load'] },
  { id: 'process', label: 'Process', items: ['process.normalize'] },
  { id: 'help', label: 'Help', items: ['help.shortcuts', 'help.help'] },
];

const MOD_ORDER = ['shift', 'mod', 'ctrl', 'meta', 'alt'];

/** Physical-key fallbacks, so shortcuts keep working on non-US layouts. */
const CODE_NAMES = {
  Space: 'space', Equal: '=', Minus: '-', NumpadAdd: '+', NumpadSubtract: '-', Slash: '/',
  ArrowLeft: 'arrowleft', ArrowRight: 'arrowright', ArrowUp: 'arrowup', ArrowDown: 'arrowdown',
  Home: 'home', End: 'end', Escape: 'escape',
};

const KEY_LABELS = {
  space: 'Space', escape: 'Esc', home: 'Home', end: 'End',
  arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓',
};

/** Key names Electron understands in an accelerator string. */
const ACCELERATOR_KEYS = {
  space: 'Space', escape: 'Esc', home: 'Home', end: 'End', '+': 'Plus',
  arrowleft: 'Left', arrowright: 'Right', arrowup: 'Up', arrowdown: 'Down',
};

export function detectMac() {
  const p = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
  return /mac|iphone|ipad/i.test(p);
}

function parseCombo(combo) {
  const parts = combo.split('+');
  // A trailing "+" is the plus key itself ("mod++" or just "+")
  let key = parts.pop();
  if (key === '' && combo.endsWith('+')) { key = '+'; if (parts[parts.length - 1] === '') parts.pop(); }
  const mods = MOD_ORDER.filter(m => parts.includes(m));
  return { mods, key };
}

const normalizeCombo = combo => { const { mods, key } = parseCombo(combo); return [...mods, key].join('+'); };

/** Every combo string a key event could match, most specific first. */
export function eventCombos(e, isMac) {
  const mods = [];
  if (e.shiftKey) mods.push('shift');
  if (isMac ? e.metaKey : e.ctrlKey) mods.push('mod');
  if (isMac && e.ctrlKey) mods.push('ctrl');
  if (!isMac && e.metaKey) mods.push('meta');
  if (e.altKey) mods.push('alt');

  const names = [];
  const key = e.key === ' ' ? 'space' : (e.key || '').toLowerCase();
  if (key) names.push(key);
  const code = e.code || '';
  const fromCode = CODE_NAMES[code]
    || (/^Key[A-Z]$/.test(code) ? code[3].toLowerCase() : null)
    || (/^Digit\d$/.test(code) ? code[5] : null);
  if (fromCode && !names.includes(fromCode)) names.push(fromCode);

  const out = [];
  for (const n of names) {
    out.push([...mods, n].join('+'));
    // Shift is ignored unless a shortcut asks for it: "+" and "?" need it to be
    // typed at all, and Shift+F should still be F.
    if (e.shiftKey) out.push([...mods.filter(m => m !== 'shift'), n].join('+'));
  }
  return out;
}

export class CommandRegistry {
  /**
   * @param {object} [opts]
   * @param {{setMenu: Function, onCommand: Function}|null} [opts.native]
   *   Desktop bridge. When given, the menu is native: Cmd/Ctrl shortcuts are
   *   left to it, and `refresh()` pushes the current menu state to it.
   */
  constructor({ native = null } = {}) {
    this.isMac = detectMac();
    this.native = native;
    this.bindings = new Map();
    this._keymap = new Map();
    this._refreshTimer = null;
    this._lastNative = '';
    this._openMenu = null;
    if (native && native.onCommand) native.onCommand(id => this.run(id));
    document.addEventListener('pointerdown', e => {
      if (!this._openMenu) return;
      if (this._openMenu.el.contains(e.target) || this._openMenu.btn.contains(e.target)) return;
      if (this._bar && this._bar.contains(e.target)) return;
      this.closeMenu();
    });
    window.addEventListener('blur', () => this.closeMenu());
    window.addEventListener('resize', () => this.closeMenu());
  }

  /** Attach behaviour to a command id. */
  bind(id, binding) {
    if (!COMMANDS[id]) throw new Error(`Unknown command: ${id}`);
    this.bindings.set(id, binding);
    for (const combo of COMMANDS[id].keys || []) this._keymap.set(normalizeCombo(combo), id);
    this.refresh();
    return this;
  }

  bindAll(map) {
    for (const [id, binding] of Object.entries(map)) this.bind(id, binding);
    return this;
  }

  has(id) { return this.bindings.has(id); }

  label(id) {
    const b = this.bindings.get(id);
    const own = b && b.label;
    return typeof own === 'function' ? own() : own || COMMANDS[id].label;
  }

  isEnabled(id) {
    const b = this.bindings.get(id);
    if (!b) return false;
    try { return b.enabled ? !!b.enabled() : true; } catch (e) { return false; }
  }

  isChecked(id) {
    const b = this.bindings.get(id);
    if (!b || !b.checked) return null;
    try { return !!b.checked(); } catch (e) { return false; }
  }

  /** Pressed state for a button. Same as checked, unless the binding gives a
   *  `pressed` of its own (Play is pressed while playing, but is no checkbox). */
  isPressed(id) {
    const b = this.bindings.get(id);
    if (b && b.pressed) { try { return !!b.pressed(); } catch (e) { return false; } }
    return this.isChecked(id);
  }

  run(id) {
    const b = this.bindings.get(id);
    if (!b || !this.isEnabled(id)) return false;
    try {
      b.run();
    } finally {
      // A native checkbox item flips itself when clicked; always resend the real state
      this._lastNative = '';
      this.refresh();
    }
    return true;
  }

  /** Shortcut as shown to the user ("⇧⌘O", "Ctrl+Shift+O", "F"). */
  shortcut(id) {
    const combo = (COMMANDS[id].keys || [])[0];
    if (!combo) return '';
    const { mods, key } = parseCombo(combo);
    const name = KEY_LABELS[key] || (key.length === 1 ? key.toUpperCase() : key);
    if (this.isMac) {
      const sym = { shift: '⇧', mod: '⌘', ctrl: '⌃', alt: '⌥' };
      return mods.map(m => sym[m] || '').join('') + name;
    }
    const word = { shift: 'Shift', mod: 'Ctrl', ctrl: 'Ctrl', alt: 'Alt' };
    return [...['mod', 'ctrl', 'alt', 'shift'].filter(m => mods.includes(m)).map(m => word[m]), name].join('+');
  }

  // ── Keyboard ──────────────────────────────────────────────────────

  /** Handle a keydown. Returns true when a command ran. */
  handleKeydown(e) {
    const t = e.target;
    const tag = t && t.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || (t && t.isContentEditable)) {
      if (e.key === 'Escape') t.blur();
      return false;
    }
    if (this._openMenu) {
      if (e.key === 'Escape') { e.preventDefault(); this.closeMenu(); }
      return false;
    }
    if (document.querySelector('dialog[open]')) return false;

    for (const combo of eventCombos(e, this.isMac)) {
      const id = this._keymap.get(combo);
      if (!id) continue;
      // With a native menu, Cmd/Ctrl shortcuts belong to it — running them here too would fire twice
      if (this.native && /(^|\+)mod\+/.test(combo)) return false;
      if (!this.isEnabled(id)) return false;
      e.preventDefault();
      this.run(id);
      return true;
    }
    return false;
  }

  attachKeyboard(target = document) {
    target.addEventListener('keydown', e => this.handleKeydown(e));
  }

  // ── Menus ─────────────────────────────────────────────────────────

  /** Menus with unbound commands and stray separators removed. */
  visibleMenus() {
    const out = [];
    for (const menu of MENUS) {
      const items = [];
      for (const it of menu.items) {
        if (it === '-') { if (items.length && items[items.length - 1] !== '-') items.push('-'); }
        else if (this.has(it)) items.push(it);
      }
      while (items[items.length - 1] === '-') items.pop();
      if (items.length) out.push({ id: menu.id, label: menu.label, items });
    }
    return out;
  }

  /** Serialisable menu description for the desktop main process. */
  nativeTemplate() {
    return this.visibleMenus().map(menu => ({
      id: menu.id,
      label: menu.label,
      items: menu.items.map(id => {
        if (id === '-') return { type: 'separator' };
        const checked = this.isChecked(id);
        const combo = (COMMANDS[id].keys || [])[0];
        let accelerator = null;
        let registered = false;
        if (combo) {
          const { mods, key } = parseCombo(combo);
          const word = { shift: 'Shift', mod: 'CmdOrCtrl', ctrl: 'Ctrl', alt: 'Alt' };
          accelerator = [...mods.map(m => word[m]), ACCELERATOR_KEYS[key] || key.toUpperCase()].join('+');
          // Only Cmd/Ctrl shortcuts are given to the system. A bare key (F, Space)
          // registered there would also fire while typing in a text field.
          registered = mods.includes('mod');
        }
        return {
          id,
          label: this.label(id),
          type: checked === null ? 'normal' : 'checkbox',
          checked: !!checked,
          enabled: this.isEnabled(id),
          accelerator,
          registered,
          hint: this.shortcut(id),
        };
      }),
    }));
  }

  /** Tell the registry that app state changed (selection, session, panels…).
   *  Cheap to call often: it is debounced and only touches what differs. */
  refresh() {
    if (this._refreshTimer) return;
    this._refreshTimer = setTimeout(() => {
      this._refreshTimer = null;
      this.syncButtons();
      if (!this.native || !this.native.setMenu) return;
      const template = this.nativeTemplate();
      const json = JSON.stringify(template);
      if (json === this._lastNative) return;
      this._lastNative = json;
      this.native.setMenu(template);
    }, 50);
  }

  /** Keep state fresh without every code path having to remember to say so:
   *  after any interaction, and on a slow tick for changes nobody clicked for
   *  (playback reaching the end, a file finishing loading). */
  autoRefresh(interval = 400) {
    for (const type of ['pointerup', 'keyup', 'change']) {
      window.addEventListener(type, () => this.refresh(), true);
    }
    setInterval(() => { if (!document.hidden) this.refresh(); }, interval);
    this.refresh();
  }

  // ── Buttons ───────────────────────────────────────────────────────

  /**
   * Wire every element with `data-cmd="<id>"` (runs the command) or
   * `data-cmd-menu="<id> <id> - <id>"` (opens those commands as a menu).
   * `data-show="enabled"` hides the element while its command is unavailable.
   */
  attachButtons(root = document) {
    this._buttonRoot = root;
    root.addEventListener('click', (e) => {
      const el = e.target.closest ? e.target.closest('[data-cmd], [data-cmd-menu]') : null;
      if (!el || el.disabled) return;
      if (el.dataset.cmd) {
        this.run(el.dataset.cmd);
      } else if (this._openMenu && this._openMenu.btn === el) {
        this.closeMenu();
      } else {
        this._openPopup(el.dataset.cmdMenu.split(/\s+/), el, { label: el.title || el.textContent.trim() });
      }
    });
    this.syncButtons();
  }

  /** Bring every data-cmd element in line with its command's current state. */
  syncButtons() {
    const root = this._buttonRoot;
    if (!root) return;
    for (const el of root.querySelectorAll('[data-cmd]')) {
      const id = el.dataset.cmd;
      const bound = this.has(id);
      const enabled = bound && this.isEnabled(id);
      if (el.disabled !== !enabled) el.disabled = !enabled;
      const checked = bound ? this.isPressed(id) : null;
      if (checked === null) {
        if (el.hasAttribute('aria-pressed')) el.removeAttribute('aria-pressed');
      } else if (el.getAttribute('aria-pressed') !== String(checked)) {
        el.setAttribute('aria-pressed', String(checked));
      }
      if (el.dataset.show === 'enabled' || !bound) {
        const hide = !enabled;
        if (el.hidden !== hide) el.hidden = hide;
      }
      if (bound && !el.dataset.tip) {
        const key = this.shortcut(id);
        const tip = this.label(id).replace(/…$/, '') + (key ? ` (${key})` : '');
        if (el.title !== tip) el.title = tip;
      }
    }
    for (const el of root.querySelectorAll('[data-cmd-menu]')) {
      const any = el.dataset.cmdMenu.split(/\s+/).some(id => id !== '-' && this.has(id) && this.isEnabled(id));
      if (el.disabled !== !any) el.disabled = !any;
    }
  }

  /** Build the in-app menu bar (web). */
  mountMenubar(el) {
    el.setAttribute('role', 'menubar');
    el.textContent = '';
    this._bar = el;
    for (const menu of this.visibleMenus()) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'menubar-item';
      btn.textContent = menu.label;
      btn.dataset.menu = menu.id;
      btn.setAttribute('role', 'menuitem');
      btn.setAttribute('aria-haspopup', 'menu');
      btn.setAttribute('aria-expanded', 'false');
      btn.addEventListener('click', () => {
        if (this._openMenu && this._openMenu.btn === btn) this.closeMenu();
        else this._showMenu(menu.id, btn);
      });
      btn.addEventListener('pointerenter', () => {
        if (this._openMenu && this._openMenu.btn !== btn) this._showMenu(menu.id, btn);
      });
      btn.addEventListener('keydown', e => {
        if (e.key === 'ArrowDown') { e.preventDefault(); this._showMenu(menu.id, btn, true); }
      });
      el.appendChild(btn);
    }
  }

  closeMenu() {
    if (!this._openMenu) return;
    this._openMenu.el.remove();
    this._openMenu.btn.classList.remove('open');
    this._openMenu.btn.setAttribute('aria-expanded', 'false');
    this._openMenu = null;
  }

  _showMenu(menuId, btn, focusFirst = false) {
    const menu = this.visibleMenus().find(m => m.id === menuId);
    if (menu) this._openPopup(menu.items, btn, { label: menu.label, bar: true, focusFirst });
  }

  /** Open a list of command ids ('-' = separator) as a menu under `btn`. */
  _openPopup(ids, btn, { label = '', bar = false, focusFirst = false } = {}) {
    this.closeMenu();
    // Leave out what this app does not implement, then tidy the separators
    const items = [];
    for (const id of ids) {
      if (id === '-') { if (items.length && items[items.length - 1] !== '-') items.push('-'); }
      else if (this.has(id)) items.push(id);
    }
    while (items[items.length - 1] === '-') items.pop();
    if (!items.length) return;

    const pop = document.createElement('div');
    pop.className = 'menu-popup';
    pop.setAttribute('role', 'menu');
    pop.setAttribute('aria-label', label);
    for (const id of items) {
      if (id === '-') {
        const hr = document.createElement('div');
        hr.className = 'menu-separator';
        hr.setAttribute('role', 'separator');
        pop.appendChild(hr);
        continue;
      }
      const checked = this.isChecked(id);
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'menu-item';
      item.setAttribute('role', checked === null ? 'menuitem' : 'menuitemcheckbox');
      if (checked !== null) item.setAttribute('aria-checked', String(checked));
      item.disabled = !this.isEnabled(id);
      for (const [cls, text] of [['menu-check', checked ? '✓' : ''], ['menu-label', this.label(id)], ['menu-key', this.shortcut(id)]]) {
        const span = document.createElement('span');
        span.className = cls;
        span.textContent = text;
        item.appendChild(span);
      }
      item.addEventListener('click', () => { this.closeMenu(); this.run(id); });
      pop.appendChild(item);
    }
    pop.addEventListener('keydown', e => {
      const entries = [...pop.querySelectorAll('.menu-item:not(:disabled)')];
      const i = entries.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); (entries[i + 1] || entries[0])?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); (entries[i - 1] || entries[entries.length - 1])?.focus(); }
      else if (bar && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        const tops = [...this._bar.querySelectorAll('.menubar-item')];
        const next = tops[(tops.indexOf(btn) + (e.key === 'ArrowRight' ? 1 : -1) + tops.length) % tops.length];
        this._showMenu(next.dataset.menu, next, true);
      } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.closeMenu(); btn.focus(); }
    });

    document.body.appendChild(pop);
    const r = btn.getBoundingClientRect();
    const left = Math.max(4, Math.min(r.left, window.innerWidth - pop.offsetWidth - 4));
    pop.style.left = `${left}px`;
    pop.style.top = `${r.bottom}px`;
    pop.style.maxHeight = `${Math.max(120, window.innerHeight - r.bottom - 8)}px`;
    btn.classList.add('open');
    btn.setAttribute('aria-expanded', 'true');
    this._openMenu = { el: pop, btn };
    if (focusFirst) pop.querySelector('.menu-item:not(:disabled)')?.focus();
  }

  // ── Shortcuts dialog ──────────────────────────────────────────────

  /** Fill a <table> with every bound command that has a shortcut, grouped by menu. */
  fillShortcutsTable(table, extraSections = []) {
    table.textContent = '';
    const section = (title, rows) => {
      if (!rows.length) return;
      const head = table.insertRow();
      const th = document.createElement('th');
      th.colSpan = 2;
      th.textContent = title;
      head.appendChild(th);
      for (const [what, keys] of rows) {
        const tr = table.insertRow();
        tr.insertCell().textContent = what;
        tr.insertCell().textContent = keys;
      }
    };
    for (const menu of this.visibleMenus()) {
      section(menu.label, menu.items.filter(id => id !== '-' && this.shortcut(id)).map(id => [this.label(id), this.shortcut(id)]));
    }
    for (const [title, rows] of extraSections) section(title, rows);
  }
}
