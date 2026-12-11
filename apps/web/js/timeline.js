/**
 * The time ruler, the Files and Regions lanes above the spectrogram, and the
 * navigator below it (the overview waveform with a draggable window that works
 * as the scrollbar).
 *
 * SOURCE OF TRUTH: shared/js/timeline.js (synced into both apps by scripts/sync-shared.mjs).
 *
 * The two apps keep time differently (seconds on desktop, samples on the web),
 * so this module only talks to a small adapter, always in seconds:
 *
 *   view()        → { start, end, total, min, max }   visible range, session length, pannable range
 *   setView(a, b)                                     pan / zoom
 *   playhead()    → seconds | null
 *   seek(t)
 *   selection()   → { start, end } | null
 *   files()       → [{ name, start, end, clock }]     clock = time of day in seconds at the file's start, or null
 *   regions()     → [{ label, start, end }]
 *   showFile(i), showRegion(i)                        a lane item was clicked
 *   live()        → seconds shown in live mode, or 0  (the ruler then counts back from "now")
 *
 * Nothing has to notify the timeline: it compares a cheap snapshot of that state
 * once per frame and only redraws what changed.
 */

const NICE = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 21600, 43200, 86400];
const MINOR = { 0.01: 5, 0.02: 2, 0.05: 5, 0.1: 5, 0.2: 2, 0.5: 5, 1: 5, 2: 2, 5: 5, 10: 5, 15: 3, 30: 3, 60: 4, 120: 4, 300: 5, 600: 5, 900: 3, 1800: 3, 3600: 4, 7200: 4, 14400: 4, 21600: 6, 43200: 6, 86400: 4 };

const pad = (n) => String(n).padStart(2, '0');

/** Seconds of the day → HH:MM:SS, with decimals when the ticks are closer than a second. */
export function formatClock(sec, step = 1) {
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  const scale = 10 ** decimals;
  let units = Math.round((((sec % 86400) + 86400) % 86400) * scale);
  const frac = units % scale;
  units = Math.floor(units / scale) % 86400;
  const text = `${pad(Math.floor(units / 3600))}:${pad(Math.floor((units % 3600) / 60))}:${pad(units % 60)}`;
  return decimals ? `${text}.${String(frac).padStart(decimals, '0')}` : text;
}

/** Seconds from the session start → M:SS or H:MM:SS. */
export function formatPosition(sec, step = 1) {
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  const scale = 10 ** decimals;
  let units = Math.round(Math.max(0, sec) * scale);
  const frac = units % scale;
  units = Math.floor(units / scale);
  const h = Math.floor(units / 3600);
  const m = Math.floor((units % 3600) / 60);
  const text = h ? `${h}:${pad(m)}:${pad(units % 60)}` : `${m}:${pad(units % 60)}`;
  return decimals ? `${text}.${String(frac).padStart(decimals, '0')}` : text;
}

export class Timeline {
  /**
   * @param {object} adapter  see the top of this file
   * @param {object} els      { ruler, rulerGutter, files, regions, navTrack, navWindow }
   */
  constructor(adapter, els) {
    this.a = adapter;
    this.els = els;
    this.canvas = els.ruler.querySelector('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.headEl = els.ruler.querySelector('.tl-head');
    this.selEl = els.ruler.querySelector('.tl-sel');
    this._sig = {};
    this._bindRuler();
    this._bindNavigator();
    const tick = () => { this._frame(); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }

  // ── Per-frame check ───────────────────────────────────────────────

  _frame() {
    if (document.hidden || !this.els.ruler.offsetParent) return;
    let v, files, regions, live;
    try {
      v = this.a.view();
      live = this.a.live ? this.a.live() : 0;
      files = live || !v ? [] : this.a.files();
      regions = live || !v ? [] : this.a.regions();
    } catch (e) { return; }
    const width = this.els.ruler.clientWidth;
    const theme = document.documentElement.dataset.theme || '';
    const has = !!v && v.total > 0 && v.end > v.start;

    const viewSig = has ? `${v.start}|${v.end}|${v.total}|${width}|${theme}|${live}|${files.length}|${files.length ? files[0].clock : ''}` : `none|${width}|${theme}|${live}`;
    if (viewSig !== this._sig.view) {
      this._sig.view = viewSig;
      this._sig.files = this._sig.regions = this._sig.nav = null;
      this._drawRuler(has || live ? v : null, files, live, width);
    }
    if (!has || live) {
      if (this._sig.files !== 'empty') {
        this._sig.files = this._sig.regions = 'empty';
        this.els.files.textContent = '';
        this.els.regions.textContent = '';
        this.els.navWindow.hidden = true;
        this.headEl.hidden = this.selEl.hidden = true;
      }
      return;
    }

    const span = v.end - v.start;
    const filesSig = files.map(f => `${f.start},${f.end},${f.name}`).join(';');
    if (filesSig !== this._sig.files) {
      this._sig.files = filesSig;
      this._fillLane(this.els.files, files, v, (f) => f.name, (f) => this._fileTitle(f), (i) => this.a.showFile(i), 'tl-file');
    }
    const regionsSig = regions.map(r => `${r.start},${r.end},${r.label}`).join(';');
    if (regionsSig !== this._sig.regions) {
      this._sig.regions = regionsSig;
      this._fillLane(this.els.regions, regions, v, (r) => r.label, (r) => `${r.label}\n${formatPosition(r.start)} – ${formatPosition(r.end)}`, (i) => this.a.showRegion(i), 'tl-region');
    }

    // Playhead and selection on the ruler (cheap: two elements moved with CSS)
    const head = this.a.playhead();
    const headX = head === null || head < v.start || head > v.end ? null : Math.round(((head - v.start) / span) * width);
    if (headX !== this._sig.head) {
      this._sig.head = headX;
      this.headEl.hidden = headX === null;
      if (headX !== null) this.headEl.style.transform = `translateX(${headX}px)`;
    }
    const sel = this.a.selection();
    const selSig = sel && sel.end > v.start && sel.start < v.end
      ? `${Math.round(((Math.max(sel.start, v.start) - v.start) / span) * width)}|${Math.round(((Math.min(sel.end, v.end) - v.start) / span) * width)}` : '';
    if (selSig !== this._sig.sel) {
      this._sig.sel = selSig;
      this.selEl.hidden = !selSig;
      if (selSig) {
        const [x1, x2] = selSig.split('|').map(Number);
        this.selEl.style.left = `${x1}px`;
        this.selEl.style.width = `${Math.max(1, x2 - x1)}px`;
      }
    }

    // Navigator window
    const navSig = `${v.start}|${v.end}|${v.total}`;
    if (navSig !== this._sig.nav) {
      this._sig.nav = navSig;
      const win = this.els.navWindow;
      win.hidden = false;
      win.style.left = `${(v.start / v.total) * 100}%`;
      win.style.width = `${Math.max(0, (span / v.total) * 100)}%`;
    }
  }

  // ── Ruler ─────────────────────────────────────────────────────────

  _drawRuler(v, files, live, width) {
    const height = this.els.ruler.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    const c = this.canvas, ctx = this.ctx;
    if (c.width !== Math.round(width * dpr) || c.height !== Math.round(height * dpr)) {
      c.width = Math.round(width * dpr);
      c.height = Math.round(height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const hasClock = !live && files.length > 0 && files[0].clock !== null && files[0].clock !== undefined;
    this.els.rulerGutter.classList.toggle('no-clock', !hasClock);
    this.els.rulerGutter.classList.toggle('is-live', !!live);
    if (!v || width <= 0) return;

    const css = getComputedStyle(this.els.ruler);
    const ink = css.getPropertyValue('--ink').trim() || '#000';
    const dim = css.getPropertyValue('--ink-3').trim() || '#888';
    const clockColor = css.getPropertyValue('--clock').trim() || ink;
    const rule = css.getPropertyValue('--rule').trim() || ink;
    const family = css.fontFamily;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.lineWidth = 1;

    const start = live ? -live : v.start;
    const end = live ? 0 : v.end;
    const span = end - start;
    const step = NICE.find(n => (n / span) * width >= 96) || NICE[NICE.length - 1];
    const minor = step / (MINOR[step] || 5);
    const x = (t) => ((t - start) / span) * width;

    const mark = (t, major) => {
      const px = Math.round(x(t)) + 0.5;
      if (px < 0 || px > width) return;
      ctx.strokeStyle = major ? rule : dim;
      ctx.beginPath();
      ctx.moveTo(px, major ? height - 9 : height - 4);
      ctx.lineTo(px, height);
      ctx.stroke();
    };
    const label = (t, top, bottom) => {
      const px = Math.round(x(t)) + 4;
      if (px > width - 8) return;
      ctx.font = `500 12px ${family}`;
      ctx.fillStyle = hasClock ? clockColor : ink;
      ctx.fillText(top, px, 15);
      if (bottom) {
        ctx.font = `11px ${family}`;
        ctx.fillStyle = dim;
        ctx.fillText(bottom, px, 29);
      }
    };

    if (live) {
      // Live input: the right edge is now, labels count back from it
      for (let t = Math.ceil(start / minor) * minor; t <= 0 + 1e-9; t += minor) mark(t, false);
      for (let t = Math.ceil(start / step) * step; t <= 0 + 1e-9; t += step) {
        mark(t, true);
        label(t, Math.abs(t) < 1e-9 ? 'now' : `−${formatPosition(-t, step)}`, '');
      }
      return;
    }

    if (!hasClock) {
      for (let t = Math.ceil(start / minor) * minor; t <= end; t += minor) mark(t, false);
      for (let t = Math.ceil(start / step) * step; t <= end; t += step) {
        mark(t, true);
        label(t, formatPosition(t, step), '');
      }
      return;
    }

    // With timecode the ticks sit on round times of day. Recordings can have
    // gaps between files, so each file places its own ticks.
    for (const f of files) {
      if (f.end <= start || f.start >= end || f.clock === null || f.clock === undefined) continue;
      const from = Math.max(f.start, start), to = Math.min(f.end, end);
      const clockAt = (t) => f.clock + (t - f.start);
      const posAt = (clock) => f.start + (clock - f.clock);
      for (let k = Math.ceil(clockAt(from) / minor - 1e-9) * minor; posAt(k) < to; k += minor) mark(posAt(k), false);
      for (let k = Math.ceil(clockAt(from) / step - 1e-9) * step; posAt(k) < to; k += step) {
        const t = posAt(k);
        mark(t, true);
        label(t, formatClock(k, step), formatPosition(t, step));
      }
    }
  }

  _bindRuler() {
    const el = this.els.ruler;
    const timeAt = (e) => {
      const v = this.a.view();
      if (!v || !(v.total > 0) || (this.a.live && this.a.live())) return null;
      const r = el.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      return v.start + frac * (v.end - v.start);
    };
    // Click or drag on the ruler moves the playhead
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const t = timeAt(e);
      if (t === null) return;
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ }
      this.a.seek(t);
      const move = (ev) => { const tt = timeAt(ev); if (tt !== null) this.a.seek(tt); };
      const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    });
  }

  // ── Lanes ─────────────────────────────────────────────────────────

  _fileTitle(f) {
    const length = formatPosition(f.end - f.start);
    return f.clock === null || f.clock === undefined
      ? `${f.name}\n${length}`
      : `${f.name}\n${formatClock(f.clock)} – ${formatClock(f.clock + (f.end - f.start))} (${length})`;
  }

  _fillLane(lane, items, v, text, title, onClick, className) {
    lane.textContent = '';
    const span = v.end - v.start;
    items.forEach((item, i) => {
      if (item.end <= v.start || item.start >= v.end) return;
      const left = ((item.start - v.start) / span) * 100;
      const right = ((item.end - v.start) / span) * 100;
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = className + (left < 0 ? ' cut-l' : '') + (right > 100 ? ' cut-r' : '');
      cell.style.left = `${Math.max(0, left)}%`;
      cell.style.width = `${Math.min(100, right) - Math.max(0, left)}%`;
      cell.textContent = text(item);
      cell.title = title(item);
      cell.addEventListener('click', () => onClick(i));
      lane.appendChild(cell);
    });
  }

  // ── Navigator ─────────────────────────────────────────────────────

  _bindNavigator() {
    const track = this.els.navTrack, win = this.els.navWindow;
    track.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const v = this.a.view();
      if (!v || !(v.total > 0) || (this.a.live && this.a.live())) return;
      e.preventDefault();
      const rect = track.getBoundingClientRect();
      const timeAt = (ev) => ((ev.clientX - rect.left) / rect.width) * v.total;
      const lo = v.min ?? 0, hi = v.max ?? v.total;
      const span = v.end - v.start;
      const minSpan = Math.min(span, Math.max(0.02, (12 / rect.width) * v.total));
      const edge = e.target.closest('i');
      const mode = edge ? (edge.classList.contains('l') ? 'left' : 'right') : 'pan';
      const pan = (center) => {
        const start = Math.max(lo, Math.min(hi - span, center - span / 2));
        this.a.setView(start, start + span);
      };
      // Pressing outside the window brings the window there, then drags it
      let grab = timeAt(e) - (v.start + span / 2);
      if (mode === 'pan' && !win.contains(e.target)) { grab = 0; pan(timeAt(e)); }
      const move = (ev) => {
        const t = timeAt(ev);
        if (mode === 'pan') pan(t - grab);
        else if (mode === 'left') this.a.setView(Math.max(lo, Math.min(t, v.end - minSpan)), v.end);
        else this.a.setView(v.start, Math.min(hi, Math.max(t, v.start + minSpan)));
      };
      const up = () => {
        track.removeEventListener('pointermove', move);
        track.removeEventListener('pointerup', up);
        track.removeEventListener('pointercancel', up);
        win.classList.remove('dragging');
      };
      try { track.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ }
      win.classList.add('dragging');
      track.addEventListener('pointermove', move);
      track.addEventListener('pointerup', up);
      track.addEventListener('pointercancel', up);
    });
  }
}
