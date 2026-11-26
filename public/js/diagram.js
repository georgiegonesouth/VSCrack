'use strict';
/* VSCrack diagram editor — a .drawio (mxGraph) compatible flowchart / network-map
 * editor rendered as SVG. Reads & writes app.diagrams.net files (raw or
 * deflate-compressed), so diagrams round-trip with draw.io. Loaded before
 * app.js, which calls Diagram.init() from boot(). Relies on a few app.js
 * globals ($, $$, esc, state, flashStatus, activate, buildTabs, markActiveInTree,
 * updateStatus, showModal, showView) — all referenced at call time. */

window.Diagram = (function () {
  const GRID = 10;
  const SHAPE_W = 120, SHAPE_H = 60;
  const svgNS = 'http://www.w3.org/2000/svg';

  // --- small id in draw.io's style (alnum + -_), good enough for uniqueness ---
  function uid(n = 12) {
    const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let s = ''; for (let i = 0; i < n; i++) s += a[(Math.random() * a.length) | 0];
    return s;
  }
  const snap = (v) => Math.round(v / GRID) * GRID;
  const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // ---------------------------------------------------------------------------
  // Style strings: "a=1;fillColor=#fff;ellipse;" <-> ordered map
  // ---------------------------------------------------------------------------
  function parseStyle(s) {
    const m = { _keys: [] };
    (s || '').split(';').forEach((part) => {
      if (!part) return;
      const i = part.indexOf('=');
      const k = i === -1 ? part : part.slice(0, i);
      const v = i === -1 ? true : part.slice(i + 1);
      if (!(k in m)) m._keys.push(k);
      m[k] = v;
    });
    return m;
  }
  function styleStr(m) {
    return m._keys.map((k) => (m[k] === true ? k : k + '=' + m[k])).join(';') + (m._keys.length ? ';' : '');
  }
  function setStyle(m, k, v) {
    if (v == null || v === false) { // delete
      delete m[k]; const i = m._keys.indexOf(k); if (i !== -1) m._keys.splice(i, 1); return;
    }
    if (!(k in m)) m._keys.push(k); m[k] = v;
  }

  // ---------------------------------------------------------------------------
  // Shape palette. Each item carries a full mxGraph style so it round-trips with
  // draw.io; `vsicon` is an extra key draw.io ignores but we use to draw a glyph.
  // ---------------------------------------------------------------------------
  const ICON = 'html=1;';
  const PALETTE = [
    { group: 'Basic', items: [
      { k: 'rect', label: 'Rectangle', style: 'rounded=0;whiteSpace=wrap;html=1;', w: 120, h: 60 },
      { k: 'round', label: 'Rounded', style: 'rounded=1;whiteSpace=wrap;html=1;', w: 120, h: 60 },
      { k: 'text', label: 'Text', style: 'text;html=1;align=center;verticalAlign=middle;whiteSpace=wrap;', w: 80, h: 40, value: 'Text' },
      { k: 'ellipse', label: 'Ellipse', style: 'ellipse;whiteSpace=wrap;html=1;', w: 120, h: 70 },
      { k: 'square', label: 'Square', style: 'rounded=0;whiteSpace=wrap;html=1;aspect=fixed;', w: 80, h: 80 },
      { k: 'circle', label: 'Circle', style: 'ellipse;whiteSpace=wrap;html=1;aspect=fixed;', w: 80, h: 80 },
      { k: 'process', label: 'Process', style: 'shape=process;whiteSpace=wrap;html=1;', w: 120, h: 60 },
      { k: 'diamond', label: 'Diamond', style: 'rhombus;whiteSpace=wrap;html=1;', w: 90, h: 70 },
      { k: 'paral', label: 'Parallelogram', style: 'shape=parallelogram;perimeter=parallelogramPerimeter;whiteSpace=wrap;html=1;', w: 120, h: 60 },
      { k: 'hexagon', label: 'Hexagon', style: 'shape=hexagon;perimeter=hexagonPerimeter2;whiteSpace=wrap;html=1;', w: 120, h: 70 },
      { k: 'triangle', label: 'Triangle', style: 'triangle;whiteSpace=wrap;html=1;', w: 80, h: 80 },
      { k: 'cylinder', label: 'Cylinder', style: 'shape=cylinder3;whiteSpace=wrap;html=1;boundedLbl=1;backgroundOutline=1;', w: 70, h: 90 },
      { k: 'cloud', label: 'Cloud', style: 'ellipse;shape=cloud;whiteSpace=wrap;html=1;', w: 120, h: 80 },
      { k: 'note', label: 'Note', style: 'shape=note;whiteSpace=wrap;html=1;', w: 90, h: 90 },
      { k: 'step', label: 'Step', style: 'shape=step;perimeter=stepPerimeter;whiteSpace=wrap;html=1;', w: 120, h: 60 },
      { k: 'card', label: 'Card', style: 'shape=card;whiteSpace=wrap;html=1;', w: 100, h: 70 },
    ] },
    { group: 'Flowchart', items: [
      { k: 'start', label: 'Start / End', style: 'rounded=1;whiteSpace=wrap;html=1;arcSize=40;fillColor=#d5e8d4;strokeColor=#82b366;', w: 120, h: 50, value: 'Start' },
      { k: 'decision', label: 'Decision', style: 'rhombus;whiteSpace=wrap;html=1;fillColor=#ffe6cc;strokeColor=#d79b00;', w: 110, h: 80, value: '?' },
      { k: 'data', label: 'Data', style: 'shape=parallelogram;perimeter=parallelogramPerimeter;whiteSpace=wrap;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;', w: 120, h: 60, value: 'Data' },
      { k: 'doc', label: 'Document', style: 'shape=document;whiteSpace=wrap;html=1;boundedLbl=1;', w: 120, h: 70, value: 'Doc' },
      { k: 'pre', label: 'Predefined', style: 'shape=process;whiteSpace=wrap;html=1;', w: 120, h: 60 },
    ] },
    { group: 'Network', items: [
      { k: 'server', label: 'Server', style: 'sketch=0;html=1;shape=mxgraph.networks.server;vsicon=server;fillColor=#dae8fc;strokeColor=#6c8ebf;' + ICON, w: 56, h: 72, value: 'Server' },
      { k: 'pc', label: 'Workstation', style: 'sketch=0;html=1;shape=mxgraph.networks.pc;vsicon=pc;fillColor=#dae8fc;strokeColor=#6c8ebf;' + ICON, w: 72, h: 60, value: 'Host' },
      { k: 'router', label: 'Router', style: 'sketch=0;html=1;shape=mxgraph.networks.router;vsicon=router;fillColor=#d5e8d4;strokeColor=#82b366;' + ICON, w: 70, h: 54, value: 'Router' },
      { k: 'switch', label: 'Switch', style: 'sketch=0;html=1;shape=mxgraph.networks.switch;vsicon=switch;fillColor=#d5e8d4;strokeColor=#82b366;' + ICON, w: 78, h: 44, value: 'Switch' },
      { k: 'firewall', label: 'Firewall', style: 'sketch=0;html=1;shape=mxgraph.networks.firewall;vsicon=firewall;fillColor=#f8cecc;strokeColor=#b85450;' + ICON, w: 72, h: 54, value: 'Firewall' },
      { k: 'cloud', label: 'Internet', style: 'ellipse;shape=cloud;whiteSpace=wrap;html=1;fillColor=#f5f5f5;strokeColor=#666666;', w: 120, h: 80, value: 'Internet' },
      { k: 'db', label: 'Database', style: 'sketch=0;html=1;shape=cylinder3;boundedLbl=1;backgroundOutline=1;vsicon=database;fillColor=#dae8fc;strokeColor=#6c8ebf;', w: 64, h: 80, value: 'DB' },
      { k: 'wifi', label: 'Wireless AP', style: 'sketch=0;html=1;shape=mxgraph.networks.wireless_router;vsicon=wifi;fillColor=#d5e8d4;strokeColor=#82b366;' + ICON, w: 66, h: 54, value: 'AP' },
      { k: 'mobile', label: 'Mobile', style: 'sketch=0;html=1;shape=mxgraph.networks.mobile;vsicon=mobile;fillColor=#dae8fc;strokeColor=#6c8ebf;' + ICON, w: 42, h: 66, value: 'Mobile' },
      { k: 'user', label: 'User', style: 'shape=actor;whiteSpace=wrap;html=1;vsicon=user;fillColor=#dae8fc;strokeColor=#6c8ebf;' + '', w: 44, h: 66, value: 'User' },
      { k: 'storage', label: 'Storage', style: 'sketch=0;html=1;shape=mxgraph.networks.storage;vsicon=storage;fillColor=#dae8fc;strokeColor=#6c8ebf;' + ICON, w: 60, h: 68, value: 'Storage' },
    ] },
    { group: 'Attack path', items: [
      { k: 'attacker', label: 'Attacker', style: 'shape=actor;whiteSpace=wrap;html=1;vsicon=attacker;fillColor=#f8cecc;strokeColor=#b85450;', w: 44, h: 66, value: 'Attacker' },
      { k: 'target', label: 'Target', style: 'ellipse;whiteSpace=wrap;html=1;vsicon=target;fillColor=#f8cecc;strokeColor=#b85450;' + ICON, w: 60, h: 60, value: 'Target' },
      { k: 'exploit', label: 'Exploit', style: 'rhombus;whiteSpace=wrap;html=1;vsicon=exploit;fillColor=#ffe6cc;strokeColor=#d79b00;', w: 90, h: 70, value: 'Exploit' },
      { k: 'shell', label: 'Shell', style: 'rounded=1;whiteSpace=wrap;html=1;vsicon=shell;fillColor=#1a1a1a;fontColor=#4ec9b0;strokeColor=#4ec9b0;', w: 110, h: 54, value: 'Shell' },
      { k: 'cred', label: 'Credential', style: 'rounded=1;whiteSpace=wrap;html=1;vsicon=key;fillColor=#fff2cc;strokeColor=#d6b656;' + '', w: 54, h: 40, value: 'Creds' },
      { k: 'lock', label: 'Protected', style: 'rounded=1;whiteSpace=wrap;html=1;vsicon=lock;fillColor=#d5e8d4;strokeColor=#82b366;' + '', w: 50, h: 50, value: '' },
      { k: 'flag', label: 'Flag / Goal', style: 'rounded=0;whiteSpace=wrap;html=1;vsicon=flag;fillColor=#f8cecc;strokeColor=#b85450;' + '', w: 50, h: 50, value: 'root' },
    ] },
  ];
  const PALMAP = {}; PALETTE.forEach((g) => g.items.forEach((it) => (PALMAP[it.k] = it)));

  // ---------------------------------------------------------------------------
  // Glyph drawings for vsicon shapes (SVG, drawn centered in a 100x100 box).
  // Each returns a path/markup string using currentColor (set to strokeColor).
  // ---------------------------------------------------------------------------
  const GLYPHS = {
    server: 'M30 14h40v72H30z M30 30h40 M30 46h40 M30 62h40 M38 22h2 M38 38h2 M38 54h2',
    pc: 'M18 24h64v40H18z M22 28h56v32H22z M40 70h20 M32 78h36 M50 64v6',
    router: 'M16 44h68v26H16z M26 57h48 M34 36l-8 8 M34 44l-8-8 M74 32l8 8 M66 40l8-8',
    switch: 'M14 40h72v24H14z M26 52h12 M46 52h12 M66 52h8 M30 46l6 0 M30 58l6 0',
    firewall: 'M18 22h64v56H18z M18 38h64 M18 56h64 M38 22v16 M58 38v18 M30 56v22 M50 56v22 M70 56v22',
    internet: 'M50 22a28 22 0 1 0 .1 0 M22 50h56 M50 22v56 M34 30q16 20 0 40 M66 30q-16 20 0 40',
    database: 'M28 30c0-6 44-6 44 0v40c0 6-44 6-44 0z M28 30c0 6 44 6 44 0 M30 50c0 5 40 5 40 0',
    wifi: 'M50 70a4 4 0 1 0 .1 0 M38 58a17 17 0 0 1 24 0 M30 50a28 28 0 0 1 40 0 M22 42a39 39 0 0 1 56 0',
    mobile: 'M34 16h32v68H34z M38 22h24v50H38z M44 78h12',
    storage: 'M26 24h48v52H26z M26 38h48 M26 52h48 M26 66h48 M60 31h4 M60 45h4 M60 59h4',
    user: 'M50 30a12 12 0 1 0 .1 0 M28 82c0-16 44-16 44 0',
    attacker: 'M50 30a12 12 0 1 0 .1 0 M28 82c0-16 44-16 44 0 M66 22l12-12 M70 22h8v8',
    target: 'M50 50a26 26 0 1 0 .1 0 M50 50a16 16 0 1 0 .1 0 M50 50a6 6 0 1 0 .1 0',
    exploit: 'M54 18l-22 34h16l-6 30 24-38h-16z',
    shell: 'M22 28h56v44H22z M30 40l10 8-10 8 M46 58h18',
    key: 'M38 50a12 12 0 1 0 .1 0 M48 54h30 M70 54v10 M78 54v8',
    lock: 'M34 48h32v30H34z M40 48v-8a10 10 0 0 1 20 0v8 M50 60v8',
    flag: 'M34 18v64 M34 20h34l-8 12 8 12H34',
  };
  function glyphSVG(name, box, color) {
    const d = GLYPHS[name];
    if (!d) return '';
    // scale the 100x100 glyph into the shape box (contain, 78%)
    const s = Math.min(box.w, box.h) * 0.78 / 100;
    const gx = box.x + box.w / 2 - 50 * s, gy = box.y + box.h / 2 - 50 * s;
    return `<g transform="translate(${gx} ${gy}) scale(${s})" fill="none" stroke="${escAttr(color)}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></g>`;
  }

  // ---------------------------------------------------------------------------
  // Document model
  //   tab.diagram = { pages:[page], active }
  //   page = { id, name, cells:[cell], view:{tx,ty,s}, undo:[], redo:[] }
  //   cell = { id, edge, value, style, x,y,w,h, source,target, points,
  //            sx,sy,tx2,ty2 (floating end points), parent }
  // ---------------------------------------------------------------------------
  let cur = null;     // active diagram tab
  let dragGhost = null;

  function page() { return cur && cur.diagram.pages[cur.diagram.active]; }
  function cells() { return page().cells; }
  function cellById(id) { return cells().find((c) => c.id === id); }
  function vertices() { return cells().filter((c) => !c.edge); }

  // ---------- mxGraph XML parsing ----------
  async function inflateRaw(b64) {
    const bin = atob(b64.trim());
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Response(new Blob([bytes]).stream().pipeThrough(ds));
    const text = await stream.text();
    return decodeURIComponent(text);
  }
  async function modelXmlFromDiagram(diagEl) {
    const inner = diagEl.querySelector('mxGraphModel');
    if (inner) return inner;
    const txt = (diagEl.textContent || '').trim();
    if (!txt) return null;
    const xml = await inflateRaw(txt);
    return new DOMParser().parseFromString(xml, 'text/xml').querySelector('mxGraphModel');
  }
  function geomOf(cellEl) {
    const g = cellEl.querySelector(':scope > mxGeometry');
    return g;
  }
  function parseModel(modelEl, meta) {
    if (modelEl) {
      ['dx', 'dy', 'gridSize', 'pageWidth', 'pageHeight', 'background'].forEach((a) => {
        const v = modelEl.getAttribute(a); if (v != null) meta[a] = v;
      });
    }
    const out = [];
    const cellEls = modelEl ? [...modelEl.querySelectorAll('root > mxCell'), ...modelEl.querySelectorAll('root > object')] : [];
    modelEl && modelEl.querySelectorAll('root > *').forEach((el) => {
      const isObj = el.tagName === 'object' || el.tagName === 'UserObject';
      const cellEl = isObj ? el.querySelector(':scope > mxCell') : el;
      if (!cellEl || cellEl.tagName !== 'mxCell') return;
      const id = el.getAttribute('id') || cellEl.getAttribute('id');
      if (id === '0' || id === '1') return;
      const edge = cellEl.getAttribute('edge') === '1';
      const vertex = cellEl.getAttribute('vertex') === '1';
      if (!edge && !vertex) return;
      const c = {
        id, edge,
        value: (isObj ? (el.getAttribute('label') || '') : (cellEl.getAttribute('value') || '')),
        style: cellEl.getAttribute('style') || '',
        parent: cellEl.getAttribute('parent') || '1',
        source: cellEl.getAttribute('source') || null,
        target: cellEl.getAttribute('target') || null,
        points: [], x: 0, y: 0, w: SHAPE_W, h: SHAPE_H,
      };
      const g = geomOf(cellEl);
      if (g) {
        c.x = parseFloat(g.getAttribute('x')) || 0;
        c.y = parseFloat(g.getAttribute('y')) || 0;
        c.w = parseFloat(g.getAttribute('width')) || (edge ? 0 : SHAPE_W);
        c.h = parseFloat(g.getAttribute('height')) || (edge ? 0 : SHAPE_H);
        const arr = g.querySelector(':scope > Array[as="points"]');
        if (arr) arr.querySelectorAll('mxPoint').forEach((p) => c.points.push({ x: +p.getAttribute('x'), y: +p.getAttribute('y') }));
        const sp = g.querySelector(':scope > mxPoint[as="sourcePoint"]');
        const tp = g.querySelector(':scope > mxPoint[as="targetPoint"]');
        if (sp) { c.sx = +sp.getAttribute('x'); c.sy = +sp.getAttribute('y'); }
        if (tp) { c.tx2 = +tp.getAttribute('x'); c.ty2 = +tp.getAttribute('y'); }
      }
      out.push(c);
    });
    return out;
  }
  async function parseDrawio(text) {
    const doc = new DOMParser().parseFromString(text, 'text/xml');
    if (doc.querySelector('parsererror')) throw new Error('invalid XML');
    let diagEls = [...doc.querySelectorAll('mxfile > diagram')];
    const pages = [];
    if (!diagEls.length) {
      // bare <mxGraphModel> file
      const model = doc.querySelector('mxGraphModel');
      if (!model) throw new Error('not a drawio file');
      const meta = {};
      pages.push({ id: uid(), name: 'Page-1', meta, cells: parseModel(model, meta), view: { tx: 40, ty: 40, s: 1 }, undo: [], redo: [] });
    } else {
      for (let i = 0; i < diagEls.length; i++) {
        const d = diagEls[i];
        const model = await modelXmlFromDiagram(d);
        const meta = {};
        pages.push({
          id: d.getAttribute('id') || uid(), name: d.getAttribute('name') || ('Page-' + (i + 1)),
          meta, cells: parseModel(model, meta), view: { tx: 40, ty: 40, s: 1 }, undo: [], redo: [],
        });
      }
    }
    return pages;
  }

  // ---------- serialization (uncompressed, draw.io-compatible) ----------
  function serializeGeom(c) {
    if (c.edge) {
      let s = '<mxGeometry relative="1" as="geometry">';
      if (c.sx != null) s += `<mxPoint x="${c.sx}" y="${c.sy}" as="sourcePoint" />`;
      if (c.tx2 != null) s += `<mxPoint x="${c.tx2}" y="${c.ty2}" as="targetPoint" />`;
      if (c.points && c.points.length) {
        s += '<Array as="points">' + c.points.map((p) => `<mxPoint x="${p.x}" y="${p.y}" />`).join('') + '</Array>';
      }
      return s + '</mxGeometry>';
    }
    return `<mxGeometry x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" as="geometry" />`;
  }
  function serializeCell(c) {
    const attrs = [`id="${escAttr(c.id)}"`];
    attrs.push(`value="${escAttr(c.value || '')}"`);
    attrs.push(`style="${escAttr(c.style)}"`);
    if (c.edge) { attrs.push('edge="1"'); } else { attrs.push('vertex="1"'); }
    attrs.push(`parent="${escAttr(c.parent || '1')}"`);
    if (c.source) attrs.push(`source="${escAttr(c.source)}"`);
    if (c.target) attrs.push(`target="${escAttr(c.target)}"`);
    return `        <mxCell ${attrs.join(' ')}>\n          ${serializeGeom(c)}\n        </mxCell>`;
  }
  function serializePage(p) {
    const m = p.meta || {};
    const model = `<mxGraphModel dx="${m.dx || 800}" dy="${m.dy || 600}" grid="1" gridSize="${m.gridSize || GRID}" ` +
      `guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" ` +
      `pageWidth="${m.pageWidth || 850}" pageHeight="${m.pageHeight || 1100}" math="0" shadow="0">\n` +
      `      <root>\n        <mxCell id="0" />\n        <mxCell id="1" parent="0" />\n` +
      p.cells.map(serializeCell).join('\n') + (p.cells.length ? '\n' : '') +
      `      </root>\n    </mxGraphModel>`;
    return `  <diagram id="${escAttr(p.id)}" name="${escAttr(p.name)}">\n    ${model}\n  </diagram>`;
  }
  function serialize(tab) {
    const d = tab.diagram;
    return `<mxfile host="VSCrack" agent="VSCrack" version="21.0.0">\n` +
      d.pages.map(serializePage).join('\n') + `\n</mxfile>\n`;
  }
  function emptyDiagram() {
    return { pages: [{ id: uid(), name: 'Page-1', meta: {}, cells: [], view: { tx: 60, ty: 60, s: 1 }, undo: [], redo: [] }], active: 0 };
  }

  // ---------------------------------------------------------------------------
  // Geometry helpers
  // ---------------------------------------------------------------------------
  function centerOf(c) { return { x: c.x + c.w / 2, y: c.y + c.h / 2 }; }
  // Point on the border of rect c, on the ray from its center toward (px,py).
  function borderPoint(c, px, py) {
    const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
    let dx = px - cx, dy = py - cy;
    if (dx === 0 && dy === 0) return { x: cx, y: cy };
    const hw = c.w / 2, hh = c.h / 2;
    const sx = dx === 0 ? Infinity : hw / Math.abs(dx);
    const sy = dy === 0 ? Infinity : hh / Math.abs(dy);
    const t = Math.min(sx, sy);
    return { x: cx + dx * t, y: cy + dy * t };
  }
  // Endpoints of an edge, resolving floating source/target to their shapes.
  function edgeEnds(e) {
    const s = e.source && cellById(e.source);
    const t = e.target && cellById(e.target);
    const sc = s ? centerOf(s) : { x: e.sx, y: e.sy };
    const tc = t ? centerOf(t) : { x: e.tx2, y: e.ty2 };
    const a = s ? borderPoint(s, tc.x, tc.y) : { x: e.sx, y: e.sy };
    const b = t ? borderPoint(t, sc.x, sc.y) : { x: e.tx2, y: e.ty2 };
    return { a, b };
  }
  function orthoPath(a, b) {
    // simple draw.io-like orthogonal: leave horizontally if wider, else vertically
    const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
    if (dx < 2 || dy < 2) return [a, b];
    if (dx >= dy) { const mx = (a.x + b.x) / 2; return [a, { x: mx, y: a.y }, { x: mx, y: b.y }, b]; }
    const my = (a.y + b.y) / 2; return [a, { x: a.x, y: my }, { x: b.x, y: my }, b];
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------
  let selection = new Set();   // cell ids
  let svg, wrap;

  function worldFromEvent(ev) {
    const r = wrap.getBoundingClientRect();
    const v = page().view;
    return { x: (ev.clientX - r.left - v.tx) / v.s, y: (ev.clientY - r.top - v.ty) / v.s };
  }

  function vertexBody(c, st) {
    const { x, y, w, h } = c;
    const fill = st.fillColor && st.fillColor !== 'none' ? st.fillColor : (st.fillColor === 'none' ? 'none' : '#1e1e1e');
    const stroke = st.strokeColor && st.strokeColor !== 'none' ? st.strokeColor : '#cccccc';
    const sw = st.strokeWidth || 1.4;
    const dash = st.dashed === '1' ? ' stroke-dasharray="6 4"' : '';
    const op = st.opacity != null ? ` opacity="${(+st.opacity) / 100}"` : '';
    const common = `fill="${escAttr(fill)}" stroke="${escAttr(stroke)}" stroke-width="${sw}"${dash}${op}`;
    const shape = st.shape || (st.ellipse != null ? 'ellipse' : st.rhombus != null ? 'rhombus' : st.triangle != null ? 'triangle' : st.text != null ? 'text' : 'rect');
    let body = '';
    if (st.text != null) body = '';
    else if (shape === 'ellipse' && st.cloud == null && st['shape'] !== 'cloud') {
      if (st.shape === 'cloud') body = cloudPath(c, common);
      else body = `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" ${common}/>`;
    }
    else if (st.shape === 'cloud') body = cloudPath(c, common);
    else if (shape === 'rhombus') body = `<polygon points="${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}" ${common}/>`;
    else if (shape === 'triangle') body = `<polygon points="${x},${y} ${x + w},${y + h / 2} ${x},${y + h}" ${common}/>`;
    else if (shape === 'hexagon') { const q = w * 0.25; body = `<polygon points="${x + q},${y} ${x + w - q},${y} ${x + w},${y + h / 2} ${x + w - q},${y + h} ${x + q},${y + h} ${x},${y + h / 2}" ${common}/>`; }
    else if (shape === 'parallelogram') { const q = w * 0.2; body = `<polygon points="${x + q},${y} ${x + w},${y} ${x + w - q},${y + h} ${x},${y + h}" ${common}/>`; }
    else if (shape === 'step') { const q = h * 0.5; body = `<polygon points="${x},${y} ${x + w - q},${y} ${x + w},${y + h / 2} ${x + w - q},${y + h} ${x},${y + h} ${x + q},${y + h / 2}" ${common}/>`; }
    else if (shape === 'process') body = `<rect x="${x}" y="${y}" width="${w}" height="${h}" ${common}/><line x1="${x + 8}" y1="${y}" x2="${x + 8}" y2="${y + h}" stroke="${escAttr(stroke)}" stroke-width="${sw}"/><line x1="${x + w - 8}" y1="${y}" x2="${x + w - 8}" y2="${y + h}" stroke="${escAttr(stroke)}" stroke-width="${sw}"/>`;
    else if (shape === 'note') { const q = 16; body = `<polygon points="${x},${y} ${x + w - q},${y} ${x + w},${y + q} ${x + w},${y + h} ${x},${y + h}" ${common}/><polyline points="${x + w - q},${y} ${x + w - q},${y + q} ${x + w},${y + q}" fill="none" stroke="${escAttr(stroke)}" stroke-width="${sw}"/>`; }
    else if (shape === 'card') { const q = 16; body = `<polygon points="${x + q},${y} ${x + w},${y} ${x + w},${y + h} ${x},${y + h} ${x},${y + q}" ${common}/>`; }
    else if (shape === 'document') { body = `<path d="M${x} ${y} H${x + w} V${y + h - 10} Q${x + w * 0.75} ${y + h - 24} ${x + w / 2} ${y + h - 10} T${x} ${y + h - 10} Z" ${common}/>`; }
    else if (shape === 'actor') { const cxp = x + w / 2, r = w * 0.22; body = `<path d="M${cxp} ${y + r * 2} a${r} ${r} 0 1 1 0.01 0 Z M${x + w * 0.1} ${y + h} q0 -${h * 0.4} ${w * 0.4} -${h * 0.4} q${w * 0.4} 0 ${w * 0.4} ${h * 0.4}" ${common}/>`; }
    else if (shape === 'cylinder3' || shape === 'cylinder') { const ry = Math.min(h * 0.14, 14); body = `<path d="M${x} ${y + ry} a${w / 2} ${ry} 0 0 1 ${w} 0 v${h - 2 * ry} a${w / 2} ${ry} 0 0 1 -${w} 0 Z" ${common}/><path d="M${x} ${y + ry} a${w / 2} ${ry} 0 0 0 ${w} 0" fill="none" stroke="${escAttr(stroke)}" stroke-width="${sw}"/>`; }
    else { // rect / rounded
      const r = (st.rounded === '1') ? (st.arcSize ? Math.min(w, h) * (+st.arcSize) / 100 : 10) : 0;
      body = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" ry="${r}" ${common}/>`;
    }
    // glyph
    if (st.vsicon) { const hasLbl = (c.value && c.value !== ''); const gb = hasLbl ? { x: c.x, y: c.y + c.h * 0.04, w: c.w, h: c.h * 0.6 } : c; body += glyphSVG(st.vsicon, gb, stroke); }
    return body;
  }
  function cloudPath(c, common) {
    const { x, y, w, h } = c;
    const d = `M${x + w * 0.25} ${y + h * 0.75} a${w * 0.14} ${h * 0.2} 0 0 1 ${-w * 0.02} ${-h * 0.4}` +
      ` a${w * 0.18} ${h * 0.25} 0 0 1 ${w * 0.26} ${-h * 0.18} a${w * 0.2} ${h * 0.28} 0 0 1 ${w * 0.38} ${h * 0.02}` +
      ` a${w * 0.16} ${h * 0.22} 0 0 1 ${w * 0.12} ${h * 0.34} a${w * 0.14} ${h * 0.2} 0 0 1 ${-w * 0.08} ${h * 0.2} Z`;
    return `<path d="${d}" ${common}/>`;
  }
  // Readable label color when none is set: dark text on light fills, light on dark/none.
  function autoFont(fill) {
    if (!fill || fill === 'none') return '#f0f0f0';
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(fill.trim());
    if (!m) return '#f0f0f0';
    let h = m[1]; if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.55 ? '#000000' : '#f0f0f0';
  }
  function labelFO(c, st) {
    if (!c.value && c.value !== '0') return '';
    const below = st.verticalLabelPosition === 'bottom';   // imported draw.io icon labels
    const iconInside = !!st.vsicon && !below;               // our icon shapes: label inside, under the glyph
    const fx = c.x, fw = c.w;
    let fy = c.y, fh = c.h;
    if (below) { fy = c.y + c.h + 2; fh = 28; }
    else if (iconInside) { fy = c.y + c.h * 0.6; fh = c.h * 0.4; }
    const color = st.fontColor || autoFont(st.fillColor);
    const fs = st.fontSize || 12;
    const align = st.align || 'center';
    const valign = (below || iconInside) ? 'flex-start' : (st.verticalAlign === 'top' ? 'flex-start' : st.verticalAlign === 'bottom' ? 'flex-end' : 'center');
    const just = align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center';
    const bold = (st.fontStyle && (+st.fontStyle & 1)) ? 'font-weight:600;' : '';
    const ital = (st.fontStyle && (+st.fontStyle & 2)) ? 'font-style:italic;' : '';
    const txt = esc(String(c.value)).replace(/\n/g, '<br>');
    return `<foreignObject class="dg-label-fo" x="${fx}" y="${fy}" width="${fw}" height="${fh}"><div xmlns="http://www.w3.org/1999/xhtml" style="align-items:${valign};justify-content:${just};text-align:${align};color:${escAttr(color)};font-size:${fs}px;${bold}${ital}">${txt}</div></foreignObject>`;
  }

  function edgeMarkup(e, st) {
    const { a, b } = edgeEnds(e);
    if (!a || !b || a.x == null || b.x == null) return '';
    const stroke = st.strokeColor && st.strokeColor !== 'none' ? st.strokeColor : '#cccccc';
    const sw = st.strokeWidth || 1.4;
    const dash = st.dashed === '1' ? ' stroke-dasharray="6 4"' : '';
    let pts;
    if (e.points && e.points.length) pts = [a, ...e.points, b];
    else if (st.edgeStyle === 'orthogonalEdgeStyle' || st.edgeStyle === 'elbowEdgeStyle') pts = orthoPath(a, b);
    else pts = [a, b];
    const curved = st.curved === '1' && pts.length > 2;
    let dpath;
    if (curved) {
      dpath = `M${pts[0].x} ${pts[0].y}`;
      for (let i = 1; i < pts.length - 1; i++) dpath += ` Q${pts[i].x} ${pts[i].y} ${(pts[i].x + pts[i + 1].x) / 2} ${(pts[i].y + pts[i + 1].y) / 2}`;
      dpath += ` L${pts[pts.length - 1].x} ${pts[pts.length - 1].y}`;
    } else {
      dpath = 'M' + pts.map((p) => `${p.x} ${p.y}`).join(' L');
    }
    const endArrow = st.endArrow === undefined ? 'classic' : st.endArrow;
    const startArrow = st.startArrow || 'none';
    const arrows = arrowMarkup(pts[pts.length - 2], pts[pts.length - 1], endArrow, stroke, sw) +
      arrowMarkup(pts[1], pts[0], startArrow, stroke, sw);
    const label = (e.value || e.value === '0') ? edgeLabel(e, pts, st) : '';
    return `<path class="dg-edge-hit" d="${dpath}"/><path d="${dpath}" fill="none" stroke="${escAttr(stroke)}" stroke-width="${sw}"${dash} stroke-linejoin="round"/>${arrows}${label}`;
  }
  function arrowMarkup(from, to, type, color, sw) {
    if (!type || type === 'none' || !from || !to) return '';
    const ang = Math.atan2(to.y - from.y, to.x - from.x);
    const L = 12 + sw * 2, Wd = 5 + sw;
    const bx = to.x - Math.cos(ang) * L, by = to.y - Math.sin(ang) * L;
    const nx = Math.cos(ang + Math.PI / 2), ny = Math.sin(ang + Math.PI / 2);
    const p1 = `${bx + nx * Wd} ${by + ny * Wd}`, p2 = `${bx - nx * Wd} ${by - ny * Wd}`;
    if (type === 'open' || type === 'openThin') return `<polyline points="${p1} ${to.x} ${to.y} ${p2}" fill="none" stroke="${escAttr(color)}" stroke-width="${sw}"/>`;
    if (type === 'oval') return `<circle cx="${to.x}" cy="${to.y}" r="${Wd}" fill="${escAttr(color)}"/>`;
    if (type === 'diamond' || type === 'diamondThin') { const tx = to.x - Math.cos(ang) * L * 2; const mx = (to.x + tx) / 2, my = (to.y + (to.y - Math.sin(ang) * L * 2)) / 2; return `<polygon points="${to.x} ${to.y} ${bx + nx * Wd} ${by + ny * Wd} ${tx} ${to.y - Math.sin(ang) * L * 2} ${bx - nx * Wd} ${by - ny * Wd}" fill="${escAttr(color)}"/>`; }
    return `<polygon points="${to.x} ${to.y} ${p1} ${p2}" fill="${escAttr(color)}" stroke="${escAttr(color)}" stroke-width="${sw}"/>`;
  }
  function edgeLabel(e, pts, st) {
    const mid = pts[Math.floor(pts.length / 2) - (pts.length % 2 ? 0 : 1)] || pts[0];
    let mx, my;
    if (pts.length % 2) { mx = pts[(pts.length - 1) / 2].x; my = pts[(pts.length - 1) / 2].y; }
    else { const i = pts.length / 2; mx = (pts[i - 1].x + pts[i].x) / 2; my = (pts[i - 1].y + pts[i].y) / 2; }
    const color = st.fontColor || '#d4d4d4';
    const fs = st.fontSize || 11;
    const txt = esc(String(e.value));
    const wd = Math.max(30, txt.length * fs * 0.62 + 10);
    return `<foreignObject x="${mx - wd / 2}" y="${my - 11}" width="${wd}" height="22" class="dg-label-fo"><div xmlns="http://www.w3.org/1999/xhtml" style="align-items:center;justify-content:center;background:#0a0a0acc;color:${escAttr(color)};font-size:${fs}px;white-space:nowrap;padding:0 3px;">${txt}</div></foreignObject>`;
  }

  function render() {
    if (!cur || !page()) return;
    const v = page().view;
    const gtx = `translate(${v.tx} ${v.ty}) scale(${v.s})`;
    const hs = 7 / v.s;            // handle half-size in world units
    // grid
    const grid = `<defs><pattern id="dgGrid" width="${GRID}" height="${GRID}" patternUnits="userSpaceOnUse"><path d="M${GRID} 0 H0 V${GRID}" fill="none" stroke="#1b1f24" stroke-width="${1 / v.s}"/></pattern>` +
      `<pattern id="dgGrid10" width="${GRID * 10}" height="${GRID * 10}" patternUnits="userSpaceOnUse"><rect width="${GRID * 10}" height="${GRID * 10}" fill="url(#dgGrid)"/><path d="M${GRID * 10} 0 H0 V${GRID * 10}" fill="none" stroke="#262b31" stroke-width="${1 / v.s}"/></pattern></defs>`;
    const m = page().meta || {};
    const pw = +(m.pageWidth || 850), ph = +(m.pageHeight || 1100);
    const bg = `<rect x="-20000" y="-20000" width="40000" height="40000" fill="#0a0a0a"/>` +
      `<rect x="-20000" y="-20000" width="40000" height="40000" fill="url(#dgGrid10)"/>` +
      `<rect x="0" y="0" width="${pw}" height="${ph}" fill="#101215" stroke="#30363d" stroke-width="${1 / v.s}"/>`;
    let scene = '';
    // edges under vertices
    cells().forEach((c) => { if (c.edge) scene += `<g class="dg-cell" data-cell="${c.id}" data-kind="edge">${edgeMarkup(c, parseStyle(c.style))}</g>`; });
    cells().forEach((c) => {
      if (c.edge) return;
      const st = parseStyle(c.style);
      const ports = [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]].map(([fx, fy]) =>
        `<circle class="dg-port" data-port="${c.id}" data-px="${fx}" data-py="${fy}" cx="${c.x + fx * c.w}" cy="${c.y + fy * c.h}" r="${4.5 / v.s}" stroke-width="${1.4 / v.s}"/>`).join('');
      scene += `<g class="dg-cell dg-shape" data-cell="${c.id}" data-kind="vertex">${vertexBody(c, st)}${labelFO(c, st)}${ports}</g>`;
    });
    // selection overlay
    let ov = '';
    selection.forEach((id) => {
      const c = cellById(id); if (!c) return;
      if (c.edge) {
        const { a, b } = edgeEnds(c);
        if (a && b && a.x != null) ov += `<rect class="dg-ehandle" data-ehandle="source" data-cell="${id}" x="${a.x - hs}" y="${a.y - hs}" width="${hs * 2}" height="${hs * 2}"/>` +
          `<rect class="dg-ehandle" data-ehandle="target" data-cell="${id}" x="${b.x - hs}" y="${b.y - hs}" width="${hs * 2}" height="${hs * 2}"/>`;
      } else {
        ov += `<rect class="dg-selbox" x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" stroke-width="${1.4 / v.s}"/>`;
        const H = [['nw', 0, 0], ['n', .5, 0], ['ne', 1, 0], ['e', 1, .5], ['se', 1, 1], ['s', .5, 1], ['sw', 0, 1], ['w', 0, .5]];
        H.forEach(([d, fx, fy]) => { ov += `<rect class="dg-handle" data-handle="${d}" data-cell="${id}" x="${c.x + fx * c.w - hs}" y="${c.y + fy * c.h - hs}" width="${hs * 2}" height="${hs * 2}" stroke-width="${1.2 / v.s}"/>`; });
      }
    });
    svg.innerHTML = grid + `<g transform="${gtx}">${bg}${scene}<g class="dg-overlay">${ov}</g></g>`;
  }

  // ---------------------------------------------------------------------------
  // Mutations + undo
  // ---------------------------------------------------------------------------
  function snapshot() { return JSON.stringify(page().cells); }
  function pushUndo() { const p = page(); p.undo.push(snapshot()); if (p.undo.length > 100) p.undo.shift(); p.redo.length = 0; }
  function undo() { const p = page(); if (!p.undo.length) return; p.redo.push(snapshot()); p.cells = JSON.parse(p.undo.pop()); selection.clear(); markDirty(); render(); renderFormat(); }
  function redo() { const p = page(); if (!p.redo.length) return; p.undo.push(snapshot()); p.cells = JSON.parse(p.redo.pop()); selection.clear(); markDirty(); render(); renderFormat(); }

  let saveTimer = null;
  function markDirty() {
    if (!cur) return;
    if (!cur.dirty) { cur.dirty = true; buildTabs(); markActiveInTree(); }
    updateStatus();
    if (cur.path) { clearTimeout(saveTimer); saveTimer = setTimeout(() => save(cur, { auto: true }), 1200); }
  }

  function addCellFromPalette(item, wx, wy) {
    pushUndo();
    const c = { id: uid(), edge: false, value: item.value != null ? item.value : '', style: item.style,
      x: snap(wx - item.w / 2), y: snap(wy - item.h / 2), w: item.w, h: item.h, parent: '1', points: [] };
    cells().push(c); selection = new Set([c.id]); markDirty(); render(); renderFormat();
  }
  function deleteSelection() {
    if (!selection.size) return; pushUndo();
    const ids = selection;
    page().cells = cells().filter((c) => !ids.has(c.id) && !(c.edge && (ids.has(c.source) || ids.has(c.target))));
    selection = new Set(); markDirty(); render(); renderFormat();
  }
  function duplicateSelection() {
    if (!selection.size) return; pushUndo();
    const map = {}, nw = [];
    cells().forEach((c) => { if (selection.has(c.id) && !c.edge) { const n = JSON.parse(JSON.stringify(c)); n.id = uid(); n.x += 20; n.y += 20; map[c.id] = n.id; nw.push(n); } });
    cells().forEach((c) => { if (selection.has(c.id) && c.edge && map[c.source] && map[c.target]) { const n = JSON.parse(JSON.stringify(c)); n.id = uid(); n.source = map[c.source]; n.target = map[c.target]; nw.push(n); } });
    nw.forEach((n) => cells().push(n));
    selection = new Set(nw.map((n) => n.id)); markDirty(); render(); renderFormat();
  }
  function orderSelection(toFront) {
    if (!selection.size) return; pushUndo();
    const sel = cells().filter((c) => selection.has(c.id));
    const rest = cells().filter((c) => !selection.has(c.id));
    page().cells = toFront ? [...rest, ...sel] : [...sel, ...rest];
    markDirty(); render();
  }
  function applyStyleToSelection(fn) {
    if (!selection.size) return; pushUndo();
    cells().forEach((c) => { if (selection.has(c.id)) { const m = parseStyle(c.style); fn(m, c); c.style = styleStr(m); } });
    markDirty(); render(); renderFormat();
  }

  // ---------------------------------------------------------------------------
  // Pointer interaction
  // ---------------------------------------------------------------------------
  let gesture = null;
  let lastClick = { id: null, t: 0 };
  function onPointerDown(ev) {
    if (ev.button === 1 || spaceDown || wrap.classList.contains('pan')) { startPan(ev); return; }
    if (ev.button !== 0) return;
    const t = ev.target;
    const handle = t.closest('[data-handle]');
    const eh = t.closest('[data-ehandle]');
    const port = t.closest('[data-port]');
    const cellG = t.closest('[data-cell]');
    const w0 = worldFromEvent(ev);
    if (handle) { startResize(ev, handle.dataset.cell, handle.dataset.handle, w0); return; }
    if (eh) { startEdgeEnd(ev, eh.dataset.cell, eh.dataset.ehandle, w0); return; }
    if (port) { startLink(ev, port.dataset.port, +port.dataset.px, +port.dataset.py, w0); return; }
    if (cellG) {
      const id = cellG.dataset.cell;
      const now = Date.now();
      if (lastClick.id === id && now - lastClick.t < 350) { ev.preventDefault(); lastClick = { id: null, t: 0 }; editLabel(cellById(id)); return; }
      lastClick = { id, t: now };
      if (ev.shiftKey) { if (selection.has(id)) selection.delete(id); else selection.add(id); }
      else if (!selection.has(id)) selection = new Set([id]);
      renderFormat();
      if (cellG.dataset.kind === 'vertex') startMove(ev, w0);
      else render();
      return;
    }
    // empty canvas → rubber band
    if (!ev.shiftKey) selection = new Set();
    startRubber(ev, w0); renderFormat();
  }

  function startPan(ev) {
    wrap.classList.add('panning');
    const v = page().view, sx = ev.clientX, sy = ev.clientY, tx0 = v.tx, ty0 = v.ty;
    gesture = { move(e) { v.tx = tx0 + (e.clientX - sx); v.ty = ty0 + (e.clientY - sy); render(); }, up() { wrap.classList.remove('panning'); } };
    capture();
  }
  function startMove(ev, w0) {
    const orig = {}; cells().forEach((c) => { if (selection.has(c.id) && !c.edge) orig[c.id] = { x: c.x, y: c.y }; });
    let moved = false;
    gesture = {
      move(e) { const w = worldFromEvent(e); const dx = w.x - w0.x, dy = w.y - w0.y; if (!moved) { pushUndo(); moved = true; } for (const id in orig) { const c = cellById(id); c.x = snap(orig[id].x + dx); c.y = snap(orig[id].y + dy); } render(); },
      up() { if (moved) markDirty(); },
    };
    capture();
  }
  function startResize(ev, id, dir, w0) {
    const c = cellById(id); const o = { x: c.x, y: c.y, w: c.w, h: c.h }; let did = false;
    gesture = {
      move(e) { const w = worldFromEvent(e); if (!did) { pushUndo(); did = true; }
        let nx = o.x, ny = o.y, nw = o.w, nh = o.h;
        if (dir.includes('e')) nw = Math.max(20, snap(w.x - o.x));
        if (dir.includes('s')) nh = Math.max(20, snap(w.y - o.y));
        if (dir.includes('w')) { const r = o.x + o.w; nx = snap(w.x); nw = Math.max(20, r - nx); }
        if (dir.includes('n')) { const b = o.y + o.h; ny = snap(w.y); nh = Math.max(20, b - ny); }
        c.x = nx; c.y = ny; c.w = nw; c.h = nh; render(); },
      up() { if (did) { markDirty(); renderFormat(); } },
    };
    capture();
  }
  function startEdgeEnd(ev, id, which, w0) {
    const e = cellById(id); let did = false;
    gesture = {
      move( me) { const w = worldFromEvent(me); if (!did) { pushUndo(); did = true; }
        const over = vertexAt(w.x, w.y);
        if (which === 'source') { if (over) { e.source = over.id; e.sx = e.sy = null; } else { e.source = null; e.sx = snap(w.x); e.sy = snap(w.y); } }
        else { if (over) { e.target = over.id; e.tx2 = e.ty2 = null; } else { e.target = null; e.tx2 = snap(w.x); e.ty2 = snap(w.y); } }
        render(); highlightVertex(over); },
      up() { highlightVertex(null); if (did) markDirty(); },
    };
    capture();
  }
  function startLink(ev, srcId, px, py, w0) {
    const src = cellById(srcId);
    const sp = { x: src.x + px * src.w, y: src.y + py * src.h };
    gesture = {
      move(me) { const w = worldFromEvent(me); const over = vertexAt(w.x, w.y);
        render();
        const ln = `<path class="dg-linkline" d="M${sp.x} ${sp.y} L${w.x} ${w.y}" stroke-width="${1.5 / page().view.s}"/>`;
        svg.querySelector('g[transform]').insertAdjacentHTML('beforeend', ln);
        highlightVertex(over && over.id !== srcId ? over : null); },
      up(me) { highlightVertex(null); const w = worldFromEvent(me); const over = vertexAt(w.x, w.y);
        if (over && over.id !== srcId) { pushUndo();
          const e = { id: uid(), edge: true, value: '', style: 'edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=classic;', source: srcId, target: over.id, parent: '1', points: [] };
          cells().push(e); selection = new Set([e.id]); markDirty(); renderFormat();
        }
        render(); },
    };
    capture();
  }
  function startRubber(ev, w0) {
    const base = new Set(selection);
    gesture = {
      move(e) { const w = worldFromEvent(e); const r = { x: Math.min(w0.x, w.x), y: Math.min(w0.y, w.y), w: Math.abs(w.x - w0.x), h: Math.abs(w.y - w0.y) };
        selection = new Set(base);
        vertices().forEach((c) => { if (c.x < r.x + r.w && c.x + c.w > r.x && c.y < r.y + r.h && c.y + c.h > r.y) selection.add(c.id); });
        render();
        const v = page().view;
        svg.querySelector('g[transform]').insertAdjacentHTML('beforeend', `<rect class="dg-rubber" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" stroke-width="${1 / v.s}"/>`); },
      up() { renderFormat(); },
    };
    capture();
  }
  function vertexAt(x, y) {
    const vs = vertices();
    for (let i = vs.length - 1; i >= 0; i--) { const c = vs[i]; if (x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h) return c; }
    return null;
  }
  function highlightVertex(c) {
    const old = svg.querySelector('.dg-hover-outline'); if (old) old.remove();
    if (!c) return;
    const v = page().view;
    svg.querySelector('g[transform]').insertAdjacentHTML('beforeend', `<rect class="dg-hover-outline" x="${c.x - 2}" y="${c.y - 2}" width="${c.w + 4}" height="${c.h + 4}" stroke-width="${2 / v.s}"/>`);
  }
  function capture() {
    const mv = (e) => gesture && gesture.move && gesture.move(e);
    const up = (e) => { if (gesture && gesture.up) gesture.up(e); gesture = null; window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); render(); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  }

  // double-click → edit label (or add a vertex on empty space is not done; dbl on edge adds label)
  function onDblClick(ev) {
    const cellG = ev.target.closest('[data-cell]');
    if (!cellG) return;
    editLabel(cellById(cellG.dataset.cell));
  }
  function editLabel(c) {
    if (!c) return;
    const v = page().view, r = wrap.getBoundingClientRect();
    const ta = document.createElement('textarea'); ta.className = 'dg-edit-ta';
    let bx, by, bw, bh;
    if (c.edge) { const { a, b } = edgeEnds(c); bx = (a.x + b.x) / 2 - 50; by = (a.y + b.y) / 2 - 14; bw = 100; bh = 28; }
    else { bx = c.x; by = c.y; bw = c.w; bh = c.h; }
    ta.style.left = (bx * v.s + v.tx) + 'px'; ta.style.top = (by * v.s + v.ty) + 'px';
    ta.style.width = (bw * v.s) + 'px'; ta.style.height = (bh * v.s) + 'px';
    ta.style.fontSize = ((parseStyle(c.style).fontSize || 12) * v.s) + 'px';
    ta.value = c.value || '';
    wrap.appendChild(ta);
    const openedAt = Date.now();
    setTimeout(() => { ta.focus(); try { ta.select(); } catch (_) {} }, 0);
    let committed = false;
    const commit = () => { if (committed) return; committed = true; const nv = ta.value; ta.remove(); if (nv !== c.value) { pushUndo(); c.value = nv; markDirty(); } render(); };
    ta.addEventListener('blur', () => { if (Date.now() - openedAt < 150) { setTimeout(() => ta.focus(), 0); return; } commit(); });
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ta.blur(); } if (e.key === 'Escape') { ta.value = c.value || ''; ta.blur(); } e.stopPropagation(); });
  }

  function onWheel(ev) {
    if (!ev.ctrlKey && !ev.metaKey) { // pan with wheel (Shift = horizontal)
      const v = page().view;
      if (ev.shiftKey) { v.tx -= (ev.deltaX || ev.deltaY); }
      else { v.tx -= ev.deltaX; v.ty -= ev.deltaY; }
      render(); ev.preventDefault(); return;
    }
    ev.preventDefault();
    const v = page().view; const r = wrap.getBoundingClientRect();
    const mx = ev.clientX - r.left, my = ev.clientY - r.top;
    const wx = (mx - v.tx) / v.s, wy = (my - v.ty) / v.s;
    const ns = clamp(v.s * (ev.deltaY < 0 ? 1.12 : 1 / 1.12), 0.15, 5);
    v.tx = mx - wx * ns; v.ty = my - wy * ns; v.s = ns; render(); updateZoomLabel();
  }
  function zoomBy(f) { const v = page().view; const r = wrap.getBoundingClientRect(); const cx = r.width / 2, cy = r.height / 2; const wx = (cx - v.tx) / v.s, wy = (cy - v.ty) / v.s; v.s = clamp(v.s * f, 0.15, 5); v.tx = cx - wx * v.s; v.ty = cy - wy * v.s; render(); updateZoomLabel(); }
  function zoomReset() { page().view = { tx: 60, ty: 60, s: 1 }; render(); updateZoomLabel(); }
  function fitView() {
    const vs = cells(); if (!vs.length) return zoomReset();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    vertices().forEach((c) => { x0 = Math.min(x0, c.x); y0 = Math.min(y0, c.y); x1 = Math.max(x1, c.x + c.w); y1 = Math.max(y1, c.y + c.h); });
    if (x0 === Infinity) return zoomReset();
    const r = wrap.getBoundingClientRect(); const pad = 50;
    const s = clamp(Math.min((r.width - pad * 2) / (x1 - x0), (r.height - pad * 2) / (y1 - y0)), 0.15, 2);
    const v = page().view; v.s = s; v.tx = pad - x0 * s; v.ty = pad - y0 * s; render(); updateZoomLabel();
  }
  function updateZoomLabel() { const el = $('#dg-zoom'); if (el) el.textContent = Math.round(page().view.s * 100) + '%'; }

  // ---------------------------------------------------------------------------
  // Format / properties panel
  // ---------------------------------------------------------------------------
  function renderFormat() {
    const panel = $('#dg-format'); if (!panel) return;
    const sel = [...selection].map(cellById).filter(Boolean);
    if (!sel.length) { panel.innerHTML = diagramProps(); wireDiagramProps(); return; }
    const edges = sel.filter((c) => c.edge), verts = sel.filter((c) => !c.edge);
    const st = parseStyle(sel[0].style);
    const colorRow = (label, key, dflt) => {
      const val = st[key] && st[key] !== 'none' ? st[key] : dflt;
      const none = st[key] === 'none';
      return `<div class="dg-frow"><label>${label}</label><input type="color" data-sk="${key}" value="${/^#/.test(val) ? val : dflt}"${none ? ' disabled' : ''}/><span class="dg-swatch-none" data-none="${key}">${none ? 'none' : 'clear'}</span></div>`;
    };
    let html = `<div class="dg-fsec"><h4>Style</h4>`;
    if (verts.length) html += colorRow('Fill', 'fillColor', '#1e1e1e');
    html += colorRow('Line', 'strokeColor', '#cccccc');
    html += `<div class="dg-frow"><label>Width</label><input type="number" min="0.5" step="0.5" data-snum="strokeWidth" value="${st.strokeWidth || 1}"/></div>`;
    html += `<div class="dg-frow"><label>Style</label><span class="dg-chips"><span class="dg-chip${st.dashed === '1' ? ' on' : ''}" data-toggle="dashed">Dashed</span>`;
    if (verts.length) html += `<span class="dg-chip${st.rounded === '1' ? ' on' : ''}" data-toggle="rounded">Rounded</span>`;
    html += `</span></div>`;
    if (verts.length) html += `<div class="dg-frow"><label>Opacity</label><input type="number" min="0" max="100" step="5" data-snum="opacity" value="${st.opacity || 100}"/></div>`;
    html += `</div>`;
    if (edges.length) {
      html += `<div class="dg-fsec"><h4>Connector</h4>` +
        `<div class="dg-frow"><label>Line</label><select data-sset="edgeStyle"><option value="orthogonalEdgeStyle"${(st.edgeStyle || 'orthogonalEdgeStyle') === 'orthogonalEdgeStyle' ? ' selected' : ''}>Orthogonal</option><option value=""${!st.edgeStyle || st.edgeStyle === 'none' ? ' selected' : ''}>Straight</option><option value="__curved">Curved</option></select></div>` +
        `<div class="dg-frow"><label>Start</label><select data-sset="startArrow"><option value="none"${(st.startArrow || 'none') === 'none' ? ' selected' : ''}>None</option><option value="classic"${st.startArrow === 'classic' ? ' selected' : ''}>Arrow</option><option value="open"${st.startArrow === 'open' ? ' selected' : ''}>Open</option><option value="oval"${st.startArrow === 'oval' ? ' selected' : ''}>Circle</option><option value="diamond"${st.startArrow === 'diamond' ? ' selected' : ''}>Diamond</option></select></div>` +
        `<div class="dg-frow"><label>End</label><select data-sset="endArrow"><option value="classic"${(st.endArrow === undefined || st.endArrow === 'classic') ? ' selected' : ''}>Arrow</option><option value="none"${st.endArrow === 'none' ? ' selected' : ''}>None</option><option value="open"${st.endArrow === 'open' ? ' selected' : ''}>Open</option><option value="oval"${st.endArrow === 'oval' ? ' selected' : ''}>Circle</option><option value="diamond"${st.endArrow === 'diamond' ? ' selected' : ''}>Diamond</option></select></div>` +
        `</div>`;
    }
    // Text
    html += `<div class="dg-fsec"><h4>Text</h4>` +
      colorRow('Color', 'fontColor', '#f0f0f0') +
      `<div class="dg-frow"><label>Size</label><input type="number" min="6" step="1" data-snum="fontSize" value="${st.fontSize || 12}"/></div>` +
      `<div class="dg-frow"><label>Style</label><span class="dg-chips"><span class="dg-chip${(st.fontStyle & 1) ? ' on' : ''}" data-fstyle="1">B</span><span class="dg-chip${(st.fontStyle & 2) ? ' on' : ''}" data-fstyle="2">I</span></span></div>` +
      `<div class="dg-frow"><label>Align</label><span class="dg-chips"><span class="dg-chip${(st.align || 'center') === 'left' ? ' on' : ''}" data-align="left">L</span><span class="dg-chip${(st.align || 'center') === 'center' ? ' on' : ''}" data-align="center">C</span><span class="dg-chip${st.align === 'right' ? ' on' : ''}" data-align="right">R</span></span></div>` +
      `</div>`;
    if (verts.length === 1 && sel.length === 1) {
      const c = verts[0];
      html += `<div class="dg-fsec"><h4>Arrange</h4>` +
        `<div class="dg-frow"><label>Pos X</label><input type="number" data-geo="x" value="${c.x}"/><label style="flex:0 0 14px">Y</label><input type="number" data-geo="y" value="${c.y}"/></div>` +
        `<div class="dg-frow"><label>Size W</label><input type="number" data-geo="w" value="${c.w}"/><label style="flex:0 0 14px">H</label><input type="number" data-geo="h" value="${c.h}"/></div>` +
        `</div>`;
    }
    html += `<div class="dg-fsec"><div class="dg-fbtns"><span class="dg-fbtn" data-act="front">To Front</span><span class="dg-fbtn" data-act="back">To Back</span></div>` +
      `<div class="dg-fbtns" style="margin-top:5px"><span class="dg-fbtn" data-act="dup">Duplicate</span><span class="dg-fbtn" data-act="del">Delete</span></div></div>`;
    panel.innerHTML = html;
    wireFormat(panel);
  }
  function diagramProps() {
    const m = page().meta || {};
    return `<div class="dg-fsec"><h4>Diagram</h4>` +
      `<div class="dg-frow"><label>Page</label><input type="text" data-page-name value="${escAttr(page().name)}"/></div>` +
      `<div class="dg-frow"><label>Width</label><input type="number" data-meta="pageWidth" value="${m.pageWidth || 850}"/></div>` +
      `<div class="dg-frow"><label>Height</label><input type="number" data-meta="pageHeight" value="${m.pageHeight || 1100}"/></div>` +
      `</div><div class="dg-fempty">Drag a shape from the left, or click one to add it. Drag from a shape's edge dots to connect. Double-click to edit a label.</div>`;
  }
  function wireDiagramProps() {
    const panel = $('#dg-format');
    const nm = panel.querySelector('[data-page-name]'); if (nm) nm.addEventListener('change', () => { page().name = nm.value; markDirty(); renderPages(); });
    panel.querySelectorAll('[data-meta]').forEach((inp) => inp.addEventListener('change', () => { page().meta[inp.dataset.meta] = inp.value; markDirty(); render(); }));
  }
  function wireFormat(panel) {
    panel.querySelectorAll('input[data-sk]').forEach((inp) => inp.addEventListener('input', () => applyStyleToSelection((m) => setStyle(m, inp.dataset.sk, inp.value))));
    panel.querySelectorAll('[data-none]').forEach((el) => el.addEventListener('click', () => applyStyleToSelection((m) => setStyle(m, el.dataset.none, el.textContent === 'none' ? null : 'none'))));
    panel.querySelectorAll('[data-snum]').forEach((inp) => inp.addEventListener('change', () => applyStyleToSelection((m) => setStyle(m, inp.dataset.snum, inp.value))));
    panel.querySelectorAll('[data-toggle]').forEach((el) => el.addEventListener('click', () => applyStyleToSelection((m) => setStyle(m, el.dataset.toggle, m[el.dataset.toggle] === '1' ? '0' : '1'))));
    panel.querySelectorAll('[data-sset]').forEach((sel) => sel.addEventListener('change', () => applyStyleToSelection((m) => {
      const k = sel.dataset.sset, v = sel.value;
      if (k === 'edgeStyle') { if (v === '__curved') { setStyle(m, 'edgeStyle', 'orthogonalEdgeStyle'); setStyle(m, 'curved', '1'); } else { setStyle(m, 'curved', null); setStyle(m, 'edgeStyle', v || null); } }
      else setStyle(m, k, v);
    })));
    panel.querySelectorAll('[data-fstyle]').forEach((el) => el.addEventListener('click', () => applyStyleToSelection((m) => { const bit = +el.dataset.fstyle; const cur2 = +(m.fontStyle || 0); setStyle(m, 'fontStyle', String(cur2 ^ bit)); })));
    panel.querySelectorAll('[data-align]').forEach((el) => el.addEventListener('click', () => applyStyleToSelection((m) => setStyle(m, 'align', el.dataset.align))));
    panel.querySelectorAll('[data-geo]').forEach((inp) => inp.addEventListener('change', () => { const c = [...selection].map(cellById)[0]; if (!c) return; pushUndo(); c[inp.dataset.geo === 'w' ? 'w' : inp.dataset.geo === 'h' ? 'h' : inp.dataset.geo] = +inp.value; markDirty(); render(); }));
    panel.querySelectorAll('[data-act]').forEach((el) => el.addEventListener('click', () => { const a = el.dataset.act; if (a === 'front') orderSelection(true); else if (a === 'back') orderSelection(false); else if (a === 'dup') duplicateSelection(); else if (a === 'del') deleteSelection(); }));
  }

  // ---------------------------------------------------------------------------
  // Pages
  // ---------------------------------------------------------------------------
  function renderPages() {
    const bar = $('#dg-pagebar'); if (!bar) return;
    bar.innerHTML = '';
    cur.diagram.pages.forEach((p, i) => {
      const el = document.createElement('div'); el.className = 'dg-page' + (i === cur.diagram.active ? ' active' : '');
      el.textContent = p.name; el.title = p.name;
      el.addEventListener('click', () => { cur.diagram.active = i; selection = new Set(); render(); renderPages(); renderFormat(); updateZoomLabel(); });
      el.addEventListener('dblclick', async () => { const nv = await showModal('Rename Page', p.name, ''); if (nv && nv.trim()) { p.name = nv.trim(); markDirty(); renderPages(); } });
      bar.appendChild(el);
    });
    const add = document.createElement('div'); add.className = 'dg-page-add'; add.textContent = '+'; add.title = 'Add Page';
    add.addEventListener('click', () => { pushUndoNoop(); cur.diagram.pages.push({ id: uid(), name: 'Page-' + (cur.diagram.pages.length + 1), meta: {}, cells: [], view: { tx: 60, ty: 60, s: 1 }, undo: [], redo: [] }); cur.diagram.active = cur.diagram.pages.length - 1; selection = new Set(); markDirty(); render(); renderPages(); renderFormat(); });
    bar.appendChild(add);
  }
  function pushUndoNoop() {} // page add isn't on the per-page undo stack

  // ---------------------------------------------------------------------------
  // Toolbar
  // ---------------------------------------------------------------------------
  function buildToolbar() {
    const tb = $('#dg-toolbar'); if (!tb || tb._built) return; tb._built = true;
    const btn = (id, title, svgInner) => `<button class="dg-tb" id="${id}" title="${title}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${svgInner}</svg></button>`;
    tb.innerHTML =
      btn('dg-zoomout', 'Zoom Out', '<circle cx="11" cy="11" r="7"/><path d="M8 11h6M21 21l-4-4"/>') +
      `<span class="dg-zoom" id="dg-zoom">100%</span>` +
      btn('dg-zoomin', 'Zoom In', '<circle cx="11" cy="11" r="7"/><path d="M11 8v6M8 11h6M21 21l-4-4"/>') +
      btn('dg-fit', 'Fit Page', '<path d="M4 9V5a1 1 0 0 1 1-1h4M20 9V5a1 1 0 0 0-1-1h-4M4 15v4a1 1 0 0 0 1 1h4M20 15v4a1 1 0 0 1-1 1h-4"/>') +
      `<span class="dg-sep"></span>` +
      btn('dg-undo', 'Undo (Ctrl+Z)', '<path d="M9 7 4 12l5 5M4 12h11a5 5 0 0 1 0 10h-1"/>') +
      btn('dg-redo', 'Redo (Ctrl+Shift+Z)', '<path d="m15 7 5 5-5 5M20 12H9a5 5 0 0 0 0 10h1"/>') +
      `<span class="dg-sep"></span>` +
      btn('dg-del', 'Delete (Del)', '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>') +
      btn('dg-dup', 'Duplicate', '<rect x="9" y="9" width="11" height="11" rx="1"/><path d="M5 15V5a1 1 0 0 1 1-1h9"/>') +
      `<span class="dg-sep"></span>` +
      btn('dg-save', 'Save (Ctrl+S)', '<path d="M5 3h12l4 4v14H5zM8 3v6h8M8 21v-7h8v7"/>') +
      `<span class="dg-title" id="dg-title"></span>`;
    $('#dg-zoomout').onclick = () => zoomBy(1 / 1.2);
    $('#dg-zoomin').onclick = () => zoomBy(1.2);
    $('#dg-fit').onclick = fitView;
    $('#dg-undo').onclick = undo;
    $('#dg-redo').onclick = redo;
    $('#dg-del').onclick = deleteSelection;
    $('#dg-dup').onclick = duplicateSelection;
    $('#dg-save').onclick = () => save(cur);
  }

  // ---------------------------------------------------------------------------
  // Sidebar palette
  // ---------------------------------------------------------------------------
  function buildPalette() {
    const host = $('#dg-palette'); if (!host || host._built) return; host._built = true;
    PALETTE.forEach((g) => {
      const grp = document.createElement('div'); grp.className = 'dg-pgroup';
      const h = document.createElement('div'); h.className = 'dg-pgroup-h'; h.innerHTML = `<span class="twisty">▼</span><span>${esc(g.group)}</span>`;
      h.addEventListener('click', () => grp.classList.toggle('collapsed'));
      const grid = document.createElement('div'); grid.className = 'dg-pgrid';
      g.items.forEach((it) => {
        const el = document.createElement('div'); el.className = 'dg-pitem'; el.title = it.label; el.dataset.k = it.k;
        el.innerHTML = paletteThumb(it) + `<span>${esc(it.label)}</span>`;
        el.addEventListener('click', () => { // click → drop at viewport center
          if (!cur) { onShow(); }
          const r = wrap.getBoundingClientRect(); const w = worldFromEvent({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
          addCellFromPalette(it, w.x, w.y);
        });
        el.addEventListener('pointerdown', (e) => startPaletteDrag(e, it));
        grid.appendChild(el);
      });
      grp.appendChild(h); grp.appendChild(grid); host.appendChild(grp);
    });
    const search = $('#dg-shape-search');
    if (search) search.addEventListener('input', () => {
      const q = search.value.toLowerCase();
      $$('.dg-pgroup', host).forEach((grp) => {
        let any = false;
        $$('.dg-pitem', grp).forEach((it) => { const show = !q || it.title.toLowerCase().includes(q); it.style.display = show ? '' : 'none'; if (show) any = true; });
        grp.style.display = any ? '' : 'none';
        if (q) grp.classList.remove('collapsed');
      });
    });
  }
  function paletteThumb(it) {
    const tmp = { x: 8, y: 6, w: 54, h: (it.style.includes('verticalLabelPosition=bottom') ? 32 : 36), style: it.style, value: '' };
    const st = parseStyle(it.style);
    return `<svg viewBox="0 0 70 46">${vertexBody(tmp, st)}</svg>`;
  }
  function startPaletteDrag(ev, it) {
    ev.preventDefault();
    const ghost = document.createElement('div'); ghost.className = 'dg-pitem drag-ghost'; ghost.innerHTML = paletteThumb(it);
    document.body.appendChild(ghost);
    const move = (e) => { ghost.style.left = (e.clientX - 27) + 'px'; ghost.style.top = (e.clientY - 27) + 'px'; };
    move(ev);
    const up = (e) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); ghost.remove();
      const r = wrap.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
        if (!cur) onShow();
        const w = worldFromEvent(e); addCellFromPalette(it, w.x, w.y);
      }
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }

  // ---------------------------------------------------------------------------
  // Keyboard (Vim) map — called by keys.js when a diagram is the active editor.
  // All coordinate math stays here; keys.js owns the overlay/key dispatch.
  // ---------------------------------------------------------------------------
  function selVertices() { return vertices().filter((c) => selection.has(c.id)); }
  function primarySel() { const s = selVertices(); return s.length ? s[s.length - 1] : null; }

  // Move the selection to the nearest shape in a direction (spatial hjkl).
  function moveSelect(dir) {
    const from = primarySel(); const vs = vertices(); if (!vs.length) return;
    if (!from) { selection = new Set([vs[0].id]); render(); renderFormat(); ensureVisible(vs[0]); return; }
    const fc = centerOf(from);
    const vec = { h: [-1, 0], l: [1, 0], k: [0, -1], j: [0, 1] }[dir]; if (!vec) return;
    let best = null, bestScore = Infinity;
    vs.forEach((c) => {
      if (c.id === from.id) return;
      const cc = centerOf(c); const dx = cc.x - fc.x, dy = cc.y - fc.y;
      const along = dx * vec[0] + dy * vec[1];          // distance in travel direction
      if (along <= 1) return;                            // must be ahead
      const ortho = Math.abs(dx * vec[1] + dy * vec[0]); // sideways offset
      const score = along + ortho * 2;                   // prefer in-line, nearest
      if (score < bestScore) { bestScore = score; best = c; }
    });
    if (best) { selection = new Set([best.id]); render(); renderFormat(); ensureVisible(best); }
  }
  // Keep a cell in view by panning if it falls outside the viewport.
  function ensureVisible(c) {
    const v = page().view, r = wrap.getBoundingClientRect();
    const sx = c.x * v.s + v.tx, sy = c.y * v.s + v.ty, sw = c.w * v.s, sh = c.h * v.s;
    const pad = 40; let moved = false;
    if (sx < pad) { v.tx += pad - sx; moved = true; } else if (sx + sw > r.width - pad) { v.tx -= (sx + sw) - (r.width - pad); moved = true; }
    if (sy < pad) { v.ty += pad - sy; moved = true; } else if (sy + sh > r.height - pad) { v.ty -= (sy + sh) - (r.height - pad); moved = true; }
    if (moved) render();
  }
  function panView(dir) {
    const v = page().view; const step = 80;
    const vec = { h: [1, 0], l: [-1, 0], k: [0, 1], j: [0, -1] }[dir]; if (!vec) return;
    v.tx += vec[0] * step; v.ty += vec[1] * step; render();
  }
  function nudgeSelection(dir, big) {
    if (!selection.size) return; const vec = { h: [-1, 0], l: [1, 0], k: [0, -1], j: [0, 1] }[dir]; if (!vec) return;
    pushUndo(); const d = big ? GRID : 1;
    cells().forEach((c) => { if (selection.has(c.id) && !c.edge) { c.x += vec[0] * d; c.y += vec[1] * d; } });
    markDirty(); render();
  }
  function cycleSelect(back) {
    const vs = vertices(); if (!vs.length) return;
    const cur2 = primarySel(); let i = cur2 ? vs.indexOf(cur2) : -1;
    i = (i + (back ? -1 : 1) + vs.length) % vs.length;
    selection = new Set([vs[i].id]); render(); renderFormat(); ensureVisible(vs[i]);
  }
  function selectAll() { selection = new Set(cells().map((c) => c.id)); render(); renderFormat(); }
  function clearSel() { selection = new Set(); render(); renderFormat(); }
  function editSelected() { const c = selVertices()[0] || [...selection].map(cellById).find(Boolean); if (c) editLabel(c); }
  // Add a new rounded node connected from the selection, then edit its label.
  function addConnectedNode() {
    const src = primarySel();
    pushUndo();
    let nx, ny;
    if (src) { nx = src.x + src.w + 80; ny = src.y; }
    else { const v = page().view, r = wrap.getBoundingClientRect(); const w = { x: (r.width / 2 - v.tx) / v.s, y: (r.height / 2 - v.ty) / v.s }; nx = snap(w.x - 60); ny = snap(w.y - 25); }
    const n = { id: uid(), edge: false, value: '', style: 'rounded=1;whiteSpace=wrap;html=1;', x: snap(nx), y: snap(ny), w: 120, h: 50, parent: '1', points: [] };
    cells().push(n);
    if (src) cells().push({ id: uid(), edge: true, value: '', style: 'edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=classic;', source: src.id, target: n.id, parent: '1', points: [] });
    selection = new Set([n.id]); markDirty(); render(); renderFormat(); ensureVisible(n);
    setTimeout(() => editLabel(n), 20);
  }
  // Screen-space centers of every vertex, for keys.js to label in hint mode.
  function shapeHints() {
    const v = page().view, r = wrap.getBoundingClientRect();
    return vertices().map((c) => ({ id: c.id, x: r.left + c.x * v.s + v.tx + (c.w * v.s) / 2, y: r.top + c.y * v.s + v.ty + (c.h * v.s) / 2 }));
  }
  function selectShape(id) { if (cellById(id)) { selection = new Set([id]); render(); renderFormat(); ensureVisible(cellById(id)); } }
  function connectSelectionTo(id) {
    const src = primarySel(); const tgt = cellById(id);
    if (!src || !tgt || src.id === id) return;
    pushUndo();
    const e = { id: uid(), edge: true, value: '', style: 'edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=classic;', source: src.id, target: id, parent: '1', points: [] };
    cells().push(e); selection = new Set([e.id]); markDirty(); render(); renderFormat();
  }
  function paletteItems() { return PALETTE; }
  function insertShapeByKey(k) { const it = PALMAP[k]; if (!it) return; const v = page().view, r = wrap.getBoundingClientRect(); const w = { x: (r.width / 2 - v.tx) / v.s, y: (r.height / 2 - v.ty) / v.s }; addCellFromPalette(it, w.x, w.y); }
  function pageCount() { return cur ? cur.diagram.pages.length : 0; }
  function gotoPage(d) {
    if (!cur) return; const n = cur.diagram.pages.length; if (n < 2) return;
    cur.diagram.active = (cur.diagram.active + d + n) % n;
    selection = new Set(); render(); renderPages(); renderFormat(); updateZoomLabel();
  }
  const vimApi = {
    hasSelection: () => selection.size > 0,
    selectionSize: () => selection.size,
    moveSelect, panView, nudge: nudgeSelection, cycle: cycleSelect,
    selectAll, clearSel, editSelected,
    del: deleteSelection, dup: duplicateSelection, undo, redo,
    zoomIn: () => zoomBy(1.2), zoomOut: () => zoomBy(1 / 1.2), fit: fitView, zoomReset,
    order: orderSelection, addConnectedNode,
    shapeHints, selectShape, connectSelectionTo,
    paletteItems, insertShapeByKey, gotoPage, pageCount,
    save: () => save(cur),
  };

  // ---------------------------------------------------------------------------
  // Public API + wiring into app.js
  // ---------------------------------------------------------------------------
  let spaceDown = false;
  function init() {
    svg = $('#dg-svg'); wrap = $('#dg-canvas-wrap');
    if (!svg || !wrap) return;
    buildToolbar(); buildPalette();
    wrap.addEventListener('pointerdown', onPointerDown);
    wrap.addEventListener('wheel', onWheel, { passive: false });
    wrap.addEventListener('contextmenu', (e) => e.preventDefault());
    // keyboard — only when a diagram tab is the active view
    window.addEventListener('keydown', (e) => {
      if ($('#diagram-editor').classList.contains('hidden')) return;
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable) return;
      const mod = e.ctrlKey || e.metaKey;
      if (e.code === 'Space') { spaceDown = true; wrap.classList.add('pan'); return; }
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(cur); return; }
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
      if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSelection(); return; }
      if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); selection = new Set(cells().map((c) => c.id)); render(); renderFormat(); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelection(); return; }
      if (e.key === 'F2' && selection.size === 1) { editLabel([...selection].map(cellById)[0]); return; }
      if (e.key === 'Escape') { selection = new Set(); render(); renderFormat(); return; }
      const nud = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (nud && selection.size) { e.preventDefault(); pushUndo(); const d = e.shiftKey ? 1 : GRID; cells().forEach((c) => { if (selection.has(c.id) && !c.edge) { c.x += nud[0] * d; c.y += nud[1] * d; } }); markDirty(); render(); }
    });
    window.addEventListener('keyup', (e) => { if (e.code === 'Space') { spaceDown = false; wrap.classList.remove('pan'); } });
  }

  function isDiagramPath(p) { return /\.(drawio|dio|drawio\.xml)$/i.test(p || ''); }

  async function openPath(relPath) {
    const existing = state.openTabs.find((t) => t.kind === 'diagram' && t.path === relPath);
    if (existing) { activate(existing); return; }
    let f;
    try { f = await fetch('/api/fsfile?path=' + encodeURIComponent(relPath)).then((r) => r.json()); }
    catch (e) { flashStatus('diagram: ' + e.message); return; }
    if (f.error) { flashStatus('diagram: ' + f.error); return; }
    let diagram;
    try { const pages = (f.content || '').trim() ? await parseDrawio(f.content) : emptyDiagram().pages; diagram = { pages, active: 0 }; }
    catch (e) { flashStatus('Not a valid .drawio file: ' + e.message); return; }
    const tab = { kind: 'diagram', path: relPath, name: f.name, dirty: false, diagram };
    state.openTabs.push(tab); activate(tab);
  }

  function newScratch() {
    let n = 1; while (state.openTabs.find((t) => t.name === 'Untitled-' + n + '.drawio')) n++;
    const tab = { kind: 'diagram', path: null, name: 'Untitled-' + n + '.drawio', dirty: false, diagram: emptyDiagram() };
    state.openTabs.push(tab); activate(tab); return tab;
  }

  // called by app.js renderActive() when a diagram tab becomes active
  function showTab(tab) {
    cur = tab; selection = new Set();
    $('#editor-split').classList.add('hidden');
    $('#code-editor').classList.add('hidden');
    $('#diagram-editor').classList.remove('hidden');
    $('#breadcrumbs').innerHTML = '';
    $('#token-strip').classList.remove('show');
    buildToolbar();
    const title = $('#dg-title'); if (title) title.textContent = tab.path || '(unsaved)';
    render(); renderPages(); renderFormat(); updateZoomLabel();
  }
  function hide() { const d = $('#diagram-editor'); if (d) d.classList.add('hidden'); }

  // called from showView('diagram') (the activity-bar flowchart icon)
  function onShow() {
    buildPalette();
    if (cur && state.openTabs.includes(cur)) { activate(cur); return; }
    const d = [...state.openTabs].reverse().find((t) => t.kind === 'diagram');
    if (d) activate(d); else newScratch();
  }

  async function save(tab, opts) {
    tab = tab || cur; if (!tab || tab.kind !== 'diagram') return;
    const xml = serialize(tab);
    if (!tab.path) { // Save As
      const def = (state.filesRoot ? '' : '') + tab.name;
      const rel = await showModal('Save Diagram As', def, 'Path under the Explorer root (' + state.filesRoot + '), e.g. notes/network.drawio');
      if (!rel || !rel.trim()) return;
      let p = rel.trim(); if (!/\.(drawio|dio|xml)$/i.test(p)) p += '.drawio';
      try {
        await fetch('/api/fscreate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: p }) });
        const w = await fetch('/api/fswrite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: p, content: xml }) }).then((r) => r.json());
        if (w.error) { flashStatus('save: ' + w.error); return; }
        tab.path = p; tab.name = p.split('/').pop(); tab.dirty = false;
        buildTabs(); markActiveInTree(); updateStatus();
        const t = $('#dg-title'); if (t) t.textContent = p;
        flashStatus('Saved ' + tab.name);
      } catch (e) { flashStatus('save failed: ' + e.message); }
      return;
    }
    try {
      const w = await fetch('/api/fswrite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: tab.path, content: xml }) }).then((r) => r.json());
      if (w.error) { flashStatus('save: ' + w.error); return; }
      tab.dirty = false; buildTabs(); markActiveInTree(); updateStatus();
      flashStatus((opts && opts.auto ? 'Auto-saved ' : 'Saved ') + tab.name);
    } catch (e) { flashStatus('save failed: ' + e.message); }
  }

  function statusText(tab) {
    const d = tab.diagram; const p = d.pages[d.active];
    return { tokens: (tab.dirty ? '● unsaved' : ''), lang: 'Diagram', doc: (tab.path || tab.name) + ' · ' + p.name + ' · ' + p.cells.length + ' cells' };
  }

  return { init, isDiagramPath, openPath, onShow, showTab, hide, save, statusText, newScratch, vim: vimApi };
})();
