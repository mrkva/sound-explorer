// Sound Explorer — shell mockup. Behaviour is simulated: no audio, no file access.
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const app = $('#app'), frame = $('#frame');
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ── Session model (stands in for three stitched BWF files, one 4 s gap) ──
  const S = {
    dur: 120, start: 5 * 3600 + 12 * 60, nyq: 24000,
    files: [
      { name: '260404_0001.wav', t0: 0, len: 40 },
      { name: '260404_0002.wav', t0: 40, len: 40 },
      { name: '260404_0003.wav', t0: 80, len: 40, gap: 4 },
    ],
    v0: 0, v1: 120, pos: 0, sel: null, focus: null,
    loop: false, playing: false, speed: 1, unit: 'position',
    regions: [
      { id: 1, name: 'Blackbird, close', a: 38, b: 52 },
      { id: 2, name: 'Wren trill', a: 70, b: 78 },
    ],
    curRegion: null, nextId: 3,
    fmin: 0, fmax: 24000, log: false, bright: 0, contrast: 90, cmap: 'viridis',
    platform: 'web',
  };

  // ── Time helpers ─────────────────────────────────────────────────
  const gapBefore = t => S.files.reduce((g, f) => g + (f.gap && t >= f.t0 ? f.gap : 0), 0);
  const clockAt = t => S.start + t + gapBefore(t);
  function fromClock(c) {
    let t = c - S.start;
    for (const f of S.files) if (f.gap) { if (t >= f.t0 + f.gap) t -= f.gap; else if (t > f.t0) t = f.t0; }
    return t;
  }
  const p2 = n => String(n).padStart(2, '0');
  function fmtPos(t, dec = 2) {
    const k = 10 ** dec; t = Math.round(Math.max(0, t) * k) / k;
    const m = Math.floor(t / 60), s = t - m * 60;
    return `${m}:${s.toFixed(dec).padStart(dec ? dec + 3 : 2, '0')}`;
  }
  function fmtClock(c, dec = 0) {
    const k = 10 ** dec; c = Math.round((((c % 86400) + 86400) % 86400) * k) / k;
    const h = Math.floor(c / 3600), m = Math.floor((c - h * 3600) / 60), s = c - h * 3600 - m * 60;
    return `${p2(h)}:${p2(m)}:${s.toFixed(dec).padStart(dec ? dec + 3 : 2, '0')}`;
  }
  function parseTime(str) {
    const parts = String(str).trim().split(':').map(Number);
    if (!parts.length || parts.some(n => !isFinite(n))) return null;
    return { n: parts.length, sec: parts.reduce((a, p) => a * 60 + p, 0) };
  }
  const fmtUnit = t => S.unit === 'clock' ? fmtClock(clockAt(t), 2) : fmtPos(t);
  function parseUnit(str) {
    const p = parseTime(str); if (!p) return null;
    return clamp(S.unit === 'clock' ? fromClock(p.sec) : p.sec, 0, S.dur);
  }
  const fmtLen = d => fmtPos(d);

  // ── Synthetic spectrogram data ───────────────────────────────────
  const OW = 3000, OH = 256;
  const I = new Float32Array(OW * OH), env = new Float32Array(OW);
  (function synth() {
    let a = 7; const rnd = () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    for (let y = 0; y < OH; y++) { const f = y / OH * S.nyq, rum = 0.5 * Math.exp(-f / 260); for (let x = 0; x < OW; x++) I[y * OW + x] = 0.14 + 0.2 * Math.exp(-f / 7000) + rnd() * 0.1 + rum; }
    const add = (x, f, amp) => { const r = f / S.nyq * OH; if (r < 0 || r >= OH) return; const r0 = Math.round(r); for (let d = -4; d <= 4; d++) { const y = r0 + d; if (y >= 0 && y < OH) I[y * OW + x] += amp * Math.exp(-d * d / 5); } };
    let t = 0.4;
    while (t < S.dur - 1) {
      const kind = ['chirp', 'chirp', 'tone', 'trill', 'burst', 'chirp'][Math.floor(rnd() * 6)];
      const f0 = 1600 + rnd() * 7000, d = 0.25 + rnd() * 1.5, amp = 0.35 + rnd() * 0.6;
      const x0 = Math.floor(t / S.dur * OW), x1 = Math.min(OW - 1, Math.floor((t + d) / S.dur * OW));
      for (let x = x0; x <= x1; x++) {
        const p = (x - x0) / Math.max(1, x1 - x0), e = Math.sin(Math.PI * p) ** 2 * amp;
        if (kind === 'burst') { for (let y = 4; y < OH * 0.7; y++) I[y * OW + x] += e * 0.35 * rnd(); env[x] += e * 0.5; continue; }
        const f = kind === 'chirp' ? f0 * (1 + 0.7 * p) : kind === 'tone' ? f0 * 0.55 : f0 * (1 + 0.14 * Math.sin(2 * Math.PI * 22 * p * d));
        add(x, f, e); add(x, f * 2, e * 0.5); add(x, f * 3, e * 0.25);
        env[x] += e;
      }
      t += 0.15 + rnd() * 1.1;
    }
    for (let x = 0; x < OW; x++) env[x] = Math.min(1, 0.06 + env[x] * 0.9 + rnd() * 0.03);
  })();

  const CMAPS = {
    viridis: [[68, 1, 84], [72, 40, 120], [62, 74, 137], [49, 104, 142], [38, 130, 142], [31, 158, 137], [53, 183, 121], [109, 205, 89], [180, 222, 44], [253, 231, 37]],
    magma: [[0, 0, 4], [28, 16, 68], [79, 18, 123], [129, 37, 129], [181, 54, 122], [229, 80, 100], [251, 135, 97], [254, 194, 135], [252, 253, 191]],
    gray: [[8, 8, 8], [250, 250, 250]],
  };
  const off = document.createElement('canvas'); off.width = OW; off.height = OH;
  function recolor() {
    const st = CMAPS[S.cmap], lut = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) { const p = i / 255 * (st.length - 1), k = Math.min(st.length - 2, Math.floor(p)), u = p - k; for (let c = 0; c < 3; c++) lut[i * 3 + c] = st[k][c] + (st[k + 1][c] - st[k][c]) * u; }
    const octx = off.getContext('2d'), img = octx.createImageData(OW, OH), d = img.data;
    const gain = 1 + S.bright / 40, span = 0.95 * S.contrast / 90;
    for (let y = 0; y < OH; y++) for (let x = 0; x < OW; x++) {
      const v = clamp((I[y * OW + x] * gain - 0.06) / span, 0, 1) * 255 | 0, o = ((OH - 1 - y) * OW + x) * 4;
      d[o] = lut[v * 3]; d[o + 1] = lut[v * 3 + 1]; d[o + 2] = lut[v * 3 + 2]; d[o + 3] = 255;
    }
    octx.putImageData(img, 0, 0);
  }

  // ── Elements ─────────────────────────────────────────────────────
  const E = {
    cv: $('#cv'), spectro: $('#spectro'), ruler: $('#ruler'), laneF: $('#lane-files'), laneR: $('#lane-regions'), axis: $('#axis'),
    head: $('#head'), selrect: $('#selrect'), selbar: $('#selbar'), nav: $('#nav'), navCv: $('#nav-cv'), navWin: $('#nav-win'), navHead: $('#nav-head'),
    selact: $('#selact'), dimL: $('#dim-l'), dimR: $('#dim-r'), rdPos: $('#rd-pos'), rdClock: $('#rd-clock'),
    fStart: $('#f-start'), fEnd: $('#f-end'), fLen: $('#f-len'), msg: $('#st-msg'), cur: $('#st-cursor'),
  };
  const W = () => E.spectro.clientWidth;
  const xOf = t => (t - S.v0) / (S.v1 - S.v0) * W();
  const tOf = x => S.v0 + x / W() * (S.v1 - S.v0);
  const setMsg = m => { E.msg.textContent = m; };
  const stub = what => setMsg(`${what} — simulated in this mockup`);

  // ── Frequency axis ───────────────────────────────────────────────
  const fLo = () => S.log ? Math.max(S.fmin, 50) : S.fmin;
  function yOfF(f, h) { return S.log ? h * (1 - Math.log(f / fLo()) / Math.log(S.fmax / fLo())) : h * (1 - (f - S.fmin) / (S.fmax - S.fmin)); }
  function fOfY(y, h) { return S.log ? fLo() * (S.fmax / fLo()) ** (1 - y / h) : S.fmin + (1 - y / h) * (S.fmax - S.fmin); }
  const fmtF = f => f >= 1000 ? `${+(f / 1000).toFixed(f % 1000 ? 1 : 0)}k` : `${Math.round(f)}`;
  function drawAxis() {
    const h = E.spectro.clientHeight; let ticks = [];
    if (S.log) ticks = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].filter(f => f >= fLo() && f <= S.fmax);
    else { const span = S.fmax - S.fmin, step = [100, 200, 500, 1000, 2000, 2500, 5000].find(s => span / s <= Math.max(3, h / 44)) || 5000; for (let f = Math.ceil(S.fmin / step) * step; f <= S.fmax; f += step) ticks.push(f); }
    E.axis.innerHTML = '<span class="unit-l">Hz</span>' + ticks.map(f => { const y = yOfF(f, h); return y > 22 && y < h - 6 ? `<span style="top:${y}px">${fmtF(f)}</span>` : ''; }).join('');
  }

  // ── Drawing ──────────────────────────────────────────────────────
  function drawSpectro() {
    const dpr = window.devicePixelRatio || 1, w = E.spectro.clientWidth, h = E.spectro.clientHeight;
    if (!w || !h) return;
    if (E.cv.width !== Math.round(w * dpr) || E.cv.height !== Math.round(h * dpr)) { E.cv.width = Math.round(w * dpr); E.cv.height = Math.round(h * dpr); }
    const ctx = E.cv.getContext('2d'), sx = S.v0 / S.dur * OW, sw = (S.v1 - S.v0) / S.dur * OW;
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    if (!S.log) ctx.drawImage(off, sx, (1 - S.fmax / S.nyq) * OH, sw, (S.fmax - S.fmin) / S.nyq * OH, 0, 0, E.cv.width, E.cv.height);
    else for (let y = 0; y < E.cv.height; y++) { const f = fOfY(y + 0.5, E.cv.height); ctx.drawImage(off, sx, clamp((1 - f / S.nyq) * OH, 0, OH - 1), sw, 1, 0, y, E.cv.width, 1); }
  }
  function drawRuler() {
    const w = W(), span = S.v1 - S.v0, want = span / Math.max(1, w / 112);
    const step = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find(s => s >= want) || 600;
    const dec = step < 0.1 ? 2 : step < 1 ? 1 : 0;
    let h = '';
    for (let t = Math.ceil(S.v0 / step - 1e-9) * step; t <= S.v1 + 1e-9; t += step) {
      const x = xOf(t); if (x > w - 2) break;
      h += `<div class="tick" style="left:${x}px"><span class="ck">${fmtClock(clockAt(t + 1e-9), dec)}</span><span class="ps">${fmtPos(t, dec)}</span></div>`;
    }
    E.ruler.innerHTML = h;
  }
  function drawLanes() {
    const w = W(); let h = '';
    for (const f of S.files) {
      const x0 = xOf(f.t0), x1 = xOf(f.t0 + f.len); if (x1 < 0 || x0 > w) continue;
      const gw = f.gap ? 64 : 0;
      h += `<div class="blk file" style="left:${Math.max(x0, -1)}px;width:${x1 - Math.max(x0, -1)}px;padding-left:${6 + (x0 >= 0 ? gw : 0)}px">${f.name}</div>`;
      if (f.gap && x0 >= 0) h += `<div class="blk gapflag" style="left:${x0}px;width:${gw}px" title="Recorder was stopped for ${f.gap} s here">gap ${fmtPos(f.gap, 0)}</div>`;
    }
    E.laneF.innerHTML = h;
    E.laneR.innerHTML = S.regions.map(r => { const x0 = xOf(r.a), x1 = xOf(r.b); return x1 < 0 || x0 > w ? '' : `<div class="blk region${r.id === S.curRegion ? ' cur' : ''}" data-id="${r.id}" style="left:${x0}px;width:${Math.max(4, x1 - x0)}px" title="Click to select, double-click to zoom"></div>`; }).join('');
    $$('.blk.region', E.laneR).forEach(el => { el.textContent = S.regions.find(r => r.id == el.dataset.id).name; });
  }
  function drawOverlay() {
    const w = W(), x = xOf(S.pos);
    E.head.style.display = x < 0 || x > w ? 'none' : ''; E.head.style.left = `${x}px`;
    if (S.sel) { const a = clamp(xOf(S.sel.a), -2, w + 2), b = clamp(xOf(S.sel.b), -2, w + 2); for (const el of [E.selrect, E.selbar]) { el.style.display = 'block'; el.style.left = `${a}px`; el.style.width = `${Math.max(1, b - a)}px`; } }
    else { E.selrect.style.display = E.selbar.style.display = 'none'; }
    const sa = E.selact; if (S.sel && !dragging && xOf(S.sel.b) > 0 && xOf(S.sel.a) < w) { sa.style.display = 'flex'; sa.style.left = `${clamp(xOf(S.sel.a) + 6, 6, Math.max(6, w - sa.offsetWidth - 6))}px`; } else sa.style.display = 'none';
    if (S.focus) { const a = clamp(xOf(S.focus.a), 0, w), b = clamp(xOf(S.focus.b), 0, w); E.dimL.style.cssText = `display:block;left:0;width:${a}px`; E.dimR.style.cssText = `display:block;left:${b}px;right:0`; }
    else { E.dimL.style.display = E.dimR.style.display = 'none'; }
  }
  function drawNav() {
    const dpr = window.devicePixelRatio || 1, w = E.nav.clientWidth, h = E.nav.clientHeight; if (!w) return;
    E.navCv.width = Math.round(w * dpr); E.navCv.height = Math.round(h * dpr);
    const ctx = E.navCv.getContext('2d'), cs = getComputedStyle(app); ctx.scale(dpr, dpr);
    ctx.fillStyle = cs.getPropertyValue('--ink-3');
    for (let x = 0; x < w; x++) { let m = 0; const i0 = Math.floor(x / w * OW), i1 = Math.max(i0 + 1, Math.floor((x + 1) / w * OW)); for (let i = i0; i < i1; i++) m = Math.max(m, env[i]); const a = m * (h - 8) / 2; ctx.fillRect(x, h / 2 - a, 1, Math.max(1, a * 2)); }
    ctx.fillStyle = cs.getPropertyValue('--rule'); for (const f of S.files) if (f.t0) ctx.fillRect(Math.round(f.t0 / S.dur * w), 0, 1, h);
    ctx.fillStyle = cs.getPropertyValue('--region-ink'); for (const r of S.regions) ctx.fillRect(r.a / S.dur * w, h - 3, Math.max(2, (r.b - r.a) / S.dur * w), 3);
    drawNavWin();
  }
  function drawNavWin() {
    const w = E.nav.clientWidth;
    E.navWin.style.left = `${S.v0 / S.dur * w}px`; E.navWin.style.width = `${(S.v1 - S.v0) / S.dur * w}px`;
    E.navHead.style.left = `${S.pos / S.dur * w}px`;
  }
  function drawReadout() {
    if (E.rdPos.tagName === 'BUTTON') E.rdPos.textContent = fmtPos(S.pos);
    if (E.rdClock.tagName === 'BUTTON') E.rdClock.textContent = fmtClock(clockAt(S.pos));
  }
  function drawFields() {
    const a = document.activeElement;
    if (a !== E.fStart) E.fStart.value = S.sel ? fmtUnit(S.sel.a) : '';
    if (a !== E.fEnd) E.fEnd.value = S.sel ? fmtUnit(S.sel.b) : '';
    if (a !== E.fLen) E.fLen.value = S.sel ? fmtLen(S.sel.b - S.sel.a) : '';
  }
  function drawFiles() {
    $('#files-count').textContent = `${S.files.length} · ${fmtPos(S.dur, 0)}`;
    $('#files-list').innerHTML = S.files.map((f, i) => (f.gap ? `<div class="frow gap">Gap of ${fmtPos(f.gap, 0)} before this file</div>` : '') +
      `<div class="frow${S.pos >= f.t0 && S.pos < f.t0 + f.len ? ' cur' : ''}" data-i="${i}" title="Go to the start of this file"><span class="n">${f.name}</span><span class="c">${fmtClock(clockAt(f.t0 + 1e-9))}</span><span class="d">${fmtPos(f.len, 0)}</span></div>`).join('');
    $('#folder-sub').textContent = S.platform === 'web' ? 'Folder · needs Chrome or Edge' : 'Folder · /recordings';
  }
  function drawRegions() {
    const el = $('#regions-list');
    if (!S.regions.length) { el.innerHTML = '<div class="empty">No regions yet. Drag across the spectrogram to select a range, then press M or choose Add region.</div>'; return; }
    el.innerHTML = S.regions.map(r => `<div class="rrow${r.id === S.curRegion ? ' cur' : ''}" data-id="${r.id}"><span class="chip"></span><span><input data-id="${r.id}" aria-label="Region name"><span class="t">${fmtUnit(r.a)} – ${fmtUnit(r.b)}</span></span><span class="len">${fmtLen(r.b - r.a)}</span><button class="del" data-del="${r.id}" aria-label="Delete region">×</button></div>`).join('');
    $$('input', el).forEach(i => { i.value = S.regions.find(r => r.id == i.dataset.id).name; });
    $('.tabs [data-tab="regions"]').textContent = `Regions ${S.regions.length}`;
  }
  let held = [];
  function drawAnalyzer() {
    const pane = $('[data-pane="analyzer"]'); if (!pane.classList.contains('on')) return;
    const cv = $('#an-cv'), dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return;
    cv.width = w * dpr; cv.height = h * dpr; const ctx = cv.getContext('2d'), cs = getComputedStyle(app); ctx.scale(dpr, dpr);
    const L = 34, B = 22, pw = w - L - 10, ph = h - B - 10, xF = f => L + Math.log(f / 50) / Math.log(S.nyq / 50) * pw;
    ctx.font = '11px Inter, Helvetica, Arial, sans-serif'; ctx.fillStyle = cs.getPropertyValue('--ink-3'); ctx.strokeStyle = cs.getPropertyValue('--rule-soft'); ctx.lineWidth = 1;
    for (const f of [100, 1000, 10000]) { const x = Math.round(xF(f)) + 0.5; ctx.beginPath(); ctx.moveTo(x, 10); ctx.lineTo(x, 10 + ph); ctx.stroke(); ctx.fillText(fmtF(f), x - 8, h - 7); }
    for (let i = 0; i <= 4; i++) { const y = Math.round(10 + ph * i / 4) + 0.5; ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(L + pw, y); ctx.stroke(); ctx.fillText(`${-i * 24}`, 6, y + 4); }
    const col = clamp(Math.floor(S.pos / S.dur * OW), 1, OW - 2);
    const line = []; for (let y = 1; y < OH; y++) { const f = y / OH * S.nyq; if (f < 50) continue; const v = (I[y * OW + col - 1] + I[y * OW + col] + I[y * OW + col + 1]) / 3; line.push([xF(f), 10 + ph * (1 - clamp(v * 1.1, 0, 1))]); }
    drawAnalyzer.last = line;
    const plot = (pts, color) => { ctx.strokeStyle = color; ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke(); };
    held.forEach(pts => plot(pts, cs.getPropertyValue('--ink-3'))); plot(line, cs.getPropertyValue('--ink'));
  }

  let raf = 0, dragging = false;
  function draw() { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { drawSpectro(); drawAxis(); drawRuler(); drawLanes(); drawOverlay(); drawNavWin(); drawReadout(); drawFields(); drawFiles(); drawAnalyzer(); }); }
  function drawHead() { drawOverlay(); drawNavWin(); drawReadout(); drawAnalyzer(); }

  // ── View, seek, selection ────────────────────────────────────────
  function setView(a, b) {
    const lo = S.focus ? S.focus.a : 0, hi = S.focus ? S.focus.b : S.dur;
    let span = clamp(b - a, 0.5, hi - lo); a = clamp(a, lo, hi - span); S.v0 = a; S.v1 = a + span; draw();
  }
  function zoom(k, at) { at = at ?? (S.pos >= S.v0 && S.pos <= S.v1 ? S.pos : (S.v0 + S.v1) / 2); setView(at - (at - S.v0) * k, at + (S.v1 - at) * k); }
  function seek(t, reveal = true) {
    const before = fileAt(S.pos); S.pos = clamp(t, 0, S.dur);
    if (reveal && (S.pos < S.v0 || S.pos > S.v1)) { const sp = S.v1 - S.v0; setView(S.pos - sp * 0.1, S.pos + sp * 0.9); }
    else drawHead();
    if (fileAt(S.pos) !== before) drawFiles();
  }
  const fileAt = t => S.files.findIndex(f => t >= f.t0 && t < f.t0 + f.len);
  function setSel(a, b) {
    if (a == null || Math.abs(b - a) < 0.01) S.sel = null; else S.sel = { a: clamp(Math.min(a, b), 0, S.dur), b: clamp(Math.max(a, b), 0, S.dur) };
    drawOverlay(); drawFields();
    if (S.sel) setMsg(`Selected ${fmtLen(S.sel.b - S.sel.a)} · ${fmtClock(clockAt(S.sel.a), 2)} – ${fmtClock(clockAt(S.sel.b), 2)}`);
  }

  // ── Transport (simulated clock) ──────────────────────────────────
  let last = 0, peakL = 0, peakR = 0, startedAt = 0;
  function tick(now) {
    if (!S.playing) return;
    const dt = (now - last) / 1000; last = now; let t = S.pos + dt * S.speed;
    if (S.loop && S.sel && t >= S.sel.b) t = S.sel.a;
    if (t >= S.dur) { S.pos = S.dur; setPlaying(false); drawHead(); return; }
    S.pos = t;
    if (S.pos > S.v1 || S.pos < S.v0) { const sp = S.v1 - S.v0; setView(S.pos, S.pos + sp); } else drawHead();
    const e = env[clamp(Math.floor(S.pos / S.dur * OW), 0, OW - 1)], g = 10 ** (+$('#f-gain').value / 20);
    meter(clamp(e * g * (0.9 + Math.random() * 0.2), 0, 1), clamp(e * g * (0.75 + Math.random() * 0.3), 0, 1));
    if (fileAt(S.pos) !== tick.f) { tick.f = fileAt(S.pos); drawFiles(); }
    requestAnimationFrame(tick);
  }
  const db = v => v <= 0.001 ? -60 : 20 * Math.log10(v);
  function meter(l, r) {
    const pc = v => `${clamp((db(v) + 60) / 60, 0, 1) * 100}%`;
    peakL = Math.max(l, peakL * 0.985); peakR = Math.max(r, peakR * 0.985);
    $('#m-l').style.height = pc(l); $('#m-r').style.height = pc(r); $('#p-l').style.bottom = pc(peakL); $('#p-r').style.bottom = pc(peakR);
    $('#m-pk').textContent = Math.max(peakL, peakR) <= 0.001 ? '−∞' : `${Math.round(db(Math.max(peakL, peakR)))}`.replace('-', '−');
  }
  function setPlaying(on) {
    S.playing = on; $('#play-use').setAttribute('href', on ? '#i-pause' : '#i-play'); $('#btn-play').classList.toggle('on', on);
    if (on) { if (S.pos >= S.dur) S.pos = 0; startedAt = S.pos; last = performance.now(); requestAnimationFrame(tick); setMsg(`Playing at ${S.speed}×`); }
    else { meter(0, 0); setMsg('Paused'); }
  }

  // ── Commands: one list feeds menus, buttons, shortcuts and the help dialog ──
  const C = {
    'file.open': { label: 'Open files…', k: 'mod+o', run: () => stub('Open files') },
    'file.openFolder': { label: 'Open folder…', k: 'shift+mod+o', run: () => stub('Open folder') },
    'file.exportSel': { label: 'Export selection as WAV…', k: 'mod+e', run: () => stub(S.sel ? `Export ${fmtLen(S.sel.b - S.sel.a)} as WAV` : 'Export whole session as WAV') },
    'file.exportSpeed': { label: 'Export at current speed…', run: () => stub('Export at speed') },
    'file.exportPng': { label: 'Export image…', k: 'shift+mod+e', run: () => stub('Export image') },
    'file.live': { label: 'Live input', run: () => stub('Live input') },
    'edit.all': { label: 'Select all', k: 'mod+a', run: () => setSel(0, S.dur) },
    'edit.none': { label: 'Clear selection', k: 'escape', run: () => { setSel(null); setMsg('Selection cleared'); } },
    'edit.goto': { label: 'Go to time…', k: 'g', run: () => editReadout(E.rdPos) },
    'view.zoomIn': { label: 'Zoom in', k: ['+', '='], run: () => zoom(0.6) },
    'view.zoomOut': { label: 'Zoom out', k: '-', run: () => zoom(1 / 0.6) },
    'view.fit': { label: 'Zoom to fit', k: 'f', run: () => setView(0, S.dur) },
    'view.zoomSel': { label: 'Zoom to selection', k: 's', run: () => S.sel ? setView(S.sel.a - (S.sel.b - S.sel.a) * 0.05, S.sel.b + (S.sel.b - S.sel.a) * 0.05) : setMsg('Select a range first') },
    'view.focus': { label: 'Focus selection', k: 't', run: () => { if (!S.sel) return setMsg('Select a range first'); S.focus = { ...S.sel }; setView(S.sel.a, S.sel.b); setMsg('Focused on selection — press U to show all'); } },
    'view.all': { label: 'Show all', k: 'u', run: () => { S.focus = null; setView(0, S.dur); setMsg('Showing the whole session'); } },
    'view.files': { label: 'Files panel', k: 'b', on: () => !app.classList.contains('no-files'), run: () => togglePanel('no-files') },
    'view.insp': { label: 'Inspector', k: 'i', on: () => !app.classList.contains('no-insp'), run: () => togglePanel('no-insp') },
    'view.meter': { label: 'Level meter', on: () => !app.classList.contains('no-meter'), run: () => togglePanel('no-meter') },
    'view.light': { label: 'Light theme', on: () => app.dataset.theme === 'light', run: () => setSeg('theme', 'light') },
    'view.dark': { label: 'Dark theme', on: () => app.dataset.theme === 'dark', run: () => setSeg('theme', 'dark') },
    'tr.play': { label: 'Play / pause', k: ' ', sc: 'Space', run: () => setPlaying(!S.playing) },
    'tr.stop': { label: 'Stop', run: () => { setPlaying(false); seek(startedAt); setMsg('Stopped'); } },
    'tr.start': { label: 'Go to start', k: 'home', run: () => seek(S.focus ? S.focus.a : 0) },
    'tr.end': { label: 'Go to end', k: 'end', run: () => seek(S.focus ? S.focus.b : S.dur) },
    'tr.back': { label: 'Back 1 s', k: 'arrowleft', sc: '←', run: () => seek(S.pos - 1) },
    'tr.fwd': { label: 'Forward 1 s', k: 'arrowright', sc: '→', run: () => seek(S.pos + 1) },
    'tr.loop': { label: 'Loop selection', k: 'l', on: () => S.loop, run: () => { S.loop = !S.loop; $('#btn-loop').setAttribute('aria-pressed', S.loop); setMsg(S.loop ? 'Loop on' : 'Loop off'); } },
    'tr.rec': { label: 'Record live input', k: 'r', run: () => stub('Record') },
    'tr.out': { label: 'Output device: Default', run: () => stub('Output device') },
    'rg.add': { label: 'Add region from selection', k: 'm', run: addRegion },
    'rg.del': { label: 'Delete region', run: () => S.curRegion ? delRegion(S.curRegion) : setMsg('Select a region first') },
    'rg.import': { label: 'Import list…', run: () => stub('Import regions') },
    'rg.exportList': { label: 'Save list…', run: () => stub('Save region list') },
    'rg.exportAll': { label: () => S.platform === 'web' ? 'Export all as WAV (zip)…' : 'Export all as WAV…', run: () => stub(`Export ${S.regions.length} regions`) },
    'pr.norm': { label: () => S.platform === 'web' ? 'Export normalized copy…' : 'Normalize…', run: () => S.platform === 'web' ? stub('Export normalized copy') : $('#dlg-norm').showModal() },
    'meta.save': { label: () => S.platform === 'web' ? 'Download copy with metadata' : 'Save to files', run: () => stub('Metadata') },
    'meta.sidecar': { label: 'Save .frm.txt', run: () => stub('Sidecar') },
    'an.png': { label: 'Export analyzer image', run: () => stub('Analyzer image') },
    'help.keys': { label: 'Keyboard shortcuts', k: '?', run: showKeys },
    'help.help': { label: 'Help', run: () => stub('Help') },
  };
  const MENUS = [
    ['File', ['file.open', 'file.openFolder', '-', 'file.exportSel', 'file.exportSpeed', 'file.exportPng', '-', 'file.live']],
    ['Edit', ['edit.all', 'edit.none', '-', 'edit.goto']],
    ['View', ['view.zoomIn', 'view.zoomOut', 'view.fit', 'view.zoomSel', '-', 'view.focus', 'view.all', '-', 'view.files', 'view.insp', 'view.meter', '-', 'view.light', 'view.dark']],
    ['Transport', ['tr.play', 'tr.stop', 'tr.start', 'tr.end', 'tr.back', 'tr.fwd', '-', 'tr.loop', 'tr.rec', '-', 'tr.out']],
    ['Regions', ['rg.add', 'rg.del', '-', 'rg.import', 'rg.exportList', 'rg.exportAll']],
    ['Process', ['pr.norm']],
    ['Help', ['help.keys', 'help.help']],
  ];
  const labelOf = c => typeof c.label === 'function' ? c.label() : c.label;
  function scOf(c) {
    if (c.sc) return c.sc; if (!c.k) return '';
    const k = Array.isArray(c.k) ? c.k[0] : c.k, parts = k.split('+'), key = parts.pop() || '+';
    const name = { escape: 'Esc', home: 'Home', end: 'End' }[key] || key.toUpperCase();
    return isMac ? (parts.includes('shift') ? '⇧' : '') + (parts.includes('mod') ? '⌘' : '') + name : [...parts.map(p => p === 'mod' ? 'Ctrl' : 'Shift'), name].join('+');
  }
  function run(id) { const c = C[id]; if (c) { c.run(); syncToggles(); } }
  function syncToggles() {
    $('#st-files').setAttribute('aria-pressed', C['view.files'].on()); $('#st-insp').setAttribute('aria-pressed', C['view.insp'].on()); $('#st-meter').setAttribute('aria-pressed', C['view.meter'].on());
    $('#meta-primary').textContent = labelOf(C['meta.save']);
  }
  function togglePanel(cls) { app.classList.toggle(cls); requestAnimationFrame(() => { drawNav(); draw(); }); }

  // Menus (same builder for the in-app bar and the native stand-in)
  let openMenu = null;
  function closeMenu() { if (openMenu) { openMenu.el.remove(); openMenu.btn.classList.remove('open'); openMenu = null; } }
  function buildBar(bar, before) {
    MENUS.forEach(([name, items]) => {
      const b = document.createElement('button'); b.className = 'menu-btn'; b.textContent = name; b.setAttribute('aria-haspopup', 'menu');
      const open = () => {
        closeMenu(); const m = document.createElement('div'); m.className = 'menu'; m.setAttribute('role', 'menu');
        if (bar.classList.contains('native')) { m.style.cssText = 'background:#f4f4f2;color:#111;border-color:#bdbdbd;font:13px -apple-system,"Helvetica Neue",sans-serif'; }
        items.forEach(id => {
          if (id === '-') return m.appendChild(document.createElement('hr'));
          const c = C[id], it = document.createElement('button'); it.setAttribute('role', 'menuitem');
          it.innerHTML = `<span>${c.on && c.on() ? '✓' : ''}</span><span></span><span class="sc"></span>`;
          it.children[1].textContent = labelOf(c); it.children[2].textContent = scOf(c);
          it.onclick = () => { closeMenu(); run(id); }; m.appendChild(it);
        });
        m.style.left = `${b.offsetLeft}px`; bar.appendChild(m); b.classList.add('open'); openMenu = { el: m, btn: b };
      };
      b.onclick = e => { e.stopPropagation(); openMenu && openMenu.btn === b ? closeMenu() : open(); };
      b.onmouseenter = () => { if (openMenu && openMenu.btn !== b) open(); };
      bar.insertBefore(b, before);
    });
  }
  buildBar($('#menubar'), $('#session-title')); buildBar($('#native'), $('#native .title'));
  document.addEventListener('click', closeMenu);

  function showKeys() {
    $('#keys-table').innerHTML = MENUS.map(([name, items]) => { const rows = items.filter(id => id !== '-' && scOf(C[id])).map(id => `<tr><td>${labelOf(C[id])}</td><td>${scOf(C[id])}</td></tr>`).join(''); return rows ? `<tr><th colspan="2">${name}</th></tr>${rows}` : ''; }).join('') +
      '<tr><th colspan="2">Mouse</th></tr><tr><td>Select a range</td><td>Drag</td></tr><tr><td>Move the playhead</td><td>Click</td></tr><tr><td>Zoom at the pointer</td><td>Scroll</td></tr><tr><td>Pan</td><td>Shift + scroll</td></tr>';
    $('#dlg-keys').showModal();
  }
  $$('dialog [data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
  document.addEventListener('click', e => { const b = e.target.closest('[data-cmd]'); if (b) run(b.dataset.cmd); });

  // Keyboard
  const KEYS = {}; for (const [id, c] of Object.entries(C)) for (const k of [].concat(c.k || [])) KEYS[k] = id;
  document.addEventListener('keydown', e => {
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') { if (e.key === 'Escape') e.target.blur(); return; }
    if ($('dialog[open]')) return;
    if (e.key === 'Escape' && openMenu) return closeMenu();
    const key = e.key.toLowerCase(), letter = /^[a-z]$/.test(key) || key.length > 1;
    const k = (e.shiftKey && letter ? 'shift+' : '') + (e.metaKey || e.ctrlKey ? 'mod+' : '') + key;
    if (key === 'arrowleft' || key === 'arrowright') { e.preventDefault(); return seek(S.pos + (key === 'arrowleft' ? -1 : 1) * (e.shiftKey ? 10 : 1)); }
    if (KEYS[k]) { e.preventDefault(); run(KEYS[k]); }
  });

  // ── Time readout: click or G, type a position (m:ss) or a clock time (hh:mm:ss) ──
  function editReadout(btn) {
    if (btn.tagName !== 'BUTTON') return;
    const isClock = btn.id === 'rd-clock', inp = document.createElement('input');
    inp.className = btn.className; inp.id = btn.id; inp.value = btn.textContent; btn.replaceWith(inp); E[isClock ? 'rdClock' : 'rdPos'] = inp; inp.select(); inp.focus();
    let finished = false;
    const done = ok => {
      if (finished) return; finished = true;
      const nb = document.createElement('button'); nb.className = inp.className; nb.id = inp.id; nb.title = btn.title; inp.replaceWith(nb); E[isClock ? 'rdClock' : 'rdPos'] = nb; nb.onclick = () => editReadout(nb);
      if (ok) { const p = parseTime(inp.value); if (!p) setMsg('Could not read that time. Use m:ss or hh:mm:ss.'); else { const t = isClock || p.n === 3 ? fromClock(p.sec) : p.sec; if (t < 0 || t > S.dur) setMsg(`That time is outside this session (${fmtClock(clockAt(0))} – ${fmtClock(clockAt(S.dur))}).`); else { seek(t); setMsg(`Moved to ${fmtPos(S.pos)} · ${fmtClock(clockAt(S.pos))}`); } } }
      drawReadout();
    };
    inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
    inp.onblur = () => done(inp.value !== btn.textContent);
  }
  E.rdPos.onclick = () => editReadout(E.rdPos); E.rdClock.onclick = () => editReadout(E.rdClock);

  // ── Selection fields ─────────────────────────────────────────────
  function commitFields(which) {
    const a = parseUnit(E.fStart.value), b = parseUnit(E.fEnd.value), lp = parseTime(E.fLen.value);
    if (which === 'len') { if (!lp) return drawFields(); const s = S.sel ? S.sel.a : S.pos; setSel(s, s + lp.sec); }
    else if (which === 'start' && a != null) setSel(a, S.sel ? Math.max(S.sel.b, a + 0.01) : a + 10);
    else if (which === 'end' && b != null) setSel(S.sel ? Math.min(S.sel.a, b - 0.01) : S.pos, b);
    else if (!E.fStart.value && !E.fEnd.value) setSel(null);
    document.activeElement.blur(); drawFields();
  }
  [['fStart', 'start'], ['fEnd', 'end'], ['fLen', 'len']].forEach(([k, w]) => { E[k].onkeydown = e => { if (e.key === 'Enter') commitFields(w); }; E[k].onblur = drawFields; });
  $('#f-preset').onchange = e => { const d = +e.target.value; if (d) { const s = S.sel ? S.sel.a : S.pos; setSel(s, Math.min(S.dur, s + d)); } e.target.value = ''; };
  $('#unit').onclick = () => { S.unit = S.unit === 'clock' ? 'position' : 'clock'; $('#unit-val').textContent = S.unit === 'clock' ? 'Clock' : 'Position'; drawFields(); drawRegions(); setMsg(S.unit === 'clock' ? 'Selection shown as time of day' : 'Selection shown as position in the session'); };
  $('#f-speed').onchange = e => { S.speed = +e.target.value; setMsg(`Speed ${e.target.selectedOptions[0].textContent}`); };

  // ── Regions ──────────────────────────────────────────────────────
  function addRegion() {
    if (!S.sel) return setMsg('Select a range first, then add a region');
    const r = { id: S.nextId++, name: `Region ${S.regions.length + 1}`, a: S.sel.a, b: S.sel.b };
    S.regions.push(r); S.regions.sort((x, y) => x.a - y.a); S.curRegion = r.id;
    app.classList.remove('no-insp'); showTab('regions'); drawRegions(); syncToggles();
    requestAnimationFrame(() => { drawNav(); draw(); const i = $(`#regions-list input[data-id="${r.id}"]`); if (i) { i.focus(); i.select(); } });
    setMsg('Region added — type a name');
  }
  function delRegion(id) { S.regions = S.regions.filter(r => r.id != id); if (S.curRegion == id) S.curRegion = null; drawRegions(); drawNav(); draw(); }
  function pickRegion(id, zoomTo) {
    const r = S.regions.find(x => x.id == id); if (!r) return; S.curRegion = r.id; setSel(r.a, r.b); seek(r.a, false);
    if (zoomTo || r.b < S.v0 || r.a > S.v1) { const pad = (r.b - r.a) * (zoomTo ? 0.1 : 2); setView(r.a - pad, r.b + pad); }
    drawRegions(); draw();
  }
  $('#regions-list').addEventListener('click', e => { const d = e.target.closest('[data-del]'); if (d) return delRegion(d.dataset.del); const row = e.target.closest('.rrow'); if (row && e.target.tagName !== 'INPUT') pickRegion(row.dataset.id); });
  $('#regions-list').addEventListener('input', e => { const r = S.regions.find(x => x.id == e.target.dataset.id); if (r) { r.name = e.target.value; drawLanes(); } });
  $('#regions-list').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
  E.laneR.addEventListener('click', e => { const b = e.target.closest('.region'); if (b) pickRegion(b.dataset.id); });
  E.laneR.addEventListener('dblclick', e => { const b = e.target.closest('.region'); if (b) pickRegion(b.dataset.id, true); });
  $('#files-list').addEventListener('click', e => { const r = e.target.closest('[data-i]'); if (r) { seek(S.files[r.dataset.i].t0); drawFiles(); } });
  $('#folder-list').innerHTML = ['2026-04-03 Evening', '2026-04-04 Dawn chorus', '2026-04-05 Rain'].map((n, i) => `<div class="frow dir"><span class="n">${n}</span><span></span><span class="d">${[5, 3, 8][i]} files</span></div>`).join('');
  $('#folder-list').addEventListener('click', () => stub('Open another session'));

  // ── Inspector tabs and Display controls ──────────────────────────
  function showTab(name) { $$('.tabs [role=tab]').forEach(t => t.setAttribute('aria-selected', t.dataset.tab === name)); $$('.pane').forEach(p => p.classList.toggle('on', p.dataset.pane === name)); drawAnalyzer(); }
  $$('.tabs [role=tab]').forEach(t => t.onclick = () => showTab(t.dataset.tab));
  $('#d-bright').oninput = e => { S.bright = +e.target.value; $('#d-bright-n').textContent = `${S.bright} dB`; recolor(); drawSpectro(); };
  $('#d-contrast').oninput = e => { S.contrast = +e.target.value; $('#d-contrast-n').textContent = `${S.contrast} dB`; recolor(); drawSpectro(); };
  $('#d-cmap').onchange = e => { S.cmap = e.target.value; recolor(); drawSpectro(); };
  function setFreq(lo, hi) { lo = clamp(Math.round(lo), 0, S.nyq - 500); hi = clamp(Math.round(hi), lo + 500, S.nyq); S.fmin = lo; S.fmax = hi; $('#d-fmin').value = lo; $('#d-fmax').value = hi; drawSpectro(); drawAxis(); }
  $('#d-fmin').onchange = e => setFreq(+e.target.value, S.fmax); $('#d-fmax').onchange = e => setFreq(S.fmin, +e.target.value);
  $('#d-preset').onchange = e => { const [a, b] = e.target.value.split(',').map(Number); setFreq(a, b); };
  $('#d-scale').onchange = e => { S.log = e.target.value === 'log'; drawSpectro(); drawAxis(); };
  $('#an-hold').onclick = () => { if (drawAnalyzer.last) { held.push(drawAnalyzer.last); drawAnalyzer(); setMsg('Line held'); } };
  $('#an-clear').onclick = () => { held = []; drawAnalyzer(); };
  // Frequency axis: scroll to zoom, drag to move, double-click to reset
  E.axis.addEventListener('wheel', e => { e.preventDefault(); const h = E.axis.clientHeight, f = fOfY(e.offsetY, h), k = e.deltaY > 0 ? 1.15 : 1 / 1.15; setFreq(f - (f - S.fmin) * k, f + (S.fmax - f) * k); }, { passive: false });
  E.axis.addEventListener('dblclick', () => setFreq(0, S.nyq));
  E.axis.addEventListener('pointerdown', e => { const y0 = e.clientY, a = S.fmin, b = S.fmax, h = E.axis.clientHeight; E.axis.setPointerCapture(e.pointerId); const mv = ev => { let d = (ev.clientY - y0) / h * (b - a); d = clamp(d, -a, S.nyq - b); setFreq(a + d, b + d); }; const up = () => { E.axis.removeEventListener('pointermove', mv); E.axis.removeEventListener('pointerup', up); }; E.axis.addEventListener('pointermove', mv); E.axis.addEventListener('pointerup', up); });

  // ── Pointer: spectrogram, ruler, navigator ───────────────────────
  E.selact.addEventListener('pointerdown', e => e.stopPropagation());
  E.spectro.addEventListener('pointerdown', e => {
    if (e.button) return; const r = E.spectro.getBoundingClientRect(), t0 = tOf(e.clientX - r.left); let moved = false; E.spectro.setPointerCapture(e.pointerId);
    const mv = ev => { const t = tOf(clamp(ev.clientX - r.left, 0, r.width)); if (Math.abs(ev.clientX - e.clientX) > 3) moved = true; if (moved) { dragging = true; S.curRegion = null; setSel(t0, t); } };
    const up = () => { E.spectro.removeEventListener('pointermove', mv); E.spectro.removeEventListener('pointerup', up); dragging = false; if (!moved) seek(t0, false); else { drawLanes(); drawOverlay(); } };
    E.spectro.addEventListener('pointermove', mv); E.spectro.addEventListener('pointerup', up);
  });
  E.spectro.addEventListener('pointermove', e => { const r = E.spectro.getBoundingClientRect(), t = tOf(e.clientX - r.left), f = fOfY(e.clientY - r.top, r.height); E.cur.textContent = `Cursor ${f >= 1000 ? (f / 1000).toFixed(2) + ' kHz' : Math.round(f) + ' Hz'} · ${fmtPos(t)} · ${fmtClock(clockAt(t))}`; });
  E.spectro.addEventListener('pointerleave', () => { E.cur.textContent = 'Cursor —'; });
  const wheel = e => { e.preventDefault(); const r = E.spectro.getBoundingClientRect(); if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { const d = (e.deltaX || e.deltaY) / r.width * (S.v1 - S.v0); setView(S.v0 + d, S.v1 + d); } else zoom(e.deltaY > 0 ? 1.18 : 1 / 1.18, tOf(e.clientX - r.left)); };
  E.spectro.addEventListener('wheel', wheel, { passive: false }); E.ruler.addEventListener('wheel', wheel, { passive: false });
  E.ruler.addEventListener('pointerdown', e => { const r = E.ruler.getBoundingClientRect(); E.ruler.setPointerCapture(e.pointerId); const mv = ev => seek(tOf(clamp(ev.clientX - r.left, 0, r.width)), false); mv(e); const up = () => { E.ruler.removeEventListener('pointermove', mv); E.ruler.removeEventListener('pointerup', up); }; E.ruler.addEventListener('pointermove', mv); E.ruler.addEventListener('pointerup', up); });
  E.nav.addEventListener('pointerdown', e => {
    const r = E.nav.getBoundingClientRect(), tAt = x => clamp((x - r.left) / r.width, 0, 1) * S.dur, a0 = S.v0, b0 = S.v1, t0 = tAt(e.clientX);
    const mode = e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : e.target === E.navWin ? 'm' : 'jump';
    if (mode === 'jump') { const sp = b0 - a0; setView(t0 - sp / 2, t0 + sp / 2); return; }
    E.nav.setPointerCapture(e.pointerId);
    const mv = ev => { const d = tAt(ev.clientX) - t0; if (mode === 'm') setView(a0 + d, b0 + d); else if (mode === 'l') setView(Math.min(a0 + d, b0 - 0.5), b0); else { S.v1 = clamp(Math.max(b0 + d, a0 + 0.5), 0, S.dur); draw(); } };
    const up = () => { E.nav.removeEventListener('pointermove', mv); E.nav.removeEventListener('pointerup', up); };
    E.nav.addEventListener('pointermove', mv); E.nav.addEventListener('pointerup', up);
  });

  // ── Mockup strip: platform, theme, width ─────────────────────────
  function setSeg(seg, v) {
    $$(`[data-seg="${seg}"] button`).forEach(b => b.setAttribute('aria-pressed', b.dataset.v === v));
    if (seg === 'platform') { S.platform = v; document.body.dataset.platform = v; }
    if (seg === 'theme') { app.dataset.theme = v; $('.brand img').src = '../../apps/web/img/logo_black.png'; }
    if (seg === 'width') { frame.dataset.width = v; app.classList.toggle('no-files', v === 'phone'); app.classList.toggle('no-insp', v === 'phone'); }
    syncToggles(); requestAnimationFrame(() => { drawNav(); draw(); });
  }
  $$('.mock-bar .seg button').forEach(b => b.onclick = () => setSeg(b.parentElement.dataset.seg, b.dataset.v));

  // ── Boot ─────────────────────────────────────────────────────────
  recolor(); drawRegions(); syncToggles(); meter(0, 0);
  new ResizeObserver(() => { drawNav(); draw(); }).observe(E.spectro);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => draw());
  if (matchMedia('(prefers-color-scheme: dark)').matches) setSeg('theme', 'dark');
  setSel(38, 52); S.curRegion = 1; seek(41.2, false); drawRegions(); draw(); setMsg('Ready — 3 files, 05:12:00 – 05:14:04, one gap');
  window.__mock = { S, run, setSeg, showTab, setView };
})();
