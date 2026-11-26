'use strict';
/* VSCrack keyboard (Vim) mode — Phase 0 + 1.
 * Mode machine + status indicator + central dispatcher + top-bar toggle
 * (persisted), region nav, tab nav, leader which-key, tree keyboard cursor,
 * ':' command line, and the 'Space Space' command palette.
 * Loaded before app.js; app.js boot() calls Keys.init(). References app.js
 * globals ($, $$, state, flashStatus, showView, activeTab, closeTab, activate,
 * buildTabs, openCodeFile, Diagram, …) at call time. Spec: docs/keyboard-vim-mode.md
 * When disabled (default), the dispatcher is a no-op and the app behaves as before. */

window.Keys = (function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  let enabled = false;          // vim mode on/off
  let mode = 'NORMAL';          // NORMAL | INSERT | VISUAL | COMMAND | TERMINAL
  let region = 'editor';        // sidebar | editor | panel | activitybar
  let pending = '';             // key-sequence prefix (e.g. 'g')
  let pendingTimer = null;
  let lastEsc = 0;
  let cursorRow = null;         // tree keyboard cursor element

  const flash = (m) => { try { flashStatus(m); } catch (_) {} };

  // ---------------------------------------------------------------------------
  // Focus / context helpers
  // ---------------------------------------------------------------------------
  function isEditable(el) {
    if (!el) return false;
    const t = el.tagName;
    return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || el.isContentEditable;
  }
  function isTerminalFocused() {
    const el = document.activeElement;
    return !!(el && (el.classList && el.classList.contains('xterm-helper-textarea') || (el.closest && el.closest('.xterm'))));
  }
  function isCodeEditorFocused() { const el = document.activeElement; return !!(el && el.id === 'ce-ta'); }
  function activeSideView() { return $('.side-view:not(.hidden)'); }
  function overlayOpen() {
    return menuOpen || cmdlineOpen || paletteOpen ||
      !$('#modal-overlay').classList.contains('hidden') ||
      !$('#cred-overlay').classList.contains('hidden') ||
      !$('#wl-overlay').classList.contains('hidden');
  }

  // ---------------------------------------------------------------------------
  // Mode + status indicator
  // ---------------------------------------------------------------------------
  function setMode(m) { mode = m; paintMode(); }
  function paintMode() {
    const el = $('#status-mode'), rg = $('#status-region');
    if (!el) return;
    if (!enabled) { el.classList.add('hidden'); if (rg) rg.textContent = ''; return; }
    el.classList.remove('hidden');
    el.dataset.mode = mode;
    el.textContent = '-- ' + mode + ' --';
    if (rg) rg.textContent = (mode === 'NORMAL' || mode === 'VISUAL') ? '· ' + region : '';
  }
  // Derive mode from where focus is (unless a modal sub-mode owns it).
  function recompute() {
    if (!enabled) return;
    if (cmdlineOpen) { setMode('COMMAND'); return; }
    if (isTerminalFocused()) { setMode('TERMINAL'); region = 'panel'; paintMode(); return; }
    // The code editor is always a focused <textarea>; VimCode owns its mode
    // (NORMAL/INSERT/VISUAL) rather than auto-forcing INSERT.
    if (isCodeEditorFocused() && window.VimCode) { region = 'editor'; setMode(VimCode.getMode()); return; }
    if (isEditable(document.activeElement)) { setMode('INSERT'); return; }
    if (mode !== 'VISUAL') setMode('NORMAL');
  }
  // VimCode reports its mode changes here so the status bar stays in sync.
  function reflectVim(m) { if (!enabled) return; setMode(m === 'VLINE' ? 'VISUAL' : m); }

  // ---------------------------------------------------------------------------
  // Enable / toggle / persist
  // ---------------------------------------------------------------------------
  function setEnabled(on, persist) {
    enabled = !!on;
    const btn = $('#vim-toggle'); if (btn) { btn.classList.toggle('on', enabled); btn.setAttribute('aria-pressed', enabled); }
    if (!enabled) { clearCursor(); closeMenu(); closeCmdline(); closePalette(); if (window.VimCode && VimCode.disable) VimCode.disable(); }
    paintMode(); recompute();
    if (persist) fetch('/api/keymap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: enabled ? 'vim' : 'off' }) }).catch(() => {});
    flash(enabled ? 'Vim keys ON — Space for menu, : for command, Space ? for help' : 'Vim keys OFF');
  }
  function toggle() { setEnabled(!enabled, true); }

  // ---------------------------------------------------------------------------
  // Region focus
  // ---------------------------------------------------------------------------
  function focusRegion(r) {
    region = r;
    if (r === 'sidebar') { $('#sidebar').classList.remove('collapsed'); if (document.activeElement) document.activeElement.blur(); ensureCursor(); }
    else if (r === 'panel') { const p = $('#panel'); if (p.classList.contains('collapsed')) togglePanel(); try { focusActiveTerm(); } catch (_) {} }
    else if (r === 'activitybar') { if (document.activeElement) document.activeElement.blur(); }
    else { // editor
      const t = (typeof activeTab === 'function') ? activeTab() : null;
      if (t && t.kind === 'code') { const ta = $('#ce-ta'); if (ta) ta.focus(); }
      else { if (document.activeElement) document.activeElement.blur(); const d = $('#document'); if (d) { d.tabIndex = -1; } }
    }
    recompute(); paintMode();
  }
  function cycleRegion(back) {
    const order = ['sidebar', 'editor', 'panel'];
    let i = order.indexOf(region); if (i === -1) i = 1;
    i = (i + (back ? -1 : 1) + order.length) % order.length;
    focusRegion(order[i]);
  }

  // ---------------------------------------------------------------------------
  // Tree keyboard cursor (Explorer / Commands)
  // ---------------------------------------------------------------------------
  function treeRows() {
    const sv = activeSideView(); if (!sv) return [];
    // `.search-hit` so j/k/Enter also walk Search results, not just file trees.
    return $$('.tree-row, .search-hit', sv).filter((r) => r.offsetParent !== null);
  }
  function clearCursor() { if (cursorRow) cursorRow.classList.remove('kbd-cursor'); cursorRow = null; }
  function ensureCursor() {
    const rows = treeRows(); if (!rows.length) { clearCursor(); return; }
    if (!cursorRow || !rows.includes(cursorRow)) { clearCursor(); cursorRow = rows[0]; }
    cursorRow.classList.add('kbd-cursor');
    cursorRow.scrollIntoView({ block: 'nearest' });
  }
  function moveCursor(d) {
    const rows = treeRows(); if (!rows.length) return;
    let i = cursorRow ? rows.indexOf(cursorRow) : -1;
    i = Math.max(0, Math.min(rows.length - 1, (i === -1 ? 0 : i + d)));
    clearCursor(); cursorRow = rows[i]; cursorRow.classList.add('kbd-cursor');
    cursorRow.scrollIntoView({ block: 'nearest' });
  }
  function cursorTo(which) {
    const rows = treeRows(); if (!rows.length) return;
    clearCursor(); cursorRow = rows[which === 'last' ? rows.length - 1 : 0];
    cursorRow.classList.add('kbd-cursor'); cursorRow.scrollIntoView({ block: 'nearest' });
  }
  function openCursor() { if (cursorRow) { cursorRow.click(); setTimeout(ensureCursor, 30); } }
  // `_` : make the selected Explorer directory the new root (descend one level),
  // the counterpart to `-` (go up to the parent). Only for Explorer dir rows.
  // Cycle focus between the input fields of a sidebar form (wraps around), so
  // Tab/Shift+Tab walk e.g. the Global-tokens bars without leaving the form.
  function cycleFormInput(cur, dir) {
    const sv = cur.closest('.side-view'); if (!sv) return;
    const inputs = $$('input, textarea, select', sv).filter((el) => el.offsetParent !== null && !el.disabled);
    if (!inputs.length) return;
    let i = inputs.indexOf(cur); if (i === -1) i = 0;
    i = (i + dir + inputs.length) % inputs.length;
    const nx = inputs[i]; nx.focus(); try { nx.select(); } catch (_) {}
  }
  function descendIntoCursor() {
    if (!cursorRow) { flash('no selection'); return; }
    const rel = cursorRow.dataset.fsdir;
    if (!rel) { flash('select a directory to enter (— goes up)'); return; }
    if (typeof navigateInto !== 'function') return;
    const r = navigateInto(rel);
    const after = () => { clearCursor(); setTimeout(ensureCursor, 0); };
    if (r && typeof r.then === 'function') r.then(after); else setTimeout(after, 60);
  }
  function collapseCursor() {
    if (!cursorRow) return;
    const node = cursorRow.parentElement;
    if (node && node.classList.contains('open')) { cursorRow.click(); setTimeout(ensureCursor, 20); }
    else { // jump to parent row
      const parentNode = node && node.parentElement && node.parentElement.closest('.tree-node');
      const prow = parentNode && $('.tree-row', parentNode);
      if (prow) { clearCursor(); cursorRow = prow; cursorRow.classList.add('kbd-cursor'); cursorRow.scrollIntoView({ block: 'nearest' }); }
    }
  }

  // ---------------------------------------------------------------------------
  // Actions registry (command palette + command line)
  // ---------------------------------------------------------------------------
  function saveActive() { const t = activeTab && activeTab(); if (t && t.kind === 'diagram' && window.Diagram) Diagram.save(t); else if (typeof saveActiveCode === 'function') saveActiveCode(); }
  function nextTab(d) {
    const tabs = state.openTabs; if (!tabs.length) return;
    const cur = activeTab(); let i = cur ? tabs.indexOf(cur) : 0;
    i = (i + d + tabs.length) % tabs.length; activate(tabs[i]);
  }
  function gotoTab(n) { const t = state.openTabs[n - 1]; if (t) activate(t); }
  function closeActiveTab() { const t = activeTab && activeTab(); if (t) closeTab(t); }

  const ACTIONS = [
    { id: 'view.commands', label: 'View: Commands', keys: 'Space v c', run: () => showView('commands') },
    { id: 'view.explorer', label: 'View: Explorer', keys: 'Space v e', run: () => { showView('explorer'); focusRegion('sidebar'); } },
    { id: 'view.diagram', label: 'View: Diagram', keys: 'Space v d', run: () => showView('diagram') },
    { id: 'view.search', label: 'View: Search', keys: 'Space s s', run: () => showView('search') },
    { id: 'view.tokens', label: 'View: Global Tokens', keys: 'Space g g', run: () => showView('tokens') },
    { id: 'view.library', label: 'View: Library', keys: 'Space v l', run: () => showView('library') },
    { id: 'view.menu', label: 'View: Menu (checklist)', keys: 'Space v k', run: () => showView('menu') },
    { id: 'ui.sidebar', label: 'Toggle Sidebar', keys: 'Space v s', run: () => $('#sidebar').classList.toggle('collapsed') },
    { id: 'ui.panel', label: 'Toggle Terminal Panel', keys: 'Space v t', run: () => togglePanel() },
    { id: 'ui.maxpanel', label: 'Maximize Panel', keys: 'Space v z', run: () => toggleMaxPanel() },
    { id: 'tab.next', label: 'Next Tab', keys: 'gt', run: () => nextTab(1) },
    { id: 'tab.prev', label: 'Previous Tab', keys: 'gT', run: () => nextTab(-1) },
    { id: 'tab.close', label: 'Close Tab', keys: 'Space q', run: closeActiveTab },
    { id: 'file.save', label: 'Save', keys: ':w', run: saveActive },
    { id: 'term.new', label: 'Terminal: New', keys: 'Space t n', run: () => createTerminal() },
    { id: 'term.focus', label: 'Terminal: Focus', keys: 'Space t f', run: () => focusRegion('panel') },
    { id: 'term.move', label: 'Terminal: Move to Window', keys: 'Space t m', run: () => moveActiveToWindow() },
    { id: 'term.dir', label: 'Terminal: Set Session Dir', keys: 'Space t d', run: () => setSessionDirectory() },
    { id: 'cmd.setfolder', label: 'Commands: Set Folder', keys: 'Space c g', run: () => setCommandFolder() },
    { id: 'cmd.manifest', label: 'Commands: Generate Manifest', keys: 'Space c m', run: () => generateManifest() },
    { id: 'diagram.new', label: 'Diagram: New', keys: 'Space d n', run: () => Diagram && Diagram.newScratch() },
    { id: 'wl.view', label: 'Wordlists: Viewer', keys: 'Space w w', run: () => openWordlistViewer() },
    { id: 'cred.edit', label: 'Credentials: Editor', keys: 'Space u u', run: () => openCredEditorFlow() },
    { id: 'chk.set', label: 'Checklist: Set', keys: 'Space k s', run: () => setChecklist() },
    { id: 'chk.open', label: 'Checklist: Open', keys: 'Space k o', run: () => openChecklist() },
    { id: 'fs.up', label: 'Explorer: Up a Directory', keys: '-', run: () => goUpDir() },
    { id: 'fs.hidden', label: 'Explorer: Toggle Hidden', keys: ':set hidden', run: () => toggleHideDotfiles() },
    { id: 'help', label: 'Help: Keyboard Cheatsheet', keys: 'Space ?', run: () => openPalette() },
    { id: 'keys.off', label: 'Vim Keys: Toggle', keys: 'click vim', run: () => toggle() },
  ];
  const act = (id) => { const a = ACTIONS.find((x) => x.id === id); if (a) a.run(); };

  // ---------------------------------------------------------------------------
  // which-key leader menu
  // ---------------------------------------------------------------------------
  let menuOpen = false, menuStack = [];
  const R = (id) => () => act(id);               // run an action by id
  const M = (menu) => ({ menu });                // submenu
  const LEADER = {
    'Space': { label: 'command palette', run: () => openPalette() },
    '?': { label: 'help / cheatsheet', run: () => openPalette() },
    '1': { label: 'focus sidebar', run: () => focusRegion('sidebar') },
    '2': { label: 'focus editor', run: () => focusRegion('editor') },
    '3': { label: 'focus terminal', run: () => focusRegion('panel') },
    '0': { label: 'focus activity bar', run: () => focusRegion('activitybar') },
    'h': { label: 'focus ◀ sidebar', run: () => focusRegion('sidebar') },
    'l': { label: 'focus editor ▶', run: () => focusRegion('editor') },
    'j': { label: 'focus terminal ▼', run: () => focusRegion('panel') },
    'k': { label: 'focus editor ▲', run: () => focusRegion('editor') },
    'W': { label: '+windows', ...M({
      'h': { label: 'sidebar', run: () => focusRegion('sidebar') },
      'l': { label: 'editor', run: () => focusRegion('editor') },
      'j': { label: 'terminal', run: () => focusRegion('panel') },
      'k': { label: 'editor', run: () => focusRegion('editor') },
      'a': { label: 'activity bar', run: () => focusRegion('activitybar') },
      'w': { label: 'cycle', run: () => cycleRegion(false) },
      'p': { label: 'previous', run: () => cycleRegion(true) },
      'z': { label: 'maximize panel', run: () => toggleMaxPanel() },
    }) },
    'b': { label: '+buffers', ...M({
      'n': { label: 'next tab', run: () => nextTab(1) },
      'p': { label: 'prev tab', run: () => nextTab(-1) },
      'd': { label: 'close tab', run: closeActiveTab },
      'b': { label: 'list (palette)', run: () => openPalette('tab') },
    }) },
    'f': { label: '+files', ...M({
      'e': { label: 'explorer', run: () => { showView('explorer'); focusRegion('sidebar'); } },
      's': { label: 'save', run: saveActive },
      'u': { label: 'up dir', run: () => goUpDir() },
    }) },
    'c': { label: '+commands', ...M({
      'c': { label: 'open commands', run: () => showView('commands') },
      'g': { label: 'set folder', run: () => setCommandFolder() },
      'm': { label: 'gen manifest', run: () => generateManifest() },
    }) },
    'd': { label: '+diagram', ...M({
      'n': { label: 'new', run: () => Diagram && Diagram.newScratch() },
      'd': { label: 'open view', run: () => showView('diagram') },
      's': { label: 'save', run: saveActive },
      'i': { label: 'insert shape (hint)', run: () => { if (diagramActive()) openShapeHint(); else { showView('diagram'); openShapeHint(); } } },
      'f': { label: 'fit page', run: () => diagramActive() && Diagram.vim.fit() },
      'a': { label: 'select by hint', run: () => diagramActive() && openDiagramHint('select') },
      'c': { label: 'connect (hint)', run: () => diagramActive() && openDiagramHint('connect') },
      ']': { label: 'next page', run: () => diagramActive() && Diagram.vim.gotoPage(1) },
      '[': { label: 'prev page', run: () => diagramActive() && Diagram.vim.gotoPage(-1) },
    }) },
    't': { label: '+terminal', ...M({
      'f': { label: 'focus', run: () => focusRegion('panel') },
      't': { label: 'toggle panel', run: () => togglePanel() },
      'n': { label: 'new', run: () => createTerminal() },
      'm': { label: 'move to window', run: () => moveActiveToWindow() },
      'd': { label: 'set dir', run: () => setSessionDirectory() },
    }) },
    's': { label: '+search', ...M({
      's': { label: 'search panel', run: () => showView('search') },
    }) },
    'g': { label: '+tokens', ...M({
      'g': { label: 'global tokens', run: () => showView('tokens') },
    }) },
    'w': { label: '+wordlists', ...M({
      'w': { label: 'viewer', run: () => openWordlistViewer() },
    }) },
    'u': { label: '+credentials', ...M({
      'u': { label: 'editor', run: () => openCredEditorFlow() },
    }) },
    'k': { label: '+checklist', ...M({
      's': { label: 'set', run: () => setChecklist() },
      'o': { label: 'open', run: () => openChecklist() },
    }) },
    'v': { label: '+view/ui', ...M({
      's': { label: 'toggle sidebar', run: () => $('#sidebar').classList.toggle('collapsed') },
      't': { label: 'toggle terminal', run: () => togglePanel() },
      'z': { label: 'maximize panel', run: () => toggleMaxPanel() },
      'e': { label: 'explorer', run: () => showView('explorer') },
      'c': { label: 'commands', run: () => showView('commands') },
      'd': { label: 'diagram', run: () => showView('diagram') },
      'g': { label: 'tokens', run: () => showView('tokens') },
      'l': { label: 'library', run: () => showView('library') },
      'k': { label: 'checklist menu', run: () => showView('menu') },
    }) },
    'q': { label: 'close tab', run: closeActiveTab },
  };

  function openLeader() { menuStack = [{ node: LEADER, title: 'SPC' }]; menuOpen = true; renderMenu(); }
  function openSub(node, title) { menuStack.push({ node, title }); renderMenu(); }
  function closeMenu() { menuOpen = false; menuStack = []; const p = $('#wk-popup'); if (p) p.classList.add('hidden'); }
  function renderMenu() {
    const p = $('#wk-popup'); if (!p) return;
    const top = menuStack[menuStack.length - 1]; const node = top.node;
    const path = menuStack.map((s) => s.title).join(' ');
    let items = '';
    Object.keys(node).forEach((k) => {
      if (k === 'menu' || k === 'label' || k === 'run') return;
      const e = node[k]; const isSub = !!e.menu;
      items += `<div class="wk-item"><span class="wk-key">${escapeHtml(k === ' ' ? 'SPC' : k)}</span><span class="wk-arrow">→</span><span class="${isSub ? 'wk-sub' : 'wk-label'}">${escapeHtml(e.label || '')}</span></div>`;
    });
    p.innerHTML = `<div class="wk-title">${escapeHtml(path)}</div><div class="wk-grid">${items}</div>`;
    p.classList.remove('hidden');
  }
  function handleMenuKey(e) {
    const k = e.key;
    if (k === 'Escape') { closeMenu(); return; }
    if (k === 'Backspace') { if (menuStack.length > 1) { menuStack.pop(); renderMenu(); } else closeMenu(); return; }
    const node = menuStack[menuStack.length - 1].node;
    const key = (k === ' ') ? 'Space' : k;
    const entry = node[key];
    if (!entry) { flash('no mapping for "' + key + '"'); closeMenu(); return; }
    if (entry.menu) { openSub(entry.menu, key); return; }
    if (entry.run) { closeMenu(); try { entry.run(); } catch (err) { flash('key: ' + err.message); } }
  }

  // ---------------------------------------------------------------------------
  // Command line (:)
  // ---------------------------------------------------------------------------
  let cmdlineOpen = false, cmdlineKind = ':';
  function openCmdline(prefix) {
    cmdlineOpen = true; cmdlineKind = ':'; setMode('COMMAND');
    const bar = $('#cmdline'), inp = $('#cmdline-input'), pre = $('.cmdline-prefix', bar);
    if (pre) pre.textContent = ':';
    bar.classList.remove('hidden'); inp.value = prefix || ''; inp.focus();
  }
  // In-editor search prompt (/ or ?) — reuses the command line UI.
  function openSearch(dirChar) {
    cmdlineOpen = true; cmdlineKind = dirChar; setMode('COMMAND');
    const bar = $('#cmdline'), inp = $('#cmdline-input'), pre = $('.cmdline-prefix', bar);
    if (pre) pre.textContent = dirChar;
    bar.classList.remove('hidden'); inp.value = ''; inp.focus();
  }
  function closeCmdline() {
    cmdlineOpen = false; const bar = $('#cmdline'); if (bar) bar.classList.add('hidden');
    const inp = $('#cmdline-input'); if (inp) inp.blur();
    const pre = bar && $('.cmdline-prefix', bar); if (pre) pre.textContent = ':';
    // return focus to the code editor if that's the active tab (so vim stays live)
    const t = (typeof activeTab === 'function') ? activeTab() : null;
    if (enabled && t && t.kind === 'code') { const ta = $('#ce-ta'); if (ta) ta.focus(); }
    recompute();
  }
  function runCmdline(raw) {
    if (cmdlineKind === '/' || cmdlineKind === '?') { const term = raw; const dir = cmdlineKind === '/' ? 1 : -1; cmdlineKind = ':'; closeCmdline(); if (term && window.VimCode) VimCode.doSearch(term, dir); return; }
    const line = raw.trim(); closeCmdline(); if (!line) return;
    // :s / :%s substitution for the code editor
    const subm = /^(%)?s([\/#|])(.*)$/.exec(line);
    if (subm && window.VimCode) { const whole = !!subm[1]; const sep = subm[2]; const parts = subm[3].split(sep); VimCode.substitute(whole, parts[0] || '', parts[1] || '', parts[2] || ''); return; }
    const [cmd, ...rest] = line.split(/\s+/); const arg = rest.join(' ');
    switch (cmd) {
      case 'w': saveActive(); break;
      case 'q': closeActiveTab(); break;
      case 'wq': case 'x': saveActive(); closeActiveTab(); break;
      case 'qa': [...state.openTabs].forEach((t) => closeTab(t)); break;
      case 'e': case 'o': if (arg) { if (window.Diagram && Diagram.isDiagramPath(arg)) Diagram.openPath(arg); else openCodeFile(arg); } break;
      case 'term': createTerminal(); break;
      case 'diagram': if (window.Diagram) { if (arg) Diagram.openPath(arg); else Diagram.newScratch(); } break;
      case 'cd': if (arg) setSessionDirectory(); break;
      case 'tabn': nextTab(1); break;
      case 'tabp': nextTab(-1); break;
      case 'bd': closeActiveTab(); break;
      case 'find': case 'search': showView('search'); break;
      case 'help': openPalette(); break;
      case 'set':
        if (arg === 'hidden') toggleHideDotfiles();
        else if (arg === 'keys vim') setEnabled(true, true);
        else if (arg === 'keys off') setEnabled(false, true);
        else flash(':set ' + arg + ' — unknown'); break;
      default: flash('not a command: :' + cmd);
    }
  }

  // ---------------------------------------------------------------------------
  // Command palette (Space Space)
  // ---------------------------------------------------------------------------
  let paletteOpen = false, palItems = [], palSel = 0;
  function openPalette(filterKind) {
    paletteOpen = true;
    const ov = $('#kpalette-overlay'); ov.classList.remove('hidden');
    const inp = $('#kpalette-input'); inp.value = ''; inp.focus();
    palItems = (filterKind === 'tab')
      ? state.openTabs.map((t, i) => ({ id: 'buf' + i, label: 'Buffer: ' + t.name, keys: (i + 1) + 'gt', run: () => activate(t) }))
      : ACTIONS.slice();
    palSel = 0; renderPalette('');
  }
  function closePalette() { paletteOpen = false; const ov = $('#kpalette-overlay'); if (ov) ov.classList.add('hidden'); }
  function fuzzy(q, s) { q = q.toLowerCase(); s = s.toLowerCase(); let i = 0; for (const ch of s) { if (ch === q[i]) i++; if (i === q.length) return true; } return q.length === 0; }
  function renderPalette(q) {
    const list = $('#kpalette-list');
    const items = palItems.filter((a) => fuzzy(q, a.label + ' ' + (a.keys || '')));
    palSel = Math.max(0, Math.min(palSel, items.length - 1));
    list._items = items;
    if (!items.length) { list.innerHTML = '<div class="kpalette-empty">no matches</div>'; return; }
    list.innerHTML = items.map((a, i) => `<div class="kpalette-row${i === palSel ? ' sel' : ''}" data-i="${i}"><span>${escapeHtml(a.label)}</span><span class="kp-keys">${escapeHtml(a.keys || '')}</span></div>`).join('');
    const sel = list.querySelector('.sel'); if (sel) sel.scrollIntoView({ block: 'nearest' });
  }
  function paletteRun() { const list = $('#kpalette-list'); const items = list._items || []; const a = items[palSel]; closePalette(); if (a) try { a.run(); } catch (e) { flash('palette: ' + e.message); } }

  function escapeHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  // ---------------------------------------------------------------------------
  // Pending key-sequences (g…)
  // ---------------------------------------------------------------------------
  function setPending(p) { pending = p; clearTimeout(pendingTimer); pendingTimer = setTimeout(() => { pending = ''; }, 650); }
  function handlePending(key) {
    const p = pending; pending = ''; clearTimeout(pendingTimer);
    if (p === 'g') {
      if (key === 't') return nextTab(1), true;
      if (key === 'T') return nextTab(-1), true;
      if (key === 'g') { if (region === 'sidebar') cursorTo('first'); else scrollDoc(-1e9); return true; }
      if (key === '?') { openPalette(); return true; }
      if (/[1-9]/.test(key)) { gotoTab(+key); return true; }
    }
    if (p === 'y') { // yy — context copy
      if (key === 'y') {
        if (diagramActive()) { Diagram.vim.dup(); return true; }
        if (notebookActive()) { copyNbBlock(); return true; }
      }
      return true; // swallow the second key of a yy attempt
    }
    if (p === 'z') { // folds / zoom
      if (diagramActive()) { if (key === 'z') { Diagram.vim.fit(); return true; } if (key === '0') { Diagram.vim.zoomReset(); return true; } }
      if (key === 'R') { foldAll(false); return true; }
      if (key === 'M') { foldAll(true); return true; }
      if (key === 'a') { foldHere(); return true; }
      if (key === 'z') { scrollDoc(0); return true; }
      return true;
    }
    if (p === 'd') { if (key === 'd') { if (diagramActive()) Diagram.vim.del(); else if (region === 'sidebar') { /* reserved: fsDelete */ } return true; } return true; }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Editor-region content nav (notebook scroll)
  // ---------------------------------------------------------------------------
  function docEl() { const split = $('#editor-split'); return (split && !split.classList.contains('hidden')) ? $('#document') : null; }
  function scrollDoc(dy) { const d = docEl(); if (d) { if (Math.abs(dy) > 1e8) d.scrollTop = dy < 0 ? 0 : d.scrollHeight; else d.scrollTop += dy; return true; } return false; }

  // ---------------------------------------------------------------------------
  // Diagram canvas map (editor region, a diagram tab active)
  // ---------------------------------------------------------------------------
  function diagramActive() {
    if (!window.Diagram || !Diagram.vim) return false;
    const t = (typeof activeTab === 'function') ? activeTab() : null;
    return !!(t && t.kind === 'diagram') && !$('#diagram-editor').classList.contains('hidden');
  }
  function handleDiagram(t, e) {
    const D = Diagram.vim;
    switch (t) {
      case 'h': case 'j': case 'k': case 'l':
        if (D.hasSelection()) D.moveSelect(t); else D.panView(t); return true;
      case 'H': D.nudge('h', true); return true;
      case 'J': D.nudge('j', true); return true;
      case 'K': D.nudge('k', true); return true;
      case 'L': D.nudge('l', true); return true;
      case 'ArrowLeft': D.nudge('h', !e.shiftKey); return true;
      case 'ArrowRight': D.nudge('l', !e.shiftKey); return true;
      case 'ArrowUp': D.nudge('k', !e.shiftKey); return true;
      case 'ArrowDown': D.nudge('j', !e.shiftKey); return true;
      case 'Tab': D.cycle(false); return true;
      case 'i': case 'a': case 'r': case 'enter': case 'F2': D.editSelected(); return true;
      case 'v': D.selectAll(); return true;
      case 'x': case 'Delete': case 'Backspace': D.del(); return true;
      case 'p': D.dup(); return true;
      case 'u': D.undo(); return true;
      case 'ctrl+r': D.redo(); return true;
      case 'o': case 'O': D.addConnectedNode(); return true;
      case '=': case '+': D.zoomIn(); return true;
      case '-': D.zoomOut(); return true;
      case '0': D.zoomReset(); return true;
      case 's': openShapeHint(); return true;
      case 'f': openDiagramHint('select'); return true;
      case 'c': openDiagramHint('connect'); return true;
      case ']': D.order(true); return true;
      case '[': D.order(false); return true;
      case 'f2': D.editSelected(); return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Notebook content map (editor region, a notebook/command page)
  // ---------------------------------------------------------------------------
  let nbBlock = null;
  function nbBlocks() { const d = docEl(); return d ? $$('.codewrap', d).filter((w) => w.offsetParent !== null) : []; }
  function clearNbBlock() { if (nbBlock) nbBlock.classList.remove('kbd-block'); nbBlock = null; }
  function moveNbBlock(dir) {
    const bs = nbBlocks(); if (!bs.length) return false;
    let i = nbBlock ? bs.indexOf(nbBlock) : -1;
    i = Math.max(0, Math.min(bs.length - 1, (i === -1 ? (dir < 0 ? 0 : 0) : i + dir)));
    if (nbBlock) nbBlock.classList.remove('kbd-block');
    nbBlock = bs[i]; nbBlock.classList.add('kbd-block'); nbBlock.scrollIntoView({ block: 'center' });
    return true;
  }
  function runNbBlock() { if (!nbBlock || !nbBlocks().includes(nbBlock)) { if (!moveNbBlock(1)) return false; } const b = nbBlock.querySelector('.run'); if (b) { b.click(); return true; } return false; }
  function copyNbBlock() { if (!nbBlock) { if (!moveNbBlock(1)) return false; } const b = nbBlock.querySelector('.copy'); if (b) { b.click(); return true; } return false; }
  function foldAll(collapsed) { const d = docEl(); if (!d) return false; $$('h2', d).forEach((h) => { if (h.classList.contains('collapsed') !== collapsed) h.click(); }); return true; }
  function foldHere() {
    const d = docEl(); if (!d) return false;
    const ref = nbBlock || d; let n = ref.previousElementSibling || (nbBlock ? null : null);
    // walk up to the nearest preceding heading
    let node = nbBlock ? nbBlock : d.firstElementChild;
    let h = null;
    if (nbBlock) { let p = nbBlock; while (p) { if (/^H[2-3]$/.test(p.tagName)) { h = p; break; } p = p.previousElementSibling; } }
    if (!h) h = d.querySelector('h2');
    if (h) { h.click(); return true; }
    return false;
  }
  function notebookActive() {
    const t = (typeof activeTab === 'function') ? activeTab() : null;
    return !!(t && t.kind === 'notebook') && !!docEl();
  }

  // ---------------------------------------------------------------------------
  // Hint mode (f / F) — Vimium-style labels over targets
  // ---------------------------------------------------------------------------
  const HINT_ALPHA = 'asdfghjklqwertyuiopzxcvbnm';
  let hintOpen = false, hintMap = null, hintBuf = '', hintLayer = null;
  function hintLabels(n) {
    const a = HINT_ALPHA.split('');
    if (n <= a.length) return a.slice(0, n);
    const out = []; for (const x of a) for (const y of a) { out.push(x + y); if (out.length >= n) return out; }
    return out;
  }
  function openHintItems(items) {
    if (!items.length) { flash('no targets'); return; }
    closeHint();
    hintOpen = true; hintBuf = ''; hintMap = {};
    hintLayer = document.createElement('div'); hintLayer.className = 'hint-layer';
    const labels = hintLabels(items.length);
    items.forEach((it, i) => {
      const lab = labels[i].toUpperCase();
      hintMap[lab] = it;
      const el = document.createElement('div'); el.className = 'hint-tag'; el.dataset.lab = lab; el.textContent = lab;
      el.style.left = Math.max(2, it.x) + 'px'; el.style.top = Math.max(2, it.y) + 'px';
      hintLayer.appendChild(el);
    });
    document.body.appendChild(hintLayer);
  }
  function closeHint() { hintOpen = false; hintBuf = ''; hintMap = null; if (hintLayer) { hintLayer.remove(); hintLayer = null; } }
  function hintType(ch) {
    hintBuf += ch.toUpperCase();
    const keys = Object.keys(hintMap);
    const matches = keys.filter((k) => k.startsWith(hintBuf));
    if (!matches.length) { closeHint(); return; }
    if (hintLayer) $$('.hint-tag', hintLayer).forEach((t) => t.classList.toggle('hint-dim', !t.dataset.lab.startsWith(hintBuf)));
    if (matches.length === 1 && matches[0] === hintBuf) { const it = hintMap[hintBuf]; closeHint(); try { it.run(); } catch (e) { flash('hint: ' + e.message); } }
  }
  // Gather generic clickable DOM targets within a root.
  function domHintItems(root) {
    const sel = 'button:not([disabled]), a[href], .tree-row, .act[data-view], .tab, .dg-pitem, .dg-tb, .dg-fbtn, .dg-chip, .ts-opt, input:not([type=hidden]), select, textarea';
    const seen = new Set(); const items = [];
    $$(sel, root).forEach((el) => {
      if (el.offsetParent === null && el !== document.activeElement) return;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return;
      if (seen.has(el)) return; seen.add(el);
      items.push({ x: r.left, y: r.top, run: () => activateEl(el) });
    });
    return items;
  }
  function activateEl(el) {
    if (isEditable(el)) { el.focus(); recompute(); return; }
    el.click();
    setTimeout(recompute, 0);
  }
  function regionRoot() {
    if (region === 'sidebar') return activeSideView() || $('#sidebar');
    if (region === 'panel') return $('#panel');
    if (region === 'activitybar') return $('.activitybar');
    return $('#editor-region') || $('#editor-split') || $('#diagram-editor') || document.body;
  }
  function openHint(scope) {
    const root = scope === 'app' ? document.body : regionRoot();
    openHintItems(domHintItems(root));
  }
  function openDiagramHint(kind) {
    if (!diagramActive()) return;
    const pts = Diagram.vim.shapeHints();
    const r = $('#dg-canvas-wrap').getBoundingClientRect();
    const items = pts.map((p) => ({ x: p.x, y: p.y, run: () => { if (kind === 'connect') Diagram.vim.connectSelectionTo(p.id); else Diagram.vim.selectShape(p.id); } }));
    openHintItems(items);
  }
  function openShapeHint() {
    // label every palette shape; picking drops it at canvas center
    showView('diagram');
    const groups = Diagram.vim.paletteItems();
    const flat = []; groups.forEach((g) => g.items.forEach((it) => flat.push(it)));
    // position labels over the rendered palette tiles when present
    const tiles = $$('#dg-palette .dg-pitem');
    let items;
    if (tiles.length) items = tiles.map((el) => { const r = el.getBoundingClientRect(); const k = el.dataset.k; return { x: r.left + 4, y: r.top + 4, run: () => Diagram.vim.insertShapeByKey(k) }; });
    else items = flat.map((it, i) => ({ x: 20, y: 60 + i * 20, run: () => Diagram.vim.insertShapeByKey(it.k) }));
    openHintItems(items);
  }
  function handleHintKey(e) {
    const k = e.key;
    e.preventDefault(); e.stopPropagation();
    if (k === 'Escape' || k === 'Backspace') { closeHint(); return; }
    if (k.length === 1 && /[a-zA-Z]/.test(k)) hintType(k);
  }

  // ---------------------------------------------------------------------------
  // NORMAL dispatch
  // ---------------------------------------------------------------------------
  function token(e) {
    const k = e.key;
    if (k === ' ') return 'space';
    if (k === 'Escape') return 'escape';
    if (k === 'Enter') return 'enter';
    if (e.ctrlKey && k.length === 1) return 'ctrl+' + k.toLowerCase();
    return k; // preserves case (g vs G)
  }
  function handleNormal(t) {
    // region: sidebar tree
    if (region === 'sidebar') {
      switch (t) {
        case 'j': moveCursor(1); return true;
        case 'k': moveCursor(-1); return true;
        case 'l': case 'enter': openCursor(); return true;
        case 'h': collapseCursor(); return true;
        case 'G': cursorTo('last'); return true;
        case '-': goUpDir(); return true;
        case '_': descendIntoCursor(); return true;
      }
    }
    // region: editor content
    if (region === 'editor') {
      // diagram canvas owns the editor keymap when a diagram tab is active
      if (diagramActive()) { if (handleDiagram(t, lastEvent)) return true; }
      // notebook document
      if (notebookActive()) {
        switch (t) {
          case 'Tab': moveNbBlock(lastEvent && lastEvent.shiftKey ? -1 : 1); return true;
          case 'enter': if (runNbBlock()) return true; break;
          case 'n': if (moveNbBlock(1)) return true; break;
          case 'N': if (moveNbBlock(-1)) return true; break;
        }
      }
      switch (t) {
        case 'j': if (scrollDoc(40)) return true; break;
        case 'k': if (scrollDoc(-40)) return true; break;
        case 'ctrl+d': if (scrollDoc(300)) return true; break;
        case 'ctrl+u': if (scrollDoc(-300)) return true; break;
        case 'G': if (scrollDoc(1e9)) return true; break;
      }
    }
    return false;
  }

  let lastEvent = null;
  function onKeyDown(e) {
    if (!enabled) return;
    lastEvent = e;

    // Ignore modifier-only keydowns. A Shift/Ctrl/Alt/Meta press fires its own
    // keydown *before* the key it modifies; without this it would consume a
    // pending sequence or close the which-key menu, breaking every shifted
    // mapping (zR, zM, gT, Space W, …). The real combo is still seen on the
    // letter's keydown via e.shiftKey/e.ctrlKey.
    if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta' || e.key === 'CapsLock') return;

    // HINT: labels own all keys until typed/cancelled.
    if (hintOpen) { handleHintKey(e); return; }

    // TERMINAL: pass through to the PTY; Esc never leaks, double-Esc exits.
    if (isTerminalFocused()) {
      if (e.key === 'Escape') {
        // Never forward Esc to the shell. A lone Esc at a vi-mode (`set -o vi`)
        // readline prompt silently switches it to command mode, so the next
        // injected command (Run) is parsed as vi editing keys and corrupted
        // (e.g. `nmap…` → `:map…`). The first Esc used to pass through here on the
        // assumption it was "harmless at the prompt" — it isn't. Double-Esc still
        // exits the terminal; to send a literal Esc to a full-screen program
        // running inside the terminal (vim/less), use Ctrl-[ (it passes through).
        e.preventDefault(); e.stopPropagation();
        const now = Date.now();
        if (now - lastEsc < 400) { lastEsc = 0; exitTerminal(); }
        else lastEsc = now;
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && 'lae'.includes((e.key || '').toLowerCase())
                 && !(typeof termInAltScreen === 'function' && termInAltScreen())) {
        // At the shell prompt (not a full-screen program), make the universal
        // line-editing keys work regardless of readline mode. bash vi-insert does
        // NOT bind these (it self-inserts ^L/^A/^E); emacs mode does. We remap to
        // the Home/End/clear equivalents, which readline honors in every keymap.
        // Guarded by termInAltScreen() so tmux's Ctrl-A prefix, vim, less etc.
        // still receive these keys raw.
        const k = e.key.toLowerCase();
        e.preventDefault(); e.stopPropagation();
        try {
          if (k === 'l') clearActiveTerm();                 // clear screen
          else if (k === 'a') termSend('\x1b[H');           // beginning of line
          else if (k === 'e') termSend('\x1b[F');           // end of line
        } catch (_) {}
      }
      return;
    }

    // Overlay sub-modes own all keys.
    if (menuOpen) { e.preventDefault(); e.stopPropagation(); handleMenuKey(e); return; }
    if (paletteOpen) { handlePaletteKey(e); return; }
    if (cmdlineOpen) return; // its input handles keys

    // Code editor: VimCode owns the modal keymap for #ce-ta.
    if (isCodeEditorFocused() && window.VimCode) {
      const vm = VimCode.getMode();
      if (vm === 'NORMAL') {
        const tk = token(e);
        if (tk === 'space') { e.preventDefault(); e.stopPropagation(); openLeader(); return; }
        if (tk === ':') { e.preventDefault(); e.stopPropagation(); openCmdline(''); return; }
      }
      VimCode.key(e);
      recompute();
      return;
    }

    // INSERT: only Esc escapes to NORMAL.
    if (isEditable(document.activeElement)) {
      const ae = document.activeElement;
      if (e.key === 'Escape') { ae.blur(); setMode('NORMAL'); return; }
      // Search box: Enter leaves INSERT and drops onto the results so j/k can
      // walk them (Enter on a result opens it). focusRegion('sidebar') blurs the
      // input, sets NORMAL, and puts the cursor on the first result.
      if (ae.id === 'search-input' && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); focusRegion('sidebar'); return; }
      // Sidebar input forms (Global tokens, …): Tab / Shift+Tab cycle the fields
      // within the form instead of tabbing out to the rest of the page.
      if (e.key === 'Tab' && ae.closest && ae.closest('.side-view')) { e.preventDefault(); e.stopPropagation(); cycleFormInput(ae, e.shiftKey ? -1 : 1); return; }
      return;
    }

    const t = token(e);
    if (pending) { if (handlePending(t)) { e.preventDefault(); e.stopPropagation(); } return; }
    if (t === 'escape') { clearCursor(); setMode('NORMAL'); return; }
    if (t === 'space') { e.preventDefault(); e.stopPropagation(); openLeader(); return; }
    if (t === ':') { e.preventDefault(); e.stopPropagation(); openCmdline(''); return; }
    if (t === 'g') { setPending('g'); e.preventDefault(); e.stopPropagation(); return; }
    if (t === 'F') { e.preventDefault(); e.stopPropagation(); openHint('app'); return; }
    // 'f' hints the FOCUSED region. Only route it to the diagram's shape-hint when
    // the editor region (with a diagram) actually holds focus — otherwise (activity
    // bar, terminal panel, …) it must hint that region even if a diagram tab is open.
    // (sidebar is excluded: it uses the j/k tree cursor.)
    if (t === 'f' && region !== 'sidebar' && !(region === 'editor' && diagramActive())) { e.preventDefault(); e.stopPropagation(); openHint('region'); return; }
    if ((t === 'y' || t === 'z' || t === 'd') && (region === 'editor' || region === 'sidebar')) {
      // only intercept as a prefix where it has a binding
      if (t === 'd' && region !== 'sidebar' && !diagramActive()) { /* fall through */ }
      else { setPending(t); e.preventDefault(); e.stopPropagation(); return; }
    }
    if (t === '/') { e.preventDefault(); e.stopPropagation(); showView('search'); return; }
    if (handleNormal(t)) { e.preventDefault(); e.stopPropagation(); }
  }

  function handlePaletteKey(e) {
    const k = e.key;
    if (k === 'Escape') { e.preventDefault(); closePalette(); return; }
    if (k === 'Enter') { e.preventDefault(); paletteRun(); return; }
    if (k === 'ArrowDown' || (e.ctrlKey && k === 'n')) { e.preventDefault(); palSel++; renderPalette($('#kpalette-input').value); return; }
    if (k === 'ArrowUp' || (e.ctrlKey && k === 'p')) { e.preventDefault(); palSel = Math.max(0, palSel - 1); renderPalette($('#kpalette-input').value); return; }
    // other keys fall through to the input (filtering handled on input event)
  }

  function exitTerminal() {
    try { if (document.activeElement) document.activeElement.blur(); } catch (_) {}
    region = 'editor'; setMode('NORMAL'); focusRegion('editor');
  }

  // ---------------------------------------------------------------------------
  // Init
  // ---------------------------------------------------------------------------
  function init() {
    // toggle button
    const btn = $('#vim-toggle');
    if (btn) btn.addEventListener('click', toggle);
    // command line input
    const ci = $('#cmdline-input');
    if (ci) ci.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); runCmdline(ci.value); }
      else if (e.key === 'Escape') { e.preventDefault(); closeCmdline(); }
      e.stopPropagation();
    });
    // palette input filtering
    const pi = $('#kpalette-input');
    if (pi) {
      pi.addEventListener('input', () => { palSel = 0; renderPalette(pi.value); });
      pi.addEventListener('keydown', (e) => { if (['Enter', 'Escape', 'ArrowUp', 'ArrowDown'].includes(e.key) || (e.ctrlKey && (e.key === 'n' || e.key === 'p'))) { handlePaletteKey(e); e.stopPropagation(); } });
    }
    $('#kpalette-overlay') && $('#kpalette-overlay').addEventListener('click', (e) => { if (e.target.id === 'kpalette-overlay') closePalette(); });
    $('#kpalette-list') && $('#kpalette-list').addEventListener('click', (e) => { const r = e.target.closest('.kpalette-row'); if (r) { palSel = +r.dataset.i; paletteRun(); } });

    // central dispatcher (capture phase so we pre-empt app/diagram handlers)
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', (e) => {
      if (enabled && e.target && e.target.id === 'ce-ta' && window.VimCode) VimCode.onFocus();
      recompute();
    });
    document.addEventListener('focusout', () => setTimeout(recompute, 0));

    // initial state from server config
    setEnabledSilent(state.keymap === 'vim');
  }
  function setEnabledSilent(on) { enabled = !!on; const btn = $('#vim-toggle'); if (btn) btn.classList.toggle('on', enabled); if (!enabled && window.VimCode && VimCode.disable) VimCode.disable(); paintMode(); recompute(); }

  function saveAndClose() { saveActive(); setTimeout(closeActiveTab, 150); }
  return { init, toggle, setMode, isEnabled: () => enabled, focusRegion, reflectVim, saveAndClose, openSearch };
})();
