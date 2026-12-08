(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const canvas = $('canvas');
  const ctx = canvas.getContext('2d');

  const MAX_UNDO = 60;
  const DEFAULT_COLOR = '#e8e8e8';
  const HIT_SLOP = 6;
  const HANDLE = 8;
  const SNAP = 8;
  const validObjectTypes = new Set(['rect', 'ellipse', 'line', 'polygon', 'pen', 'text', 'triangle']);
  const shortcuts = { v: 'select', r: 'rect', o: 'ellipse', l: 'line', g: 'polygon', p: 'pen', t: 'text', e: 'erase', a: 'triangle' };

  let doc;
  let activeLayerId = null;
  let selectedId = null;
  let tool = 'select';
  let gesture = null;
  let undoStack = [];
  let nextId = 1;
  let projectName = 'diagram';
  let snapEnabled = true;
  let gridEnabled = false;
  let gridSize = 16;

  const uid = (prefix) => `${prefix}-${Date.now().toString(36)}-${(nextId++).toString(36)}`;
  const snap = (v) => (snapEnabled ? Math.round(v / SNAP) * SNAP : v);

  const patternChars = (value) => {
    const text = String(value ?? '');
    if (!text) return [];
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
      return Array.from(seg.segment(text), (p) => p.segment);
    }
    return Array.from(text);
  };

  const defaultDoc = () => ({
    format: 'vdia',
    version: 1,
    canvas: { width: 800, height: 600, background: '#161616' },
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

  function syncControls() {
    $('canvasW').value = doc.canvas.width;
    $('canvasH').value = doc.canvas.height;
    const snapBtn = $('toggleSnap');
    snapBtn.textContent = snapEnabled ? 'Snap: On' : 'Snap: Off';
    snapBtn.classList.toggle('active', snapEnabled);
    const gridBtn = $('toggleGrid');
    gridBtn.textContent = gridEnabled ? 'Grid: On' : 'Grid: Off';
    gridBtn.classList.toggle('active', gridEnabled);
    $('gridSize').value = gridSize;
  }

  function setTool(t) {
    tool = t;
    document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
    canvas.style.cursor = t === 'select' ? 'default' : 'crosshair';
  }
  function setStatus(s) { const el = $('status'); if (el) el.textContent = s; }

  function defaultStyle() {
    return {
      fill: $('fillColor').value,
      fillAlpha: Number($('fillAlpha').value) || 0,
      stroke: $('strokeColor').value,
      strokeWidth: Number($('strokeWidth').value) || 1.5,
      fillPattern: $('fillPattern').value || ''
    };
  }

  function addObject(o) {
    const l = layer();
    if (l.locked) { setStatus('Active layer is locked'); return; }
    o.id = uid('obj');
    o.visible = true;
    l.objects.push(o);
    selectedId = o.id;
    renderAll();
  }

  /* ---------- Geometry ---------- */
  function bounds(o) {
    if (o.type === 'text') {
      ctx.font = `${o.fontSize || 18}px system-ui,sans-serif`;
      const w = ctx.measureText(o.text || '').width;
      const h = (o.fontSize || 18) * 1.2;
      return { x: o.x, y: o.y - h * 0.8, w: Math.max(4, w), h };
    }
    if (o.type === 'line') {
      return {
        x: Math.min(o.x1, o.x2), y: Math.min(o.y1, o.y2),
        w: Math.abs(o.x2 - o.x1), h: Math.abs(o.y2 - o.y1)
      };
    }
    if (o.points) {
      const xs = o.points.map((p) => p.x);
      const ys = o.points.map((p) => p.y);
      return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    }
    return { x: o.x, y: o.y, w: o.w, h: o.h };
  }

  // Endpoint hit test for lines (returns which end: 'head' or 'tail')
  function lineEndpointAt(o, p) {
    const dx1 = p.x - o.x1, dy1 = p.y - o.y1;
    const dx2 = p.x - o.x2, dy2 = p.y - o.y2;
    if (Math.hypot(dx1, dy1) <= HANDLE + 4) return 'head';
    if (Math.hypot(dx2, dy2) <= HANDLE + 4) return 'tail';
    return null;
  }

  function hitTest(p) {
    for (let li = doc.layers.length - 1; li >= 0; li--) {
      const l = doc.layers[li];
      if (!l.visible) continue;
      for (let oi = l.objects.length - 1; oi >= 0; oi--) {
        const o = l.objects[oi];
        if (o.visible === false) continue;
        // Line: check endpoints + body
        if (o.type === 'line') {
          if (lineEndpointAt(o, p)) return { object: o, layer: l, endpoint: lineEndpointAt(o, p) };
          const b = bounds(o);
          if (p.x >= b.x - HIT_SLOP && p.x <= b.x + b.w + HIT_SLOP && p.y >= b.y - HIT_SLOP && p.y <= b.y + b.h + HIT_SLOP)
            return { object: o, layer: l };
        } else {
          const b = bounds(o);
          if (p.x >= b.x - HIT_SLOP && p.x <= b.x + b.w + HIT_SLOP && p.y >= b.y - HIT_SLOP && p.y <= b.y + b.h + HIT_SLOP)
            return { object: o, layer: l };
        }
      }
    }
    return null;
  }

  /* ---------- Fill pattern ---------- */
  function traceShape(targetCtx, o) {
    if (o.type === 'rect') {
      targetCtx.rect(o.x, o.y, o.w, o.h);
    } else if (o.type === 'ellipse') {
      targetCtx.ellipse(o.x + o.w / 2, o.y + o.h / 2, Math.abs(o.w / 2), Math.abs(o.h / 2), 0, 0, Math.PI * 2);
    } else if (o.points) {
      if (!o.points.length) return;
      targetCtx.moveTo(o.points[0].x, o.points[0].y);
      for (let i = 1; i < o.points.length; i++) targetCtx.lineTo(o.points[i].x, o.points[i].y);
      if (o.closed !== false) targetCtx.closePath();
    }
  }

  function drawFillPattern(targetCtx, shape, pattern, color) {
    if (!pattern || !pattern.length) return;
    targetCtx.save();
    targetCtx.beginPath();
    traceShape(targetCtx, shape);
    targetCtx.clip();

    const b = bounds(shape);
    targetCtx.globalAlpha = 1;
    targetCtx.fillStyle = color;
    targetCtx.font = '12px ui-monospace,monospace';
    targetCtx.textBaseline = 'top';

    const chars = patternChars(pattern);
    const step = 14;
    let idx = 0;
    for (let y = b.y; y < b.y + b.h; y += step) {
      for (let x = b.x; x < b.x + b.w; x += step) {
        targetCtx.fillText(chars[idx % chars.length], x, y);
        idx++;
      }
    }
    targetCtx.restore();
  }

  /* ---------- Line end markers ---------- */
  function drawEndMarker(targetCtx, x, y, angle, type, size, stroke) {
    if (!type || type === 'none') return;
    targetCtx.save();
    targetCtx.translate(x, y);
    targetCtx.rotate(angle);
    targetCtx.fillStyle = stroke;
    targetCtx.strokeStyle = stroke;
    targetCtx.beginPath();
    if (type === 'arrow') {
      targetCtx.moveTo(0, 0);
      targetCtx.lineTo(-size, -size * 0.6);
      targetCtx.lineTo(-size, size * 0.6);
      targetCtx.closePath();
      targetCtx.fill();
    } else if (type === 'triangle') {
      targetCtx.moveTo(0, 0);
      targetCtx.lineTo(-size, -size * 0.5);
      targetCtx.lineTo(-size, size * 0.5);
      targetCtx.closePath();
      targetCtx.fill();
    } else if (type === 'circle') {
      targetCtx.arc(0, 0, size * 0.4, 0, Math.PI * 2);
      targetCtx.fill();
    } else if (type === 'bar') {
      targetCtx.moveTo(0, -size * 0.5);
      targetCtx.lineTo(0, size * 0.5);
      targetCtx.stroke();
    }
    targetCtx.restore();
  }

  /* ---------- Drawing ---------- */
  function drawObject(o, targetCtx = ctx) {
    if (o.visible === false) return;
    targetCtx.save();
    targetCtx.lineJoin = 'round';
    targetCtx.lineCap = 'round';
    targetCtx.lineWidth = o.strokeWidth ?? 1.5;
    targetCtx.strokeStyle = o.stroke ?? DEFAULT_COLOR;

    if (o.type === 'text') {
      targetCtx.font = `${o.fontSize || 18}px system-ui,sans-serif`;
      targetCtx.fillStyle = o.stroke ?? DEFAULT_COLOR;
      targetCtx.fillText(o.text || '', o.x, o.y);
      targetCtx.restore();
      return;
    }

    if (o.type === 'line') {
      const angle = Math.atan2(o.y2 - o.y1, o.x2 - o.x1);
      targetCtx.beginPath();
      targetCtx.moveTo(o.x1, o.y1);
      targetCtx.lineTo(o.x2, o.y2);
      targetCtx.stroke();
      const size = 6 + (o.strokeWidth ?? 1.5) * 2;
      const stroke = o.stroke ?? DEFAULT_COLOR;
      // Head points away from tail: rotate angle by PI
      drawEndMarker(targetCtx, o.x1, o.y1, angle + Math.PI, o.headStyle, size, stroke);
      drawEndMarker(targetCtx, o.x2, o.y2, angle, o.tailStyle, size, stroke);
      targetCtx.restore();
      return;
    }

    if (o.fillAlpha > 0) {
      targetCtx.globalAlpha = o.fillAlpha;
      targetCtx.fillStyle = o.fill ?? DEFAULT_COLOR;
      targetCtx.beginPath();
      traceShape(targetCtx, o);
      targetCtx.fill();
      targetCtx.globalAlpha = 1;
    }

    if (o.fillPattern && o.fillPattern.length) {
      drawFillPattern(targetCtx, o, o.fillPattern, o.stroke ?? DEFAULT_COLOR);
    }

    targetCtx.beginPath();
    traceShape(targetCtx, o);
    targetCtx.stroke();
    targetCtx.restore();
  }

  function drawGrid() {
    if (!gridEnabled) return;
    ctx.save();
    ctx.strokeStyle = '#2a2a2a';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= doc.canvas.width; x += gridSize) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, doc.canvas.height);
    }
    for (let y = 0; y <= doc.canvas.height; y += gridSize) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(doc.canvas.width, y + 0.5);
    }
    ctx.stroke();
    ctx.restore();
  }

  function renderCanvas() {
    canvas.width = doc.canvas.width;
    canvas.height = doc.canvas.height;
    ctx.fillStyle = doc.canvas.background || '#161616';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    drawGrid();

    for (const l of doc.layers) {
      if (!l.visible) continue;
      for (const o of l.objects) drawObject(o);
    }

    // Selection overlay
    const hit = selected();
    if (hit) {
      ctx.save();
      ctx.strokeStyle = '#cfcfcf';
      ctx.lineWidth = 1;
      if (hit.object.type === 'line') {
        // Two endpoint handles for lines
        const o = hit.object;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(o.x1, o.y1);
        ctx.lineTo(o.x2, o.y2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#cfcfcf';
        for (const [hx, hy] of [[o.x1, o.y1], [o.x2, o.y2]]) {
          ctx.beginPath();
          ctx.arc(hx, hy, HANDLE, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#161616';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      } else {
        const b = bounds(hit.object);
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(b.x - 2, b.y - 2, b.w + 4, b.h + 4);
        ctx.setLineDash([]);
        ctx.fillStyle = '#fff';
        const handles = [
          [b.x - 2, b.y - 2], [b.x + b.w / 2, b.y - 2], [b.x + b.w + 2, b.y - 2],
          [b.x - 2, b.y + b.h / 2], [b.x + b.w + 2, b.y + b.h / 2],
          [b.x - 2, b.y + b.h + 2], [b.x + b.w / 2, b.y + b.h + 2], [b.x + b.w + 2, b.y + b.h + 2]
        ];
        for (const [hx, hy] of handles) ctx.fillRect(hx - HANDLE / 2, hy - HANDLE / 2, HANDLE, HANDLE);
      }
      ctx.restore();
    }

    // Draw preview
    if (gesture && gesture.preview) {
      drawObject({ ...gesture.preview, fillAlpha: 0.15, stroke: '#cfcfcf', strokeWidth: 1 });
    }
    if (gesture && gesture.kind === 'pen' && gesture.points?.length) {
      ctx.save();
      ctx.strokeStyle = '#cfcfcf';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(gesture.points[0].x, gesture.points[0].y);
      for (const pt of gesture.points.slice(1)) ctx.lineTo(pt.x, pt.y);
      if (gesture.cursor) ctx.lineTo(gesture.cursor.x, gesture.cursor.y);
      ctx.stroke();
      ctx.restore();
    }
  }

  function beginLayerRename(l, nameNode) {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'layer-rename';
    input.value = l.name;
    input.maxLength = 80;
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
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); canvas.focus(); }
    });
    input.addEventListener('blur', () => finish(true));
  }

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
      eye.addEventListener('change', () => { snapshot(); l.visible = eye.checked; renderAll(); });

      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = l.name;
      name.onclick = () => { if (activeLayerId !== l.id) { activeLayerId = l.id; selectedId = null; renderAll(); } };
      name.ondblclick = (e) => { e.stopPropagation(); beginLayerRename(l, name); };

      const rename = document.createElement('button');
      rename.type = 'button';
      rename.textContent = '✎';
      rename.addEventListener('click', () => beginLayerRename(l, name));

      const count = document.createElement('span');
      count.className = 'muted';
      count.style.fontSize = '10px';
      count.textContent = l.objects.length;

      const lock = document.createElement('button');
      lock.type = 'button';
      lock.textContent = l.locked ? '🔒' : '🔓';
      lock.addEventListener('click', () => { snapshot(); l.locked = !l.locked; renderAll(); });

      row.append(eye, name, count, rename, lock);
      host.append(row);
    });

    const i = doc.layers.findIndex((l) => l.id === activeLayerId);
    $('layerUp').disabled = i < 0 || i >= doc.layers.length - 1;
    $('layerDown').disabled = i <= 0;
    $('mergeDown').disabled = i <= 0;
  }

  /* ---------- Flip helper ---------- */
  function flipObject(o, axis) {
    if (o.type === 'line') {
      if (axis === 'h') {
        const cx = (o.x1 + o.x2) / 2;
        o.x1 = Math.round(cx - (o.x1 - cx));
        o.x2 = Math.round(cx - (o.x2 - cx));
      } else {
        const cy = (o.y1 + o.y2) / 2;
        o.y1 = Math.round(cy - (o.y1 - cy));
        o.y2 = Math.round(cy - (o.y2 - cy));
      }
      return;
    }
    if (o.points) {
      const b = bounds(o);
      if (axis === 'h') {
        const cx = b.x + b.w / 2;
        o.points = o.points.map((pt) => ({ x: Math.round(cx - (pt.x - cx)), y: pt.y }));
      } else {
        const cy = b.y + b.h / 2;
        o.points = o.points.map((pt) => ({ x: pt.x, y: Math.round(cy - (pt.y - cy)) }));
      }
      return;
    }
    if (o.type === 'rect' || o.type === 'ellipse') {
      // Symmetric — no visible change, but keep consistent
      return;
    }
  }

  function renderProperties() {
    const host = $('properties');
    host.innerHTML = '';
    const hit = selected();
    if (!hit) {
      host.innerHTML = '<div class="prop-empty">Nothing selected. Create a shape or click one to edit its geometry, fill, and stroke.</div>';
      return;
    }
    const o = hit.object;
    const b = bounds(o);

    const type = document.createElement('div');
    type.className = 'muted';
    type.style.fontSize = '11px';
    type.textContent = `${o.type.toUpperCase()} · ${hit.layer.name}`;
    host.append(type);

    // X/Y/W/H grid
    const grid = document.createElement('div');
    grid.className = 'prop-grid';
    [['X', b.x, 'x'], ['Y', b.y, 'y']].forEach(([label, val, key]) => {
      const wrap = document.createElement('div');
      const lab = document.createElement('label');
      lab.textContent = label;
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.value = Math.round(val);
      inp.addEventListener('change', () => {
        snapshot();
        const n = Number(inp.value) || 0;
        if (o.type === 'line') {
          const dx = key === 'x' ? n - o.x1 : 0;
          const dy = key === 'y' ? n - o.y1 : 0;
          o.x1 += dx; o.x2 += dx; o.y1 += dy; o.y2 += dy;
        } else if (o.points) {
          const cur = bounds(o);
          const dx = key === 'x' ? n - cur.x : 0;
          const dy = key === 'y' ? n - cur.y : 0;
          for (const pt of o.points) { pt.x += dx; pt.y += dy; }
        } else {
          o[key] = n;
        }
        renderAll();
      });
      wrap.append(lab, inp);
      grid.append(wrap);
    });
    if (['rect', 'ellipse'].includes(o.type)) {
      [['W', o.w, 'w'], ['H', o.h, 'h']].forEach(([label, val, key]) => {
        const wrap = document.createElement('div');
        const lab = document.createElement('label');
        lab.textContent = label;
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.value = Math.round(val);
        inp.min = 1;
        inp.addEventListener('change', () => { snapshot(); o[key] = Math.max(1, Number(inp.value) || 1); renderAll(); });
        wrap.append(lab, inp);
        grid.append(wrap);
      });
    }
    host.append(grid);

    // Line endpoint coordinates (direct editing)
    if (o.type === 'line') {
      const lab = document.createElement('label');
      lab.textContent = 'Endpoints';
      const row = document.createElement('div');
      row.className = 'prop-grid';
      [['x1', o.x1], ['y1', o.y1], ['x2', o.x2], ['y2', o.y2]].forEach(([key, val]) => {
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.value = Math.round(val);
        inp.title = key;
        inp.addEventListener('change', () => { snapshot(); o[key] = Number(inp.value) || 0; renderAll(); });
        row.append(inp);
      });
      host.append(lab, row);
    }

    // Fill
    if (o.type !== 'line' && o.type !== 'text') {
      const fillLab = document.createElement('label');
      fillLab.textContent = 'Fill';
      const fillRow = document.createElement('div');
      fillRow.className = 'colorrow';
      const fill = document.createElement('input');
      fill.type = 'color';
      fill.value = /^#[0-9a-f]{6}$/i.test(o.fill || '') ? o.fill : DEFAULT_COLOR;
      fill.addEventListener('focus', () => snapshot());
      fill.addEventListener('input', () => { o.fill = fill.value; renderCanvas(); });
      const alpha = document.createElement('input');
      alpha.type = 'number';
      alpha.min = 0; alpha.max = 1; alpha.step = 0.05;
      alpha.value = o.fillAlpha ?? 0.25;
      alpha.addEventListener('focus', () => snapshot());
      alpha.addEventListener('input', () => { o.fillAlpha = Number(alpha.value) || 0; renderCanvas(); });
      fillRow.append(fill, alpha);
      host.append(fillLab, fillRow);

      const patLab = document.createElement('label');
      patLab.textContent = 'Fill pattern';
      const patInp = document.createElement('input');
      patInp.type = 'text';
      patInp.maxLength = 64;
      patInp.placeholder = 'e.g. .oO@  (blank = solid)';
      patInp.value = o.fillPattern || '';
      patInp.addEventListener('focus', () => snapshot());
      patInp.addEventListener('input', () => { o.fillPattern = patInp.value; renderCanvas(); });
      host.append(patLab, patInp);
    }

    // Stroke
    const strokeLab = document.createElement('label');
    strokeLab.textContent = o.type === 'text' ? 'Text color' : 'Stroke';
    const strokeRow = document.createElement('div');
    strokeRow.className = 'colorrow';
    const stroke = document.createElement('input');
    stroke.type = 'color';
    stroke.value = /^#[0-9a-f]{6}$/i.test(o.stroke || '') ? o.stroke : DEFAULT_COLOR;
    stroke.addEventListener('focus', () => snapshot());
    stroke.addEventListener('input', () => { o.stroke = stroke.value; renderCanvas(); });
    strokeRow.append(stroke);
    if (o.type !== 'text') {
      const sw = document.createElement('input');
      sw.type = 'number';
      sw.min = 0.5; sw.max = 20; sw.step = 0.5;
      sw.value = o.strokeWidth ?? 1.5;
      sw.addEventListener('focus', () => snapshot());
      sw.addEventListener('input', () => { o.strokeWidth = Number(sw.value) || 1; renderCanvas(); });
      strokeRow.append(sw);
    }
    host.append(strokeLab, strokeRow);

    // Line end styles
    if (o.type === 'line') {
      const styleOptions = [['none', 'None'], ['arrow', 'Arrow'], ['triangle', 'Triangle'], ['circle', 'Circle'], ['bar', 'Bar']];
      const addEndEditor = (side, label) => {
        const lab = document.createElement('label');
        lab.textContent = `${label} style`;
        const sel = document.createElement('select');
        styleOptions.forEach(([v, t]) => {
          const opt = document.createElement('option');
          opt.value = v; opt.textContent = t;
          sel.append(opt);
        });
        sel.value = o[side] || 'none';
        sel.addEventListener('change', () => { snapshot(); o[side] = sel.value; renderAll(); });
        host.append(lab, sel);
      };
      addEndEditor('headStyle', 'Head (start)');
      addEndEditor('tailStyle', 'Tail (end)');
    }

    // Text
    if (o.type === 'text') {
      const lab = document.createElement('label');
      lab.textContent = 'Text';
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.value = o.text || '';
      inp.addEventListener('focus', () => snapshot());
      inp.addEventListener('input', () => { o.text = inp.value; renderCanvas(); });
      host.append(lab, inp);

      const sizeLab = document.createElement('label');
      sizeLab.textContent = 'Font size';
      const size = document.createElement('input');
      size.type = 'number';
      size.value = o.fontSize || 18;
      size.min = 6; size.max = 200;
      size.addEventListener('focus', () => snapshot());
      size.addEventListener('input', () => { o.fontSize = Number(size.value) || 18; renderCanvas(); });
      host.append(sizeLab, size);
    }

    // Closed path toggle
    if (o.type === 'pen' || o.type === 'polygon' || o.type === 'triangle') {
      const closed = document.createElement('label');
      closed.className = 'inlinecheck';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = o.closed !== false;
      cb.addEventListener('change', () => { snapshot(); o.closed = cb.checked; renderCanvas(); });
      closed.append(cb, document.createTextNode('Closed path'));
      host.append(closed);
    }

    // Flip buttons for any points-based or line object
    if (o.type === 'line' || o.points) {
      const lab = document.createElement('label');
      lab.textContent = 'Transform';
      const flipRow = document.createElement('div');
      flipRow.className = 'row';
      const flipH = document.createElement('button');
      flipH.type = 'button';
      flipH.textContent = '⇋ Flip H';
      flipH.addEventListener('click', () => { snapshot(); flipObject(o, 'h'); renderAll(); });
      const flipV = document.createElement('button');
      flipV.type = 'button';
      flipV.textContent = '⇅ Flip V';
      flipV.addEventListener('click', () => { snapshot(); flipObject(o, 'v'); renderAll(); });
      flipRow.append(flipH, flipV);
      host.append(lab, flipRow);
    }

    // Triangle point-direction
    if (o.type === 'triangle') {
      const dirLab = document.createElement('label');
      dirLab.textContent = 'Apex direction';
      const dirSel = document.createElement('select');
      [['up', 'Up'], ['down', 'Down'], ['left', 'Left'], ['right', 'Right']].forEach(([v, t]) => {
        const opt = document.createElement('option');
        opt.value = v; opt.textContent = t;
        dirSel.append(opt);
      });
      dirSel.value = o.apexDirection || 'up';
      dirSel.addEventListener('change', () => {
        snapshot();
        o.apexDirection = dirSel.value;
        rebuildTriangle(o);
        renderAll();
      });
      host.append(dirLab, dirSel);
    }

    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = 'Drag to move. Ctrl+D duplicates in place. Shift constrains proportions. Drag line endpoint handles to reshape.';
    host.append(hint);
  }

  // Rebuild triangle points from a rectangular bounding box + direction
  function rebuildTriangle(o) {
    if (o.type !== 'triangle') return;
    const b = bounds(o);
    const x = b.x, y = b.y, w = b.w, h = b.h;
    const dir = o.apexDirection || 'up';
    let pts;
    if (dir === 'up') pts = [{ x: x + w / 2, y }, { x: x + w, y: y + h }, { x, y: y + h }];
    else if (dir === 'down') pts = [{ x: x + w / 2, y: y + h }, { x: x + w, y }, { x, y }];
    else if (dir === 'left') pts = [{ x, y: y + h / 2 }, { x: x + w, y }, { x: x + w, y: y + h }];
    else pts = [{ x: x + w, y: y + h / 2 }, { x, y }, { x, y: y + h }];
    o.points = pts;
  }

  function renderAll() { renderCanvas(); renderLayers(); renderProperties(); }

  function pos(e) {
    const r = canvas.getBoundingClientRect();
    return { x: Math.round(e.clientX - r.left), y: Math.round(e.clientY - r.top) };
  }

  canvas.addEventListener('pointerdown', (e) => {
    canvas.focus({ preventScroll: true });
    const p = pos(e);
    setStatus(`x: ${p.x} y: ${p.y}`);

    if (tool === 'select') {
      const hit = hitTest(p);
      selectedId = hit?.object.id || null;
      if (hit) activeLayerId = hit.layer.id;

      if (hit && !hit.layer.locked) {
        snapshot();
        if (hit.object.type === 'line' && hit.endpoint) {
          // Drag a single endpoint
          gesture = {
            kind: 'line-endpoint',
            start: p,
            origin: { x1: hit.object.x1, y1: hit.object.y1, x2: hit.object.x2, y2: hit.object.y2 },
            endpoint: hit.endpoint,
            object: hit.object
          };
        } else {
          gesture = { kind: 'move', start: p, origin: JSON.parse(JSON.stringify(hit.object)), object: hit.object };
        }
      } else {
        gesture = null;
      }
      renderAll();
      return;
    }

    if (tool === 'erase') {
      const hit = hitTest(p);
      if (hit && !hit.layer.locked) {
        snapshot();
        hit.layer.objects = hit.layer.objects.filter((o) => o.id !== hit.object.id);
        selectedId = null;
        renderAll();
      }
      return;
    }

    if (tool === 'text') {
      snapshot();
      addObject({
        type: 'text',
        x: p.x, y: p.y,
        text: $('textValue').value || 'Label',
        fontSize: Number($('fontSize').value) || 18,
        stroke: $('strokeColor').value
      });
      renderAll();
      return;
    }

    if (tool === 'pen') {
      if (!gesture || gesture.kind !== 'pen') {
        snapshot();
        gesture = { kind: 'pen', points: [p], cursor: p };
      } else {
        gesture.points.push(p);
      }
      renderAll();
      return;
    }

    if (layer().locked) { setStatus('Active layer is locked'); return; }
    snapshot();
    gesture = { kind: 'draw', start: p, tool, preview: null };
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = pos(e);
    setStatus(`x: ${p.x} y: ${p.y}`);
    if (!gesture) return;

    if (gesture.kind === 'line-endpoint') {
      const o = gesture.object;
      if (gesture.endpoint === 'head') { o.x1 = snap(p.x); o.y1 = snap(p.y); }
      else { o.x2 = snap(p.x); o.y2 = snap(p.y); }
      renderCanvas();
    } else if (gesture.kind === 'move') {
      const dx = p.x - gesture.start.x;
      const dy = p.y - gesture.start.y;
      const o = gesture.object;
      if (o.type === 'line') {
        o.x1 = snap(gesture.origin.x1 + dx); o.y1 = snap(gesture.origin.y1 + dy);
        o.x2 = snap(gesture.origin.x2 + dx); o.y2 = snap(gesture.origin.y2 + dy);
      } else if (o.points) {
        o.points = gesture.origin.points.map((pt) => ({ x: snap(pt.x + dx), y: snap(pt.y + dy) }));
      } else {
        o.x = snap(gesture.origin.x + dx);
        o.y = snap(gesture.origin.y + dy);
      }
      renderCanvas();
    } else if (gesture.kind === 'draw') {
      gesture.preview = makePreview(gesture.start, p, e.shiftKey);
      renderCanvas();
    } else if (gesture.kind === 'pen') {
      gesture.cursor = p;
      renderCanvas();
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    if (!gesture) return;
    const p = pos(e);
    if (gesture.kind === 'draw') {
      const obj = finalizeShape(gesture.start, p, e.shiftKey);
      if (obj) addObject(obj);
    } else if (gesture.kind === 'pen') {
      gesture.points.push(p);
      if (gesture.points.length >= 2) {
        addObject({ type: 'pen', points: gesture.points, closed: false, ...defaultStyle() });
      }
    }
    gesture = null;
    renderAll();
  });

  canvas.addEventListener('pointercancel', () => { gesture = null; renderCanvas(); });

  canvas.addEventListener('dblclick', () => {
    if (gesture && gesture.kind === 'pen' && gesture.points.length >= 2) {
      addObject({ type: 'pen', points: gesture.points, closed: false, ...defaultStyle() });
      gesture = null;
      renderAll();
    }
  });

  function makePreview(start, end, constrain) {
    const shape = shapeFromPoints(tool, start, end, constrain);
    return { ...shape, ...defaultStyle() };
  }

  function finalizeShape(start, end, constrain) {
    const shape = shapeFromPoints(tool, start, end, constrain);
    if (!shape) return null;
    return { ...shape, ...defaultStyle() };
  }

  function shapeFromPoints(kind, a, b, constrain) {
    if (kind === 'rect') {
      let w = b.x - a.x, h = b.y - a.y;
      if (constrain) { const s = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w) * s; h = Math.sign(h) * s; }
      return { type: 'rect', x: snap(Math.min(a.x, a.x + w)), y: snap(Math.min(a.y, a.y + h)), w: Math.abs(snap(w)), h: Math.abs(snap(h)) };
    }
    if (kind === 'ellipse') {
      let w = b.x - a.x, h = b.y - a.y;
      if (constrain) { const s = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w) * s; h = Math.sign(h) * s; }
      return { type: 'ellipse', x: snap(Math.min(a.x, a.x + w)), y: snap(Math.min(a.y, a.y + h)), w: Math.abs(snap(w)), h: Math.abs(snap(h)) };
    }
    if (kind === 'line') {
      let ax = snap(a.x), ay = snap(a.y), bx = snap(b.x), by = snap(b.y);
      if (constrain) {
        const dx = bx - ax, dy = by - ay;
        if (Math.abs(dx) > Math.abs(dy)) by = ay;
        else bx = ax;
      }
      return { type: 'line', x1: ax, y1: ay, x2: bx, y2: by, headStyle: 'none', tailStyle: 'none' };
    }
    if (kind === 'triangle') {
      let w = b.x - a.x, h = b.y - a.y;
      if (constrain) { const s = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w) * s; h = Math.sign(h) * s; }
      const x = snap(Math.min(a.x, a.x + w));
      const y = snap(Math.min(a.y, a.y + h));
      const W = Math.abs(snap(w)), H = Math.abs(snap(h));
      const pts = [
        { x: x + W / 2, y },
        { x: x + W, y: y + H },
        { x, y: y + H }
      ];
      return { type: 'triangle', points: pts, closed: true, apexDirection: 'up' };
    }
    if (kind === 'polygon') {
      const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      const rx = Math.abs(b.x - a.x) / 2, ry = Math.abs(b.y - a.y) / 2;
      const pts = [];
      for (let i = 0; i < 6; i++) {
        const ang = (Math.PI / 3) * i - Math.PI / 2;
        pts.push({ x: snap(cx + Math.cos(ang) * rx), y: snap(cy + Math.sin(ang) * ry) });
      }
      return { type: 'polygon', points: pts, closed: true };
    }
    return null;
  }

  function moveLayer(delta) {
    const i = doc.layers.findIndex((l) => l.id === activeLayerId);
    const j = i + delta;
    if (j < 0 || j >= doc.layers.length) return;
    snapshot();
    [doc.layers[i], doc.layers[j]] = [doc.layers[j], doc.layers[i]];
    renderAll();
  }

  function duplicateInPlace() {
    const hit = selected();
    if (!hit) { setStatus('Select an object to duplicate'); return; }
    if (hit.layer.locked) { setStatus('Layer is locked'); return; }
    snapshot();
    const copy = JSON.parse(JSON.stringify(hit.object));
    copy.id = uid('obj');
    if (copy.type === 'line') { copy.x1 += 8; copy.y1 += 8; copy.x2 += 8; copy.y2 += 8; }
    else if (copy.points) { copy.points = copy.points.map((pt) => ({ x: pt.x + 8, y: pt.y + 8 })); }
    else { copy.x += 8; copy.y += 8; }
    hit.layer.objects.push(copy);
    selectedId = copy.id;
    renderAll();
    setStatus('Duplicated in place');
  }

  function duplicateToNewLayer() {
    const hit = selected();
    const source = hit ? hit.layer : layer();
    const copies = hit
      ? [JSON.parse(JSON.stringify(hit.object))]
      : source.objects.map((o) => JSON.parse(JSON.stringify(o)));
    for (const o of copies) o.id = uid('obj');
    const copy = {
      id: uid('layer'),
      name: hit ? 'Duplicate object' : `Copy of ${source.name}`,
      visible: true, locked: false, objects: copies
    };
    snapshot();
    doc.layers.push(copy);
    activeLayerId = copy.id;
    selectedId = hit ? (copies[0]?.id || null) : null;
    renderAll();
    setStatus(hit ? 'Duplicated object into a new layer' : 'Duplicated layer');
  }

  function mergeDown() {
    const index = doc.layers.findIndex((l) => l.id === activeLayerId);
    if (index <= 0) { setStatus('Select a layer above another to merge'); return; }
    const lower = doc.layers[index - 1];
    const upper = doc.layers[index];
    if (lower.locked || upper.locked) { setStatus('Unlock both layers first'); return; }
    const merged = {
      id: uid('layer'),
      name: `${lower.name} + ${upper.name}`,
      visible: true, locked: false,
      objects: [...lower.objects.map((o) => ({ ...o })), ...upper.objects.map((o) => ({ ...o }))]
    };
    snapshot();
    doc.layers.splice(index - 1, 2, merged);
    activeLayerId = merged.id;
    selectedId = null;
    renderAll();
    setStatus('Merged down');
  }

  function flattenAllLayers() {
    if (!doc.layers.length) return;
    if (!confirm('Flatten all layers into one? Layer structure will be removed.')) return;
    const objects = [];
    for (const l of doc.layers) if (l.visible) objects.push(...l.objects.map((o) => ({ ...o })));
    const flattened = { id: uid('layer'), name: 'Flattened', visible: true, locked: false, objects };
    snapshot();
    doc.layers = [flattened];
    activeLayerId = flattened.id;
    selectedId = null;
    renderAll();
  }

  /* ---------- Export ---------- */
  function exportPng() {
    const scale = 2;
    const out = document.createElement('canvas');
    out.width = doc.canvas.width * scale;
    out.height = doc.canvas.height * scale;
    const octx = out.getContext('2d');
    octx.fillStyle = doc.canvas.background || '#161616';
    octx.fillRect(0, 0, out.width, out.height);
    octx.scale(scale, scale);

    const tmp = document.createElement('canvas');
    tmp.width = doc.canvas.width;
    tmp.height = doc.canvas.height;
    const tctx = tmp.getContext('2d');
    tctx.fillStyle = doc.canvas.background || '#161616';
    tctx.fillRect(0, 0, tmp.width, tmp.height);

    // Grid is NOT included in export by design
    for (const l of doc.layers) {
      if (!l.visible) continue;
      for (const o of l.objects) drawObject(o, tctx);
    }
    octx.drawImage(tmp, 0, 0);

    out.toBlob((blob) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${projectName}.png`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'image/png');
  }

  function escapeXml(s) {
    return String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
  }

  function exportSvg() {
    const parts = [];
    parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${doc.canvas.width}" height="${doc.canvas.height}" viewBox="0 0 ${doc.canvas.width} ${doc.canvas.height}">`);
    parts.push(`<rect width="100%" height="100%" fill="${escapeXml(doc.canvas.background || '#161616')}"/>`);
    for (const l of doc.layers) {
      if (!l.visible) continue;
      for (const o of l.objects) {
        const fill = o.fillAlpha > 0 ? escapeXml(o.fill || DEFAULT_COLOR) : 'none';
        const fillOpacity = o.fillAlpha > 0 ? ` fill-opacity="${o.fillAlpha}"` : '';
        const stroke = escapeXml(o.stroke || DEFAULT_COLOR);
        const sw = o.strokeWidth ?? 1.5;
        if (o.type === 'rect') {
          parts.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="${fill}"${fillOpacity} stroke="${stroke}" stroke-width="${sw}"/>`);
        } else if (o.type === 'ellipse') {
          parts.push(`<ellipse cx="${o.x + o.w / 2}" cy="${o.y + o.h / 2}" rx="${Math.abs(o.w / 2)}" ry="${Math.abs(o.h / 2)}" fill="${fill}"${fillOpacity} stroke="${stroke}" stroke-width="${sw}"/>`);
        } else if (o.type === 'line') {
          parts.push(`<line x1="${o.x1}" y1="${o.y1}" x2="${o.x2}" y2="${o.y2}" stroke="${stroke}" stroke-width="${sw}"/>`);
        } else if (o.points) {
          const pts = o.points.map((p) => `${p.x},${p.y}`).join(' ');
          const tag = o.closed !== false ? 'polygon' : 'polyline';
          parts.push(`<${tag} points="${pts}" fill="${fill}"${fillOpacity} stroke="${stroke}" stroke-width="${sw}"/>`);
        } else if (o.type === 'text') {
          parts.push(`<text x="${o.x}" y="${o.y}" font-size="${o.fontSize || 18}" font-family="system-ui,sans-serif" fill="${stroke}">${escapeXml(o.text || '')}</text>`);
        }
      }
    }
    parts.push('</svg>');
    const blob = new Blob([parts.join('\n')], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${projectName}.svg`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function projectObject() {
    return {
      format: 'vdia', version: 1,
      canvas: { ...doc.canvas },
      view: { snapEnabled, gridEnabled, gridSize },
      layers: doc.layers.map((l) => ({
        id: l.id, name: l.name, visible: !!l.visible, locked: !!l.locked,
        objects: l.objects.map((o) => ({ ...o }))
      })),
      activeLayerId, selectedId
    };
  }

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

  async function openProjectFile(file) {
    const parsed = JSON.parse(await file.text());
    if (parsed.format !== 'vdia' || !Array.isArray(parsed.layers) || !parsed.canvas)
      throw Error('Not a valid VDIA project');
    for (const l of parsed.layers) {
      if (!Array.isArray(l.objects)) throw Error('Invalid layer data');
      for (const o of l.objects) {
        if (!validObjectTypes.has(o.type)) throw Error(`Unknown object type: ${o.type}`);
      }
    }
    snapshot();
    doc = {
      format: 'vdia', version: 1,
      canvas: {
        width: Number(parsed.canvas.width) || 800,
        height: Number(parsed.canvas.height) || 600,
        background: parsed.canvas.background || '#161616'
      },
      layers: parsed.layers.map((l) => ({
        id: String(l.id || uid('layer')),
        name: String(l.name || 'Layer'),
        visible: l.visible !== false,
        locked: !!l.locked,
        objects: l.objects.map((o) => ({ ...o, id: String(o.id || uid('obj')) }))
      }))
    };
    activeLayerId = doc.layers.some((l) => l.id === parsed.activeLayerId) ? parsed.activeLayerId : doc.layers[0].id;
    selectedId = parsed.selectedId || null;
    if (!selected()) selectedId = null;
    if (parsed.view) {
      snapEnabled = parsed.view.snapEnabled !== false;
      gridEnabled = !!parsed.view.gridEnabled;
      gridSize = Number(parsed.view.gridSize) || 16;
    }
    projectName = (file.name.replace(/\.vdia$/i, '') || 'diagram').replace(/[\\/:*?"<>|]/g, '_');
    syncControls();
    renderAll();
    setStatus(`Opened ${file.name}`);
  }

  /* ---------- Wire controls ---------- */
  $('tools').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tool]');
    if (b) setTool(b.dataset.tool);
  });

  $('toggleSnap').addEventListener('click', () => {
    snapEnabled = !snapEnabled;
    syncControls();
    setStatus(snapEnabled ? 'Snap on (8px grid)' : 'Snap off');
  });

  $('toggleGrid').addEventListener('click', () => {
    gridEnabled = !gridEnabled;
    syncControls();
    renderCanvas();
    setStatus(gridEnabled ? `Grid on (${gridSize}px)` : 'Grid off');
  });

  $('gridSize').addEventListener('change', () => {
    const v = Number($('gridSize').value);
    if (v >= 4 && v <= 100) { gridSize = Math.round(v); renderCanvas(); }
  });

  $('deleteObject').onclick = () => {
    const hit = selected();
    if (!hit) return;
    if (hit.layer.locked) { setStatus('Layer is locked'); return; }
    snapshot();
    hit.layer.objects = hit.layer.objects.filter((o) => o.id !== selectedId);
    selectedId = null;
    renderAll();
  };

  $('undo').onclick = restore;
  $('duplicateObject').onclick = duplicateInPlace;
  $('duplicateLayerBtn').onclick = duplicateToNewLayer;
  $('duplicateLayer').onclick = duplicateToNewLayer;

  $('addLayer').onclick = () => {
    snapshot();
    const l = { id: uid('layer'), name: `Layer ${doc.layers.length + 1}`, visible: true, locked: false, objects: [] };
    doc.layers.push(l);
    activeLayerId = l.id;
    selectedId = null;
    renderAll();
  };

  $('removeLayer').onclick = () => {
    if (doc.layers.length <= 1) { setStatus('Keep at least one layer'); return; }
    snapshot();
    const i = doc.layers.findIndex((l) => l.id === activeLayerId);
    doc.layers.splice(i, 1);
    activeLayerId = doc.layers[Math.max(0, i - 1)].id;
    selectedId = null;
    renderAll();
  };

  $('layerUp').onclick = () => moveLayer(1);
  $('layerDown').onclick = () => moveLayer(-1);
  $('mergeDown').onclick = mergeDown;
  $('flattenLayers').onclick = flattenAllLayers;

  $('resizeCanvas').onclick = () => {
    snapshot();
    doc.canvas.width = Math.max(100, Math.min(4000, Number($('canvasW').value) || 800));
    doc.canvas.height = Math.max(100, Math.min(4000, Number($('canvasH').value) || 600));
    syncControls();
    renderAll();
  };

  $('saveProject').onclick = () => download(`${projectName}.vdia`, JSON.stringify(projectObject(), null, 2), 'application/json;charset=utf-8');
  $('exportPng').onclick = exportPng;
  $('exportSvg').onclick = exportSvg;

  $('newProject').onclick = () => {
    if (!confirm('Create a new project? Unsaved changes will be lost.')) return;
    doc = defaultDoc();
    activeLayerId = doc.layers[0].id;
    selectedId = null;
    projectName = 'diagram';
    undoStack = [];
    snapEnabled = true;
    gridEnabled = false;
    gridSize = 16;
    syncControls();
    renderAll();
    setStatus('New project');
  };

  $('openProject').onclick = () => $('fileOpen').click();
  $('fileOpen').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try { await openProjectFile(file); }
    catch (err) { alert(`Could not open project: ${err.message}`); }
    finally { e.target.value = ''; }
  });

  /* ---------- Keyboard ---------- */
  document.addEventListener('keydown', (e) => {
    const target = e.target;
    const inField = target.matches('input,textarea,select,[contenteditable="true"]');
    const mod = e.ctrlKey || e.metaKey;

    if (e.key === 'Escape') {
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
    if (mod && e.key.toLowerCase() === 'd' && !inField) { e.preventDefault(); duplicateInPlace(); return; }
    if (inField || mod || e.altKey || e.repeat) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      const hit = selected();
      if (hit && !hit.layer.locked) {
        e.preventDefault();
        snapshot();
        hit.layer.objects = hit.layer.objects.filter((o) => o.id !== selectedId);
        selectedId = null;
        renderAll();
      }
      return;
    }
    const next = shortcuts[e.key.toLowerCase()];
    if (next) { e.preventDefault(); setTool(next); }
  });

  /* ---------- Boot ---------- */
  syncControls();
  renderAll();
  setTool('select');
})();