'use strict';
/* VSCrack — Vim subset for the code editor (Phase 3).
 * A self-contained modal engine over the #ce-ta <textarea>. keys.js calls
 * VimCode.key(e) whenever the code editor is focused and vim mode is on; this
 * module owns NORMAL/VISUAL/INSERT for that textarea. Mutations go through the
 * textarea's own input event so app.js's highlight/gutter/dirty/autosave
 * pipeline stays the single source of truth. Spec: docs/keyboard-vim-mode.md §5.4
 * No external deps; keeps VSCrack offline + dependency-light. */

window.VimCode = (function () {
  let ta = null;
  let mode = 'NORMAL';          // NORMAL | INSERT | VISUAL | VLINE
  let countBuf = '';
  let op = null;                // pending operator: d c y > < =
  let opCount = 1;
  let gPending = false;
  let findPending = null;       // 'f' | 'F' | 't' | 'T' when awaiting a target char
  let lastFind = null;         // { type, ch } for ; and ,
  let pendingReg = null;        // '+' / '*' for the next yank/paste → system clipboard
  let replacePending = false;   // after r
  let reg = { text: '', linewise: false };
  let anchor = 0;               // visual anchor
  let undoStack = [], redoStack = [];
  let lastSearch = '', searchDir = 1;
  let awaitReg = false, zPending = false, countBufWas = 1;

  function el() { return document.getElementById('ce-ta'); }
  const V = () => ta.value;
  let curPos = 0;                 // logical cursor offset (mode-independent)
  const pos = () => curPos;
  const len = () => ta.value.length;

  // ---- line helpers ----
  function lineStart(p) { const v = V(); let i = v.lastIndexOf('\n', p - 1); return i + 1; }
  function lineEnd(p) { const v = V(); let i = v.indexOf('\n', p); return i === -1 ? v.length : i; }
  function colOf(p) { return p - lineStart(p); }
  function firstNonBlank(p) { const s = lineStart(p), e = lineEnd(p); const v = V(); let i = s; while (i < e && (v[i] === ' ' || v[i] === '\t')) i++; return i; }
  function prevLineStart(p) { const s = lineStart(p); if (s === 0) return -1; return lineStart(s - 1); }
  function nextLineStart(p) { const e = lineEnd(p); if (e >= len()) return -1; return e + 1; }

  // ---- cursor rendering: block selection in NORMAL so the caret is visible ----
  // Block-cursor overlay: a <div> drawn at the caret cell, used where a 1-char
  // ::selection shows nothing (end of line, blank line). Monospace font ⇒ the
  // column position is arithmetic (char width × visual column, tabs expanded).
  let _cw = 0;
  function charWidth() {
    if (_cw) return _cw;
    const pre = document.getElementById('ce-code'); if (!pre) return 8;
    const s = document.createElement('span'); s.textContent = 'x'.repeat(40);
    s.style.cssText = 'visibility:hidden;white-space:pre'; pre.appendChild(s);
    const w = s.getBoundingClientRect().width / 40; s.remove();
    if (w > 0) _cw = w; return _cw || 8;
  }
  function blockCursorEl() {
    let e = document.getElementById('ce-cursor');
    if (!e) { const w = document.getElementById('ce-wrap'); if (!w) return null; e = document.createElement('div'); e.id = 'ce-cursor'; w.appendChild(e); }
    return e;
  }
  function hideBlockCursor() { const e = document.getElementById('ce-cursor'); if (e) e.style.display = 'none'; }
  // Pixel position of offset `c` in the highlighted overlay, relative to #ce-wrap.
  // Measured from the live layout via a DOM Range, so it needs no assumptions
  // about which element holds the padding / line-height (the overlay text mirrors
  // the textarea 1:1, highlight spans add no text).
  function caretPixel(c) {
    const code = document.getElementById('ce-code'), wrap = document.getElementById('ce-wrap');
    if (!code || !wrap) return null;
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT, null);
    let n, acc = 0, node = null, off = 0;
    while ((n = walker.nextNode())) { const L = n.nodeValue.length; if (c <= acc + L) { node = n; off = c - acc; break; } acc += L; }
    if (!node) { const last = code.lastChild; if (!last) return null; node = (last.nodeType === 3) ? last : null; if (!node) return null; off = node.nodeValue.length; }
    const range = document.createRange();
    let rect;
    try { range.setStart(node, off); range.setEnd(node, off); rect = range.getBoundingClientRect(); } catch (_) { return null; }
    if (rect && rect.left === 0 && rect.top === 0 && rect.height === 0) {
      // some engines give an empty rect for a collapsed range at a line break — widen by one
      try { range.setEnd(node, Math.min(off + 1, node.nodeValue.length)); rect = range.getBoundingClientRect(); } catch (_) {}
    }
    if (!rect) return null;
    const wr = wrap.getBoundingClientRect();
    return { left: rect.left - wr.left, top: rect.top - wr.top, height: rect.height || 19 };
  }
  function showBlockCursor(c) {
    const e = blockCursorEl(); if (!e) return;
    const px = caretPixel(c);
    if (!px) { hideBlockCursor(); return; }
    e.style.left = px.left + 'px'; e.style.top = px.top + 'px';
    e.style.width = charWidth() + 'px'; e.style.height = px.height + 'px'; e.style.display = 'block';
  }
  function place(c) {
    c = Math.max(0, Math.min(c, len()));
    if (mode === 'NORMAL') {
      const le = lineEnd(c);
      const ls = lineStart(c);
      if (c > ls && c >= le) c = Math.max(ls, le - 1);   // don't sit past last char
      curPos = c;
      if (c < le) { ta.setSelectionRange(c, c + 1); hideBlockCursor(); } // char under cursor → ::selection block (amber + dark char)
      else { ta.setSelectionRange(c, c); showBlockCursor(c); }           // end of line / blank line → drawn block
    } else if (mode === 'VISUAL' || mode === 'VLINE') {
      curPos = c; renderVisual(c); hideBlockCursor();
    } else {
      curPos = c; ta.setSelectionRange(c, c); hideBlockCursor();
    }
  }
  function caret() { return curPos; }
  function renderVisual(c) {
    let a = anchor, b = c;
    if (mode === 'VLINE') {
      const s1 = lineStart(Math.min(a, b)); const e1 = lineEnd(Math.max(a, b));
      ta.setSelectionRange(s1, e1);
    } else {
      const lo = Math.min(a, b), hi = Math.max(a, b);
      ta.setSelectionRange(lo, Math.min(hi + 1, len()));
    }
  }

  // ---- mutation + refresh through app.js pipeline ----
  function pushUndo() { undoStack.push({ v: V(), c: pos() }); if (undoStack.length > 300) undoStack.shift(); redoStack.length = 0; }
  function refresh() { ta.dispatchEvent(new Event('input')); }
  function replaceRange(a, b, text) { const v = V(); ta.value = v.slice(0, a) + text + v.slice(b); refresh(); }
  function yankToReg(text, linewise) {
    reg = { text, linewise: !!linewise };
    if (pendingReg === '+' || pendingReg === '*') { try { navigator.clipboard.writeText(text); } catch (_) {} }
    else { try { navigator.clipboard.writeText(text); } catch (_) {} } // mirror unnamed → clipboard too
    pendingReg = null;
  }

  // ---- word motions ----
  function charClass(ch) {
    if (ch === undefined || ch === '\n') return 'nl';
    if (/\s/.test(ch)) return 'sp';
    if (/[A-Za-z0-9_]/.test(ch)) return 'w';
    return 'p';
  }
  function wordForward(p, bigW) {
    const v = V(); let i = p; const n = len();
    const cls = bigW ? (ch) => (charClass(ch) === 'sp' || charClass(ch) === 'nl' ? 'sp' : 'w') : charClass;
    const start = cls(v[i]);
    if (start !== 'sp' && start !== 'nl') { while (i < n && cls(v[i]) === start) i++; }
    while (i < n && (cls(v[i]) === 'sp' || cls(v[i]) === 'nl')) i++;
    return Math.min(i, n);
  }
  function wordBackward(p, bigW) {
    const v = V(); let i = p - 1; const cls = bigW ? (ch) => (charClass(ch) === 'sp' || charClass(ch) === 'nl' ? 'sp' : 'w') : charClass;
    while (i >= 0 && (cls(v[i]) === 'sp' || cls(v[i]) === 'nl')) i--;
    if (i < 0) return 0;
    const c = cls(v[i]); while (i >= 0 && cls(v[i]) === c) i--;
    return i + 1;
  }
  function wordEnd(p, bigW) {
    const v = V(); let i = p + 1; const n = len(); const cls = bigW ? (ch) => (charClass(ch) === 'sp' || charClass(ch) === 'nl' ? 'sp' : 'w') : charClass;
    while (i < n && (cls(v[i]) === 'sp' || cls(v[i]) === 'nl')) i++;
    if (i >= n) return n - 1;
    const c = cls(v[i]); while (i + 1 < n && cls(v[i + 1]) === c) i++;
    return i;
  }
  function paragraph(p, dir) {
    const v = V(); let ls = dir > 0 ? nextLineStart(p) : prevLineStart(p);
    while (ls !== -1) {
      const le = lineEnd(ls);
      if (le === ls) return ls;                       // blank line
      ls = dir > 0 ? nextLineStart(ls) : prevLineStart(ls);
    }
    return dir > 0 ? len() : 0;
  }
  function matchPair(p) {
    const v = V(); const pairs = { '(': ')', '[': ']', '{': '}' }, rev = { ')': '(', ']': '[', '}': '{' };
    let i = p, n = len();
    // find a bracket at/after cursor on this line
    const le = lineEnd(p); while (i < le && !(v[i] in pairs) && !(v[i] in rev)) i++;
    if (i >= le) return p;
    const ch = v[i];
    if (ch in pairs) { let depth = 0; for (let j = i; j < n; j++) { if (v[j] === ch) depth++; else if (v[j] === pairs[ch]) { depth--; if (!depth) return j; } } }
    else { const open = rev[ch]; let depth = 0; for (let j = i; j >= 0; j--) { if (v[j] === ch) depth++; else if (v[j] === open) { depth--; if (!depth) return j; } } }
    return p;
  }
  function findChar(p, type, ch) {
    const v = V(); const s = lineStart(p), e = lineEnd(p);
    if (type === 'f') { for (let i = p + 1; i < e; i++) if (v[i] === ch) return i; }
    else if (type === 'F') { for (let i = p - 1; i >= s; i--) if (v[i] === ch) return i; }
    else if (type === 't') { for (let i = p + 2; i < e; i++) if (v[i] === ch) return i - 1; }
    else if (type === 'T') { for (let i = p - 2; i >= s; i--) if (v[i] === ch) return i + 1; }
    return p;
  }

  // vertical move keeping column
  function vmove(p, dir, count) {
    let col = colOf(p); let cur = p;
    for (let k = 0; k < count; k++) { const nx = dir > 0 ? nextLineStart(cur) : prevLineStart(cur); if (nx === -1) break; cur = nx; }
    const ls = lineStart(cur), le = lineEnd(cur); return Math.min(ls + col, Math.max(ls, le - (mode === 'NORMAL' ? 1 : 0)));
  }

  // ---- compute a motion → { target, linewise, inclusive } ----
  function motion(key, count, ch) {
    const p = pos(); const n = len();
    switch (key) {
      case 'h': return { target: Math.max(lineStart(p), p - count) };
      case 'l': { const le = lineEnd(p); return { target: Math.min(le, p + count) }; }
      case 'j': return { target: vmove(p, 1, count), linewise: true };
      case 'k': return { target: vmove(p, -1, count), linewise: true };
      case '0': return { target: lineStart(p) };
      case '^': return { target: firstNonBlank(p) };
      case '$': { let e = lineEnd(p); for (let i = 1; i < count; i++) { const nl = nextLineStart(e); if (nl === -1) break; e = lineEnd(nl); } return { target: e, inclusive: true }; }
      case 'w': { let t = p; for (let i = 0; i < count; i++) t = wordForward(t, false); return { target: t }; }
      case 'W': { let t = p; for (let i = 0; i < count; i++) t = wordForward(t, true); return { target: t }; }
      case 'b': { let t = p; for (let i = 0; i < count; i++) t = wordBackward(t, false); return { target: t }; }
      case 'B': { let t = p; for (let i = 0; i < count; i++) t = wordBackward(t, true); return { target: t }; }
      case 'e': { let t = p; for (let i = 0; i < count; i++) t = wordEnd(t, false); return { target: t, inclusive: true }; }
      case 'E': { let t = p; for (let i = 0; i < count; i++) t = wordEnd(t, true); return { target: t, inclusive: true }; }
      case 'G': { const line = countBuf ? count : null; let t; if (line) { t = lineStart(0); for (let i = 1; i < line; i++) { const nl = nextLineStart(t); if (nl === -1) break; t = nl; } t = firstNonBlank(t); } else { t = firstNonBlank(lineStart(n)); } return { target: t, linewise: true }; }
      case '{': return { target: paragraph(p, -1), linewise: false };
      case '}': return { target: paragraph(p, 1), linewise: false };
      case '%': return { target: matchPair(p), inclusive: true };
      case 'f': case 'F': case 't': case 'T': { const t = findChar(p, key, ch); return { target: t, inclusive: key === 'f' || key === 't' }; }
      default: return null;
    }
  }

  // ---- operators ----
  function doOperator(o, a, b, linewise) {
    let lo = Math.min(a, b), hi = Math.max(a, b);
    if (linewise) { lo = lineStart(lo); const he = lineEnd(hi); hi = he < len() ? he + 1 : he; }
    const text = V().slice(lo, hi);
    if (o === 'y') { yankToReg(text, linewise); place(linewise ? firstNonBlank(lineStart(lo)) : lo); return; }
    if (o === 'd' || o === 'c') {
      pushUndo(); yankToReg(text, linewise);
      if (o === 'c' && linewise) {
        // change whole line(s): keep a blank line, enter insert
        const indent = V().slice(lineStart(lo), firstNonBlank(lineStart(lo)));
        replaceRange(lo, hi, indent + '\n'); setPosRaw(lo + indent.length); enterInsert(); return;
      }
      replaceRange(lo, hi, '');
      if (o === 'c') { setPosRaw(lo); enterInsert(); } else { setMode('NORMAL'); place(lo); }
      return;
    }
    if (o === '>' || o === '<') { indentRange(lo, hi, o === '>'); return; }
  }
  function indentRange(lo, hi, add) {
    pushUndo(); const v = V(); const s = lineStart(lo); let e = lineEnd(hi);
    const block = v.slice(s, e); const unit = '    ';
    const out = block.split('\n').map((ln) => add ? (ln.length ? unit + ln : ln) : ln.replace(/^(\t| {1,4})/, '')).join('\n');
    replaceRange(s, e, out); setMode('NORMAL'); place(firstNonBlank(s));
  }

  function setPosRaw(p) { p = Math.max(0, Math.min(p, len())); curPos = p; ta.setSelectionRange(p, p); }
  function setMode(m) {
    mode = m;
    if (ta) { ta.classList.toggle('vim-normal', m === 'NORMAL'); ta.classList.toggle('vim-visual', m === 'VISUAL' || m === 'VLINE'); }
    if (m !== 'NORMAL') hideBlockCursor();
    if (window.Keys && Keys.reflectVim) Keys.reflectVim(m);
  }
  // Called when vim mode is turned OFF: strip the vim classes so the native
  // blinking caret returns (otherwise caret-color:transparent would persist and
  // the caret stays invisible), and remove the drawn block cursor.
  function disable() {
    mode = 'NORMAL'; op = null; countBuf = ''; findPending = null; gPending = false;
    const t = el(); if (t) t.classList.remove('vim-normal', 'vim-visual');
    hideBlockCursor();
  }
  function enterInsert() { setMode('INSERT'); const p = pos(); ta.setSelectionRange(p, p); }

  // ---- paste ----
  function paste(after) {
    pushUndo(); const p = pos();
    if (reg.linewise) {
      let insAt; let text = reg.text; if (!text.endsWith('\n')) text += '\n';
      if (after) { insAt = lineEnd(p); if (insAt < len()) insAt += 1; else { text = '\n' + reg.text; } }
      else { insAt = lineStart(p); }
      replaceRange(insAt, insAt, text); place(firstNonBlank(insAt === len() ? lineStart(insAt) : insAt));
    } else {
      const at = after ? Math.min(p + 1, lineEnd(p)) : p;
      replaceRange(at, at, reg.text); place(at + reg.text.length - 1);
    }
  }

  // ---- the key handler (called by keys.js) ----
  function key(e) {
    ta = el(); if (!ta) return false;
    const k = e.key;

    // INSERT: only Esc leaves; everything else types normally.
    if (mode === 'INSERT') {
      if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); curPos = ta.selectionStart; setMode('NORMAL'); place(Math.max(lineStart(curPos), curPos - 1)); return true; }
      return false; // let the textarea type
    }

    // In NORMAL, honor any mouse-click reposition by syncing from the textarea
    // (our own block selection keeps selectionStart === curPos, so this is a
    // no-op except right after a click).
    if (mode === 'NORMAL' && !op && !findPending && !gPending) { if (ta.selectionStart !== curPos && ta.selectionStart === ta.selectionEnd) curPos = ta.selectionStart; }

    // awaiting a char for f/F/t/T or r
    if (findPending) {
      if (k === 'Escape') { findPending = null; e.preventDefault(); e.stopPropagation(); return true; }
      if (k.length === 1) { const type = findPending; findPending = null; e.preventDefault(); e.stopPropagation(); lastFind = { type, ch: k }; applyMotionResult(motion(type, consumeCount(), k)); }
      else { e.preventDefault(); e.stopPropagation(); }
      return true;
    }
    if (replacePending) {
      replacePending = false; e.preventDefault(); e.stopPropagation();
      if (k.length === 1) { pushUndo(); const p = pos(); replaceRange(p, p + 1, k); place(p); }
      return true;
    }

    // register select: "x
    if (k === '"') { e.preventDefault(); e.stopPropagation(); awaitReg = true; return true; }
    if (awaitReg) { awaitReg = false; if (k === '+' || k === '*') pendingReg = k; e.preventDefault(); e.stopPropagation(); return true; }

    // counts (0 is a motion unless building a count)
    if (/[0-9]/.test(k) && !(k === '0' && countBuf === '')) { countBuf += k; e.preventDefault(); e.stopPropagation(); return true; }

    // Z-prefix (ZZ = save & close)
    if (zPending) { zPending = false; e.preventDefault(); e.stopPropagation(); if (k === 'Z') { if (window.Keys && Keys.saveAndClose) Keys.saveAndClose(); } return true; }

    // g-prefix
    if (gPending) {
      gPending = false; e.preventDefault(); e.stopPropagation();
      if (k === 'g') { const cnt = consumeCount(); let t = lineStart(0); for (let i = 1; i < (countBufWas || cnt); i++) { const nl = nextLineStart(t); if (nl === -1) break; t = nl; } if (op) { finishOperator({ target: firstNonBlank(t), linewise: true }); } else place(firstNonBlank(t)); }
      return true;
    }

    // operator-pending: a second identical operator = linewise whole line
    if (op && (k === op || (op === 'd' && k === 'd') || (op === 'y' && k === 'y') || (op === 'c' && k === 'c') || (op === '>' && k === '>') || (op === '<' && k === '<'))) {
      e.preventDefault(); e.stopPropagation(); const cnt = consumeCount();
      const p = pos(); let endLine = p; for (let i = 1; i < (opCount * cnt || 1); i++) { const nl = nextLineStart(endLine); if (nl === -1) break; endLine = nl; }
      doOperator(op, lineStart(p), lineEnd(endLine), true); op = null; return true;
    }

    // Ctrl/Meta combos: VimCode owns only Ctrl-R (redo) and Ctrl-D/U/F/B (scroll);
    // everything else (Ctrl-S save, Ctrl-C/V/X clipboard, …) passes through to the
    // app/textarea. Without this the switch below mis-reads Ctrl-S as `s` (delete
    // char + insert) and the save never fires.
    if (e.ctrlKey || e.metaKey) {
      if (e.ctrlKey && !e.metaKey && (k === 'r' || k === 'R')) { e.preventDefault(); e.stopPropagation(); if (redoStack.length) { undoStack.push({ v: V(), c: pos() }); const s = redoStack.pop(); ta.value = s.v; refresh(); setPosRaw(s.c); place(s.c); } return true; }
      if (e.ctrlKey && !e.metaKey && (k === 'd' || k === 'u' || k === 'f' || k === 'b')) { e.preventDefault(); e.stopPropagation(); scrollHalf(k); return true; }
      return false;
    }

    switch (k) {
      case 'Escape': e.preventDefault(); e.stopPropagation(); op = null; countBuf = ''; if (mode !== 'NORMAL') { setMode('NORMAL'); place(pos()); } else place(pos()); return true;
      case 'i': if (op) break; e.preventDefault(); e.stopPropagation(); setPosRaw(pos()); enterInsert(); return true;
      case 'a': if (op) break; e.preventDefault(); e.stopPropagation(); setPosRaw(Math.min(pos() + 1, lineEnd(pos()))); enterInsert(); return true;
      case 'I': e.preventDefault(); e.stopPropagation(); setPosRaw(firstNonBlank(pos())); enterInsert(); return true;
      case 'A': e.preventDefault(); e.stopPropagation(); setPosRaw(lineEnd(pos())); enterInsert(); return true;
      case 'o': e.preventDefault(); e.stopPropagation(); { pushUndo(); const le = lineEnd(pos()); const indent = V().slice(lineStart(pos()), firstNonBlank(pos())); replaceRange(le, le, '\n' + indent); setPosRaw(le + 1 + indent.length); enterInsert(); } return true;
      case 'O': e.preventDefault(); e.stopPropagation(); { pushUndo(); const ls = lineStart(pos()); const indent = V().slice(ls, firstNonBlank(pos())); replaceRange(ls, ls, indent + '\n'); setPosRaw(ls + indent.length); enterInsert(); } return true;
      case 'v': e.preventDefault(); e.stopPropagation(); if (mode === 'VISUAL') { setMode('NORMAL'); place(pos()); } else { anchor = caret(); setMode('VISUAL'); renderVisual(anchor); } return true;
      case 'V': e.preventDefault(); e.stopPropagation(); if (mode === 'VLINE') { setMode('NORMAL'); place(pos()); } else { anchor = caret(); setMode('VLINE'); renderVisual(anchor); } return true;
      case 'd': case 'c': case 'y': case '>': case '<':
        e.preventDefault(); e.stopPropagation();
        if (mode === 'VISUAL' || mode === 'VLINE') { const lw = mode === 'VLINE'; const a = anchor, b = caret(); setMode('NORMAL'); doOperator(k === 'y' ? 'y' : k, a, b + (lw ? 0 : 1), lw); }
        else { op = k; opCount = consumeCount(); }
        return true;
      case 'x': e.preventDefault(); e.stopPropagation(); { const cnt = consumeCount(); if (mode === 'VISUAL' || mode === 'VLINE') { const lw = mode === 'VLINE'; const a = anchor, b = caret(); setMode('NORMAL'); doOperator('d', a, b + (lw ? 0 : 1), lw); } else { pushUndo(); const p = pos(); const e2 = Math.min(p + cnt, lineEnd(p)); yankToReg(V().slice(p, e2), false); replaceRange(p, e2, ''); place(p); } } return true;
      case 'X': e.preventDefault(); e.stopPropagation(); { pushUndo(); const p = pos(); const s = Math.max(lineStart(p), p - consumeCount()); yankToReg(V().slice(s, p), false); replaceRange(s, p, ''); place(s); } return true;
      case 's': e.preventDefault(); e.stopPropagation(); { pushUndo(); const p = pos(); const e2 = Math.min(p + consumeCount(), lineEnd(p)); yankToReg(V().slice(p, e2), false); replaceRange(p, e2, ''); setPosRaw(p); enterInsert(); } return true;
      case 'S': e.preventDefault(); e.stopPropagation(); { op = 'c'; opCount = consumeCount(); const p = pos(); doOperator('c', lineStart(p), lineEnd(p), true); op = null; } return true;
      case 'C': e.preventDefault(); e.stopPropagation(); { pushUndo(); const p = pos(); const le = lineEnd(p); yankToReg(V().slice(p, le), false); replaceRange(p, le, ''); setPosRaw(p); enterInsert(); } return true;
      case 'D': e.preventDefault(); e.stopPropagation(); { pushUndo(); const p = pos(); const le = lineEnd(p); yankToReg(V().slice(p, le), false); replaceRange(p, le, ''); setMode('NORMAL'); place(p); } return true;
      case 'r': e.preventDefault(); e.stopPropagation(); replacePending = true; return true;
      case '~': e.preventDefault(); e.stopPropagation(); { pushUndo(); const p = pos(); const cnt = consumeCount(); const e2 = Math.min(p + cnt, lineEnd(p)); const seg = V().slice(p, e2).replace(/./g, (ch) => ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase()); replaceRange(p, e2, seg); place(Math.min(e2, lineEnd(p) - 1)); } return true;
      case 'J': e.preventDefault(); e.stopPropagation(); { pushUndo(); const cnt = Math.max(2, consumeCount()); let p = pos(); for (let i = 1; i < cnt; i++) { const le = lineEnd(p); if (le >= len()) break; let after = le + 1; const v = V(); while (after < len() && (v[after] === ' ' || v[after] === '\t')) after++; replaceRange(le, after, ' '); p = pos(); setPosRaw(le); } } return true;
      case 'p': e.preventDefault(); e.stopPropagation(); paste(true); return true;
      case 'P': e.preventDefault(); e.stopPropagation(); paste(false); return true;
      case 'u': e.preventDefault(); e.stopPropagation(); if (undoStack.length) { redoStack.push({ v: V(), c: pos() }); const s = undoStack.pop(); ta.value = s.v; refresh(); setPosRaw(s.c); place(s.c); } return true;
      case 'g': gPending = true; countBufWas = consumeCountPeek(); e.preventDefault(); e.stopPropagation(); return true;
      case 'n': e.preventDefault(); e.stopPropagation(); searchNext(searchDir); return true;
      case 'N': e.preventDefault(); e.stopPropagation(); searchNext(-searchDir); return true;
      case '*': e.preventDefault(); e.stopPropagation(); searchWordUnderCursor(); return true;
      case ';': if (lastFind) { e.preventDefault(); e.stopPropagation(); applyMotionResult(motion(lastFind.type, consumeCount(), lastFind.ch)); } return true;
      case ',': if (lastFind) { e.preventDefault(); e.stopPropagation(); const inv = { f: 'F', F: 'f', t: 'T', T: 't' }[lastFind.type]; applyMotionResult(motion(inv, consumeCount(), lastFind.ch)); } return true;
      case 'Z': e.preventDefault(); e.stopPropagation(); zPending = true; return true;
      case 'Enter': e.preventDefault(); e.stopPropagation(); { const nl = nextLineStart(pos()); applyMotionResult({ target: nl !== -1 ? firstNonBlank(nl) : pos(), linewise: true }); } return true;
      case 'Backspace': e.preventDefault(); e.stopPropagation(); applyMotionResult({ target: Math.max(lineStart(pos()), pos() - consumeCount()) }); return true;
      case 'Tab': e.preventDefault(); e.stopPropagation(); return true;
      case ' ': e.preventDefault(); e.stopPropagation(); applyMotionResult({ target: Math.min(lineEnd(pos()), pos() + consumeCount()) }); return true;
    }

    // find-char triggers
    if (k === 'f' || k === 'F' || k === 't' || k === 'T') { e.preventDefault(); e.stopPropagation(); findPending = k; return true; }

    // plain motions (also complete a pending operator)
    const m = motion(k, consumeCountPeek() || 1, null);
    if (m) { e.preventDefault(); e.stopPropagation(); consumeCount(); applyMotionResult(m); return true; }

    // search prompts delegated to keys.js command line
    if (k === '/') { e.preventDefault(); e.stopPropagation(); if (window.Keys && Keys.openSearch) Keys.openSearch('/'); return true; }
    if (k === '?') { e.preventDefault(); e.stopPropagation(); if (window.Keys && Keys.openSearch) Keys.openSearch('?'); return true; }

    // swallow any other printable so NORMAL never types into the buffer
    if (k.length === 1 && !e.ctrlKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); return true; }
    return false;
  }

  function applyMotionResult(m) {
    if (!m) { countBuf = ''; return; }
    if (op) { finishOperator(m); return; }
    place(m.target);
  }
  function finishOperator(m) {
    const o = op; op = null; const from = pos(); let to = m.target;
    const inclusive = !!m.inclusive; const linewise = !!m.linewise;
    if (inclusive && to >= from) to += 1;             // include target char
    doOperator(o, from, to, linewise);
  }
  function consumeCount() { const n = countBuf ? parseInt(countBuf, 10) : 1; countBuf = ''; return n; }
  function consumeCountPeek() { return countBuf ? parseInt(countBuf, 10) : 0; }

  // ---- search ----
  function doSearch(term, dir) { if (!term) return; lastSearch = term; searchDir = dir; searchNext(dir, true); }
  function searchNext(dir, fromPrompt) {
    if (!lastSearch) return; const v = V(); let p = pos();
    let idx;
    if (dir > 0) { idx = v.indexOf(lastSearch, p + 1); if (idx === -1) idx = v.indexOf(lastSearch, 0); }
    else { idx = v.lastIndexOf(lastSearch, p - 1); if (idx === -1) idx = v.lastIndexOf(lastSearch); }
    if (idx !== -1) place(idx);
  }
  function searchWordUnderCursor() {
    const v = V(); let p = pos(); let s = p, e = p;
    while (s > 0 && /\w/.test(v[s - 1])) s--; while (e < len() && /\w/.test(v[e])) e++;
    const w = v.slice(s, e); if (w) { lastSearch = w; searchDir = 1; searchNext(1); }
  }
  function scrollHalf(k) {
    const sc = document.getElementById('ce-scroll'); if (!sc) return;
    const lh = 20; const page = Math.floor(sc.clientHeight / lh);
    const delta = (k === 'd' ? page / 2 : k === 'u' ? -page / 2 : k === 'f' ? page : -page);
    const cur = pos(); const nx = vmove(cur, delta > 0 ? 1 : -1, Math.abs(Math.round(delta))); place(nx);
    sc.scrollTop += delta * lh;
  }

  // ex :s / :%s substitution (called from keys.js command line)
  function substitute(whole, pattern, repl, flags) {
    if (!pattern) return; pushUndo();
    let re; try { re = new RegExp(pattern, (flags.includes('g') ? 'g' : '') + (flags.includes('i') ? 'i' : '')); } catch (_) { return; }
    const v = V();
    if (whole) { ta.value = v.replace(re, repl); }
    else { const s = lineStart(pos()), e = lineEnd(pos()); ta.value = v.slice(0, s) + v.slice(s, e).replace(re, repl) + v.slice(e); }
    refresh(); place(firstNonBlank(lineStart(Math.min(pos(), len()))));
  }

  // called by keys.js when the code editor gains focus under vim
  function onFocus() { ta = el(); if (!ta) return; if (mode === 'INSERT') return; curPos = ta.selectionStart; setMode('NORMAL'); place(curPos); }
  function getMode() { return mode; }
  function reset() { mode = 'NORMAL'; op = null; countBuf = ''; findPending = null; gPending = false; }

  // Per-tab undo history: app.js swaps these in/out on tab switch so `u` never
  // restores another file's text.
  function getHistory() { return { undo: undoStack, redo: redoStack }; }
  function setHistory(h) { undoStack = h ? h.undo : []; redoStack = h ? h.redo : []; }

  return { key, onFocus, getMode, substitute, doSearch, reset, disable, getHistory, setHistory,
    // exposed for keys.js search prompt
    _setSearch: (t, d) => doSearch(t, d) };
})();
