(() => {
'use strict';

const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const clamp = (v, a, b) => v < a ? a : (v > b ? b : v);
const uid = (() => { let i = 0; return () => 'L' + (++i); })();

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width  = Math.max(1, w | 0);
  c.height = Math.max(1, h | 0);
  return c;
}
function cloneCanvas(src) {
  const c = makeCanvas(src.width, src.height);
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[m]));
}


const hex2 = n => ('0' + clamp(Math.round(n), 0, 255).toString(16)).slice(-2);
const ACCENT = '#e8b44c';
const UI_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const FONT_SANS = 'Inter, "Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif';
const FONTS = [
  ['Sans',    FONT_SANS],
  ['Serif',   'Georgia, "Times New Roman", "Noto Serif", serif'],
  ['Display', 'Impact, Haettenschweiler, "Arial Narrow Bold", Oswald, sans-serif'],
  ['Rounded', '"Trebuchet MS", "Varela Round", "Segoe UI", sans-serif'],
  ['Script',  '"Brush Script MT", "Segoe Script", "Lucida Handwriting", cursive'],
  ['Mono',    UI_FONT]
];

/* Canvas 2D "filter" is missing in some engines (WebKit builds in particular).
   Detect it once; without it we fall back to a pixel based implementation. */
const CANVAS_FILTER = (() => {
  try {
    const src = makeCanvas(2, 2);
    const sc = src.getContext('2d');
    sc.fillStyle = '#000';
    sc.fillRect(0, 0, 2, 2);
    const dst = makeCanvas(2, 2);
    const dc = dst.getContext('2d');
    if (!('filter' in dc)) return false;
    dc.filter = 'invert(100%)';
    dc.drawImage(src, 0, 0);
    return dc.getImageData(0, 0, 1, 1).data[0] > 200;
  } catch (err) { return false; }
})();

/* ============================================================
   STATE
   ============================================================ */
function defaultFX() {
  return {
    brightness: 100, contrast: 100, saturate: 100, hue: 0,
    blur: 0, grayscale: 0, sepia: 0, invert: 0,
    vibrance: 0, warmth: 0, fade: 0, vignette: 0, sharpen: 0, grain: 0, pixelate: 0
  };
}

const S = {
  doc: { w: 1600, h: 1000 },
  layers: [],
  activeId: null,
  tool: 'brush',
  zoom: 1, panX: 0, panY: 0,
  brush: { size: 18, opacity: 1, color: '#000000' },
  shape: { width: 6, color: '#000000', fill: false },
  textDefaults: {
    font: FONT_SANS,
    size: 72, color: '#ffffff', bold: true, italic: false,
    align: 'center', outline: true, outlineColor: '#000000', outlineWidth: 8,
    lineHeight: 1.15, wrap: true, wrapPct: 80, shadow: false
  },
  sel: { active: false, mask: null, kind: null, rect: null, tint: null },
  magicTol: 32,
  baseWhite: true,
  compare: false,
  keepTextInside: true,
  edited: false,
  guides: null,
  spaceDown: false,
  compDirty: true
};

/* ============================================================
   CANVASES
   ============================================================ */
const view = $('#view');
const vctx = view.getContext('2d', { alpha: false });

let compCanvas = makeCanvas(S.doc.w, S.doc.h);
let compCtx = compCanvas.getContext('2d');
let strokeCanvas = makeCanvas(S.doc.w, S.doc.h);
let strokeCtx = strokeCanvas.getContext('2d');
let scratchCanvas = makeCanvas(S.doc.w, S.doc.h);
let scratchCtx = scratchCanvas.getContext('2d');

let vw = 1, vh = 1, dpr = 1;

/* ============================================================
   RENDER LOOP
   ============================================================ */
let renderQueued = false;
let antPhase = 0, lastAntTime = 0;

function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(renderFrame);
}

let antTimer = null;
function renderFrame(ts) {
  renderQueued = false;
  if (S.sel.active) {
    if (ts - lastAntTime > 90) { antPhase = (antPhase + 1) % 10; lastAntTime = ts; }
    if (!antTimer) antTimer = setTimeout(() => { antTimer = null; requestRender(); }, 100);
  }
  drawView(ts);
}

/* ============================================================
   LAYERS
   ============================================================ */
function newLayer(opts = {}) {
  return {
    id: uid(),
    name: opts.name || 'Layer',
    type: opts.type || 'raster',
    canvas: makeCanvas(S.doc.w, S.doc.h),
    x: 0, y: 0,
    visible: true,
    opacity: 1,
    blend: 'source-over',
    text: null,
    tbox: null,
    locked: false,
    thumbDirty: true,
    thumbEl: null,
    fx: defaultFX(),
    fxDirty: true,
    proc: null
  };
}

function activeLayer() {
  return S.layers.find(l => l.id === S.activeId) || null;
}

function invalidateLayer(L) {
  if (!L) return;
  L.fxDirty = true;
  L.thumbDirty = true;
  S.compDirty = true;
  scheduleThumbs();
  requestRender();
}
function invalidateAll() {
  for (const L of S.layers) { L.fxDirty = true; L.thumbDirty = true; }
  S.compDirty = true;
  scheduleThumbs();
  requestRender();
}

/* ============================================================
   FX / FILTER PIPELINE
   ============================================================ */
function cssFilter(fx) {
  const p = [];
  if (fx.brightness !== 100) p.push(`brightness(${fx.brightness}%)`);
  if (fx.contrast   !== 100) p.push(`contrast(${fx.contrast}%)`);
  if (fx.saturate   !== 100) p.push(`saturate(${fx.saturate}%)`);
  if (fx.hue)                p.push(`hue-rotate(${fx.hue}deg)`);
  if (fx.blur)               p.push(`blur(${fx.blur}px)`);
  if (fx.grayscale)          p.push(`grayscale(${fx.grayscale}%)`);
  if (fx.sepia)              p.push(`sepia(${fx.sepia}%)`);
  if (fx.invert)             p.push(`invert(${fx.invert}%)`);
  return p.length ? p.join(' ') : 'none';
}

function applyPixelFXCore(d, fx, w, h) {
  const n = d.length;
  const vib  = fx.vibrance / 100;
  const warm = fx.warmth / 100;
  const fade = fx.fade / 100;
  const sharp = fx.sharpen / 100;

  if (fade > 0) {
    const k = 1 - 0.35 * fade, lift = 40 * fade;
    for (let i = 0; i < n; i += 4) {
      d[i]   = d[i]   * k + lift;
      d[i + 1] = d[i + 1] * k + lift;
      d[i + 2] = d[i + 2] * k + lift;
    }
  }

  if (vib !== 0 || warm !== 0) {
    for (let i = 0; i < n; i += 4) {
      let r = d[i], g = d[i + 1], b = d[i + 2];
      if (vib !== 0) {
        const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
        const sat = (mx - mn) / 255;
        const avg = (r + g + b) / 3;
        const k = vib * (1 - sat) * 1.4;
        r += (r - avg) * k;
        g += (g - avg) * k;
        b += (b - avg) * k;
      }
      if (warm !== 0) {
        r += 42 * warm;
        g += 12 * warm;
        b -= 42 * warm;
      }
      d[i] = r; d[i + 1] = g; d[i + 2] = b;
    }
  }

  if (sharp > 0) {
    const src = new Uint8ClampedArray(d);
    const row = w * 4;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) {
          const o = src[i + c] * 5
                  - src[i - 4 + c] - src[i + 4 + c]
                  - src[i - row + c] - src[i + row + c];
          d[i + c] = src[i + c] * (1 - sharp) + o * sharp;
        }
      }
    }
  }
}

/* ---- helpers: pixelate, edge-clamped blur, software fallback ---- */
function pixelate(src, px) {
  const w = src.width, h = src.height;
  const sw = Math.max(1, Math.ceil(w / px)), sh = Math.max(1, Math.ceil(h / px));
  const t = makeCanvas(sw, sh);
  t.getContext('2d').drawImage(src, 0, 0, sw, sh);
  const o = makeCanvas(w, h);
  const oc = o.getContext('2d');
  oc.imageSmoothingEnabled = false;
  oc.drawImage(t, 0, 0, sw, sh, 0, 0, sw * px, sh * px);
  return o;
}

let edgeCanvas = null;
/* Blur that samples replicated edge pixels, so image borders do not fade to white. */
function drawEdgeClamped(p, src, pad, css) {
  const cw = src.width, ch = src.height;
  const tw = cw + pad * 2, th = ch + pad * 2;
  if (!edgeCanvas || edgeCanvas.width !== tw || edgeCanvas.height !== th) edgeCanvas = makeCanvas(tw, th);
  const e = edgeCanvas.getContext('2d');
  e.setTransform(1, 0, 0, 1, 0, 0);
  e.globalAlpha = 1;
  e.globalCompositeOperation = 'source-over';
  e.filter = 'none';
  e.clearRect(0, 0, tw, th);
  e.drawImage(src, pad, pad);
  e.drawImage(src, 0, 0, 1, ch, 0, pad, pad, ch);
  e.drawImage(src, cw - 1, 0, 1, ch, pad + cw, pad, pad, ch);
  e.drawImage(src, 0, 0, cw, 1, pad, 0, cw, pad);
  e.drawImage(src, 0, ch - 1, cw, 1, pad, pad + ch, cw, pad);
  e.drawImage(src, 0, 0, 1, 1, 0, 0, pad, pad);
  e.drawImage(src, cw - 1, 0, 1, 1, pad + cw, 0, pad, pad);
  e.drawImage(src, 0, ch - 1, 1, 1, 0, pad + ch, pad, pad);
  e.drawImage(src, cw - 1, ch - 1, 1, 1, pad + cw, pad + ch, pad, pad);
  p.filter = css;
  p.drawImage(edgeCanvas, -pad, -pad);
  p.filter = 'none';
}

function needsBasic(fx) {
  return fx.brightness !== 100 || fx.contrast !== 100 || fx.saturate !== 100 ||
         fx.hue || fx.blur || fx.grayscale || fx.sepia || fx.invert;
}
function matMul3(A, B) {
  const R = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++)
    R[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
  return R;
}
function boxSizes(sigma, n) {
  const wIdeal = Math.sqrt(12 * sigma * sigma / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  if (wl < 1) wl = 1;
  const wu = wl + 2;
  const mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
  const m = Math.round(mIdeal);
  const out = [];
  for (let i = 0; i < n; i++) out.push(i < m ? wl : wu);
  return out;
}
function boxPass(src, dst, w, h, r, horiz) {
  const len = horiz ? w : h, lines = horiz ? h : w;
  const stride = horiz ? 4 : w * 4, lineStep = horiz ? w * 4 : 4;
  const inv = 1 / (r + r + 1);
  for (let l = 0; l < lines; l++) {
    const base = l * lineStep;
    for (let c = 0; c < 4; c++) {
      let acc = src[base + c] * r;
      for (let k = 0; k <= r; k++) acc += src[base + Math.min(k, len - 1) * stride + c];
      for (let x = 0; x < len; x++) {
        dst[base + x * stride + c] = acc * inv;
        acc += src[base + Math.min(x + 1 + r, len - 1) * stride + c] - src[base + Math.max(x - r, 0) * stride + c];
      }
    }
  }
}
function boxBlurRGBA(d, w, h, sigma) {
  const n = w * h * 4;
  let buf = new Float32Array(n), tmp = new Float32Array(n);
  for (let i = 0; i < n; i += 4) {
    const a = d[i + 3] / 255;
    buf[i] = d[i] * a; buf[i + 1] = d[i + 1] * a; buf[i + 2] = d[i + 2] * a; buf[i + 3] = d[i + 3];
  }
  for (const size of boxSizes(sigma, 3)) {
    const r = ((size - 1) / 2) | 0;
    boxPass(buf, tmp, w, h, r, true);
    boxPass(tmp, buf, w, h, r, false);
  }
  for (let i = 0; i < n; i += 4) {
    const a = buf[i + 3];
    if (a > 0.5) {
      const k = 255 / a;
      d[i] = buf[i] * k; d[i + 1] = buf[i + 1] * k; d[i + 2] = buf[i + 2] * k;
    } else { d[i] = d[i + 1] = d[i + 2] = 0; }
    d[i + 3] = a;
  }
}
/* brightness / contrast / saturate / hue / blur / grayscale / sepia / invert, same maths as CSS */
function applyBasicFX(d, fx, w, h) {
  const n = d.length;
  const cl = v => v < 0 ? 0 : (v > 255 ? 255 : v);
  const br = fx.brightness / 100, ct = fx.contrast / 100, sa = fx.saturate / 100;
  const ang = fx.hue * Math.PI / 180, cs = Math.cos(ang), sn = Math.sin(ang);
  if (br !== 1 || ct !== 1 || sa !== 1 || fx.hue) {
    const Sm = [0.213 + 0.787 * sa, 0.715 - 0.715 * sa, 0.072 - 0.072 * sa,
                0.213 - 0.213 * sa, 0.715 + 0.285 * sa, 0.072 - 0.072 * sa,
                0.213 - 0.213 * sa, 0.715 - 0.715 * sa, 0.072 + 0.928 * sa];
    const Hm = [0.213 + cs * 0.787 - sn * 0.213, 0.715 - cs * 0.715 - sn * 0.715, 0.072 - cs * 0.072 + sn * 0.928,
                0.213 - cs * 0.213 + sn * 0.143, 0.715 + cs * 0.285 + sn * 0.140, 0.072 - cs * 0.072 - sn * 0.283,
                0.213 - cs * 0.213 - sn * 0.787, 0.715 - cs * 0.715 + sn * 0.715, 0.072 + cs * 0.928 + sn * 0.072];
    const M = matMul3(Hm, Sm);
    for (let i = 0; i < n; i += 4) {
      let r = cl(d[i] * br), g = cl(d[i + 1] * br), b = cl(d[i + 2] * br);
      if (ct !== 1) { r = cl((r - 127.5) * ct + 127.5); g = cl((g - 127.5) * ct + 127.5); b = cl((b - 127.5) * ct + 127.5); }
      d[i]     = M[0] * r + M[1] * g + M[2] * b;
      d[i + 1] = M[3] * r + M[4] * g + M[5] * b;
      d[i + 2] = M[6] * r + M[7] * g + M[8] * b;
    }
  }
  if (fx.blur > 0) boxBlurRGBA(d, w, h, fx.blur);
  const gr = fx.grayscale / 100, sp = fx.sepia / 100, iv = fx.invert / 100;
  if (gr || sp || iv) {
    const q = 1 - gr, m = 1 - sp;
    const G = [0.2126 + 0.7874 * q, 0.7152 - 0.7152 * q, 0.0722 - 0.0722 * q,
               0.2126 - 0.2126 * q, 0.7152 + 0.2848 * q, 0.0722 - 0.0722 * q,
               0.2126 - 0.2126 * q, 0.7152 - 0.7152 * q, 0.0722 + 0.9278 * q];
    const P = [0.393 + 0.607 * m, 0.769 - 0.769 * m, 0.189 - 0.189 * m,
               0.349 - 0.349 * m, 0.686 + 0.314 * m, 0.168 - 0.168 * m,
               0.272 - 0.272 * m, 0.534 - 0.534 * m, 0.131 + 0.869 * m];
    const M2 = matMul3(P, G);
    for (let i = 0; i < n; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      let r2 = cl(M2[0] * r + M2[1] * g + M2[2] * b);
      let g2 = cl(M2[3] * r + M2[4] * g + M2[5] * b);
      let b2 = cl(M2[6] * r + M2[7] * g + M2[8] * b);
      if (iv) { r2 = r2 * (1 - iv) + (255 - r2) * iv; g2 = g2 * (1 - iv) + (255 - g2) * iv; b2 = b2 * (1 - iv) + (255 - b2) * iv; }
      d[i] = r2; d[i + 1] = g2; d[i + 2] = b2;
    }
  }
}

/* film grain: deterministic, so it never shimmers between renders */
function applyPixelFX(d, fx, w, h) {
  applyPixelFXCore(d, fx, w, h);
  if (fx.grain > 0) {
    const amt = fx.grain * 0.9;
    let s = 2463534242 | 0;
    for (let i = 0; i < d.length; i += 4) {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
      const nz = (((s >>> 0) & 1023) / 1023 - 0.5) * amt;
      if (d[i + 3] === 0) continue;
      d[i] += nz; d[i + 1] += nz; d[i + 2] += nz;
    }
  }
}

function processLayer(L) {
  const w = L.canvas.width, h = L.canvas.height;
  if (L.proc && !L.fxDirty && L.proc.width === w && L.proc.height === h) return L.proc;
  if (!L.proc || L.proc.width !== w || L.proc.height !== h) L.proc = makeCanvas(w, h);

  const p = L.proc.getContext('2d');
  p.setTransform(1, 0, 0, 1, 0, 0);
  p.globalAlpha = 1;
  p.globalCompositeOperation = 'source-over';
  p.filter = 'none';
  p.clearRect(0, 0, w, h);

  const fx = L.fx;
  let src = L.canvas;
  if (fx.pixelate > 1) src = pixelate(src, fx.pixelate);

  if (CANVAS_FILTER) {
    const css = cssFilter(fx);
    if (fx.blur > 0 && L.type !== 'text') {
      drawEdgeClamped(p, src, Math.min(160, Math.ceil(fx.blur * 3)), css);
    } else {
      if (css !== 'none') p.filter = css;
      p.drawImage(src, 0, 0);
      p.filter = 'none';
    }
  } else {
    p.drawImage(src, 0, 0);
    if (needsBasic(fx)) {
      const img = p.getImageData(0, 0, w, h);
      applyBasicFX(img.data, fx, w, h);
      p.putImageData(img, 0, 0);
    }
  }

  if (fx.vibrance || fx.warmth || fx.fade || fx.sharpen || fx.grain) {
    const img = p.getImageData(0, 0, w, h);
    applyPixelFX(img.data, fx, w, h);
    p.putImageData(img, 0, 0);
  }

  if (fx.vignette > 0) {
    p.save();
    p.globalCompositeOperation = 'source-atop';
    const cx = w / 2, cy = h / 2;
    const r1 = Math.hypot(w, h) / 2;
    const g = p.createRadialGradient(cx, cy, r1 * 0.35, cx, cy, r1);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, `rgba(0,0,0,${fx.vignette / 100})`);
    p.fillStyle = g;
    p.fillRect(0, 0, w, h);
    p.restore();
  }

  L.fxDirty = false;
  return L.proc;
}

function composite() {
  const c = compCtx;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = 1;
  c.globalCompositeOperation = 'source-over';
  c.filter = 'none';
  c.clearRect(0, 0, compCanvas.width, compCanvas.height);
  if (S.baseWhite) {
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, compCanvas.width, compCanvas.height);
  }
  for (const L of S.layers) {
    if (!L.visible || L.opacity <= 0) continue;
    const src = S.compare ? L.canvas : processLayer(L);
    c.globalAlpha = L.opacity;
    c.globalCompositeOperation = L.blend;
    c.drawImage(src, L.x, L.y);
  }
  c.globalAlpha = 1;
  c.globalCompositeOperation = 'source-over';
}

/* ============================================================
   VIEW DRAWING
   ============================================================ */
function drawView(ts) {
  if (S.compDirty) { composite(); S.compDirty = false; }

  const ctx = vctx;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#0b0b0b';
  ctx.fillRect(0, 0, vw, vh);

  ctx.save();
  ctx.translate(S.panX, S.panY);
  ctx.scale(S.zoom, S.zoom);

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, S.doc.w, S.doc.h);

  if (!S.baseWhite) drawChecker(ctx);
  ctx.imageSmoothingEnabled = S.zoom < 1.5;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(compCanvas, 0, 0);

  if (stroke && stroke.active) {
    ctx.save();
    const src = previewSource();
    if (stroke.kind === 'eraser') {
      ctx.globalAlpha = 0.45;
      ctx.globalCompositeOperation = 'source-over';
      ctx.filter = 'none';
      ctx.drawImage(src, 0, 0);
      ctx.globalCompositeOperation = 'source-atop';
      ctx.globalAlpha = 0.6;
      ctx.fillStyle = '#8a8a8a';
      ctx.fillRect(0, 0, S.doc.w, S.doc.h);
    } else {
      const L = stroke.layer;
      const css = L ? cssFilter(L.fx) : 'none';
      if (css !== 'none') ctx.filter = css;
      ctx.globalAlpha = stroke.kind === 'brush' ? S.brush.opacity : 1;
      ctx.drawImage(src, 0, 0);
    }
    ctx.restore();
  }

  if (S.sel.active && S.sel.tint) {
    ctx.save();
    ctx.globalAlpha = 0.22;
    ctx.drawImage(S.sel.tint, 0, 0);
    ctx.restore();
  }

  if (S.sel.active && S.sel.kind && S.sel.kind !== 'magic' && S.sel.rect) {
    const r = S.sel.rect;
    ctx.save();
    ctx.lineWidth = 1 / S.zoom;
    ctx.setLineDash([5 / S.zoom, 5 / S.zoom]);
    ctx.beginPath();
    if (S.sel.kind === 'ellipse') {
      ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, Math.abs(r.w) / 2, Math.abs(r.h) / 2, 0, 0, Math.PI * 2);
    } else {
      ctx.rect(r.x, r.y, r.w, r.h);
    }
    ctx.strokeStyle = '#000';
    ctx.lineDashOffset = -antPhase / S.zoom;
    ctx.stroke();
    ctx.strokeStyle = '#fff';
    ctx.lineDashOffset = (-antPhase + 5) / S.zoom;
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();

  ctx.save();
  ctx.strokeStyle = '#3a3a3a';
  ctx.lineWidth = 1;
  ctx.strokeRect(S.panX - 0.5, S.panY - 0.5, S.doc.w * S.zoom + 1, S.doc.h * S.zoom + 1);
  ctx.restore();
  drawOverlays(ctx);
}

let checkerPat = null;
function drawChecker(ctx) {
  const k = 8;
  if (!checkerPat) {
    const t = makeCanvas(k * 2, k * 2);
    const c = t.getContext('2d');
    c.fillStyle = '#c9c9c9'; c.fillRect(0, 0, k * 2, k * 2);
    c.fillStyle = '#ececec'; c.fillRect(0, 0, k, k); c.fillRect(k, k, k, k);
    checkerPat = ctx.createPattern(t, 'repeat');
  }
  try { checkerPat.setTransform(new DOMMatrix().scaleSelf(1 / S.zoom)); } catch (err) {}
  ctx.fillStyle = checkerPat;
  ctx.fillRect(0, 0, S.doc.w, S.doc.h);
}

/* the rectangle a text layer's glyphs (plus outline) actually cover, in document space */
function textInkRect(L) {
  if (!L || L.type !== 'text' || !L.text || !L.tbox) return null;
  const o = L.text.outline ? L.text.outlineWidth / 2 : 0;
  return { x: L.x + L.tbox.margin - o, y: L.y + L.tbox.margin - o, w: L.tbox.w + o * 2, h: L.tbox.h + o * 2 };
}

function drawOverlays(ctx) {
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const z = S.zoom, ox = S.panX, oy = S.panY;
  const L = activeLayer();

  if (L && L.type === 'text' && L.visible && !S.compare && (S.tool === 'text' || S.tool === 'pointer')) {
    const r = textInkRect(L);
    if (r) {
      ctx.lineWidth = 1;
      ctx.strokeStyle = ACCENT;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(Math.round(ox + r.x * z) + 0.5, Math.round(oy + r.y * z) + 0.5, Math.round(r.w * z), Math.round(r.h * z));
      ctx.setLineDash([]);
    }
  }

  if (S.guides && S.guides.length) {
    ctx.strokeStyle = '#ff4fa3';
    ctx.lineWidth = 1;
    for (const g of S.guides) {
      ctx.beginPath();
      if (g.a === 'x') { const x = Math.round(ox + g.v * z) + 0.5; ctx.moveTo(x, oy); ctx.lineTo(x, oy + S.doc.h * z); }
      else { const y = Math.round(oy + g.v * z) + 0.5; ctx.moveTo(ox, y); ctx.lineTo(ox + S.doc.w * z, y); }
      ctx.stroke();
    }
  }

  if (ptr && (S.tool === 'brush' || S.tool === 'eraser') && !S.spaceDown && !(drag && drag.mode === 'pan')) {
    const rad = Math.max(1.5, S.brush.size * z / 2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    ctx.beginPath(); ctx.arc(ptr.sx, ptr.sy, rad + 0.5, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath(); ctx.arc(ptr.sx, ptr.sy, Math.max(0.5, rad - 0.5), 0, Math.PI * 2); ctx.stroke();
  }

  if (S.compare) {
    const label = 'ORIGINAL';
    ctx.font = '600 11px ' + UI_FONT;
    const tw = ctx.measureText(label).width + 18;
    ctx.fillStyle = 'rgba(0,0,0,0.78)';
    ctx.fillRect(vw / 2 - tw / 2, 12, tw, 22);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, vw / 2, 23);
  }

  if (!S.edited && S.layers.length === 1 && S.doc.w * z > 380) {
    ctx.font = '12px ' + UI_FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,0.38)';
    const cx = ox + S.doc.w * z / 2, cy = oy + S.doc.h * z / 2;
    ctx.fillText('Drop an image here, paste with Ctrl+V, or press Open Image', cx, cy - 10);
    ctx.fillText('...or just start painting', cx, cy + 12);
  }
  ctx.restore();
}

function previewSource() {
  if (!S.sel.active || !S.sel.mask) return strokeCanvas;
  return maskedCopy(strokeCanvas);
}

function maskedCopy(src) {
  const c = scratchCtx;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalCompositeOperation = 'source-over';
  c.globalAlpha = 1;
  c.filter = 'none';
  c.clearRect(0, 0, scratchCanvas.width, scratchCanvas.height);
  c.drawImage(src, 0, 0);
  c.globalCompositeOperation = 'destination-in';
  c.drawImage(S.sel.mask, 0, 0);
  c.globalCompositeOperation = 'source-over';
  return scratchCanvas;
}

/* ============================================================
   VIEW TRANSFORM
   ============================================================ */
function screenToDoc(sx, sy) {
  return { x: (sx - S.panX) / S.zoom, y: (sy - S.panY) / S.zoom };
}
function getPos(e) {
  const r = view.getBoundingClientRect();
  return { sx: e.clientX - r.left, sy: e.clientY - r.top };
}
function fitView() {
  const s = Math.min(vw / S.doc.w, vh / S.doc.h) * 0.88;
  S.zoom = clamp(s, 0.02, 32);
  S.panX = (vw - S.doc.w * S.zoom) / 2;
  S.panY = (vh - S.doc.h * S.zoom) / 2;
  updateStatus();
  requestRender();
}
function zoomAt(sx, sy, newZoom) {
  const d = screenToDoc(sx, sy);
  S.zoom = clamp(newZoom, 0.02, 32);
  S.panX = sx - d.x * S.zoom;
  S.panY = sy - d.y * S.zoom;
  updateStatus();
  requestRender();
}

/* ============================================================
   HISTORY
   ============================================================ */
const undoStack = [];
const redoStack = [];
let pendingBefore = null;

const MAX_HIST_BYTES = 360e6;
function maxUndo() { return clamp(Math.floor(MAX_HIST_BYTES / (S.doc.w * S.doc.h * 8)), 6, 50); }

function snap(L) {
  return { id: L.id, canvas: cloneCanvas(L.canvas), text: L.text ? { ...L.text } : null, x: L.x, y: L.y };
}
/* entries are either {before, after} pixel snapshots or {undo, redo} closures */
function pushHistory(entry) {
  undoStack.push(entry);
  while (undoStack.length > maxUndo()) undoStack.shift();
  redoStack.length = 0;
  S.edited = true;
  updateHistoryButtons();
}
function beforeEdit(L) { pendingBefore = snap(L); }
function afterEdit(L) {
  if (!pendingBefore || pendingBefore.id !== L.id) { pendingBefore = null; return; }
  pushHistory({ before: pendingBefore, after: snap(L) });
  pendingBefore = null;
}
function applySnap(s) {
  const L = S.layers.find(l => l.id === s.id);
  if (!L) return;
  L.canvas = cloneCanvas(s.canvas);
  L.x = s.x; L.y = s.y;
  L.text = s.text ? { ...s.text } : null;
  if (L.type === 'text' && L.text) renderTextLayer(L, { noClamp: true });
  invalidateLayer(L);
  renderLayerList();
  syncPanels();
}
function undo() {
  const e = undoStack.pop();
  if (!e) { msg('Nothing to undo'); return; }
  if (e.undo) { e.undo(); redoStack.push(e); }
  else { redoStack.push({ before: snapById(e.before.id), after: e.after }); applySnap(e.before); }
  updateHistoryButtons();
  msg('Undo');
}
function redo() {
  const e = redoStack.pop();
  if (!e) { msg('Nothing to redo'); return; }
  if (e.redo) { e.redo(); undoStack.push(e); }
  else { undoStack.push({ before: snapById(e.after.id), after: e.after }); applySnap(e.after); }
  updateHistoryButtons();
  msg('Redo');
}
function snapById(id) {
  const L = S.layers.find(l => l.id === id);
  return L ? snap(L) : { id, canvas: makeCanvas(S.doc.w, S.doc.h), text: null, x: 0, y: 0 };
}
function updateHistoryButtons() {
  const u = $('#btnUndo'), r = $('#btnRedo');
  if (u) u.disabled = !undoStack.length;
  if (r) r.disabled = !redoStack.length;
}

/* ============================================================
   TEXT RENDERING
   ============================================================ */
/* Text layers own a canvas that is sized to their content (plus margin), so glyphs,
   outline, shadow and blur can never be cut off by the layer bounds. t.x / t.y is the
   anchor in document space (left / centre / right edge depending on alignment, top edge). */
const measureCtx = makeCanvas(2, 2).getContext('2d');

function textFont(t) { return `${t.italic ? 'italic ' : ''}${t.bold ? '700 ' : '400 '}${t.size}px ${t.font}`; }

function wrapText(t) {
  measureCtx.font = textFont(t);
  const maxW = t.wrap ? Math.max(24, S.doc.w * (t.wrapPct / 100)) : Infinity;
  const mw = s => measureCtx.measureText(s).width;
  const out = [];
  for (const para of String(t.value).split('\n')) {
    if (!isFinite(maxW) || mw(para) <= maxW) { out.push(para); continue; }
    let cur = '';
    for (const word of para.split(' ')) {
      const trial = cur ? cur + ' ' + word : word;
      if (mw(trial) <= maxW) { cur = trial; continue; }
      if (cur) { out.push(cur); cur = ''; }
      if (mw(word) <= maxW) { cur = word; continue; }
      let piece = '';
      for (const ch of word) {
        if (piece && mw(piece + ch) > maxW) { out.push(piece); piece = ch; } else piece += ch;
      }
      cur = piece;
    }
    out.push(cur);
  }
  return out;
}

function setShadow(c, t) {
  c.shadowColor = 'rgba(0,0,0,0.55)';
  c.shadowBlur = t.size * 0.08 + 4;
  c.shadowOffsetX = 0;
  c.shadowOffsetY = t.size * 0.04 + 2;
}
function clearShadow(c) { c.shadowColor = 'rgba(0,0,0,0)'; c.shadowBlur = 0; c.shadowOffsetY = 0; }

function renderTextLayer(L, opts) {
  const t = L.text;
  if (!t) return;
  const LIM = 12000;
  const lines = t.value ? wrapText(t) : [''];
  measureCtx.font = textFont(t);
  const lh = t.size * t.lineHeight;
  let w = 0;
  for (const s of lines) w = Math.max(w, measureCtx.measureText(s).width);
  w = Math.ceil(w);
  const h = Math.ceil(lines.length * lh);
  const o = t.outline ? t.outlineWidth / 2 : 0;
  const sh = t.shadow ? Math.ceil(t.size * 0.12 + 6) : 0;
  const blurPad = Math.ceil((L.fx ? L.fx.blur : 0) * 3);
  const margin = Math.ceil(t.size * 0.25 + o + sh + blurPad + 4);
  const cw = Math.min(LIM, Math.max(2, w + margin * 2));
  const ch = Math.min(LIM, Math.max(2, h + margin * 2));

  const cv = makeCanvas(cw, ch);
  const c = cv.getContext('2d');
  c.font = textFont(t);
  c.textAlign = t.align;
  c.textBaseline = 'top';
  c.lineJoin = 'round';
  c.miterLimit = 2;
  const ax = margin + (t.align === 'left' ? 0 : (t.align === 'center' ? w / 2 : w));
  let y = margin + (lh - t.size) / 2;
  if (t.value) {
    for (const line of lines) {
      if (t.outline && t.outlineWidth > 0) {
        if (t.shadow) setShadow(c, t);
        c.lineWidth = t.outlineWidth;
        c.strokeStyle = t.outlineColor;
        c.strokeText(line, ax, y);
        clearShadow(c);
        c.fillStyle = t.color;
        c.fillText(line, ax, y);
      } else {
        if (t.shadow) setShadow(c, t);
        c.fillStyle = t.color;
        c.fillText(line, ax, y);
        clearShadow(c);
      }
      y += lh;
    }
  }
  L.canvas = cv;
  L.tbox = { ax, w, h, margin };
  L.x = Math.round(t.x - ax);
  L.y = Math.round(t.y - margin);
  if (S.keepTextInside && !(opts && opts.noClamp)) fitTextInside(L, true);
}

/* keep the glyph box inside the document (shrinking the font if it simply cannot fit) */
function fitTextInside(L, allowShrink) {
  if (!L || !L.text || !L.tbox) return;
  let r = textInkRect(L);
  const dw = S.doc.w, dh = S.doc.h;
  if (allowShrink && L.text.value) {
    let shrunk = false;
    for (let i = 0; i < 4 && (r.w > dw + 0.5 || r.h > dh + 0.5) && L.text.size > 6; i++) {
      const k = Math.min(dw / r.w, dh / r.h) * 0.97;
      L.text.size = Math.max(6, Math.floor(L.text.size * k));
      renderTextLayer(L, { noClamp: true });
      r = textInkRect(L);
      shrunk = true;
    }
    if (shrunk) {
      msg('Text shrunk to fit inside the image');
      if (L === activeLayer()) { $('#textSize').value = L.text.size; $('#textSizeOut').textContent = L.text.size; }
    }
  }
  let dx = 0, dy = 0;
  if (r.w >= dw) dx = (dw - r.w) / 2 - r.x;
  else if (r.x < 0) dx = -r.x;
  else if (r.x + r.w > dw) dx = dw - (r.x + r.w);
  if (r.h >= dh) dy = (dh - r.h) / 2 - r.y;
  else if (r.y < 0) dy = -r.y;
  else if (r.y + r.h > dh) dy = dh - (r.y + r.h);
  if (dx || dy) {
    L.text.x += dx; L.text.y += dy;
    L.x = Math.round(L.text.x - L.tbox.ax);
    L.y = Math.round(L.text.y - L.tbox.margin);
  }
}

function centerTextLayer(L, axis) {
  const r = textInkRect(L);
  if (!r) return;
  const dx = axis !== 'v' ? S.doc.w / 2 - (r.x + r.w / 2) : 0;
  const dy = axis !== 'h' ? S.doc.h / 2 - (r.y + r.h / 2) : 0;
  L.text.x += dx; L.text.y += dy;
  L.x = Math.round(L.text.x - L.tbox.ax);
  L.y = Math.round(L.text.y - L.tbox.margin);
}

/* snap to centre lines and a 4% safe margin while dragging text */
function snapTextRect(L) {
  const th = 8 / S.zoom, dw = S.doc.w, dh = S.doc.h;
  const m = Math.round(Math.min(dw, dh) * 0.04);
  const r = textInkRect(L);
  const g = [];
  let dx = 0, dy = 0;
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  if (Math.abs(cx - dw / 2) < th) { dx = dw / 2 - cx; g.push({ a: 'x', v: dw / 2 }); }
  else if (Math.abs(r.x - m) < th) { dx = m - r.x; g.push({ a: 'x', v: m }); }
  else if (Math.abs(r.x + r.w - (dw - m)) < th) { dx = dw - m - (r.x + r.w); g.push({ a: 'x', v: dw - m }); }
  if (Math.abs(cy - dh / 2) < th) { dy = dh / 2 - cy; g.push({ a: 'y', v: dh / 2 }); }
  else if (Math.abs(r.y - m) < th) { dy = m - r.y; g.push({ a: 'y', v: m }); }
  else if (Math.abs(r.y + r.h - (dh - m)) < th) { dy = dh - m - (r.y + r.h); g.push({ a: 'y', v: dh - m }); }
  return { dx, dy, g };
}

/* ============================================================
   SELECTION
   ============================================================ */
function buildTint(mask) {
  const t = makeCanvas(S.doc.w, S.doc.h);
  const c = t.getContext('2d');
  c.fillStyle = '#4aa3ff';
  c.fillRect(0, 0, S.doc.w, S.doc.h);
  c.globalCompositeOperation = 'destination-in';
  c.drawImage(mask, 0, 0);
  return t;
}
function setSelection(mask, kind, rect) {
  S.sel.mask = mask;
  S.sel.kind = kind;
  S.sel.rect = rect || null;
  S.sel.active = !!mask;
  S.sel.tint = mask ? buildTint(mask) : null;
  requestRender();
}
function clearSelection() {
  S.sel = { active: false, mask: null, kind: null, rect: null, tint: null };
  requestRender();
}
function rectSelection(x, y, w, h, ellipse) {
  const m = makeCanvas(S.doc.w, S.doc.h);
  const c = m.getContext('2d');
  c.fillStyle = '#fff';
  const rx = Math.min(x, x + w), ry = Math.min(y, y + h);
  const rw = Math.abs(w), rh = Math.abs(h);
  if (rw < 1 || rh < 1) { clearSelection(); return; }
  if (ellipse) {
    c.beginPath();
    c.ellipse(rx + rw / 2, ry + rh / 2, rw / 2, rh / 2, 0, 0, Math.PI * 2);
    c.fill();
  } else {
    c.fillRect(rx, ry, rw, rh);
  }
  setSelection(m, ellipse ? 'ellipse' : 'rect', { x: rx, y: ry, w: rw, h: rh });
}

function magicSelect(pt) {
  const w = S.doc.w, h = S.doc.h;
  const x0 = Math.floor(pt.x), y0 = Math.floor(pt.y);
  if (x0 < 0 || y0 < 0 || x0 >= w || y0 >= h) return;

  if (S.compDirty) { composite(); S.compDirty = false; }
  const data = compCtx.getImageData(0, 0, w, h).data;
  const si = (y0 * w + x0) * 4;
  const r0 = data[si], g0 = data[si + 1], b0 = data[si + 2], a0 = data[si + 3];

  const tol = S.magicTol * 2.55;
  const tol2 = tol * tol * 4;

  const visited = new Uint8Array(w * h);
  const maskData = new Uint8ClampedArray(w * h * 4);
  const stack = [x0, y0];

  const match = (i) => {
    const p = i * 4;
    const dr = data[p] - r0, dg = data[p + 1] - g0, db = data[p + 2] - b0, da = data[p + 3] - a0;
    return (dr * dr + dg * dg + db * db + da * da) <= tol2;
  };

  while (stack.length) {
    const y = stack.pop();
    const x = stack.pop();
    if (y < 0 || y >= h || x < 0 || x >= w) continue;
    let i = y * w + x;
    if (visited[i] || !match(i)) continue;

    let x1 = x;
    while (x1 > 0 && !visited[i - 1] && match(i - 1)) { x1--; i--; }
    i = y * w + x;
    let x2 = x;
    while (x2 < w - 1 && !visited[i + 1] && match(i + 1)) { x2++; i++; }

    for (let xx = x1; xx <= x2; xx++) {
      const k = y * w + xx;
      visited[k] = 1;
      const p = k * 4;
      maskData[p] = 255; maskData[p + 1] = 255; maskData[p + 2] = 255; maskData[p + 3] = 255;
    }
    for (let xx = x1; xx <= x2; xx++) {
      if (y > 0 && !visited[(y - 1) * w + xx] && match((y - 1) * w + xx)) stack.push(xx, y - 1);
      if (y < h - 1 && !visited[(y + 1) * w + xx] && match((y + 1) * w + xx)) stack.push(xx, y + 1);
    }
  }

  const mask = makeCanvas(w, h);
  const mc = mask.getContext('2d');
  const img = mc.createImageData(w, h);
  img.data.set(maskData);
  mc.putImageData(img, 0, 0);
  setSelection(mask, 'magic', null);
}

/* ============================================================
   SELECTION OPS / POINTER HELPERS
   ============================================================ */
const SHIFT_TOOLS = new Set(['rect', 'ellipse', 'line', 'selectRect', 'selectEllipse']);
const SHAPE_TOOLS = new Set(['rect', 'ellipse', 'line']);

function maskBounds(mask) {
  const w = mask.width, h = mask.height;
  const d = mask.getContext('2d').getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (d[row + x * 4 + 3] > 8) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
function selectionBounds() {
  if (!(S.sel.active && S.sel.mask)) return null;
  if (S.sel.rect && (S.sel.kind === 'rect' || S.sel.kind === 'ellipse')) {
    const r = S.sel.rect;
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.max(1, Math.round(r.w)), h: Math.max(1, Math.round(r.h)) };
  }
  return maskBounds(S.sel.mask);
}
function fillSelection() {
  const L = activeLayer();
  if (!L || L.type !== 'raster') { msg('Select a raster layer first'); return; }
  if (L.locked) { msg('Layer is locked'); return; }
  if (!(S.sel.active && S.sel.mask)) { msg('Make a selection first'); return; }
  beforeEdit(L);
  const t = makeCanvas(S.doc.w, S.doc.h);
  const c = t.getContext('2d');
  c.fillStyle = S.brush.color;
  c.fillRect(0, 0, S.doc.w, S.doc.h);
  c.globalCompositeOperation = 'destination-in';
  c.drawImage(S.sel.mask, 0, 0);
  const lc = L.canvas.getContext('2d');
  lc.save();
  lc.globalAlpha = S.brush.opacity;
  lc.drawImage(t, -L.x, -L.y);
  lc.restore();
  invalidateLayer(L);
  afterEdit(L);
  msg('Filled selection');
}
function selectionToLayer() {
  const L = activeLayer();
  if (!L) return;
  if (!(S.sel.active && S.sel.mask)) { duplicateLayer(); return; }
  const nl = newLayer({ name: (L.name + ' sel').slice(0, 40) });
  const c = nl.canvas.getContext('2d');
  c.drawImage(L.canvas, L.x, L.y);
  c.globalCompositeOperation = 'destination-in';
  c.drawImage(S.sel.mask, 0, 0);
  addLayerAt(nl, S.layers.indexOf(L) + 1);
  msg('Selection copied to a new layer');
}
function cropToSelection() {
  const b = selectionBounds();
  if (!b) { msg('Make a selection first'); return; }
  if (b.w < 16 || b.h < 16) { msg('Selection is too small to crop to'); return; }
  transformDoc(b.w, b.h, [1, 0, 0, 1, -b.x, -b.y]);
  msg('Cropped to ' + b.w + '×' + b.h);
}

function pickColor(p) {
  if (S.compDirty) { composite(); S.compDirty = false; }
  const x = Math.floor(p.x), y = Math.floor(p.y);
  if (x < 0 || y < 0 || x >= S.doc.w || y >= S.doc.h) return;
  const d = compCtx.getImageData(x, y, 1, 1).data;
  const col = '#' + hex2(d[0]) + hex2(d[1]) + hex2(d[2]);
  S.brush.color = col; S.shape.color = col;
  $('#brushColor').value = col; $('#shapeColor').value = col;
  msg('Picked ' + col);
}

/* Shift: square / circle for boxes, 45° steps for lines */
function constrainPoint(a, p, shift, kind) {
  if (!shift) return p;
  const dx = p.x - a.x, dy = p.y - a.y;
  if (kind === 'line') {
    const step = Math.PI / 4;
    const ang = Math.round(Math.atan2(dy, dx) / step) * step;
    const len = Math.hypot(dx, dy);
    return { x: a.x + Math.cos(ang) * len, y: a.y + Math.sin(ang) * len };
  }
  const m = Math.max(Math.abs(dx), Math.abs(dy));
  return { x: a.x + (dx < 0 ? -m : m), y: a.y + (dy < 0 ? -m : m) };
}

/* smooth freehand: quadratic curves through segment midpoints */
function strokeTo(p) {
  const s = stroke, c = strokeCtx;
  const mid = { x: (s.last.x + p.x) / 2, y: (s.last.y + p.y) / 2 };
  c.strokeStyle = s.kind === 'brush' ? S.brush.color : '#000';
  c.lineWidth = S.brush.size;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.beginPath();
  c.moveTo(s.mid.x, s.mid.y);
  c.quadraticCurveTo(s.last.x, s.last.y, mid.x, mid.y);
  c.stroke();
  s.mid = mid;
  s.last = p;
}
function cancelStroke() {
  stroke = null;
  strokeCtx.setTransform(1, 0, 0, 1, 0, 0);
  strokeCtx.clearRect(0, 0, S.doc.w, S.doc.h);
  pendingBefore = null;
  requestRender();
}

/* two-finger pan + pinch zoom */
const touches = new Map();
let pinch = null;
function touchDown(e) {
  if (e.pointerType !== 'touch') return false;
  touches.set(e.pointerId, { sx: e.clientX, sy: e.clientY });
  if (touches.size === 2) {
    if (stroke) cancelStroke();
    drag = null; panStart = null;
    const [a, b] = [...touches.values()];
    const r = view.getBoundingClientRect();
    pinch = {
      d: Math.max(1, Math.hypot(a.sx - b.sx, a.sy - b.sy)),
      cx: (a.sx + b.sx) / 2 - r.left, cy: (a.sy + b.sy) / 2 - r.top,
      zoom: S.zoom, panX: S.panX, panY: S.panY
    };
    return true;
  }
  return touches.size > 2;
}
function touchMove(e) {
  if (e.pointerType !== 'touch' || !touches.has(e.pointerId)) return false;
  touches.set(e.pointerId, { sx: e.clientX, sy: e.clientY });
  if (pinch && touches.size === 2) {
    const [a, b] = [...touches.values()];
    const r = view.getBoundingClientRect();
    const d = Math.hypot(a.sx - b.sx, a.sy - b.sy);
    const cx = (a.sx + b.sx) / 2 - r.left, cy = (a.sy + b.sy) / 2 - r.top;
    const nz = clamp(pinch.zoom * d / pinch.d, 0.02, 32);
    const dx = (pinch.cx - pinch.panX) / pinch.zoom, dy = (pinch.cy - pinch.panY) / pinch.zoom;
    S.zoom = nz; S.panX = cx - dx * nz; S.panY = cy - dy * nz;
    updateStatus(); requestRender();
    return true;
  }
  return !!pinch;
}
function touchUp(e) {
  if (e.pointerType !== 'touch') return;
  touches.delete(e.pointerId);
  if (touches.size < 2) pinch = null;
}

/* ============================================================
   TOOL STATE / POINTER HANDLING
   ============================================================ */
let drag = null;
let stroke = null;
let panStart = null;
let ptr = null;

view.addEventListener('pointerdown', onDown);
window.addEventListener('pointermove', onMove);
window.addEventListener('pointerup', onUp);
window.addEventListener('pointercancel', onUp);

function onDown(e) {
  if (e.button === 2) return;
  if (touchDown(e)) return;
  if (document.activeElement && document.activeElement !== document.body && document.activeElement !== view) document.activeElement.blur();
  const { sx, sy } = getPos(e);
  const p = screenToDoc(sx, sy);

  if (e.button === 1 || S.spaceDown || e.ctrlKey || e.metaKey || (e.shiftKey && !SHIFT_TOOLS.has(S.tool)) || S.tool === 'hand') {
    panStart = { sx, sy, px: S.panX, py: S.panY };
    drag = { mode: 'pan' };
    view.setPointerCapture(e.pointerId);
    return;
  }

  view.setPointerCapture(e.pointerId);

  if (e.altKey && ['brush', 'rect', 'ellipse', 'line'].includes(S.tool)) { pickColor(p); return; }

  switch (S.tool) {
    case 'pointer':     startPointer(p, e); break;
    case 'brush':
    case 'eraser':      startStroke(p, S.tool); break;
    case 'rect':
    case 'ellipse':
    case 'line':        startStroke(p, S.tool); break;
    case 'text':        placeTextOrEdit(p); break;
    case 'selectRect':  drag = { mode: 'selbox', start: p, ellipse: false }; break;
    case 'selectEllipse': drag = { mode: 'selbox', start: p, ellipse: true }; break;
    case 'magic':       magicSelect(p); break;
    case 'picker':      pickColor(p); break;
  }
}

function onMove(e) {
  if (touchMove(e)) return;
  const { sx, sy } = getPos(e);
  const p = screenToDoc(sx, sy);
  updateCursorReadout(p);
  if (e.pointerType !== 'touch') { ptr = { sx, sy }; if (S.tool === 'brush' || S.tool === 'eraser') requestRender(); }

  if (!drag && !stroke) return;

  if (drag && drag.mode === 'pan' && panStart) {
    S.panX = panStart.px + (sx - panStart.sx);
    S.panY = panStart.py + (sy - panStart.sy);
    requestRender();
    return;
  }

  if (drag && drag.mode === 'selbox') {
    const a = drag.start;
    const q = constrainPoint(a, p, e.shiftKey, 'rect');
    drag.rect = { x: Math.min(a.x, q.x), y: Math.min(a.y, q.y), w: Math.abs(q.x - a.x), h: Math.abs(q.y - a.y) };
    S.sel = { active: true, mask: null, kind: drag.ellipse ? 'ellipse' : 'rect', rect: drag.rect, tint: null };
    requestRender();
    return;
  }

  if (drag && drag.mode === 'move') {
    const L = drag.layer;
    const dxm = p.x - drag.start.x, dym = p.y - drag.start.y;
    if (!drag.moved && Math.hypot(dxm, dym) * S.zoom < 2) return;
    drag.moved = true;
    if (L.type === 'text' && L.tbox) {
      const t = L.text;
      t.x = drag.ox + dxm; t.y = drag.oy + dym;
      L.x = Math.round(t.x - L.tbox.ax); L.y = Math.round(t.y - L.tbox.margin);
      S.guides = null;
      if (!e.altKey) {
        const sn = snapTextRect(L);
        if (sn.dx || sn.dy) {
          t.x += sn.dx; t.y += sn.dy;
          L.x = Math.round(t.x - L.tbox.ax); L.y = Math.round(t.y - L.tbox.margin);
        }
        S.guides = sn.g;
      }
      if (S.keepTextInside) fitTextInside(L, false);
    } else {
      L.x = Math.round(drag.ox + dxm); L.y = Math.round(drag.oy + dym);
    }
    S.compDirty = true;
    requestRender();
    return;
  }

  if (stroke && stroke.active) {
    if (stroke.kind === 'brush' || stroke.kind === 'eraser') {
      const evs = (e.getCoalescedEvents && e.getCoalescedEvents()) || [];
      for (const ev of (evs.length ? evs : [e])) {
        const q = getPos(ev);
        strokeTo(screenToDoc(q.sx, q.sy));
      }
    } else {
      redrawShape(stroke.start, constrainPoint(stroke.start, p, e.shiftKey, stroke.kind));
    }
    requestRender();
  }
}

function onUp(e) {
  touchUp(e);
  if (drag && drag.mode === 'pan') { drag = null; panStart = null; }
  else if (drag && drag.mode === 'selbox') {
    const d = drag;
    drag = null;
    if (d.rect && d.rect.w >= 1 && d.rect.h >= 1) rectSelection(d.rect.x, d.rect.y, d.rect.w, d.rect.h, d.ellipse);
    else clearSelection();
  }
  else if (drag && drag.mode === 'move') {
    const L = drag.layer;
    if (L && drag.moved) afterEdit(L); else pendingBefore = null;
    S.guides = null;
    requestRender();
    drag = null;
  }

  if (stroke && stroke.active) endStroke();
  stroke = null;
}

function startPointer(p, e) {
  let target = hitTestText(p) || activeLayer();
  if (!target) { drag = null; return; }
  if (target.locked) { msg('Layer is locked'); drag = null; return; }
  if (target.id !== S.activeId) selectLayer(target.id);
  beforeEdit(target);
  const t = target.type === 'text' ? target.text : null;
  drag = { mode: 'move', layer: target, start: p, ox: t ? t.x : target.x, oy: t ? t.y : target.y, moved: false };
}

function hitTestText(p) {
  for (let i = S.layers.length - 1; i >= 0; i--) {
    const L = S.layers[i];
    if (L.type !== 'text' || !L.visible || L.opacity <= 0) continue;
    const r = textInkRect(L);
    if (!r) continue;
    const pad = 6 / S.zoom;
    if (p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad) return L;
  }
  return null;
}

function ensureRasterLayer() {
  const L = activeLayer();
  if (L && L.type === 'raster') return L;
  const nl = newLayer({ name: 'Paint' });
  addLayerAt(nl, L ? S.layers.indexOf(L) + 1 : S.layers.length);
  return nl;
}

function startStroke(p, kind) {
  let L = activeLayer();
  if (kind === 'eraser' && (!L || L.type !== 'raster')) { msg('Eraser works on raster layers - use Rasterize on text'); return; }
  L = ensureRasterLayer();
  if (!L) return;
  if (L.locked) { msg('Layer is locked'); return; }
  if (!L.visible) { L.visible = true; renderLayerList(); S.compDirty = true; msg('Layer was hidden - showing it'); }
  beforeEdit(L);
  stroke = { layer: L, kind, active: true, last: p, mid: p, start: p };

  const c = strokeCtx;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = 1;
  c.globalCompositeOperation = 'source-over';
  c.filter = 'none';
  c.clearRect(0, 0, S.doc.w, S.doc.h);
  c.lineCap = 'round';
  c.lineJoin = 'round';

  if (kind === 'brush' || kind === 'eraser') {
    c.fillStyle = kind === 'brush' ? S.brush.color : '#000';
    c.strokeStyle = kind === 'brush' ? S.brush.color : '#000';
    c.lineWidth = S.brush.size;
    c.beginPath();
    c.arc(p.x, p.y, Math.max(0.5, S.brush.size / 2), 0, Math.PI * 2);
    c.fill();
  } else {
    c.strokeStyle = S.shape.color;
    c.fillStyle = S.shape.color;
    c.lineWidth = S.shape.width;
  }
  requestRender();
}

function redrawShape(a, b) {
  const c = strokeCtx;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = 1;
  c.globalCompositeOperation = 'source-over';
  c.clearRect(0, 0, S.doc.w, S.doc.h);
  c.strokeStyle = S.shape.color;
  c.fillStyle = S.shape.color;
  c.lineWidth = S.shape.width;
  c.lineCap = 'round';
  c.lineJoin = 'round';

  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  const w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);

  c.beginPath();
  if (stroke.kind === 'rect') {
    c.rect(x, y, w, h);
  } else if (stroke.kind === 'ellipse') {
    c.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  } else {
    c.moveTo(a.x, a.y);
    c.lineTo(b.x, b.y);
  }
  if (S.shape.fill && stroke.kind !== 'line') c.fill();
  c.stroke();
}

function endStroke() {
  const L = stroke.layer;
  if (!L) return;
  if ((stroke.kind === 'brush' || stroke.kind === 'eraser') && stroke.mid && stroke.last) {
    const c = strokeCtx;
    c.strokeStyle = stroke.kind === 'brush' ? S.brush.color : '#000';
    c.lineWidth = S.brush.size;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(stroke.mid.x, stroke.mid.y);
    c.lineTo(stroke.last.x, stroke.last.y);
    c.stroke();
  }

  const src = (S.sel.active && S.sel.mask) ? maskedCopy(strokeCanvas) : strokeCanvas;

  const ctx = L.canvas.getContext('2d');
  ctx.save();
  ctx.globalAlpha = stroke.kind === 'brush' ? S.brush.opacity : 1;
  ctx.globalCompositeOperation = stroke.kind === 'eraser' ? 'destination-out' : 'source-over';
  ctx.drawImage(src, -L.x, -L.y);
  ctx.restore();

  strokeCtx.setTransform(1, 0, 0, 1, 0, 0);
  strokeCtx.clearRect(0, 0, S.doc.w, S.doc.h);

  invalidateLayer(L);
  afterEdit(L);
}

function placeTextOrEdit(p) {
  const hit = hitTestText(p);
  if (hit) {
    selectLayer(hit.id);
    showTextSection(true);
    const ta = $('#textInput');
    ta.value = hit.text.value;
    ta.focus();
    ta.select();
    return;
  }
  const L = newLayer({ name: 'Text', type: 'text' });
  L.autoName = true;
  L.text = { ...S.textDefaults, value: 'Text', x: p.x, y: p.y - S.textDefaults.size * 0.6 };
  renderTextLayer(L);
  const a = activeLayer();
  addLayerAt(L, a ? S.layers.indexOf(a) + 1 : S.layers.length);
  showTextSection(true);
  const ta = $('#textInput');
  ta.value = L.text.value;
  ta.focus(); ta.select();
}

/* pointer niceties: hide brush ring on leave, double-click text to edit it */
view.addEventListener('pointerleave', () => { ptr = null; requestRender(); });
view.addEventListener('dblclick', e => {
  const { sx, sy } = getPos(e);
  const hit = hitTestText(screenToDoc(sx, sy));
  if (hit) {
    selectLayer(hit.id);
    const ta = $('#textInput');
    ta.focus(); ta.select();
  }
});

function cursorFor(tool) {
  if (tool === 'hand') return 'grab';
  if (tool === 'text') return 'text';
  if (tool === 'pointer') return 'default';
  return 'crosshair';
}
function updateToolPanels(tool) {
  $('#secBrush').classList.toggle('hide', SHAPE_TOOLS.has(tool));
  $('#secShape').classList.toggle('hide', !SHAPE_TOOLS.has(tool));
}

/* ============================================================
   LAYER MANAGEMENT UI
   ============================================================ */
function selectLayer(id) {
  S.activeId = id;
  renderLayerList();
  syncPanels();
}
function afterStructure() {
  renderLayerList();
  syncPanels();
  S.compDirty = true;
  requestRender();
}

/* every structural change goes through history so Ctrl+Z covers it */
function addLayerAt(L, idx) {
  idx = clamp(idx, 0, S.layers.length);
  S.layers.splice(idx, 0, L);
  S.activeId = L.id;
  invalidateLayer(L);
  afterStructure();
  pushHistory({
    undo() {
      const i = S.layers.indexOf(L);
      if (i >= 0) S.layers.splice(i, 1);
      S.activeId = (S.layers[Math.max(0, Math.min(i, S.layers.length) - 1)] || S.layers[0]).id;
      afterStructure();
    },
    redo() {
      S.layers.splice(Math.min(idx, S.layers.length), 0, L);
      S.activeId = L.id;
      invalidateLayer(L);
      afterStructure();
    }
  });
}

let thumbTimer = null;
function scheduleThumbs() {
  if (thumbTimer) return;
  thumbTimer = setTimeout(() => {
    thumbTimer = null;
    for (const L of S.layers) if (L.thumbDirty && L.thumbEl) { drawThumb(L, L.thumbEl); L.thumbDirty = false; }
  }, 160);
}
function drawThumb(L, cv) {
  const tw = 34, th = clamp(Math.round(34 * S.doc.h / S.doc.w), 14, 34);
  if (cv.width !== tw || cv.height !== th) { cv.width = tw; cv.height = th; }
  const c = cv.getContext('2d');
  c.clearRect(0, 0, tw, th);
  c.fillStyle = '#b9b9b9'; c.fillRect(0, 0, tw, th);
  c.fillStyle = '#e4e4e4';
  for (let y = 0; y < th; y += 6) for (let x = ((y / 6) & 1) * 6; x < tw; x += 12) c.fillRect(x, y, 6, 6);
  const sc = Math.min(tw / S.doc.w, th / S.doc.h);
  c.drawImage(L.canvas, L.x * sc, L.y * sc, L.canvas.width * sc, L.canvas.height * sc);
}

function toggleVisible(L) {
  const flip = () => { L.visible = !L.visible; invalidateLayer(L); renderLayerList(); };
  flip();
  pushHistory({ undo: flip, redo: flip });
}

function renderLayerList() {
  const list = $('#layerlist');
  list.innerHTML = '';
  for (let i = S.layers.length - 1; i >= 0; i--) {
    const L = S.layers[i];
    const row = document.createElement('div');
    row.className = 'lrow' + (L.id === S.activeId ? ' active' : '') + (L.visible ? '' : ' off');
    row.innerHTML = `<button class="eye" title="Toggle visibility">${L.visible ? '◉' : '○'}</button>
      <canvas class="lthumb"></canvas>
      <span class="lname">${escapeHtml(L.name)}</span>
      <span class="ltag">${L.type === 'text' ? 'TXT' : 'IMG'}</span>
      <button class="lock" title="Lock layer (blocks painting and moving)">${L.locked ? '🔒' : '·'}</button>`;
    L.thumbEl = row.querySelector('.lthumb');
    drawThumb(L, L.thumbEl);
    L.thumbDirty = false;
    row.addEventListener('click', ev => {
      if (ev.target.classList.contains('eye')) { toggleVisible(L); return; }
      if (ev.target.classList.contains('lock')) { L.locked = !L.locked; renderLayerList(); msg(L.locked ? 'Layer locked' : 'Layer unlocked'); return; }
      if (ev.target.tagName === 'INPUT') return;
      if (L.id !== S.activeId) selectLayer(L.id);
    });
    row.addEventListener('dblclick', ev => {
      if (ev.target.closest('button') || ev.target.tagName === 'INPUT') return;
      const nameEl = row.querySelector('.lname');
      const inp = document.createElement('input');
      inp.type = 'text'; inp.value = L.name; inp.className = 'lrename';
      nameEl.replaceWith(inp);
      inp.focus(); inp.select();
      let finished = false;
      const done = ok => {
        if (finished) return;
        finished = true;
        if (ok && inp.value.trim()) { L.name = inp.value.trim(); L.autoName = false; }
        renderLayerList();
      };
      inp.addEventListener('keydown', e2 => { e2.stopPropagation(); if (e2.key === 'Enter') done(true); if (e2.key === 'Escape') done(false); });
      inp.addEventListener('blur', () => done(true));
    });
    list.appendChild(row);
  }
  updateStatus();
}

function addRasterLayer() {
  const L = newLayer({ name: 'Layer ' + (S.layers.length + 1) });
  const a = activeLayer();
  addLayerAt(L, a ? S.layers.indexOf(a) + 1 : S.layers.length);
}
function addTextLayer() {
  const L = newLayer({ name: 'Text', type: 'text' });
  L.autoName = true;
  L.text = { ...S.textDefaults, value: 'Text', x: S.doc.w / 2, y: S.doc.h / 2 };
  renderTextLayer(L, { noClamp: true });
  centerTextLayer(L, 'both');
  const a = activeLayer();
  addLayerAt(L, a ? S.layers.indexOf(a) + 1 : S.layers.length);
  showTextSection(true);
  const ta = $('#textInput');
  ta.value = L.text.value;
  ta.focus(); ta.select();
}
function deleteLayer() {
  if (S.layers.length <= 1) { msg('Cannot delete last layer'); return; }
  const i = S.layers.findIndex(l => l.id === S.activeId);
  if (i < 0) return;
  const L = S.layers[i];
  S.layers.splice(i, 1);
  S.activeId = S.layers[Math.min(i, S.layers.length - 1)].id;
  pushHistory({
    undo() { S.layers.splice(Math.min(i, S.layers.length), 0, L); S.activeId = L.id; invalidateLayer(L); afterStructure(); },
    redo() {
      const k = S.layers.indexOf(L);
      if (k >= 0) S.layers.splice(k, 1);
      S.activeId = S.layers[Math.min(Math.max(k, 0), S.layers.length - 1)].id;
      afterStructure();
    }
  });
  afterStructure();
}
function moveLayer(dir) {
  const i = S.layers.findIndex(l => l.id === S.activeId);
  if (i < 0) return;
  const j = i + dir;
  if (j < 0 || j >= S.layers.length) return;
  const swap = (a, b) => { [S.layers[a], S.layers[b]] = [S.layers[b], S.layers[a]]; afterStructure(); };
  swap(i, j);
  pushHistory({ undo: () => swap(j, i), redo: () => swap(i, j) });
}
function duplicateLayer() {
  const L = activeLayer();
  if (!L) return;
  const nl = newLayer({ name: L.name + ' copy', type: L.type });
  nl.canvas = cloneCanvas(L.canvas);
  nl.x = L.x; nl.y = L.y;
  nl.text = L.text ? { ...L.text } : null;
  nl.tbox = L.tbox ? { ...L.tbox } : null;
  nl.autoName = L.autoName;
  nl.opacity = L.opacity; nl.blend = L.blend;
  nl.fx = { ...L.fx };
  addLayerAt(nl, S.layers.indexOf(L) + 1);
  msg('Layer duplicated');
}

function layerState(L) {
  return { canvas: L.canvas, x: L.x, y: L.y, type: L.type, text: L.text ? { ...L.text } : null, tbox: L.tbox, fx: { ...L.fx } };
}
function setLayerState(L, s) {
  L.canvas = s.canvas; L.x = s.x; L.y = s.y; L.type = s.type;
  L.text = s.text ? { ...s.text } : null;
  L.tbox = s.tbox; L.fx = { ...s.fx };
  L.proc = null;
  invalidateLayer(L);
}
function rasterizeLayer() {
  const L = activeLayer();
  if (!L || L.type !== 'text') { msg('Layer is already raster'); return; }
  const before = layerState(L);
  const nc = makeCanvas(S.doc.w, S.doc.h);
  nc.getContext('2d').drawImage(L.canvas, L.x, L.y);
  L.canvas = nc; L.x = 0; L.y = 0; L.type = 'raster'; L.text = null; L.tbox = null; L.proc = null;
  const after = layerState(L);
  pushHistory({
    undo() { setLayerState(L, before); afterStructure(); },
    redo() { setLayerState(L, after); afterStructure(); }
  });
  invalidateLayer(L);
  afterStructure();
  msg('Text rasterized - you can paint and erase on it now');
}
function mergeDown() {
  const i = S.layers.findIndex(l => l.id === S.activeId);
  if (i <= 0) { msg('No layer below to merge into'); return; }
  const top = S.layers[i], bot = S.layers[i - 1];
  const before = layerState(bot);
  const nc = makeCanvas(S.doc.w, S.doc.h);
  const c = nc.getContext('2d');
  c.drawImage(processLayer(bot), bot.x, bot.y);
  if (top.visible) {
    c.globalAlpha = top.opacity;
    c.globalCompositeOperation = top.blend;
    c.drawImage(processLayer(top), top.x, top.y);
  }
  bot.canvas = nc; bot.x = 0; bot.y = 0; bot.type = 'raster'; bot.text = null; bot.tbox = null; bot.fx = defaultFX(); bot.proc = null;
  S.layers.splice(i, 1);
  S.activeId = bot.id;
  const after = layerState(bot);
  pushHistory({
    undo() { setLayerState(bot, before); S.layers.splice(i, 0, top); S.activeId = top.id; invalidateLayer(top); afterStructure(); },
    redo() {
      setLayerState(bot, after);
      const k = S.layers.indexOf(top);
      if (k >= 0) S.layers.splice(k, 1);
      S.activeId = bot.id;
      afterStructure();
    }
  });
  invalidateLayer(bot);
  afterStructure();
  msg('Merged down');
}

/* ============================================================
   PANELS / UI SYNC
   ============================================================ */
function syncPanels() {
  const L = activeLayer();
  $('#layerOpacity').value = Math.round((L ? L.opacity : 1) * 100);
  $('#layerOpacityOut').textContent = $('#layerOpacity').value;
  $('#layerBlend').value = L ? L.blend : 'source-over';
  $('#layerOpacity').dataset.prev = L ? L.opacity : 1;
  $('#layerBlend').dataset.prev = L ? L.blend : 'source-over';
  syncFXUI();
  syncTextUI();
  updateStatus();
}

function syncFXUI() {
  const L = activeLayer();
  const fx = L ? L.fx : defaultFX();
  $$('#filterstrip input[data-fx]').forEach(inp => {
    const k = inp.dataset.fx;
    inp.value = fx[k];
    const out = inp.parentElement.querySelector('output');
    if (out) out.textContent = fx[k];
  });
}

function syncTextUI() {
  const L = activeLayer();
  if (!L || L.type !== 'text' || !L.text) { showTextSection(false); return; }
  showTextSection(true);
  const t = L.text;
  const setR = (id, v) => { $(id).value = v; const o = $(id + 'Out'); if (o) o.textContent = v; };
  if (document.activeElement !== $('#textInput')) $('#textInput').value = t.value || '';
  $('#textFont').value = t.font;
  setR('#textSize', t.size);
  setR('#textLH', t.lineHeight);
  setR('#textWrapPct', t.wrapPct);
  $('#textWrapPct').disabled = !t.wrap;
  $('#textColor').value = t.color;
  setR('#textOutlineWidth', t.outlineWidth);
  $('#textOutlineColor').value = t.outlineColor;
  $('#textOutlineBtn').textContent = 'Outline: ' + (t.outline ? 'On' : 'Off');
  $('#textWrapBtn').textContent = 'Wrap: ' + (t.wrap ? 'On' : 'Off');
  $('#textShadowBtn').textContent = 'Shadow: ' + (t.shadow ? 'On' : 'Off');
  $('#textBold').classList.toggle('on', !!t.bold);
  $('#textItalic').classList.toggle('on', !!t.italic);
  $('#textWrapBtn').classList.toggle('on', !!t.wrap);
  $('#textShadowBtn').classList.toggle('on', !!t.shadow);
  $('#textOutlineBtn').classList.toggle('on', !!t.outline);
  $$('#secText [data-align]').forEach(b => b.classList.toggle('on', b.dataset.align === t.align));
}

function showTextSection(show) {
  $('#secText').style.display = show ? '' : 'none';
}

function updateStatus() {
  $('#stZoom').textContent = Math.round(S.zoom * 100) + '%';
  $('#stDoc').textContent = S.doc.w + '×' + S.doc.h;
  $('#stBrush').textContent = S.brush.size;
  const L = activeLayer();
  $('#stLayer').textContent = L ? L.name : '–';
}
function updateCursorReadout(p) {
  $('#stCur').textContent = Math.round(p.x) + ', ' + Math.round(p.y);
}
let msgTimer = null;
function msg(t) {
  $('#stMsg').textContent = t;
  clearTimeout(msgTimer);
  msgTimer = setTimeout(() => { $('#stMsg').textContent = 'Ready'; }, 1800);
}

function setTool(tool) {
  S.tool = tool;
  $$('#tools .tool').forEach(b => b.classList.toggle('on', b.dataset.tool === tool));
  view.style.cursor = cursorFor(tool);
  updateToolPanels(tool);
}

/* ============================================================
   FILTER UI WIRING
   ============================================================ */
let fxHist = null;
function setFx(L, fx) {
  L.fx = { ...defaultFX(), ...fx };
  if (L.type === 'text') renderTextLayer(L, { noClamp: true });
  invalidateLayer(L);
  if (L === activeLayer()) syncFXUI();
}
function commitFxHistory() {
  if (!fxHist) return;
  const { layer: L, before } = fxHist;
  fxHist = null;
  const after = { ...L.fx };
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  pushHistory({ undo: () => setFx(L, before), redo: () => setFx(L, after) });
}
$$('#filterstrip input[data-fx]').forEach(inp => {
  const k = inp.dataset.fx;
  const out = inp.parentElement.querySelector('output');
  inp.addEventListener('input', () => {
    const L = activeLayer();
    if (!L) return;
    if (!fxHist || fxHist.layer !== L) { commitFxHistory(); fxHist = { layer: L, before: { ...L.fx } }; }
    const v = parseFloat(inp.value);
    L.fx[k] = v;
    if (out) out.textContent = v;
    if (L.type === 'text' && k === 'blur') renderTextLayer(L, { noClamp: true });
    invalidateLayer(L);
  });
  inp.addEventListener('change', commitFxHistory);
  inp.addEventListener('dblclick', () => {          /* double-click a slider to reset it */
    const L = activeLayer();
    if (!L) return;
    commitFxHistory();
    const before = { ...L.fx };
    setFx(L, { ...L.fx, [k]: defaultFX()[k] });
    const after = { ...L.fx };
    pushHistory({ undo: () => setFx(L, before), redo: () => setFx(L, after) });
  });
});

$$('#tabs .tab').forEach(tab => {
  tab.addEventListener('click', () => {
    $$('#tabs .tab').forEach(t => t.classList.toggle('active', t === tab));
    $$('.tabpane').forEach(p => p.classList.toggle('active', p.dataset.pane === tab.dataset.tab));
  });
});

const PRESETS = {
  bw:      { grayscale: 100, contrast: 112 },
  noir:    { grayscale: 100, contrast: 148, brightness: 94, vignette: 45 },
  sepia:   { sepia: 85, saturate: 90, warmth: 12 },
  vintage: { sepia: 45, fade: 28, warmth: 18, vignette: 35, contrast: 95 },
  vivid:   { saturate: 145, contrast: 112, vibrance: 35 },
  invert:  { invert: 100 },
  matte:   { fade: 45, contrast: 88 },
  cool:    { warmth: -35, saturate: 108, contrast: 104, vibrance: 10 },
  warm:    { warmth: 38, saturate: 108, brightness: 102 },
  dramatic:{ contrast: 135, saturate: 90, brightness: 96, vignette: 55, sharpen: 25 },
  cinema:  { contrast: 115, saturate: 85, warmth: -12, vignette: 40, fade: 12 },
  film:    { grain: 35, fade: 20, warmth: 10, contrast: 96, saturate: 92 }
};

$$('.presetbtn').forEach(btn => {
  btn.addEventListener('click', () => {
    const L = activeLayer();
    if (!L) return;
    commitFxHistory();
    const before = { ...L.fx };
    setFx(L, PRESETS[btn.dataset.preset] || {});
    const after = { ...L.fx };
    pushHistory({ undo: () => setFx(L, before), redo: () => setFx(L, after) });
    msg('Preset: ' + btn.textContent);
  });
});

$('#btnResetFX').addEventListener('click', () => {
  const L = activeLayer();
  if (!L) return;
  commitFxHistory();
  const before = { ...L.fx };
  setFx(L, {});
  const after = { ...L.fx };
  pushHistory({ undo: () => setFx(L, before), redo: () => setFx(L, after) });
  msg('Filters reset');
});

/* ============================================================
   TOOL PANEL WIRING
   ============================================================ */
$$('#tools .tool').forEach(b => {
  b.addEventListener('click', () => setTool(b.dataset.tool));
});

$('#brushSize').addEventListener('input', e => {
  S.brush.size = +e.target.value;
  $('#brushSizeOut').textContent = S.brush.size;
  updateStatus();
});
$('#brushOpacity').addEventListener('input', e => {
  S.brush.opacity = +e.target.value / 100;
  $('#brushOpacityOut').textContent = e.target.value;
});
$('#brushColor').addEventListener('input', e => { S.brush.color = e.target.value; });

$('#shapeWidth').addEventListener('input', e => {
  S.shape.width = +e.target.value;
  $('#shapeWidthOut').textContent = e.target.value;
});
$('#shapeColor').addEventListener('input', e => { S.shape.color = e.target.value; });
$('#shapeFill').addEventListener('click', e => {
  S.shape.fill = !S.shape.fill;
  e.target.textContent = 'Fill: ' + (S.shape.fill ? 'On' : 'Off');
  e.target.classList.toggle('on', S.shape.fill);
});

$('#magicTol').addEventListener('input', e => {
  S.magicTol = +e.target.value;
  $('#magicTolOut').textContent = e.target.value;
});

$('#selAll').addEventListener('click', () => {
  const m = makeCanvas(S.doc.w, S.doc.h);
  const c = m.getContext('2d');
  c.fillStyle = '#fff';
  c.fillRect(0, 0, S.doc.w, S.doc.h);
  setSelection(m, null, null);
});
$('#selNone').addEventListener('click', clearSelection);
$('#selInvert').addEventListener('click', () => {
  const m = makeCanvas(S.doc.w, S.doc.h);
  const c = m.getContext('2d');
  c.fillStyle = '#fff';
  c.fillRect(0, 0, S.doc.w, S.doc.h);
  if (S.sel.mask) {
    c.globalCompositeOperation = 'destination-out';
    c.drawImage(S.sel.mask, 0, 0);
  }
  setSelection(m, null, null);
});

$('#layerAdd').addEventListener('click', addRasterLayer);
$('#layerAddText').addEventListener('click', addTextLayer);
$('#layerDel').addEventListener('click', deleteLayer);
$('#layerUp').addEventListener('click', () => moveLayer(1));
$('#layerDown').addEventListener('click', () => moveLayer(-1));
$('#layerOpacity').addEventListener('input', e => {
  const L = activeLayer();
  if (!L) return;
  L.opacity = +e.target.value / 100;
  $('#layerOpacityOut').textContent = e.target.value;
  S.compDirty = true;
  requestRender();
});
$('#layerBlend').addEventListener('change', e => {
  const L = activeLayer();
  if (!L) return;
  L.blend = e.target.value;
  S.compDirty = true;
  requestRender();
});

/* ---------- text UI ---------- */
const fontSel = $('#textFont');
FONTS.forEach(([name, stack]) => {
  const o = document.createElement('option');
  o.value = stack; o.textContent = name;
  fontSel.appendChild(o);
});

function textLayer() {
  const L = activeLayer();
  return (L && L.type === 'text' && L.text) ? L : null;
}
/* one-shot change with its own undo step */
function textChange(fn) {
  const L = textLayer();
  if (!L) return;
  beforeEdit(L);
  fn(L);
  renderTextLayer(L);
  invalidateLayer(L);
  afterEdit(L);
  syncTextUI();
}

let textEditStarted = false;
$('#textInput').addEventListener('focus', () => {
  const L = activeLayer();
  if (L && L.type === 'text') { beforeEdit(L); textEditStarted = true; }
});
$('#textInput').addEventListener('blur', () => {
  const L = activeLayer();
  if (L && L.type === 'text' && textEditStarted) { afterEdit(L); textEditStarted = false; }
});
$('#textInput').addEventListener('input', e => {
  const L = textLayer();
  if (!L) return;
  L.text.value = e.target.value;
  if (L.autoName) { L.name = (L.text.value.trim().split('\n')[0] || 'Text').slice(0, 24); renderLayerList(); }
  renderTextLayer(L);
  invalidateLayer(L);
});

/* sliders / pickers: many input events, one undo step (committed on 'change') */
function bindTextProp(id, prop, transform) {
  const el = $(id);
  const out = el.parentElement.querySelector('output');
  let open = null;
  el.addEventListener('input', () => {
    const L = textLayer();
    if (!L) return;
    if (open !== L) { if (open) afterEdit(open); beforeEdit(L); open = L; }
    const v = transform ? transform(el.value) : el.value;
    L.text[prop] = v;
    S.textDefaults[prop] = v;
    if (out) out.textContent = el.value;
    renderTextLayer(L);
    invalidateLayer(L);
  });
  el.addEventListener('change', () => { if (open) { afterEdit(open); open = null; } });
}
bindTextProp('#textSize', 'size', Number);
bindTextProp('#textColor', 'color');
bindTextProp('#textOutlineWidth', 'outlineWidth', Number);
bindTextProp('#textOutlineColor', 'outlineColor');
bindTextProp('#textLH', 'lineHeight', Number);
bindTextProp('#textWrapPct', 'wrapPct', Number);
bindTextProp('#textFont', 'font');

const toggleText = (id, prop) => $(id).addEventListener('click', () =>
  textChange(L => { L.text[prop] = !L.text[prop]; S.textDefaults[prop] = L.text[prop]; }));
toggleText('#textBold', 'bold');
toggleText('#textItalic', 'italic');
toggleText('#textOutlineBtn', 'outline');
toggleText('#textWrapBtn', 'wrap');
toggleText('#textShadowBtn', 'shadow');
$$('#secText [data-align]').forEach(b => {
  b.addEventListener('click', () => textChange(L => {
    /* keep the text where it is visually while the anchor edge changes */
    const r = textInkRect(L), o = L.text.outline ? L.text.outlineWidth / 2 : 0;
    L.text.align = b.dataset.align; S.textDefaults.align = b.dataset.align;
    if (r) L.text.x = b.dataset.align === 'left' ? r.x + o : (b.dataset.align === 'center' ? r.x + r.w / 2 : r.x + r.w - o);
  }));
});
$('#textCenterH').addEventListener('click', () => textChange(L => centerTextLayer(L, 'h')));
$('#textCenterV').addEventListener('click', () => textChange(L => centerTextLayer(L, 'v')));
$('#textFit').addEventListener('click', () => textChange(L => fitTextInside(L, true)));

function syncKeepBtn() {
  const b = $('#textKeepBtn');
  b.textContent = 'Keep inside image: ' + (S.keepTextInside ? 'On' : 'Off');
  b.classList.toggle('on', S.keepTextInside);
}
$('#textKeepBtn').addEventListener('click', () => {
  S.keepTextInside = !S.keepTextInside;
  syncKeepBtn();
  if (S.keepTextInside) textChange(() => {});
});

/* ============================================================
   DOCUMENT / EXPORT / OPEN
   ============================================================ */
function allocWork(w, h) {
  compCanvas = makeCanvas(w, h);   compCtx = compCanvas.getContext('2d');
  strokeCanvas = makeCanvas(w, h); strokeCtx = strokeCanvas.getContext('2d');
  scratchCanvas = makeCanvas(w, h); scratchCtx = scratchCanvas.getContext('2d');
}

/* document-level history (resize, crop, rotate, flip) keeps the old canvases by reference */
function captureDoc() {
  return {
    w: S.doc.w, h: S.doc.h,
    layers: S.layers.map(L => ({ L, canvas: L.canvas, x: L.x, y: L.y, type: L.type, text: L.text ? { ...L.text } : null, tbox: L.tbox }))
  };
}
function restoreDoc(st) {
  S.doc.w = st.w; S.doc.h = st.h;
  allocWork(st.w, st.h);
  for (const r of st.layers) {
    const L = r.L;
    L.canvas = r.canvas; L.x = r.x; L.y = r.y; L.type = r.type;
    L.text = r.text ? { ...r.text } : null;
    L.tbox = r.tbox;
    L.proc = null; L.fxDirty = true; L.thumbDirty = true;
    if (L.type === 'text' && L.text) renderTextLayer(L, { noClamp: true });
  }
  clearSelection();
  $('#docW').value = st.w; $('#docH').value = st.h;
  afterStructure();
  fitView();
}
/* m = affine matrix [a b c d e f] mapping old document space to the new one */
function transformDoc(w, h, m) {
  w = clamp(Math.round(w), 16, 8000);
  h = clamp(Math.round(h), 16, 8000);
  const before = captureDoc();
  const [a, b, c2, d, e, f] = m;
  const simple = b === 0 && c2 === 0 && a > 0 && d > 0;
  const texts = [];
  for (const L of S.layers) {
    if (L.type === 'text' && L.text && simple) {
      const t = L.text, k = Math.min(a, d);
      t.x = a * t.x + e; t.y = d * t.y + f;
      t.size = Math.max(6, t.size * k);
      t.outlineWidth *= k;
      texts.push(L);
      continue;
    }
    const nc = makeCanvas(w, h);
    const ctx = nc.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.setTransform(a, b, c2, d, e, f);
    ctx.drawImage(L.canvas, L.x, L.y);
    L.canvas = nc; L.x = 0; L.y = 0;
    if (L.type === 'text') { L.type = 'raster'; L.text = null; L.tbox = null; }
    L.proc = null; L.fxDirty = true; L.thumbDirty = true;
  }
  S.doc.w = w; S.doc.h = h;
  allocWork(w, h);
  for (const L of texts) { renderTextLayer(L, { noClamp: true }); L.fxDirty = true; L.thumbDirty = true; }
  clearSelection();
  const after = captureDoc();
  pushHistory({ undo: () => restoreDoc(before), redo: () => restoreDoc(after) });
  $('#docW').value = w; $('#docH').value = h;
  afterStructure();
  fitView();
}

function newDocument(w, h, bg) {
  w = clamp(Math.round(w) || 1600, 16, 8000);
  h = clamp(Math.round(h) || 1000, 16, 8000);
  S.doc.w = w; S.doc.h = h;
  allocWork(w, h);
  S.layers = [];
  undoStack.length = 0; redoStack.length = 0; pendingBefore = null;
  clearSelection();
  S.baseWhite = bg !== 'transparent';
  const L = newLayer({ name: bg === 'transparent' ? 'Layer 1' : 'Background' });
  if (bg === 'white' || bg === 'black') {
    const c = L.canvas.getContext('2d');
    c.fillStyle = bg === 'white' ? '#ffffff' : '#000000';
    c.fillRect(0, 0, w, h);
  }
  S.layers.push(L);
  S.activeId = L.id;
  S.edited = false;
  $('#docW').value = w; $('#docH').value = h;
  syncBaseBtn();
  updateHistoryButtons();
  afterStructure();
  fitView();
  msg('New document ' + w + '×' + h);
}
function syncBaseBtn() {
  const b = $('#docBase');
  b.textContent = 'Base: ' + (S.baseWhite ? 'White' : 'Transparent');
  b.classList.toggle('on', !S.baseWhite);
}

function isPristine() { return !S.edited && S.layers.length === 1; }

function placeImage(img, name) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  if (!iw || !ih) { msg('That image is empty'); return; }
  name = (name || 'Image').replace(/\.[a-z0-9]+$/i, '');
  if (isPristine()) {
    const k = Math.min(1, 8000 / Math.max(iw, ih));
    const w = Math.max(16, Math.round(iw * k)), h = Math.max(16, Math.round(ih * k));
    newDocument(w, h, 'transparent');
    S.baseWhite = true;
    syncBaseBtn();
    const L = S.layers[0];
    L.name = name;
    L.canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    S.edited = true;
    invalidateLayer(L);
    afterStructure();
    fitView();
    msg('Opened ' + w + '×' + h);
  } else {
    const sc = Math.min(1, S.doc.w / iw, S.doc.h / ih);
    const dw = Math.max(1, Math.round(iw * sc)), dh = Math.max(1, Math.round(ih * sc));
    const L = newLayer({ name });
    L.canvas.getContext('2d').drawImage(img, Math.round((S.doc.w - dw) / 2), Math.round((S.doc.h - dh) / 2), dw, dh);
    const a = activeLayer();
    addLayerAt(L, a ? S.layers.indexOf(a) + 1 : S.layers.length);
    msg('Placed on a new layer');
  }
}
function importFile(file) {
  if (!file || !/^image\//.test(file.type)) { msg('That is not an image file'); return; }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => { placeImage(img, file.name || 'Pasted image'); URL.revokeObjectURL(url); };
  img.onerror = () => { URL.revokeObjectURL(url); msg('Could not read that image'); };
  img.src = url;
}

$('#btnOpen').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', e => {
  Array.from(e.target.files || []).forEach(importFile);
  e.target.value = '';
});
const stageEl = $('#stage');
['dragenter', 'dragover'].forEach(ev => stageEl.addEventListener(ev, e => { e.preventDefault(); stageEl.classList.add('drop'); }));
['dragleave', 'drop'].forEach(ev => stageEl.addEventListener(ev, e => { e.preventDefault(); stageEl.classList.remove('drop'); }));
stageEl.addEventListener('drop', e => Array.from(e.dataTransfer.files || []).forEach(importFile));
window.addEventListener('paste', e => {
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'textarea' || (tag === 'input' && e.target.type === 'text')) return;
  for (const it of (e.clipboardData ? e.clipboardData.items : [])) {
    if (it.kind === 'file' && /^image\//.test(it.type)) { importFile(it.getAsFile()); e.preventDefault(); break; }
  }
});

/* ---- document panel ---- */
['docW', 'docH'].forEach(id => $('#' + id).addEventListener('input', () => {
  if (!$('#docLock').checked) return;
  if (id === 'docW') { const w = +$('#docW').value; if (w > 0) $('#docH').value = Math.round(w * S.doc.h / S.doc.w); }
  else { const h = +$('#docH').value; if (h > 0) $('#docW').value = Math.round(h * S.doc.w / S.doc.h); }
}));
$('#docApply').addEventListener('click', () => {
  const w = clamp(parseInt($('#docW').value, 10) || S.doc.w, 16, 8000);
  const h = clamp(parseInt($('#docH').value, 10) || S.doc.h, 16, 8000);
  const ow = S.doc.w, oh = S.doc.h;
  if (w === ow && h === oh) return;
  if ($('#docMode').value === 'scale') transformDoc(w, h, [w / ow, 0, 0, h / oh, 0, 0]);
  else transformDoc(w, h, [1, 0, 0, 1, Math.round((w - ow) / 2), Math.round((h - oh) / 2)]);
  msg('Resolution set to ' + S.doc.w + '×' + S.doc.h);
});
$('#docRotR').addEventListener('click', () => transformDoc(S.doc.h, S.doc.w, [0, 1, -1, 0, S.doc.h, 0]));
$('#docRotL').addEventListener('click', () => transformDoc(S.doc.h, S.doc.w, [0, -1, 1, 0, 0, S.doc.w]));
$('#docFlipH').addEventListener('click', () => transformDoc(S.doc.w, S.doc.h, [-1, 0, 0, 1, S.doc.w, 0]));
$('#docFlipV').addEventListener('click', () => transformDoc(S.doc.w, S.doc.h, [1, 0, 0, -1, 0, S.doc.h]));
$('#docBase').addEventListener('click', () => {
  S.baseWhite = !S.baseWhite;
  syncBaseBtn();
  S.compDirty = true;
  requestRender();
});
$('#selFill').addEventListener('click', fillSelection);
$('#selToLayer').addEventListener('click', selectionToLayer);
$('#selCrop').addEventListener('click', cropToSelection);
$('#layerDup').addEventListener('click', duplicateLayer);
$('#layerMerge').addEventListener('click', mergeDown);
$('#layerRaster').addEventListener('click', rasterizeLayer);

/* layer opacity / blend: undoable (previous value is parked in data-prev by syncPanels) */
$('#layerOpacity').addEventListener('change', e => {
  const L = activeLayer();
  if (!L) return;
  const prev = parseFloat(e.target.dataset.prev), cur = L.opacity;
  e.target.dataset.prev = cur;
  if (isNaN(prev) || prev === cur) return;
  const set = v => { L.opacity = v; S.compDirty = true; requestRender(); if (L === activeLayer()) { $('#layerOpacity').value = Math.round(v * 100); $('#layerOpacityOut').textContent = Math.round(v * 100); $('#layerOpacity').dataset.prev = v; } };
  pushHistory({ undo: () => set(prev), redo: () => set(cur) });
});
$('#layerBlend').addEventListener('change', e => {
  const L = activeLayer();
  if (!L) return;
  const prev = e.target.dataset.prev, cur = L.blend;
  e.target.dataset.prev = cur;
  if (!prev || prev === cur) return;
  const set = v => { L.blend = v; S.compDirty = true; requestRender(); if (L === activeLayer()) { $('#layerBlend').value = v; $('#layerBlend').dataset.prev = v; } };
  pushHistory({ undo: () => set(prev), redo: () => set(cur) });
});

/* ---- new document dialog ---- */
const modal = $('#modal');
function openModal() {
  $('#newW').value = S.doc.w; $('#newH').value = S.doc.h;
  $('#newWarn').style.display = S.edited ? '' : 'none';
  modal.classList.remove('hidden');
}
function closeModal() { modal.classList.add('hidden'); }
$('#btnNew').addEventListener('click', openModal);
$('#newCancel').addEventListener('click', closeModal);
$('#newCreate').addEventListener('click', () => { newDocument(+$('#newW').value, +$('#newH').value, $('#newBg').value); closeModal(); });
$$('#modal [data-size]').forEach(b => b.addEventListener('click', () => {
  const [w, h] = b.dataset.size.split('x');
  $('#newW').value = w; $('#newH').value = h;
}));
modal.addEventListener('pointerdown', e => { if (e.target === modal) closeModal(); });
modal.addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key === 'Escape') closeModal();
  if (e.key === 'Enter') $('#newCreate').click();
});

/* ---- top bar ---- */
$('#btnUndo').addEventListener('click', undo);
$('#btnRedo').addEventListener('click', redo);
$('#btnPanel').addEventListener('click', () => $('#panel').classList.toggle('open'));
function setCompare(on) {
  if (S.compare === on) return;
  S.compare = on;
  $('#btnCompare').classList.toggle('on', on);
  S.compDirty = true;
  requestRender();
}
$('#btnCompare').addEventListener('pointerdown', e => { e.preventDefault(); setCompare(true); });
window.addEventListener('pointerup', () => setCompare(false));
window.addEventListener('pointercancel', () => setCompare(false));

$('#zIn').addEventListener('click', () => zoomAt(vw / 2, vh / 2, S.zoom * 1.25));
$('#zOut').addEventListener('click', () => zoomAt(vw / 2, vh / 2, S.zoom / 1.25));
$('#zFit').addEventListener('click', fitView);
$('#z100').addEventListener('click', () => zoomAt(vw / 2, vh / 2, 1));

$$('.sect h3').forEach(h => h.addEventListener('click', () => h.parentElement.classList.toggle('collapsed')));
window.addEventListener('beforeunload', e => { if (S.edited) { e.preventDefault(); e.returnValue = ''; } });

/* ---- export ---- */
function renderExport(scale, forceOpaque) {
  const w = Math.max(1, Math.round(S.doc.w * scale));
  const h = Math.max(1, Math.round(S.doc.h * scale));
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  if (S.baseWhite || forceOpaque) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.scale(scale, scale);
  for (const L of S.layers) {
    if (!L.visible || L.opacity <= 0) continue;
    ctx.globalAlpha = L.opacity;
    ctx.globalCompositeOperation = L.blend;
    ctx.drawImage(processLayer(L), L.x, L.y);
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  return c;
}
function doExport() {
  const scale = parseFloat($('#exportScale').value) || 1;
  const fmt = $('#exportFormat').value;
  const mime = fmt === 'jpeg' ? 'image/jpeg' : (fmt === 'webp' ? 'image/webp' : 'image/png');
  const q = (+$('#exportQuality').value || 92) / 100;
  const c = renderExport(scale, fmt === 'jpeg');
  c.toBlob(blob => {
    if (!blob) { msg('Export failed'); return; }
    const ext = blob.type === 'image/jpeg' ? 'jpg' : (blob.type === 'image/webp' ? 'webp' : 'png');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `peppered-moth-studio-${c.width}x${c.height}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 8000);
    msg('Exported ' + c.width + '×' + c.height + ' ' + ext.toUpperCase());
  }, mime, q);
}
async function copyImage() {
  try {
    const c = renderExport(1, false);
    const blob = await new Promise(r => c.toBlob(r, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    msg('Copied to clipboard');
  } catch (err) { msg('Clipboard blocked - use Export instead'); }
}
$('#exportFormat').addEventListener('change', e => {
  $('#rowQuality').style.display = e.target.value === 'png' ? 'none' : '';
});
$('#exportQuality').addEventListener('input', e => { $('#exportQualityOut').textContent = e.target.value; });
$('#btnExport').addEventListener('click', doExport);
$('#btnExport2').addEventListener('click', doExport);
$('#btnCopy').addEventListener('click', copyImage);

/* ============================================================
   INPUT: WHEEL, KEYBOARD
   ============================================================ */
view.addEventListener('wheel', e => {
  e.preventDefault();

  if (e.shiftKey && !e.ctrlKey) {
    S.brush.size = clamp(S.brush.size - Math.sign(e.deltaY) * Math.max(1, Math.round(S.brush.size * 0.12)), 1, 300);
    $('#brushSize').value = S.brush.size;
    $('#brushSizeOut').textContent = S.brush.size;
    updateStatus();
    return;
  }

  const { sx, sy } = getPos(e);
  const factor = Math.exp(-e.deltaY * 0.0016);
  zoomAt(sx, sy, S.zoom * factor);
}, { passive: false });

document.addEventListener('keydown', e => {
  const tag = (e.target.tagName || '').toLowerCase();
  const itype = tag === 'input' ? e.target.type : '';
  if (tag === 'textarea' || tag === 'select' || e.target.isContentEditable ||
      (tag === 'input' && !['range', 'color', 'checkbox', 'button'].includes(itype))) return;
  if (itype === 'range' && /^Arrow/.test(e.key)) return;

  if (e.code === 'Space') { S.spaceDown = true; view.style.cursor = 'grab'; e.preventDefault(); return; }

  const k = e.key.toLowerCase();

  if ((e.ctrlKey || e.metaKey) && k === 'z') {
    e.preventDefault();
    if (e.shiftKey) redo(); else undo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'e') { e.preventDefault(); doExport(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'd') { e.preventDefault(); clearSelection(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'a') { e.preventDefault(); $('#selAll').click(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'i' && e.shiftKey) { e.preventDefault(); $('#selInvert').click(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'j') { e.preventDefault(); selectionToLayer(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 's') { e.preventDefault(); doExport(); return; }
  if (e.ctrlKey || e.metaKey) return;

  switch (k) {
    case 'v': setTool('pointer'); break;
    case 'b': setTool('brush'); break;
    case 'e': setTool('eraser'); break;
    case 'r': setTool('rect'); break;
    case 'o': setTool('ellipse'); break;
    case 'l': setTool('line'); break;
    case 't': setTool('text'); break;
    case 'm': setTool('selectRect'); break;
    case 'c': setTool('selectEllipse'); break;
    case 'w': setTool('magic'); break;
    case 'h': setTool('hand'); break;
    case '[':
      S.brush.size = clamp(S.brush.size - Math.max(1, Math.round(S.brush.size * 0.15)), 1, 300);
      $('#brushSize').value = S.brush.size;
      $('#brushSizeOut').textContent = S.brush.size;
      updateStatus();
      break;
    case ']':
      S.brush.size = clamp(S.brush.size + Math.max(1, Math.round(S.brush.size * 0.15)), 1, 300);
      $('#brushSize').value = S.brush.size;
      $('#brushSizeOut').textContent = S.brush.size;
      updateStatus();
      break;
    case '0': fitView(); break;
    case '1':
      S.zoom = 1; S.panX = vw / 2 - S.doc.w / 2; S.panY = vh / 2 - S.doc.h / 2;
      updateStatus(); requestRender();
      break;
    case '+': case '=': zoomAt(vw / 2, vh / 2, S.zoom * 1.2); break;
    case '-': zoomAt(vw / 2, vh / 2, S.zoom / 1.2); break;
    case 'delete': case 'backspace': {
      const L = activeLayer();
      if (L && L.type === 'raster' && !L.locked && (S.tool === 'pointer' || S.sel.active)) {
        beforeEdit(L);
        const c = L.canvas.getContext('2d');
        if (S.sel.active && S.sel.mask) {
          c.globalCompositeOperation = 'destination-out';
          c.drawImage(S.sel.mask, -L.x, -L.y);
          c.globalCompositeOperation = 'source-over';
        } else {
          c.clearRect(0, 0, L.canvas.width, L.canvas.height);
        }
        invalidateLayer(L);
        afterEdit(L);
      }
      e.preventDefault();
      break;
    }
    case 'i': setTool('picker'); break;
    case '\\': setCompare(true); break;
    case 'arrowleft': case 'arrowright': case 'arrowup': case 'arrowdown':
      nudge(k, e.shiftKey); e.preventDefault(); break;
  }
});

let nudgeTimer = null, nudgeLayer = null;
function flushNudge() {
  clearTimeout(nudgeTimer);
  if (nudgeLayer) { afterEdit(nudgeLayer); nudgeLayer = null; }
}
function nudge(k, big) {
  const L = activeLayer();
  if (!L || L.locked) return;
  const s = big ? 10 : 1;
  const dx = k === 'arrowleft' ? -s : (k === 'arrowright' ? s : 0);
  const dy = k === 'arrowup' ? -s : (k === 'arrowdown' ? s : 0);
  if (nudgeLayer !== L) { flushNudge(); beforeEdit(L); nudgeLayer = L; }
  L.x += dx; L.y += dy;
  if (L.type === 'text' && L.text) {
    L.text.x += dx; L.text.y += dy;
    if (S.keepTextInside) fitTextInside(L, false);
  }
  S.compDirty = true;
  requestRender();
  clearTimeout(nudgeTimer);
  nudgeTimer = setTimeout(flushNudge, 500);
}

document.addEventListener('keyup', e => {
  if (e.code === 'Space') {
    S.spaceDown = false;
    view.style.cursor = cursorFor(S.tool);
  }
  if (e.key === '\\') setCompare(false);
});

view.addEventListener('contextmenu', e => e.preventDefault());

/* ============================================================
   RESIZE / BOOT
   ============================================================ */
const stage = $('#stage');
function resizeView() {
  const r = stage.getBoundingClientRect();
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  vw = Math.max(1, Math.floor(r.width));
  vh = Math.max(1, Math.floor(r.height));
  view.width = Math.floor(vw * dpr);
  view.height = Math.floor(vh * dpr);
  view.style.width = vw + 'px';
  view.style.height = vh + 'px';
  requestRender();
}
if (window.ResizeObserver) {
  new ResizeObserver(resizeView).observe(stage);
} else {
  window.addEventListener('resize', resizeView);
}

function boot() {
  const bg = newLayer({ name: 'Background' });
  const bc = bg.canvas.getContext('2d');
  bc.fillStyle = '#ffffff';
  bc.fillRect(0, 0, S.doc.w, S.doc.h);
  S.layers.push(bg);
  S.activeId = bg.id;

  renderLayerList();
  syncPanels();
  setTool('brush');
  resizeView();
  fitView();
  requestRender();
  syncKeepBtn();
  syncBaseBtn();
  updateHistoryButtons();
  updateToolPanels(S.tool);
  msg('Peppered Moth Studio ready');
}

boot();
})();