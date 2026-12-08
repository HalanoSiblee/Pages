/* app.js — UTF8 Diagram Studio (split + optimized) */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const canvas = $('canvas');
  const ctx = canvas.getContext('2d');

  const CELL_W = 10;
  const CELL_H = 18;
  const PAD = 8;
  const MAX_UNDO = 60;
  const DEFAULT_COLOR = '#dce5f2';

  const glyphs = {
    unicode: { h: '─', v: '│', tl: '┌', tr: '┐', bl: '└', br: '┘', point: '●', circle: '◯' },
    ascii: { h: '-', v: '|', tl: '+', tr: '+', bl: '+', br: '+', point: '*', circle: 'o' }
  };

  const fillableTypes = new Set(['rect', 'circle', 'triangle']);
  const validTitlePositions = ['left', 'bottom', 'right', 'top-left', 'top-center', 'top-right'];
  const validObjectTypes = new Set(['text', 'point', 'rect', 'circle', 'triangle', 'line']);
  const shortcuts = { m: 'select', t: 'text', r: 'rect', c: 'circle', g: 'triangle', l: 'line', p: 'point', e: 'erase' };

  let doc;
  let activeLayerId = null;
  let selectedId = null;
  let tool = 'select';
  let gesture = null;
  let undoStack = [];
  let nextId = 1;
  let projectName = 'diagram';
  let graphemeSegmenter = null;
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  }

  const uid = (prefix) => `${prefix}-${Date.now().toString(36)}-${(nextId++).toString(36)}`;

  const patternChars = (value) => {
    const text = String(value ?? '');
    if (!text) return [];
    if (graphemeSegmenter) {
      return Array.from(graphemeSegmenter.segment(text), (part) => part.segment);
    }
    return Array.from(text);
  };

  const patternAt = (pattern, x, origin) =>
    pattern.length ? pattern[(((x - origin) % pattern.length) + pattern.length) % pattern.length] : '';

  const defaultDoc = (colorMode = false) => ({
    format: 'utf8dia',
    version: 1,
    encoding: 'UTF-8',
    grid: { columns: 100, rows: 40, charset: 'unicode', colorMode: !!colorMode },
    layers: [{ id: uid('layer'), name: 'Layer 1', visible: true, locked: false, objects: [] }]
  });

  doc = defaultDoc();
  activeLayerId = doc.layers[0].id;

  const layer = () => doc.layers.find((l) => l.id === activeLayerId) || doc.layers[0];

  const selected = () => {
    for (const l of doc.layers) {
      const o = l.objects.find((o) => o.id === selectedId);
      if (o) return { object: o, layer: l };
    }
    return null;
  };

  const dims = () => ({ cols: doc.grid.columns, rows: doc.grid.rows });

  /* ---------- Undo / Restore ---------- */
  function snapshot() {
    undoStack.push(JSON.stringify({ doc, activeLayerId, selectedId }));
    if (undoStack.length > MAX_UNDO) undoStack.shift();
  }

  function restore() {
    if (!undoStack.length) return;
    const s = JSON.parse(undoStack.pop());
    doc = s.doc;
    activeLayerId = s.activeLayerId;
    selectedId = s.selectedId;
    syncControls();
    renderAll();
  }

  /* ---------- UI sync ---------- */
  function syncControls() {
    $('gridCols').value = doc.grid.columns;
    $('gridRows').value = doc.grid.rows;
    $('charset').value = doc.grid.charset;
    $('exportMode').textContent = doc.grid.colorMode
      ? 'Color project · ANSI SGR only for colored characters'
      : 'Monochrome project · pure UTF-8 export';
  }

  function setTool(t) {
    tool = t;
    document.querySelectorAll('[data-tool]').forEach((b) =>
      b.classList.toggle('active', b.dataset.tool === t)
    );
    canvas.style.cursor = t === 'select' ? 'default' : 'crosshair';
  }

  function setStatus(s) {
    const el = $('status');
    if (el) el.textContent = s;
  }

  /* ---------- Object creation ---------- */
  function addObject(o) {
    const l = layer();
    if (l.locked) { setStatus('Active layer is locked'); return; }
    o.id = uid('obj');
    o.color = o.color || DEFAULT_COLOR;
    l.objects.push(o);
    selectedId = o.id;
    renderAll();
  }

  const makeText = (x, y, text) => ({ type: 'text', x, y, text: String(text ?? ''), color: DEFAULT_COLOR });

  function normalizeBox(a, b) {
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      w: Math.abs(a.x - b.x) + 1,
      h: Math.abs(a.y - b.y) + 1,
      reverseX: a.x > b.x,
      reverseY: a.y > b.y
    };
  }

  /* ---------- Drawing primitives ---------- */
  function drawLine(map, x0, y0, x1, y1, ch) {
    let dx = Math.abs(x1 - x0);
    let sx = x0 < x1 ? 1 : -1;
    let dy = -Math.abs(y1 - y0);
    let sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    const cols = doc.grid.columns;
    const rows = doc.grid.rows;
    while (true) {
      if (x0 >= 0 && x0 < cols && y0 >= 0 && y0 < rows) map.set(y0 * cols + x0, ch);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }

  function lineMarker(type, custom, dx, dy) {
    if (type === 'custom') return patternChars(custom)[0] || '';
    if (type !== 'triangle') return '';
    if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? '▶' : '◀';
    return dy >= 0 ? '▼' : '▲';
  }

  /* ---------- Rasterization ---------- */
  function rasterize(o) {
    const out = new Map();
    const g = glyphs[doc.grid.charset] || glyphs.unicode;
    const cols = doc.grid.columns;
    const rows = doc.grid.rows;
    const put = (x, y, ch) => {
      if (x >= 0 && x < cols && y >= 0 && y < rows) out.set(y * cols + x, ch);
    };

    if (o.type === 'text') {
      String(o.text || '').split('\n').forEach((line, dy) =>
        Array.from(line).forEach((ch, dx) => put(o.x + dx, o.y + dy, ch))
      );
      return out;
    }

    if (o.type === 'point') { put(o.x, o.y, g.point); return out; }

    const x = o.x, y = o.y, X = x + o.w - 1, Y = y + o.h - 1;

    if (o.type === 'rect') {
      const fill = patternChars(o.fillPattern ?? o.fillChar);
      if (fill.length) {
        for (let yy = y + 1; yy < Y; yy++)
          for (let xx = x + 1; xx < X; xx++) put(xx, yy, patternAt(fill, xx, x + 1));
      }
      for (let xx = x + 1; xx < X; xx++) { put(xx, y, g.h); put(xx, Y, g.h); }
      for (let yy = y + 1; yy < Y; yy++) { put(x, yy, g.v); put(X, yy, g.v); }
      put(x, y, g.tl); put(X, y, g.tr); put(x, Y, g.bl); put(X, Y, g.br);
      if (x === X) put(x, y, g.v);
      if (y === Y) put(x, y, g.h);

      const title = Array.from(String(o.title || ''));
      if (title.length && o.w > 1 && o.h > 1) {
        const position = validTitlePositions.includes(o.titlePosition) ? o.titlePosition : 'top-center';
        const side = position === 'left' || position === 'right';
        const capacity = Math.max(0, o.w - (side ? 0 : 2));
        const chars = title.slice(0, capacity);
        if (chars.length) {
          let tx, ty;
          if (position === 'left') { tx = x; ty = y + Math.floor((o.h - 1) / 2); }
          else if (position === 'right') { tx = X - chars.length + 1; ty = y + Math.floor((o.h - 1) / 2); }
          else if (position === 'bottom') { tx = x + 1 + Math.floor((capacity - chars.length) / 2); ty = Y; }
          else {
            ty = y;
            tx = x + 1 + (position === 'top-left' ? 0 : position === 'top-right' ? capacity - chars.length : Math.floor((capacity - chars.length) / 2));
          }
          chars.forEach((ch, i) => put(tx + i, ty, ch));
        }
      }
    } else if (o.type === 'line') {
      const ax = o.reverseX ? X : x, ay = o.reverseY ? Y : y;
      const bx = o.reverseX ? x : X, by = o.reverseY ? y : Y;
      const ch = ax === bx ? g.v : ay === by ? g.h : ((bx - ax) * (by - ay) > 0 ? '\\' : '/');
      drawLine(out, ax, ay, bx, by, ch);

      const dx = bx - ax, dy = by - ay;
      const head = lineMarker(o.headType || 'none', o.headChar, -dx, -dy);
      const tail = lineMarker(o.tailType || 'none', o.tailChar, dx, dy);
      if (head) put(ax, ay, head);
      if (tail) put(bx, by, tail);
    } else if (o.type === 'triangle') {
      const mid = Math.round((x + X) / 2);
      const fill = patternChars(o.fillPattern ?? o.fillChar);
      if (fill.length && Y - y > 1 && X - x > 1) {
        for (let yy = y + 1; yy < Y; yy++) {
          const t = (yy - y) / (Y - y);
          const left = x + (mid - x) * t;
          const right = X + (mid - X) * t;
          for (let xx = Math.floor(left) + 1; xx < Math.ceil(right); xx++)
            if (xx > left && xx < right) put(xx, yy, patternAt(fill, xx, x + 1));
        }
      }
      drawLine(out, mid, y, x, Y, '/');
      drawLine(out, mid, y, X, Y, '\\');
      drawLine(out, x, Y, X, Y, g.h);
      if (o.w === 1) for (let yy = y; yy <= Y; yy++) put(x, yy, g.v);
    } else if (o.type === 'circle') {
      const rx = Math.max(0.5, (o.w - 1) / 2);
      const ry = Math.max(0.5, (o.h - 1) / 2);
      const cx = (x + X) / 2, cy = (y + Y) / 2;
      const fill = patternChars(o.fillPattern ?? o.fillChar);
      const innerLimit = 1 - 1 / Math.max(1, Math.min(rx, ry));
      for (let yy = y; yy <= Y; yy++) {
        for (let xx = x; xx <= X; xx++) {
          const radius = Math.sqrt(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2);
          const d = Math.abs(radius - 1);
          if (fill.length && radius < innerLimit) put(xx, yy, patternAt(fill, xx, x));
          else if (d <= Math.max(0.22, 0.8 / Math.max(1, Math.min(rx, ry)))) put(xx, yy, g.circle);
        }
      }
      if (out.size === 0) put(Math.round(cx), Math.round(cy), g.circle);
    }
    return out;
  }

  /* ---------- Composite ---------- */
  function composite(layers = doc.layers) {
    const cols = doc.grid.columns;
    const rows = doc.grid.rows;
    const size = cols * rows;
    const chars = new Array(size).fill(' ');
    const colors = new Array(size).fill(null);
    for (const l of layers) {
      if (!l.visible) continue;
      for (const o of l.objects) {
        const color = o.color || DEFAULT_COLOR;
        for (const [index, ch] of rasterize(o)) {
          if (ch === ' ') continue;
          chars[index] = ch;
          colors[index] = color;
        }
      }
    }
    return { cols, rows, chars, colors };
  }

  function compositeToTextObjects(comp) {
    const objects = [];
    for (let y = 0; y < comp.rows; y++) {
      let x = 0;
      while (x < comp.cols) {
        let index = y * comp.cols + x;
        if (comp.chars[index] === ' ') { x++; continue; }
        const start = x;
        const color = comp.colors[index] || DEFAULT_COLOR;
        let text = '';
        while (x < comp.cols) {
          index = y * comp.cols + x;
          const ch = comp.chars[index];
          if (ch === ' ' || (comp.colors[index] || DEFAULT_COLOR) !== color) break;
          text += ch;
          x++;
        }
        objects.push({ id: uid('obj'), type: 'text', x: start, y, text, color });
      }
    }
    return objects;
  }

  /* ---------- Bounds / hit test ---------- */
  function bounds(o) {
    if (o.type === 'text') {
      const lines = String(o.text || '').split('\n');
      return { x: o.x, y: o.y, w: Math.max(1, ...lines.map((s) => Array.from(s).length)), h: Math.max(1, lines.length) };
    }
    if (o.type === 'point') return { x: o.x, y: o.y, w: 1, h: 1 };
    return { x: o.x, y: o.y, w: o.w, h: o.h };
  }

  function selectedLayerObjectAt(p) {
    for (let li = doc.layers.length - 1; li >= 0; li--) {
      const l = doc.layers[li];
      if (!l.visible) continue;
      for (let oi = l.objects.length - 1; oi >= 0; oi--) {
        const o = l.objects[oi];
        const b = bounds(o);
        if (p.x >= b.x && p.x < b.x + b.w && p.y >= b.y && p.y < b.y + b.h) return { object: o, layer: l };
      }
    }
    return null;
  }

  /* ---------- Canvas render ---------- */
  function renderCanvas() {
    const { cols, rows } = dims();
    canvas.width = cols * CELL_W + PAD * 2;
    canvas.height = rows * CELL_H + PAD * 2;
    ctx.fillStyle = '#111';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Ruler
    ctx.fillStyle = '#5a5a5a';
    ctx.font = '10px ui-monospace,monospace';
    ctx.textBaseline = 'top';
    for (let x = 0; x < cols; x += 10) ctx.fillText(String(x), PAD + x * CELL_W + 2, 1);
    for (let y = 0; y < rows; y += 5) ctx.fillText(String(y), 1, PAD + y * CELL_H + 3);

    // Composite
    const cells = composite();
    ctx.font = '15px "DejaVu Sans Mono","Noto Sans Mono",monospace';
    for (let index = 0; index < cells.chars.length; index++) {
      const ch = cells.chars[index];
      if (ch === ' ') continue;
      const x = index % cols;
      const y = Math.floor(index / cols);
      ctx.fillStyle = cells.colors[index] || DEFAULT_COLOR;
      ctx.fillText(ch, PAD + x * CELL_W, PAD + y * CELL_H);
    }

    // Selection box
    const hit = selected();
    if (hit) {
      const b = bounds(hit.object);
      ctx.save();
      ctx.strokeStyle = '#cfcfcf';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(PAD + b.x * CELL_W - 0.5, PAD + b.y * CELL_H - 0.5, Math.max(1, b.w * CELL_W), Math.max(1, b.h * CELL_H));
      ctx.restore();
    }

    // Gesture preview
    if (gesture && gesture.preview) {
      const fake = { ...gesture.preview, id: 'preview', color: '#cfcfcf' };
      for (const [index, ch] of rasterize(fake)) {
        const x = index % cols;
        const y = Math.floor(index / cols);
        ctx.fillStyle = '#cfcfcf';
        ctx.fillText(ch, PAD + x * CELL_W, PAD + y * CELL_H);
      }
    }
  }

  /* ---------- Layer rename ---------- */
  function beginLayerRename(l, nameNode) {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'layer-rename';
    input.value = l.name;
    input.maxLength = 80;
    input.setAttribute('aria-label', 'Layer name');
    nameNode.replaceWith(input);
    input.focus();
    input.select();
    let finished = false;
    const finish = (save) => {
      if (finished) return;
      finished = true;
      const value = input.value.trim();
      if (save && value && value !== l.name) { snapshot(); l.name = value; }
      renderAll();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); canvas.focus({ preventScroll: true }); setStatus('Editor focused'); }
    });
    input.addEventListener('blur', () => finish(true));
  }

  /* ---------- Layer panel ---------- */
  function renderLayers() {
    const host = $('layerList');
    host.replaceChildren();
    doc.layers.forEach((l) => {
      const row = document.createElement('div');
      row.className = 'layer' + (l.id === activeLayerId ? ' active' : '');

      const eye = document.createElement('input');
      eye.type = 'checkbox';
      eye.checked = l.visible;
      eye.title = 'Visible';
      eye.setAttribute('aria-label', `Toggle visibility of ${l.name}`);
      eye.addEventListener('change', () => { snapshot(); l.visible = eye.checked; renderAll(); });

      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = l.name;
      name.title = 'Click to select · double-click to rename';
      name.onclick = () => { if (activeLayerId !== l.id) { activeLayerId = l.id; selectedId = null; renderAll(); } };
      name.ondblclick = (e) => { e.stopPropagation(); beginLayerRename(l, name); };

      const rename = document.createElement('button');
      rename.type = 'button';
      rename.textContent = '✎';
      rename.title = `Rename ${l.name}`;
      rename.setAttribute('aria-label', `Rename ${l.name}`);
      rename.addEventListener('click', () => beginLayerRename(l, name));

      const count = document.createElement('span');
      count.className = 'muted';
      count.style.fontSize = '10px';
      count.textContent = l.objects.length;

      const lock = document.createElement('button');
      lock.type = 'button';
      lock.textContent = l.locked ? '🔒' : '🔓';
      lock.title = 'Toggle lock';
      lock.setAttribute('aria-label', `${l.locked ? 'Unlock' : 'Lock'} ${l.name}`);
      lock.addEventListener('click', () => { snapshot(); l.locked = !l.locked; renderAll(); });

      row.append(eye, name, count, rename, lock);
      host.append(row);
    });

    const index = doc.layers.findIndex((l) => l.id === activeLayerId);
    $('layerUp').disabled = index < 0 || index >= doc.layers.length - 1;
    $('layerDown').disabled = index <= 0;
    $('mergeDown').disabled = index <= 0;
  }

  /* ---------- Properties panel ---------- */
  function renderProperties() {
    const host = $('properties');
    host.innerHTML = '';
    const hit = selected();
    if (!hit) {
      host.innerHTML = '<div class="prop-empty">Nothing selected. Select or create an object to edit its text, position, and color.</div>';
      return;
    }
    const o = hit.object;
    const l = hit.layer;
    const b = bounds(o);

    const type = document.createElement('div');
    type.className = 'muted';
    type.style.fontSize = '11px';
    type.textContent = `${o.type.toUpperCase()} · ${l.name}`;
    host.append(type);

    const grid = document.createElement('div');
    grid.className = 'prop-grid';
    [['X', b.x, 'x'], ['Y', b.y, 'y']].forEach(([name, val, key]) => {
      const wrap = document.createElement('div');
      const lab = document.createElement('label');
      lab.textContent = name;
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.value = val;
      inp.min = 0;
      inp.addEventListener('change', () => {
        snapshot();
        o[key] = Math.max(0, Math.min(9999, Number(inp.value) || 0));
        renderAll();
      });
      wrap.append(lab, inp);
      grid.append(wrap);
    });
    if (o.type !== 'text' && o.type !== 'point') {
      [['W', o.w, 'w'], ['H', o.h, 'h']].forEach(([name, val, key]) => {
        const wrap = document.createElement('div');
        const lab = document.createElement('label');
        lab.textContent = name;
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.min = 1;
        inp.value = val;
        inp.addEventListener('change', () => {
          snapshot();
          o[key] = Math.max(1, Math.min(9999, Number(inp.value) || 1));
          renderAll();
        });
        wrap.append(lab, inp);
        grid.append(wrap);
      });
    }
    host.append(grid);

    if (o.type === 'text') {
      const lab = document.createElement('label');
      lab.textContent = 'Text content (UTF-8)';
      const area = document.createElement('textarea');
      area.value = o.text || '';
      area.addEventListener('focus', () => snapshot());
      area.addEventListener('input', () => { o.text = area.value; renderCanvas(); });
      host.append(lab, area);
    }

    if (o.type === 'rect') {
      const titleLab = document.createElement('label');
      titleLab.textContent = 'Box title (UTF-8)';
      const titleInput = document.createElement('input');
      titleInput.type = 'text';
      titleInput.placeholder = 'Optional box title';
      titleInput.value = o.title || '';
      titleInput.addEventListener('focus', () => snapshot());
      titleInput.addEventListener('input', () => { o.title = titleInput.value; renderCanvas(); });
      host.append(titleLab, titleInput);

      const posLab = document.createElement('label');
      posLab.textContent = 'Title position';
      const posSelect = document.createElement('select');
      [['left', 'Left'], ['bottom', 'Bottom'], ['right', 'Right'], ['top-left', 'Top left'], ['top-center', 'Top center'], ['top-right', 'Top right']]
        .forEach(([value, label]) => {
          const opt = document.createElement('option');
          opt.value = value;
          opt.textContent = label;
          posSelect.append(opt);
        });
      posSelect.value = validTitlePositions.includes(o.titlePosition) ? o.titlePosition : 'top-center';
      posSelect.addEventListener('change', () => { snapshot(); o.titlePosition = posSelect.value; renderCanvas(); });
      host.append(posLab, posSelect);

      const titleHint = document.createElement('div');
      titleHint.className = 'hint';
      titleHint.textContent = 'The title is drawn over the selected edge and included in TXT / SGR export.';
      host.append(titleHint);
    }

    if (o.type === 'line') {
      const addEndpointEditor = (side, label) => {
        const typeKey = side + 'Type';
        const charKey = side + 'Char';
        const lab = document.createElement('label');
        lab.textContent = `${label} marker`;
        const select = document.createElement('select');
        [['none', 'None'], ['triangle', 'Pointy triangle'], ['custom', 'Custom character']]
          .forEach(([value, text]) => {
            const opt = document.createElement('option');
            opt.value = value;
            opt.textContent = text;
            select.append(opt);
          });
        select.value = ['none', 'triangle', 'custom'].includes(o[typeKey]) ? o[typeKey] : 'none';
        select.addEventListener('change', () => { snapshot(); o[typeKey] = select.value; renderAll(); });
        host.append(lab, select);

        const charLabel = document.createElement('label');
        charLabel.textContent = `${label} custom character`;
        const charInput = document.createElement('input');
        charInput.type = 'text';
        charInput.maxLength = 16;
        charInput.placeholder = 'e.g. *  ◆  >';
        charInput.value = o[charKey] || '';
        charInput.hidden = select.value !== 'custom';
        select.addEventListener('change', () => { charInput.hidden = select.value !== 'custom'; });
        charInput.addEventListener('focus', () => snapshot());
        charInput.addEventListener('input', () => { o[charKey] = charInput.value; renderCanvas(); });
        host.append(charLabel, charInput);
      };
      addEndpointEditor('head', 'Head (start)');
      addEndpointEditor('tail', 'Tail (end)');

      const markerHint = document.createElement('div');
      markerHint.className = 'hint';
      markerHint.textContent = 'Head is the first point where the line was drawn; tail is the ending point. Triangle direction follows the line endpoint.';
      host.append(markerHint);
    }

    if (fillableTypes.has(o.type)) {
      const fillLab = document.createElement('label');
      fillLab.textContent = 'Fill pattern (UTF-8)';
      const fillInput = document.createElement('input');
      fillInput.type = 'text';
      fillInput.maxLength = 64;
      fillInput.autocomplete = 'off';
      fillInput.spellcheck = false;
      fillInput.placeholder = 'e.g. .oO@  (blank = no fill)';
      fillInput.value = o.fillPattern ?? o.fillChar ?? '';
      fillInput.addEventListener('focus', () => snapshot());
      fillInput.addEventListener('input', () => { o.fillPattern = fillInput.value; renderCanvas(); });
      host.append(fillLab, fillInput);

      const fillHint = document.createElement('div');
      fillHint.className = 'hint';
      fillHint.textContent = 'Repeats horizontally across each filled row. The outline and box title stay on top.';
      host.append(fillHint);
    }

    const colorLab = document.createElement('label');
    colorLab.textContent = 'Object color';
    const colorRow = document.createElement('div');
    colorRow.className = 'colorrow';
    const color = document.createElement('input');
    color.type = 'color';
    color.value = /^#[0-9a-f]{6}$/i.test(o.color || '') ? o.color : DEFAULT_COLOR;
    color.addEventListener('focus', () => snapshot());
    const hex = document.createElement('span');
    hex.className = 'muted';
    hex.style.font = '12px ui-monospace,monospace';
    hex.textContent = color.value;
    color.addEventListener('input', () => { o.color = color.value; hex.textContent = color.value; renderCanvas(); });
    colorRow.append(color, hex);
    host.append(colorLab, colorRow);

    const moveHint = document.createElement('div');
    moveHint.className = 'hint';
    moveHint.textContent = 'Drag to move. Ctrl+D duplicates this object into its own new layer.';
    host.append(moveHint);
  }

  /* ---------- Master render ---------- */
  function renderAll() {
    renderCanvas();
    renderLayers();
    renderProperties();
  }

  /* ---------- Pointer helpers ---------- */
  function pos(e) {
    const r = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(doc.grid.columns - 1, Math.floor((e.clientX - r.left - PAD) / CELL_W))),
      y: Math.max(0, Math.min(doc.grid.rows - 1, Math.floor((e.clientY - r.top - PAD) / CELL_H)))
    };
  }

  /* ---------- Canvas events ---------- */
  canvas.addEventListener('pointerdown', (e) => {
    canvas.focus({ preventScroll: true });
    const p = pos(e);
    canvas.setPointerCapture(e.pointerId);
    setStatus(`x: ${p.x}  y: ${p.y}`);

    if (tool === 'select') {
      const hit = selectedLayerObjectAt(p);
      selectedId = hit?.object.id || null;
      if (hit) activeLayerId = hit.layer.id;
      const canMove = hit && !hit.layer.locked;
      if (canMove) {
        snapshot();
        gesture = { kind: 'move', start: p, origin: { x: hit.object.x, y: hit.object.y }, object: hit.object };
      } else {
        gesture = null;
      }
      renderAll();
      return;
    }

    if (tool === 'text') {
      const value = $('newText').value;
      if (!value) { setStatus('Enter text before placing it'); return; }
      snapshot();
      addObject(makeText(p.x, p.y, value));
      renderAll();
      return;
    }

    if (tool === 'point') {
      snapshot();
      addObject({ type: 'point', x: p.x, y: p.y, color: DEFAULT_COLOR });
      renderAll();
      return;
    }

    if (tool === 'erase') {
      const hit = selectedLayerObjectAt(p);
      if (hit && !hit.layer.locked) {
        snapshot();
        hit.layer.objects = hit.layer.objects.filter((o) => o.id !== hit.object.id);
        selectedId = null;
        renderAll();
      }
      return;
    }

    if (layer().locked) { setStatus('Active layer is locked'); return; }
    snapshot();
    gesture = { kind: 'draw', start: p, preview: null };
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = pos(e);
    setStatus(`x: ${p.x}  y: ${p.y}`);
    if (!gesture) return;
    if (gesture.kind === 'move') {
      const dx = p.x - gesture.start.x;
      const dy = p.y - gesture.start.y;
      gesture.object.x = Math.max(0, gesture.origin.x + dx);
      gesture.object.y = Math.max(0, gesture.origin.y + dy);
      renderCanvas();
    } else {
      const box = normalizeBox(gesture.start, p);
      gesture.preview = {
        type: tool,
        ...box,
        color: '#cfcfcf',
        fillPattern: fillableTypes.has(tool) ? $('newFillPattern').value : ''
      };
      renderCanvas();
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    if (!gesture) return;
    const p = pos(e);
    if (gesture.kind === 'draw') {
      const box = normalizeBox(gesture.start, p);
      const created = { type: tool, ...box, color: DEFAULT_COLOR };
      if (fillableTypes.has(tool)) created.fillPattern = $('newFillPattern').value;
      if (tool === 'line') { created.headType = 'none'; created.headChar = ''; created.tailType = 'none'; created.tailChar = ''; }
      if (tool === 'rect') { created.title = ''; created.titlePosition = 'top-center'; }
      addObject(created);
    }
    gesture = null;
    renderAll();
  });

  canvas.addEventListener('pointercancel', () => {
    if (gesture?.kind === 'move') {
      gesture.object.x = gesture.origin.x;
      gesture.object.y = gesture.origin.y;
    }
    gesture = null;
    renderCanvas();
  });

  canvas.addEventListener('dblclick', (e) => {
    const p = pos(e);
    const hit = selectedLayerObjectAt(p);
    if (hit?.object.type === 'text') {
      selectedId = hit.object.id;
      activeLayerId = hit.layer.id;
      renderAll();
      const area = $('properties').querySelector('textarea');
      area?.focus();
      area?.select();
    }
  });

  /* ---------- Object actions ---------- */
  function deleteSelected() {
    const hit = selected();
    if (!hit) return;
    if (hit.layer.locked) { setStatus('Selected layer is locked'); return; }
    snapshot();
    hit.layer.objects = hit.layer.objects.filter((o) => o.id !== selectedId);
    selectedId = null;
    renderAll();
  }

  /* ---------- Layer actions ---------- */
  function moveLayer(delta) {
    const i = doc.layers.findIndex((l) => l.id === activeLayerId);
    const j = i + delta;
    if (j < 0 || j >= doc.layers.length) return;
    snapshot();
    [doc.layers[i], doc.layers[j]] = [doc.layers[j], doc.layers[i]];
    renderAll();
  }

  function duplicateToNewLayer() {
    const hit = selected();
    const source = hit ? hit.layer : layer();
    if (!source) return;
    const copies = hit
      ? [JSON.parse(JSON.stringify(hit.object))]
      : source.objects.map((o) => JSON.parse(JSON.stringify(o)));
    for (const o of copies) o.id = uid('obj');
    const copy = {
      id: uid('layer'),
      name: hit ? 'Duplicate object' : `Copy of ${source.name}`,
      visible: true,
      locked: false,
      objects: copies
    };
    snapshot();
    doc.layers.push(copy);
    activeLayerId = copy.id;
    selectedId = hit ? (copies[0]?.id || null) : null;
    renderAll();
    setStatus(hit ? 'Duplicated object into a new layer' : 'Duplicated active layer into a new layer');
  }
function duplicateInPlace() {
  const hit = selected();
  if (!hit) { setStatus('Select an object to duplicate'); return; }
  if (hit.layer.locked) { setStatus('Layer is locked'); return; }

  snapshot();
  const copy = JSON.parse(JSON.stringify(hit.object));
  copy.id = uid('obj');
  // Nudge by 1 cell so the copy is visible on top of the original
  copy.x = Math.min(doc.grid.columns - 1, copy.x + 1);
  copy.y = Math.min(doc.grid.rows - 1, copy.y + 1);

  hit.layer.objects.push(copy);
  selectedId = copy.id;
  renderAll();
  setStatus('Duplicated in place (same layer)');
}
  function mergeDown() {
    const index = doc.layers.findIndex((l) => l.id === activeLayerId);
    if (index <= 0) { setStatus('Select a layer above another layer to merge down'); return; }
    const lower = doc.layers[index - 1];
    const upper = doc.layers[index];
    if (lower.locked || upper.locked) { setStatus('Unlock both layers before merging'); return; }
    const merged = {
      id: uid('layer'),
      name: `${lower.name} + ${upper.name}`,
      visible: true,
      locked: false,
      objects: compositeToTextObjects(composite([lower, upper]))
    };
    snapshot();
    doc.layers.splice(index - 1, 2, merged);
    activeLayerId = merged.id;
    selectedId = null;
    renderAll();
    setStatus(`Merged ${upper.name} down into ${lower.name}`);
  }

  function flattenAllLayers() {
    if (!doc.layers.length) { setStatus('There are no layers to flatten'); return; }
    const hidden = doc.layers.some((l) => !l.visible);
    const message = 'Flatten all layers into one visible layer? The visible composite becomes editable text runs and the original layer structure is removed.'
      + (hidden ? ' Hidden layers will be discarded.' : '');
    if (!confirm(message)) return;
    const flattened = {
      id: uid('layer'),
      name: 'Flattened',
      visible: true,
      locked: false,
      objects: compositeToTextObjects(composite())
    };
    snapshot();
    doc.layers = [flattened];
    activeLayerId = flattened.id;
    selectedId = null;
    renderAll();
    setStatus(hidden ? 'Flattened visible layers; hidden layers discarded' : 'Flattened all layers into one layer');
  }

  /* ---------- Text export ---------- */
  function plainText() {
    const cells = composite();
    const lines = [];
    for (let y = 0; y < cells.rows; y++) {
      const start = y * cells.cols;
      lines.push(cells.chars.slice(start, start + cells.cols).join('').replace(/\s+$/u, ''));
    }
    return lines.join('\n').replace(/\n+$/u, '') + '\n';
  }

  function ansiText() {
    const cells = composite();
    const lines = [];
    const defaultForeground = new Set([DEFAULT_COLOR, '#ffffff']);
    for (let y = 0; y < cells.rows; y++) {
      const start = y * cells.cols;
      let end = cells.cols;
      while (end > 0 && cells.chars[start + end - 1] === ' ') end--;
      let out = '';
      let activeColor = null;
      for (let x = 0; x < end; x++) {
        const i = start + x;
        const ch = cells.chars[i];
        if (ch === ' ') { out += ' '; continue; }
        const raw = (cells.colors[i] || DEFAULT_COLOR).toLowerCase();
        const color = defaultForeground.has(raw) ? null : raw;
        if (color !== activeColor) {
          if (activeColor !== null) out += '\x1b[0m';
          if (color) {
            const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
            if (m) out += `\x1b[38;2;${parseInt(m[1], 16)};${parseInt(m[2], 16)};${parseInt(m[3], 16)}m`;
          }
          activeColor = color;
        }
        out += ch;
      }
      if (activeColor !== null) out += '\x1b[0m';
      lines.push(out);
    }
    return lines.join('\n').replace(/\n+$/u, '') + '\n';
  }

  const outputText = () => (doc.grid.colorMode ? ansiText() : plainText());

  function download(name, content, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ---------- Project load / save ---------- */
  function normalizeLoadedObject(o) {
    const normalized = {
      ...o,
      id: String(o.id || uid('obj')),
      color: /^#[0-9a-f]{6}$/i.test(o.color || '') ? o.color : DEFAULT_COLOR
    };
    if (fillableTypes.has(o.type)) {
      normalized.fillPattern = typeof o.fillPattern === 'string'
        ? o.fillPattern
        : (typeof o.fillChar === 'string' ? o.fillChar : '');
      delete normalized.fillChar;
    }
    if (o.type === 'rect') {
      normalized.title = typeof o.title === 'string' ? o.title : '';
      normalized.titlePosition = validTitlePositions.includes(o.titlePosition) ? o.titlePosition : 'top-center';
    }
    return normalized;
  }

  function projectObject() {
    return {
      format: 'utf8dia',
      version: 1,
      encoding: 'UTF-8',
      grid: { ...doc.grid },
      layers: doc.layers.map((l) => ({
        id: l.id,
        name: l.name,
        visible: !!l.visible,
        locked: !!l.locked,
        objects: l.objects.map((o) => ({ ...o }))
      })),
      activeLayerId,
      selectedId
    };
  }

  async function openProjectFile(file) {
    const parsed = JSON.parse(await file.text());
    if (parsed.format !== 'utf8dia' || ![1, 2].includes(parsed.version || 1) || !Array.isArray(parsed.layers) || !parsed.grid)
      throw Error('Not a valid UTF8DIA project');
    const cols = Number(parsed.grid.columns);
    const rows = Number(parsed.grid.rows);
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 300 || rows > 150)
      throw Error('Invalid grid dimensions');
    if (!parsed.layers.length) throw Error('Project has no layers');
    for (const l of parsed.layers) {
      if (!Array.isArray(l.objects)) throw Error('Invalid layer data');
      for (const o of l.objects) {
        if (!validObjectTypes.has(o.type) || !Number.isFinite(o.x) || !Number.isFinite(o.y))
          throw Error('Invalid object data');
        if (o.type === 'text' && typeof o.text !== 'string') throw Error('Invalid text object');
        if (o.type !== 'text' && o.type !== 'point' && (!Number.isFinite(o.w) || !Number.isFinite(o.h) || o.w < 1 || o.h < 1))
          throw Error('Invalid shape dimensions');
      }
    }

    snapshot();
    doc = {
      format: 'utf8dia',
      version: 1,
      encoding: 'UTF-8',
      grid: {
        columns: cols,
        rows,
        charset: parsed.grid.charset === 'ascii' ? 'ascii' : 'unicode',
        colorMode: typeof parsed.grid.colorMode === 'boolean' ? parsed.grid.colorMode : parsed.grid.ansiExport !== false
      },
      layers: parsed.layers.map((l) => ({
        id: String(l.id || uid('layer')),
        name: String(l.name || 'Layer'),
        visible: l.visible !== false,
        locked: !!l.locked,
        objects: l.objects.map(normalizeLoadedObject)
      }))
    };
    activeLayerId = doc.layers.some((l) => l.id === parsed.activeLayerId) ? parsed.activeLayerId : doc.layers[0].id;
    selectedId = parsed.selectedId || null;
    if (!selected()) selectedId = null;
    projectName = (file.name.replace(/\.utf8dia$/i, '') || 'diagram').replace(/[\\/:*?"<>|]/g, '_');
    syncControls();
    renderAll();
    setStatus(`Opened ${file.name}`);
  }

  /* ---------- Project dialog ---------- */
  function openProjectDialog() {
    $('newProjectName').value = projectName || 'diagram';
    $('newColorMode').checked = false;
    $('projectDialog').showModal();
    $('newProjectName').focus();
    $('newProjectName').select();
  }

  function createProjectFromDialog() {
    const name = String($('newProjectName').value || 'diagram').trim().replace(/[\\/:*?"<>|]/g, '_') || 'diagram';
    doc = defaultDoc($('newColorMode').checked);
    activeLayerId = doc.layers[0].id;
    selectedId = null;
    projectName = name;
    undoStack = [];
    $('projectDialog').close('create');
    syncControls();
    renderAll();
    setStatus(doc.grid.colorMode ? 'Created color project (ANSI SGR export)' : 'Created monochrome project (plain UTF-8 export)');
    canvas.focus({ preventScroll: true });
  }

  /* ---------- Wire up controls ---------- */
  $('tools').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tool]');
    if (b) setTool(b.dataset.tool);
  });

  $('deleteObject').onclick = deleteSelected;
  $('undo').onclick = restore;

  $('addLayer').onclick = () => {
    snapshot();
    const l = { id: uid('layer'), name: `Layer ${doc.layers.length + 1}`, visible: true, locked: false, objects: [] };
    doc.layers.push(l);
    activeLayerId = l.id;
    selectedId = null;
    renderAll();
  };

  $('removeLayer').onclick = () => {
    if (doc.layers.length <= 1) { setStatus('A project must keep at least one layer'); return; }
    snapshot();
    const i = doc.layers.findIndex((l) => l.id === activeLayerId);
    doc.layers.splice(i, 1);
    activeLayerId = doc.layers[Math.max(0, i - 1)].id;
    selectedId = null;
    renderAll();
  };

  $('layerUp').onclick = () => moveLayer(1);
  $('layerDown').onclick = () => moveLayer(-1);
  $('duplicateObject').onclick = duplicateToNewLayer;
  $('duplicateLayer').onclick = duplicateToNewLayer;
  $('duplicateInPlace').onclick = duplicateInPlace;
  $('mergeDown').onclick = mergeDown;
  $('flattenLayers').onclick = flattenAllLayers;

  $('charset').onchange = () => { snapshot(); doc.grid.charset = $('charset').value; renderCanvas(); };

  $('resizeGrid').onclick = () => {
    snapshot();
    doc.grid.columns = Math.max(10, Math.min(300, Number($('gridCols').value) || 100));
    doc.grid.rows = Math.max(5, Math.min(150, Number($('gridRows').value) || 40));
    syncControls();
    renderCanvas();
  };

  $('saveProject').onclick = () =>
    download(`${projectName}.utf8dia`, JSON.stringify(projectObject(), null, 2), 'application/json;charset=utf-8');
  $('exportTxt').onclick = () => download(`${projectName}.txt`, outputText(), 'text/plain;charset=utf-8');
  $('copyTxt').onclick = async () => {
    try {
      await navigator.clipboard.writeText(outputText());
      setStatus('Copied text export');
    } catch {
      setStatus('Clipboard unavailable — use Export .txt');
    }
  };

  $('openProject').onclick = () => $('fileOpen').click();
  $('fileOpen').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await openProjectFile(file);
    } catch (err) {
      alert(`Could not open project: ${err.message}`);
    } finally {
      e.target.value = '';
    }
  });

  $('newProject').onclick = () => {
    if (confirm('Create a new project? Unsaved changes will be lost.')) openProjectDialog();
  };
  $('createProject').onclick = createProjectFromDialog;
  $('cancelProject').onclick = () => $('projectDialog').close('cancel');

  /* ---------- Keyboard ---------- */
  document.addEventListener('keydown', (e) => {
    const target = e.target;
    const inField = target.matches('input,textarea,select,[contenteditable="true"]');
    const mod = e.ctrlKey || e.metaKey;

    if (e.key === 'Escape') {
      if ($('projectDialog').open) return;
      e.preventDefault();
      gesture = null;
      selectedId = null;
      setTool('select');
      renderAll();
      canvas.focus({ preventScroll: true });
      setStatus('Editor focused');
      return;
    }
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); $('saveProject').click(); return; }
    if (mod && e.key.toLowerCase() === 'z' && !inField) { e.preventDefault(); restore(); return; }
    if (mod && e.key.toLowerCase() === 'd' && !inField) { e.preventDefault(); duplicateToNewLayer(); return; }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'd' && !inField) {
  e.preventDefault();
  duplicateInPlace();
  return;
}
    if (inField || mod || e.altKey || e.repeat) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelected(); return; }
    const next = shortcuts[e.key.toLowerCase()];
    if (next) { e.preventDefault(); setTool(next); }
  });

  /* ---------- Boot ---------- */
  syncControls();
  renderAll();
  setTool('select');
  openProjectDialog();
})();