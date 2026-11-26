'use strict';

/* VSCrack client */

const SENT_RE = /\u0001VSCRKTOK_([A-Za-z0-9_]+)_KOTKRCSV\u0001/g;

const state = {
  globalTokens: [], globalValues: {},
  commandTree: null, commandRoot: '', filesRoot: '',
  openTabs: [], activePath: null, index: [], workDir: '', repoRoot: '',
  hideDotfiles: false,
  wordlists: { file: '', groups: [] },
  credentials: { file: '', creds: [] },
  // Expanded-folder memory so trees keep their shape across reloads/edits.
  cmdExpanded: null,           // Set of command-tree dir paths (null = uninitialised)
  fsExpanded: new Set(),       // Set of explorer dir paths
};
const WORDLIST_TOKEN = 'WORDLIST';
const CRED_TOKENS = { user: 'USER', pass: 'PASSWORD' };
const CMD_ROOT_KEY = '\u0000cmdroot'; // stable key for the command-tree root node
const setExpanded = (set, key, open) => { if (open) set.add(key); else set.delete(key); };
let POPOUT = false; // true in a window holding a single tab moved out of the main one

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const cssEsc = (s) => s.replace(/"/g, '\\"');
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// ---------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------
function page(color, label) {
  return `<svg class="ficon" viewBox="0 0 16 16"><path d="M4 1.3h4.6L12.7 5.4V13.4a1.3 1.3 0 0 1-1.3 1.3H4a1.3 1.3 0 0 1-1.3-1.3V2.6A1.3 1.3 0 0 1 4 1.3z" fill="${color}" opacity=".16"/><path d="M8.4 1.3 12.7 5.4H9.7a1.3 1.3 0 0 1-1.3-1.3z" fill="${color}" opacity=".55"/><path d="M4 1.3h4.6L12.7 5.4V13.4a1.3 1.3 0 0 1-1.3 1.3H4a1.3 1.3 0 0 1-1.3-1.3V2.6A1.3 1.3 0 0 1 4 1.3z" fill="none" stroke="${color}" stroke-width=".85"/>${label ? `<text x="7.7" y="12" font-size="5.1" fill="${color}" text-anchor="middle" font-family="monospace" font-weight="700">${label}</text>` : ''}</svg>`;
}
function folderSvg(open) {
  const c = '#c09553';
  const d = open
    ? 'M1.5 3.6h4l1.2 1.3h7.8l-1.3 7.6a.8.8 0 0 1-.8.7H2.4a.9.9 0 0 1-.9-.9z'
    : 'M1.5 3.6h4l1.2 1.3h7.8v7.4a.9.9 0 0 1-.9.9H2.4a.9.9 0 0 1-.9-.9z';
  return `<svg class="ficon" viewBox="0 0 16 16"><path d="${d}" fill="${c}" opacity=".9"/></svg>`;
}
const ICON_MAP = {
  md: ['#519aba', 'M'], markdown: ['#519aba', 'M'],
  html: ['#e37933', '<>'], htm: ['#e37933', '<>'], xml: ['#e37933', '<>'],
  js: ['#cbcb41', 'JS'], mjs: ['#cbcb41', 'JS'], cjs: ['#cbcb41', 'JS'], jsx: ['#cbcb41', 'JS'],
  ts: ['#4a90c6', 'TS'], tsx: ['#4a90c6', 'TS'],
  json: ['#cbcb41', '{}'], css: ['#519aba', '#'], scss: ['#cf649a', '#'], less: ['#2b5e8c', '#'],
  sh: ['#89e051', '$'], bash: ['#89e051', '$'], zsh: ['#89e051', '$'], env: ['#89e051', ''],
  svg: ['#b267e6', ''], png: ['#a074c4', ''], jpg: ['#a074c4', ''], jpeg: ['#a074c4', ''], gif: ['#a074c4', ''],
  py: ['#4584b6', 'PY'], pyc: ['#4584b6', 'PY'], go: ['#00ADD8', 'GO'], rs: ['#dea584', 'RS'],
  c: ['#599eff', 'C'], h: ['#a074c4', 'H'], cpp: ['#599eff', '++'], cc: ['#599eff', '++'],
  cs: ['#68217a', 'C#'], java: ['#cc3e44', 'J'], php: ['#8892be', 'P'], rb: ['#cc342d', 'RB'],
  swift: ['#f05138', 'SW'], kt: ['#a97bff', 'KT'], lua: ['#000080', 'LU'], pl: ['#a3be8c', 'PL'],
  sql: ['#dad8d8', 'SQL'], yml: ['#cb9800', 'Y'], yaml: ['#cb9800', 'Y'], toml: ['#9c6b3c', 'T'],
  ini: ['#6d8086', ''], conf: ['#6d8086', ''], cfg: ['#6d8086', ''], config: ['#6d8086', ''],
  txt: ['#c5c5c5', ''], log: ['#8a8a8a', ''], pdf: ['#e2504e', ''], lock: ['#787878', ''],
  gitignore: ['#f14c4c', ''], dockerfile: ['#2496ed', ''], makefile: ['#6d8086', ''],
  diff: ['#89e051', ''], patch: ['#89e051', ''],
};
function iconFor(name, isDir, open) {
  if (isDir) return folderSvg(open);
  const base = name.toLowerCase();
  let key = base.includes('.') ? base.split('.').pop() : base;
  if (base === 'dockerfile') key = 'dockerfile';
  if (base === 'makefile') key = 'makefile';
  if (base === '.gitignore') key = 'gitignore';
  const [c, l] = ICON_MAP[key] || ['#8aa0ad', ''];
  return page(c, l);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  const hash = decodeURIComponent(location.hash);
  // Popout windows (a tab moved out via its context menu) render a single
  // document with the workbench chrome hidden; "Run" is routed back to the
  // main window's focused terminal.
  POPOUT = /(?:[#&])popout=1(?:&|$)/.test(hash);
  if (POPOUT) document.body.classList.add('popout');

  const cfg = await fetch('/api/config').then((r) => r.json());
  state.globalTokens = cfg.globalTokens;
  state.workDir = cfg.workDir;
  state.repoRoot = cfg.repoRoot;
  state.commandRoot = cfg.commandRoot;
  state.filesRoot = cfg.filesRoot;
  state.keymap = cfg.keymap || 'off';

  loadGlobalValues();
  buildGlobalTokenForm();
  wireActivityBar();
  wireChrome();
  wireMenus();
  wireModal();
  wireCodeEditor();
  wireDocLinks();
  wireWordlists();
  wireCredentials();
  if (window.Diagram) {
    Diagram.init();
    $('#dg-side-new').addEventListener('click', () => Diagram.newScratch());
    $('#dg-side-open').addEventListener('click', async () => { const p = await showModal('Open Diagram', '', 'Path under the Explorer root to a .drawio file.'); if (p && p.trim()) Diagram.openPath(p.trim()); });
  }
  if (window.Keys) Keys.init();
  wireTokenSync();
  initResizers();
  if (!POPOUT) initTerminal();

  if (!POPOUT) {
    await loadCommandTree();
    loadFilesRoot();
    buildIndex();
  }
  loadWordlists();
  loadCredentials();
  if (!POPOUT) loadChecklist();
  updateStatus();

  const mo = hash.match(/(?:[#&])open=([^&]+)/);
  const mc = hash.match(/(?:[#&])code=([^&]+)/);
  if (mo) openFile(mo[1]);
  if (mc) { if (!POPOUT) showView('explorer'); openCodeFile(mc[1]); }
  const md = hash.match(/(?:[#&])diagram=([^&]+)/);
  if (md && window.Diagram) {
    $$('.act[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === 'diagram'));
    $$('.side-view').forEach((v) => v.classList.toggle('hidden', v.dataset.view !== 'diagram'));
    Diagram.openPath(md[1]);
  }
}
// Keep global token values in sync across the main window and every popout:
// localStorage writes fire a `storage` event in the OTHER same-origin windows.
function wireTokenSync() {
  window.addEventListener('storage', (e) => {
    if (!e.key || !e.key.startsWith('vscrk_tok_')) return;
    const t = e.key.slice('vscrk_tok_'.length);
    if (!state.globalTokens.includes(t)) return;
    state.globalValues[t] = e.newValue || '';
    const inp = $(`#global-token-form input[data-token="${cssEsc(t)}"]`);
    if (inp) { inp.value = state.globalValues[t]; inp.classList.toggle('filled', !!state.globalValues[t]); }
    syncStripInputs(t, state.globalValues[t]);
    applyActiveTokens(); updateStatus();
    if (t === CRED_TOKENS.user || t === CRED_TOKENS.pass) renderCredPicker();
  });
}

// ---------------------------------------------------------------------------
// Global tokens
// ---------------------------------------------------------------------------
function loadGlobalValues() {
  state.globalTokens.forEach((t) => { state.globalValues[t] = localStorage.getItem('vscrk_tok_' + t) || ''; });
}
function saveGlobalValue(t, v) { state.globalValues[t] = v; localStorage.setItem('vscrk_tok_' + t, v); }
function buildGlobalTokenForm() {
  const form = $('#global-token-form');
  form.innerHTML = '';
  state.globalTokens.forEach((t) => {
    const field = document.createElement('div');
    field.className = 'token-field';
    field.innerHTML = `<label>&lt;${t}&gt;</label><input data-token="${t}" />`;
    const input = $('input', field);
    input.value = state.globalValues[t] || '';
    if (input.value) input.classList.add('filled');
    input.addEventListener('input', () => {
      saveGlobalValue(t, input.value);
      input.classList.toggle('filled', !!input.value);
      syncStripInputs(t, input.value);
      applyActiveTokens(); updateStatus();
      if (t === CRED_TOKENS.user || t === CRED_TOKENS.pass) renderCredPicker();
    });
    form.appendChild(field);
  });
}

// ---------------------------------------------------------------------------
// Command notebook explorer
// ---------------------------------------------------------------------------
async function loadCommandTree() {
  state.commandTree = await fetch('/api/command-tree').then((r) => r.json());
  buildCommandTree();
}
function buildCommandTree() {
  if (!state.cmdExpanded) state.cmdExpanded = new Set([CMD_ROOT_KEY]); // root open by default
  const tree = $('#command-tree');
  const lib = $('#library-tree');
  tree.innerHTML = ''; lib.innerHTML = '';
  $('#cmd-root').textContent = state.commandRoot;

  const roots = (state.commandTree.tree || []);
  const rootNode = document.createElement('div');
  const rootOpen = state.cmdExpanded.has(CMD_ROOT_KEY);
  rootNode.className = 'tree-node dir' + (rootOpen ? ' open' : '');
  rootNode.innerHTML = `<div class="tree-row root-row"><span class="twisty">&#9654;</span><span class="label">${esc(state.commandTree.root)}</span></div>`;
  const rootKids = document.createElement('div');
  rootKids.className = 'tree-children';
  roots.filter((n) => n.name !== 'LIBRARY').forEach((n) => rootKids.appendChild(renderCmdNode(n)));
  rootNode.appendChild(rootKids);
  $('.tree-row', rootNode).addEventListener('click', () => {
    rootNode.classList.toggle('open');
    setExpanded(state.cmdExpanded, CMD_ROOT_KEY, rootNode.classList.contains('open'));
  });
  tree.appendChild(rootNode);

  roots.forEach((node) => collectLibrary(node, lib));
}
function collectLibrary(node, lib) {
  if (node.name === 'LIBRARY') { (node.children || []).forEach((c) => lib.appendChild(renderCmdNode(c))); return; }
  (node.children || []).forEach((c) => collectLibrary(c, lib));
}
function renderCmdNode(node) {
  const el = document.createElement('div');
  el.className = 'tree-node ' + node.type;
  if (node.type === 'dir') {
    const children = (node.children || []).filter((c) => c.name !== 'LIBRARY');
    const open = state.cmdExpanded.has(node.path);
    if (open) el.classList.add('open');
    el.innerHTML = `<div class="tree-row"><span class="twisty">&#9654;</span>${folderSvg(open)}<span class="label">${esc(node.name)}</span></div>`;
    const kids = document.createElement('div');
    kids.className = 'tree-children';
    children.forEach((c) => kids.appendChild(renderCmdNode(c)));
    el.appendChild(kids);
    const row = $('.tree-row', el);
    row.addEventListener('click', () => {
      el.classList.toggle('open');
      const nowOpen = el.classList.contains('open');
      row.querySelector('.ficon').outerHTML = folderSvg(nowOpen);
      setExpanded(state.cmdExpanded, node.path, nowOpen);
    });
  } else {
    el.innerHTML = `<div class="tree-row" data-cmd="${esc(node.path)}"><span class="twisty"></span>${iconFor(node.name, false)}<span class="label">${esc(node.name.replace(/\.md$/, ''))}</span></div>`;
    $('.tree-row', el).addEventListener('click', () => openFile(node.path));
  }
  return el;
}

// ---------------------------------------------------------------------------
// File explorer (lazy)
// ---------------------------------------------------------------------------
// Dotfile filter: when "Hide ." is active, drop entries whose name starts with '.'.
function visibleEntries(entries) {
  return state.hideDotfiles ? (entries || []).filter((e) => !e.name.startsWith('.')) : (entries || []);
}
async function loadFilesRoot() {
  $('#files-root').textContent = state.filesRoot;
  const data = await fetch('/api/fs?path=').then((r) => r.json());
  const root = $('#files-tree');
  root.innerHTML = '';
  if (data.error) {
    root.appendChild(fsMessageNode(data.error));
  } else {
    visibleEntries(data.entries).forEach((e) => root.appendChild(renderFsNode(e)));
  }
  updateFsUpButton();
  await restoreFsExpansion();
}
// Re-open every remembered explorer directory after a rebuild. Processing paths
// shallowest-first means a parent's children are in the DOM before its nested
// directories are reached, so the whole expanded shape is restored.
async function restoreFsExpansion() {
  if (!state.fsExpanded.size) return;
  const paths = [...state.fsExpanded].sort((a, b) => a.split('/').length - b.split('/').length);
  for (const p of paths) {
    const row = $(`#files-tree .tree-row[data-fsdir="${cssEsc(p)}"]`);
    if (row && row._expand && !row.closest('.tree-node').classList.contains('open')) {
      await row._expand();
    }
  }
}
// Join a relative explorer path onto the current root to get an absolute path.
function joinPath(root, rel) {
  if (!rel) return root;
  return (root === '/' ? '' : root) + '/' + rel;
}
// Rebase the explorer tree onto an absolute directory (shared by up/down nav).
async function setExplorerRoot(target) {
  try {
    const res = await fetch('/api/fs-root', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: target }) });
    const data = await res.json();
    if (!res.ok) { flashStatus('Explorer: ' + (data.error || 'failed')); return false; }
    state.filesRoot = data.filesRoot;
    state.fsExpanded.clear(); // new root → relative paths change meaning; start fresh
    $('#files-root').textContent = state.filesRoot;
    const root = $('#files-tree');
    root.innerHTML = '';
    visibleEntries(data.entries).forEach((e) => root.appendChild(renderFsNode(e)));
    updateFsUpButton();
    return true;
  } catch (e) { flashStatus('Explorer: ' + e.message); return false; }
}
// Descend into a directory (double-click): its contents become the first layer.
function navigateInto(rel) { return setExplorerRoot(joinPath(state.filesRoot, rel)); }
// Toggle hiding of dotfiles/dot-directories, then rebuild the tree.
function toggleHideDotfiles() {
  state.hideDotfiles = !state.hideDotfiles;
  $('#btn-fs-hidedot').classList.toggle('active', state.hideDotfiles);
  loadFilesRoot();
}

// ----- Explorer context menu + file operations -----
const relJoin = (dir, name) => (dir ? dir + '/' + name : name);
// Validate a new file/dir name: non-empty, no path separators or traversal.
function validName(n) {
  n = (n || '').trim();
  if (!n || n === '.' || n === '..' || n.includes('/') || n.includes('\0')) return null;
  return n;
}
// Pop a context menu (reuses the dropdown element) at the pointer location.
function openContextMenu(x, y, items) {
  closeMenu();
  const dd = $('#menu-dropdown');
  dd.innerHTML = '';
  items.forEach((it) => {
    if (it.sep) { const s = document.createElement('div'); s.className = 'md-sep'; dd.appendChild(s); return; }
    const el = document.createElement('div');
    el.className = 'md-item' + (it.danger ? ' danger' : '');
    el.innerHTML = `<span>${esc(it.label)}</span>`;
    el.addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); it.action(); });
    dd.appendChild(el);
  });
  dd.classList.remove('hidden');
  const w = dd.offsetWidth, h = dd.offsetHeight;
  dd.style.left = clamp(x, 4, window.innerWidth - w - 4) + 'px';
  dd.style.top = clamp(y, 4, window.innerHeight - h - 4) + 'px';
}
// Clipboard helpers shared by the "Copy Path" / "Copy Relative Path" actions.
function copyText(text, label) {
  try { navigator.clipboard.writeText(text); flashStatus((label || 'Copied') + ': ' + text); }
  catch (_) { flashStatus('Copy failed'); }
}
function copyPathItems(target) {
  // target.path is relative to filesRoot; derive the absolute path from it.
  return [
    { label: 'Copy Path', action: () => copyText(joinPath(state.filesRoot, target.path), 'Path') },
    { label: 'Copy Relative Path', action: () => copyText(target.path, 'Relative path') },
  ];
}
function fsContextItems(target) {
  // target: {type:'root'} | {type:'dir'|'file', path, name}
  if (target.type === 'file') {
    return [
      { label: 'Rename…', action: () => fsRename(target) },
      { sep: true },
      ...copyPathItems(target),
      { sep: true },
      { label: 'Delete', danger: true, action: () => fsDelete(target) },
    ];
  }
  const dirRel = target.type === 'root' ? '' : target.path; // where new items land
  const items = [
    { label: 'New File', action: () => fsNewFile(dirRel) },
    { label: 'New Directory', action: () => fsNewDir(dirRel) },
  ];
  if (target.type === 'dir') {
    items.push(
      { sep: true },
      { label: 'Rename…', action: () => fsRename(target) },
      { sep: true },
      ...copyPathItems(target),
      { sep: true },
      { label: 'Delete', danger: true, action: () => fsDelete(target) },
    );
  } else { // root: no relative path to copy, but the absolute root is useful
    items.push({ sep: true }, { label: 'Copy Path', action: () => copyText(state.filesRoot, 'Path') });
  }
  return items;
}
// Rename a file/directory in place (same parent). Keeps any open code tabs under
// the old path pointing at the new one.
async function fsRename(target) {
  const raw = await showModal('Rename', target.name, `New name for "${target.name}".`);
  if (raw === null) return;
  const name = validName(raw);
  if (!name) return flashStatus('Invalid name');
  if (name === target.name) return;
  const dir = target.path.includes('/') ? target.path.slice(0, target.path.lastIndexOf('/')) : '';
  const newRel = relJoin(dir, name);
  try {
    const res = await fetch('/api/fsrename', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: target.path, name }) });
    const data = await res.json();
    if (!res.ok) { flashStatus('Explorer: ' + (data.error || 'failed')); return; }
    const oldRel = target.path;
    stashCodeView(); // the re-render below restores caret/scroll from tab.view
    state.openTabs.forEach((t) => {
      if (t.kind !== 'code') return;
      if (t.path === oldRel) { t.path = newRel; t.name = name; }
      else if (t.path.startsWith(oldRel + '/')) { t.path = newRel + t.path.slice(oldRel.length); }
    });
    if (state.activeKind === 'code') {
      if (state.activePath === oldRel) state.activePath = newRel;
      else if (state.activePath.startsWith(oldRel + '/')) state.activePath = newRel + state.activePath.slice(oldRel.length);
    }
    // Carry the remembered expansion of the renamed directory (and descendants).
    [...state.fsExpanded].forEach((p) => {
      if (p === oldRel) { state.fsExpanded.delete(p); state.fsExpanded.add(newRel); }
      else if (p.startsWith(oldRel + '/')) { state.fsExpanded.delete(p); state.fsExpanded.add(newRel + p.slice(oldRel.length)); }
    });
    await loadFilesRoot();
    buildTabs();
    if (activeTab()) { renderActive(); markActiveInTree(); }
    flashStatus('Renamed to ' + name);
  } catch (e) { flashStatus('Explorer: ' + e.message); }
}
function dirHint(dirRel) { return joinPath(state.filesRoot, dirRel); }
async function fsNewFile(dirRel) {
  const raw = await showModal('New File', '', 'Name for the new file — created in ' + dirHint(dirRel));
  if (raw === null) return;
  const name = validName(raw);
  if (!name) return flashStatus('Invalid file name');
  await fsOp('/api/fscreate', relJoin(dirRel, name), 'Created file ' + name);
}
async function fsNewDir(dirRel) {
  const raw = await showModal('New Directory', '', 'Name for the new directory — created in ' + dirHint(dirRel));
  if (raw === null) return;
  const name = validName(raw);
  if (!name) return flashStatus('Invalid directory name');
  await fsOp('/api/fsmkdir', relJoin(dirRel, name), 'Created directory ' + name);
}
async function fsDelete(target) {
  const extra = target.type === 'dir' ? ' and all its contents' : '';
  const ok = await showConfirm('Delete', `Are you sure you want to delete "${target.name}"${extra}? This cannot be undone.`);
  if (!ok) return;
  const done = await fsOp('/api/fsdelete', target.path, 'Deleted ' + target.name);
  if (done) {
    // Forget the removed path (and anything beneath it) so it doesn't linger.
    [...state.fsExpanded].forEach((p) => { if (p === target.path || p.startsWith(target.path + '/')) state.fsExpanded.delete(p); });
    const tab = state.openTabs.find((t) => t.kind === 'code' && (t.path === target.path || t.path.startsWith(target.path + '/')));
    if (tab) closeTab(tab);
  }
}
async function fsOp(url, rel, okMsg) {
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: rel }) });
    const data = await res.json();
    if (!res.ok) { flashStatus('Explorer: ' + (data.error || 'failed')); return false; }
    await loadFilesRoot();
    flashStatus(okMsg);
    return true;
  } catch (e) { flashStatus('Explorer: ' + e.message); return false; }
}
// Parent of an absolute path: '/a/b/c' → '/a/b', '/a' → '/', '/' → '/'.
function parentDir(p) {
  const s = (p || '/').replace(/\/+$/, '');
  if (s === '' || s === '/') return '/';
  const i = s.lastIndexOf('/');
  return i <= 0 ? '/' : s.slice(0, i);
}
// Grey out / disable ".." once the explorer root is the filesystem root.
function updateFsUpButton() {
  const btn = $('#btn-fs-up');
  if (btn) btn.disabled = (state.filesRoot === '/' || state.filesRoot === parentDir(state.filesRoot));
}
// Move the explorer one directory up.
function goUpDir() {
  const target = parentDir(state.filesRoot);
  if (target === state.filesRoot) return; // already at filesystem root
  return setExplorerRoot(target);
}
// A non-interactive informational row (e.g. "Permission Denied", "Empty").
function fsMessageNode(msg) {
  const el = document.createElement('div');
  el.className = 'tree-node';
  el.innerHTML = `<div class="tree-row fs-msg"><span class="twisty"></span><span class="label">${esc(msg)}</span></div>`;
  return el;
}
function renderFsNode(node) {
  const el = document.createElement('div');
  el.className = 'tree-node ' + node.type;
  if (node.type === 'dir') {
    el.innerHTML = `<div class="tree-row" data-fsdir="${esc(node.path)}"><span class="twisty">&#9654;</span>${folderSvg(false)}<span class="label">${esc(node.name)}</span></div>`;
    const kids = document.createElement('div');
    kids.className = 'tree-children';
    el.appendChild(kids);
    let loaded = false;
    const row = $('.tree-row', el);
    // Open/close the directory, remembering the state and lazy-loading children
    // on first open. Returns a promise so restore can await the child load.
    const setOpen = async (open) => {
      el.classList.toggle('open', open);
      row.querySelector('.ficon').outerHTML = folderSvg(open);
      setExpanded(state.fsExpanded, node.path, open);
      if (open && !loaded) {
        loaded = true;
        const data = await fetch('/api/fs?path=' + encodeURIComponent(node.path)).then((r) => r.json());
        if (data.error) kids.appendChild(fsMessageNode(data.error));
        else visibleEntries(data.entries).forEach((e) => kids.appendChild(renderFsNode(e)));
      }
    };
    row._expand = () => setOpen(true);
    row.addEventListener('click', () => setOpen(!el.classList.contains('open')));
    // Double-click descends into the directory (its contents become the top layer).
    row.addEventListener('dblclick', (e) => { e.preventDefault(); navigateInto(node.path); });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault(); e.stopPropagation();
      openContextMenu(e.clientX, e.clientY, fsContextItems({ type: 'dir', path: node.path, name: node.name }));
    });
  } else {
    el.innerHTML = `<div class="tree-row" data-fs="${esc(node.path)}"><span class="twisty"></span>${iconFor(node.name, false)}<span class="label">${esc(node.name)}</span></div>`;
    const frow = $('.tree-row', el);
    frow.addEventListener('click', () => { if (window.Diagram && Diagram.isDiagramPath(node.path)) Diagram.openPath(node.path); else openCodeFile(node.path); });
    frow.addEventListener('contextmenu', (e) => {
      e.preventDefault(); e.stopPropagation();
      openContextMenu(e.clientX, e.clientY, fsContextItems({ type: 'file', path: node.path, name: node.name }));
    });
  }
  return el;
}

function markActiveInTree() {
  $$('.tree-row.active').forEach((r) => r.classList.remove('active'));
  const tab = activeTab();
  if (!tab || tab.path == null) return;
  const sel = tab.kind === 'code' ? `.tree-row[data-fs="${cssEsc(tab.path)}"]` : `.tree-row[data-cmd="${cssEsc(tab.path)}"]`;
  const row = $(sel);
  if (row) row.classList.add('active');
}

// ---------------------------------------------------------------------------
// Tabs + routing between notebook / code views
// ---------------------------------------------------------------------------
function activeTab() { return state.openTabs.find((t) => t.path === state.activePath && t.kind === state.activeKind); }

async function openFile(relPath) {
  let tab = state.openTabs.find((t) => t.path === relPath && t.kind === 'notebook');
  if (!tab) {
    // Absolute paths are the checklist (command-pack paths are always relative).
    const url = relPath.startsWith('/') ? '/api/checklist/file' : '/api/file?path=' + encodeURIComponent(relPath);
    const doc = await fetch(url).then((r) => r.json());
    if (doc.error) { echoErr(doc.error); return; }
    doc.localValues = {};
    tab = { path: relPath, name: doc.name, kind: 'notebook', doc };
    state.openTabs.push(tab);
  }
  activate(tab);
}

async function openCodeFile(relPath) {
  let tab = state.openTabs.find((t) => t.path === relPath && t.kind === 'code');
  if (!tab) {
    const f = await fetch('/api/fsfile?path=' + encodeURIComponent(relPath)).then((r) => r.json());
    if (f.error) { echoErr(f.error); return; }
    tab = { path: relPath, name: f.name, kind: 'code', lang: f.lang, content: f.content, highlighted: f.highlighted, dirty: false };
    state.openTabs.push(tab);
  }
  activate(tab);
}

function activate(tab) {
  stashCodeView();
  state.activePath = tab.path; state.activeKind = tab.kind;
  buildTabs(); renderActive(); markActiveInTree(); updateStatus();
  if (POPOUT) document.title = tab.name.replace(/\.md$/, '') + ' — VSCrack';
}

function closeTab(tab) {
  const i = state.openTabs.indexOf(tab);
  if (i === -1) return;
  state.openTabs.splice(i, 1);
  if (activeTab() === undefined) {
    const next = state.openTabs[Math.max(0, i - 1)];
    if (next) { state.activePath = next.path; state.activeKind = next.kind; }
    else { state.activePath = null; state.activeKind = null; }
  }
  buildTabs();
  if (activeTab()) { renderActive(); markActiveInTree(); }
  else showWelcome();
  updateStatus();
}

function showWelcome() {
  $('#editor-split').classList.remove('hidden');
  $('#code-editor').classList.add('hidden');
  if (window.Diagram) Diagram.hide();
  $('#document').innerHTML = `<div class="welcome"><h1>VSCrack</h1><p>Select a file from the Explorer or a cheatsheet from Commands.</p></div>`;
  $('#tips-panel').classList.add('hidden');
  $('#token-strip').classList.remove('show');
  $('#breadcrumbs').innerHTML = '';
}

function buildTabs() {
  const tabs = $('#tabs');
  tabs.innerHTML = '';
  state.openTabs.forEach((t) => {
    const el = document.createElement('div');
    const isActive = t.path === state.activePath && t.kind === state.activeKind;
    el.className = 'tab' + (isActive ? ' active' : '');
    const label = t.kind === 'notebook' ? t.name.replace(/\.md$/, '') : t.name;
    const closeGlyph = t.dirty ? '&#9679;' : '&#10005;';
    el.innerHTML = `${iconFor(t.name, false)}<span class="tab-name">${esc(label)}</span><span class="tab-close${t.dirty ? ' dirty' : ''}">${closeGlyph}</span>`;
    el.addEventListener('click', (e) => {
      if (e.target.closest('.tab-close')) { e.stopPropagation(); closeTab(t); }
      else activate(t);
    });
    if (!POPOUT) {
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault(); e.stopPropagation();
        openContextMenu(e.clientX, e.clientY, [
          ...(t.kind === 'diagram' ? [] : [{ label: 'Move to New Window', action: () => moveTabToWindow(t) }, { sep: true }]),
          { label: 'Close', action: () => closeTab(t) },
        ]);
      });
    }
    tabs.appendChild(el);
  });
}
// Pop a tab out into its own window: it re-opens there via a #popout hash that
// reuses this same page's rendering. The tab then leaves the main window.
function popoutUrl(tab) {
  const param = tab.kind === 'notebook' ? 'open' : 'code';
  return `${location.pathname}#popout=1&${param}=${encodeURIComponent(tab.path)}`;
}
async function moveTabToWindow(tab) {
  // Flush unsaved code so the popout reads the latest content from disk.
  if (tab.kind === 'code' && tab.dirty) { activate(tab); await saveActiveCode({ auto: true }); }
  const name = 'vscrackdoc-' + encodeURIComponent(tab.kind + ':' + tab.path);
  const win = window.open(popoutUrl(tab), name, 'width=1040,height=780');
  if (!win) { flashStatus('Allow popups to move a tab to a new window'); return; }
  win.focus();
  closeTab(tab);
  flashStatus('Moved “' + tab.name.replace(/\.md$/, '') + '” to a new window');
}

function renderActive() {
  const tab = activeTab();
  if (!tab) { showWelcome(); return; }
  if (tab.kind === 'notebook') renderNotebook(tab);
  else if (tab.kind === 'diagram') { if (window.Diagram) Diagram.showTab(tab); }
  else renderCode(tab);
}

// ---------------------------------------------------------------------------
// Notebook rendering
// ---------------------------------------------------------------------------
function allValues(tab) { return Object.assign({}, state.globalValues, tab && tab.doc ? tab.doc.localValues : {}); }
function substitute(html, tab) {
  const vals = allValues(tab);
  return html.replace(SENT_RE, (m, name) => {
    const v = vals[name];
    const cls = v && v.length ? 'tok tok-filled' : 'tok tok-missing';
    const content = v && v.length ? esc(v) : `&lt;${name}&gt;`;
    return `<span class="${cls}" data-tok="${name}">${content}</span>`;
  });
}
// Update token spans in place — no innerHTML rebuild, so scroll position holds.
function applyActiveTokens() {
  const tab = activeTab();
  if (!tab || tab.kind !== 'notebook') return;
  const vals = allValues(tab);
  ['#document', '#tips-body'].forEach((sel) => {
    $$(`${sel} [data-tok]`).forEach((el) => {
      const name = el.dataset.tok;
      const v = vals[name];
      if (v && v.length) { el.textContent = v; el.className = 'tok tok-filled'; }
      else { el.textContent = '<' + name + '>'; el.className = 'tok tok-missing'; }
    });
  });
}
function buildBreadcrumbs(path, kind) {
  const bc = $('#breadcrumbs');
  const parts = path.split('/').filter(Boolean);
  bc.innerHTML = '';
  parts.forEach((p, i) => {
    const last = i === parts.length - 1;
    const seg = document.createElement('span');
    seg.className = 'bc-seg';
    const name = last && kind === 'notebook' ? p.replace(/\.md$/, '') : p;
    seg.innerHTML = (last ? iconFor(p, false) : folderSvg(false)) + `<span>${esc(name)}</span>`;
    bc.appendChild(seg);
    if (!last) { const s = document.createElement('span'); s.className = 'bc-sep'; s.textContent = '›'; bc.appendChild(s); }
  });
}
// ---- Live reload: a saved file refreshes any open notebook rendered from it,
// in this window and in popped-out windows (BroadcastChannel).
const fileSyncChan = window.BroadcastChannel ? new BroadcastChannel('vscrack-file-sync') : null;
if (fileSyncChan) fileSyncChan.onmessage = (e) => { if (e.data && e.data.saved) reloadNotebooksFor(e.data.saved); };
// Server pushes {changed: abs} whenever a watched note or image changes on disk.
if (window.EventSource) {
  const es = new EventSource('/api/events');
  es.onmessage = (e) => { let d; try { d = JSON.parse(e.data); } catch (_) { return; } if (d && d.changed) onFileChanged(d.changed); };
}
const IMG_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;
function onFileChanged(abs) {
  if (IMG_EXT_RE.test(abs)) refreshImages(abs);
  else reloadNotebooksFor(abs);
}
// Re-fetch every displayed copy of an image (cache-busting query param).
function refreshImages(abs) {
  $$('#document img, #tips-body img').forEach((img) => {
    let u; try { u = new URL(img.getAttribute('src'), location.href); } catch (_) { return; }
    if (u.pathname !== '/api/asset' || u.searchParams.get('path') !== abs) return;
    u.searchParams.set('v', Date.now());
    img.setAttribute('src', u.pathname + u.search);
  });
}
function notifyFileSaved(abs) {
  reloadNotebooksFor(abs);
  if (fileSyncChan) try { fileSyncChan.postMessage({ saved: abs }); } catch (_) {}
}
const nbReloadSeq = new Map(); // tab -> seq, so a slow older fetch can't overwrite a newer one
async function reloadNotebooksFor(abs) {
  const hits = state.openTabs.filter((t) => t.kind === 'notebook' && t.doc && t.doc.abs === abs);
  for (const tab of hits) {
    const seq = (nbReloadSeq.get(tab) || 0) + 1; nbReloadSeq.set(tab, seq);
    const url = tab.path.startsWith('/') ? '/api/checklist/file' : '/api/file?path=' + encodeURIComponent(tab.path);
    let doc;
    try { doc = await fetch(url).then((r) => r.json()); } catch (_) { continue; }
    if (doc.error || nbReloadSeq.get(tab) !== seq || !state.openTabs.includes(tab)) continue;
    doc.localValues = tab.doc.localValues;          // keep typed page-local token values
    const same = doc.html === tab.doc.html && doc.tips === tab.doc.tips;
    tab.doc = doc;
    if (same) continue;                             // e.g. the watcher echoing an in-app save
    if (tab === activeTab()) renderNotebook(tab, { keepScroll: true });
  }
}
function renderNotebook(tab, opts) {
  const prevTop = $('#document').scrollTop;
  $('#code-editor').classList.add('hidden');
  if (window.Diagram) Diagram.hide();
  $('#editor-split').classList.remove('hidden');
  const doc = tab.doc;
  buildBreadcrumbs(doc.path, 'notebook');
  buildTokenStrip(tab);
  const container = $('#document');
  container.innerHTML = substitute(doc.html, tab);
  enhanceCodeBlocks(container);
  makeHeadingsCollapsible(container, tab);
  const tp = $('#tips-panel');
  if (doc.tips) { tp.classList.remove('hidden'); $('#tips-body').innerHTML = substitute(doc.tips, tab); }
  else tp.classList.add('hidden');
  container.scrollTop = opts && opts.keepScroll ? prevTop : 0;
}
function buildTokenStrip(tab) {
  const strip = $('#token-strip');
  const doc = tab.doc;
  const locals = doc.localTokens || [];
  strip.innerHTML = '';
  if (!locals.length) { strip.classList.remove('show'); return; }
  strip.classList.add('show');
  locals.forEach((t) => {
    const chip = document.createElement('div');
    chip.className = 'ts-chip';
    const opts = (doc.tokenOptions && doc.tokenOptions[t]) || [];
    chip.innerHTML = `<label>&lt;${esc(t)}&gt;</label><input data-local="${esc(t)}" />`;
    const input = $('input', chip);
    input.value = doc.localValues[t] || '';
    input.addEventListener('input', () => { doc.localValues[t] = input.value; applyActiveTokens(); updateStatus(); });
    if (opts.length) {
      const optWrap = document.createElement('span');
      optWrap.className = 'ts-opts';
      opts.slice(0, 6).forEach((o) => {
        const b = document.createElement('button');
        b.className = 'ts-opt';
        b.textContent = o.length > 28 ? o.slice(0, 27) + '…' : o;
        b.title = o;
        b.addEventListener('click', () => { doc.localValues[t] = o; input.value = o; applyActiveTokens(); });
        optWrap.appendChild(b);
      });
      chip.appendChild(optWrap);
    }
    strip.appendChild(chip);
  });
}
function syncStripInputs(token, value) {
  const inp = $(`#token-strip input[data-local="${cssEsc(token)}"]`);
  if (inp) inp.value = value;
}

// --- In-document .md links: open the referenced cheatsheet in a new tab ---
function normPath(p) {
  const out = [];
  p.split('/').forEach((seg) => { if (seg === '' || seg === '.') return; if (seg === '..') out.pop(); else out.push(seg); });
  return out.join('/');
}
function sharedPrefix(p, dir) {
  const a = p.split('/'), b = dir.split('/'); let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}
// Resolve a markdown link href (often a legacy/relative path) to a real command
// file, preferring the current directory, then the best trailing-path match.
function resolveMdLink(href, fromPath) {
  const h = href.replace(/^\.?\//, '');
  const dir = fromPath && fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : '';
  const paths = (state.index || []).map((f) => f.path);
  const relFromDir = normPath((dir ? dir + '/' : '') + h);
  if (paths.includes(relFromDir)) return relFromDir;
  const relFromRoot = normPath(h);
  if (paths.includes(relFromRoot)) return relFromRoot;
  const hs = relFromRoot.split('/');
  let best = null, bestScore = 0;
  for (const p of paths) {
    const ps = p.split('/'); let i = 0;
    while (i < ps.length && i < hs.length && ps[ps.length - 1 - i] === hs[hs.length - 1 - i]) i++;
    if (i > bestScore || (i === bestScore && best && sharedPrefix(p, dir) > sharedPrefix(best, dir))) { best = p; bestScore = i; }
  }
  return best && bestScore >= 1 ? best : relFromDir;
}
function wireDocLinks() {
  const handler = (e) => {
    const a = e.target.closest('a[href]');
    if (!a) return;
    const href = a.getAttribute('href') || '';
    if (!href || href.startsWith('#')) return;
    if (/^(https?:)?\/\//i.test(href) || /^(mailto|tel):/i.test(href)) { e.preventDefault(); window.open(href, '_blank', 'noopener'); return; }
    const clean = href.replace(/[#?].*$/, '');
    if (!/\.(md|markdown)$/i.test(clean)) return;
    e.preventDefault();
    const tab = activeTab();
    const from = tab && tab.kind === 'notebook' ? tab.path : '';
    openFile(resolveMdLink(clean, from));
  };
  $('#document').addEventListener('click', handler);
  $('#tips-body').addEventListener('click', handler);
}
function enhanceCodeBlocks(container) {
  $$('pre', container).forEach((pre) => {
    const wrap = document.createElement('div');
    wrap.className = 'codewrap';
    pre.parentNode.insertBefore(wrap, pre);
    wrap.appendChild(pre);
    const actions = document.createElement('div');
    actions.className = 'code-actions';
    actions.innerHTML = `<button class="run" title="Send to terminal">&#9656; Run</button><button class="copy" title="Copy">Copy</button>`;
    wrap.appendChild(actions);
    // Use textContent, not innerText: innerText reflects *rendered* text (it forces
    // a reflow and can return stale/partial text for a block that was just revealed
    // by expanding a heading, or mid-layout), which can drop a leading character.
    // In a <pre>, newlines are literal, so textContent yields the exact command.
    const code = pre.querySelector('code') || pre;
    const text = () => code.textContent.replace(/\n$/, '');
    $('.run', actions).addEventListener('click', () => sendToConsole(text()));
    $('.copy', actions).addEventListener('click', (e) => {
      navigator.clipboard.writeText(text());
      const b = e.target; const old = b.textContent; b.textContent = 'Copied'; setTimeout(() => (b.textContent = old), 900);
    });
  });
}
// Collapse/expand a heading: hide everything that follows — content and any
// lower-level headings with their content — until a heading of the same or
// higher rank. Operates only on the heading's own range, so headings stay
// independent of one another.
function setHeadingCollapsed(h, collapsed) {
  h.classList.toggle('collapsed', collapsed);
  const level = parseInt(h.tagName[1], 10);
  let n = h.nextElementSibling;
  while (n) {
    const m = /^H([1-6])$/.exec(n.tagName);
    if (m && parseInt(m[1], 10) <= level) break;
    n.style.display = collapsed ? 'none' : '';
    n = n.nextElementSibling;
  }
}
function makeHeadingsCollapsible(container, tab) {
  // Per-tab memory of each h2's collapsed state, keyed by its order in the doc,
  // so manual expand/collapse survives re-renders (e.g. switching tabs away and
  // back). Default when unseen: collapsed. h3s are left expanded.
  if (tab && !tab.h2State) tab.h2State = {};
  let h2i = 0;
  $$('h2, h3', container).forEach((h) => {
    const isH2 = h.tagName === 'H2';
    const key = isH2 ? h2i++ : null;
    if (isH2) {
      const stored = tab ? tab.h2State[key] : undefined;
      setHeadingCollapsed(h, stored === undefined ? true : stored);
    }
    h.addEventListener('click', () => {
      const collapsed = !h.classList.contains('collapsed');
      setHeadingCollapsed(h, collapsed);
      if (isH2 && tab) tab.h2State[key] = collapsed;
    });
  });
}

// ---------------------------------------------------------------------------
// Code editor
// ---------------------------------------------------------------------------
let ceActive = null; // active code tab
const ceHighlight = debounce(async () => {
  if (!ceActive) return;
  const code = $('#ce-ta').value;
  try {
    const r = await fetch('/api/highlight', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, lang: ceActive.lang }) }).then((x) => x.json());
    if ($('#ce-ta').value !== code) return; // superseded by a newer keystroke; it will re-highlight
    ceActive.highlighted = r.highlighted;
    storeHl(ceActive, r.highlighted, code);
    $('#ce-code').innerHTML = r.highlighted + '\n';
    const mini = $('#ce-mini-code'); if (mini) mini.innerHTML = r.highlighted + '\n';
  } catch (_) {}
}, 140);
// Auto-save: persist the file a short moment after the last keystroke.
const ceAutoSave = debounce(() => { if (ceActive && ceActive.dirty) saveActiveCode({ auto: true }); }, 600);

// Split highlighted HTML into per-line fragments with <span>s balanced on each
// line (close the open ones at the line end, reopen on the next). Lets us swap
// individual lines of the overlay without breaking multi-line spans.
function splitHlLines(html) {
  const lines = []; let cur = ''; const open = [];
  const re = /(<[^>]+>)|([^<]+)/g; let m;
  const flush = () => { let close = ''; for (let i = open.length - 1; i >= 0; i--) close += '</span>'; lines.push(cur + close); cur = ''; for (const t of open) cur += t; };
  while ((m = re.exec(html))) {
    if (m[1]) { const tag = m[1]; if (/^<span/i.test(tag)) open.push(tag); else if (/^<\/span/i.test(tag)) open.pop(); cur += tag; }
    else { const parts = m[2].split('\n'); for (let i = 0; i < parts.length; i++) { cur += parts[i]; if (i < parts.length - 1) flush(); } }
  }
  flush();
  return lines;
}
function storeHl(tab, highlightedHtml, plainText) { tab.hlLines = splitHlLines(highlightedHtml); tab.hlText = plainText; }
// Repaint the overlay for the current textarea value WITHOUT flashing: keep every
// unchanged line's existing highlighted HTML, and render only the lines that
// actually changed as plain text (the debounced re-highlight recolors them a
// moment later). Lines are matched by a common prefix/suffix so inserting or
// deleting a line only marks the touched line(s) plain, not everything below.
function renderCodeOverlay() {
  const ta = $('#ce-ta'); const val = ta.value;
  const hl = ceActive && ceActive.hlLines, oldText = ceActive && ceActive.hlText;
  if (!hl || oldText == null) { $('#ce-code').innerHTML = esc(val) + '\n'; return; }
  const nl = val.split('\n'), ol = oldText.split('\n');
  const minLen = Math.min(nl.length, ol.length);
  let a = 0; while (a < minLen && nl[a] === ol[a]) a++;                                   // common prefix
  let b = 0; while (b < nl.length - a && b < ol.length - a && nl[nl.length - 1 - b] === ol[ol.length - 1 - b]) b++; // common suffix
  const out = new Array(nl.length);
  for (let i = 0; i < nl.length; i++) {
    if (i < a) out[i] = hl[i];
    else if (i >= nl.length - b) out[i] = hl[ol.length - nl.length + i];
    else out[i] = null;                                                                   // changed line → plain
    if (out[i] == null) out[i] = esc(nl[i]);
  }
  $('#ce-code').innerHTML = out.join('\n') + '\n';
}

function renderCode(tab) {
  $('#editor-split').classList.add('hidden');
  if (window.Diagram) Diagram.hide();
  $('#token-strip').classList.remove('show');
  $('#code-editor').classList.remove('hidden');
  buildBreadcrumbs(tab.path, 'code');
  ceActive = tab;
  const ta = $('#ce-ta');
  ta.value = tab.content;
  const initHl = tab.highlighted || esc(tab.content);
  $('#ce-code').innerHTML = initHl + '\n';
  storeHl(tab, initHl, tab.content);
  const mini = $('#ce-mini-code'); if (mini) mini.innerHTML = initHl + '\n';
  updateGutter();
  ceSizePad();
  // Restore this tab's caret, selection, scroll and Vim undo history (saved by
  // stashCodeView when we left it); a freshly opened file starts at the top.
  const v = tab.view || { selStart: 0, selEnd: 0, dir: 'none', top: 0, left: 0, hist: null };
  try { ta.setSelectionRange(v.selStart, v.selEnd, v.dir); } catch (_) {}
  if (window.VimCode && VimCode.setHistory) VimCode.setHistory(v.hist);
  ta.focus({ preventScroll: true });
  $('#ce-scroll').scrollTop = v.top; $('#ce-scroll').scrollLeft = v.left;
  gutterSync();
}
// Remember the active code tab's caret/selection/scroll (+ Vim undo stacks) on
// the tab object, so switching away and back lands exactly where you were.
function stashCodeView() {
  const tab = ceActive;
  if (!tab || tab !== activeTab() || $('#code-editor').classList.contains('hidden')) return;
  const ta = $('#ce-ta'), sc = $('#ce-scroll');
  tab.view = {
    selStart: ta.selectionStart, selEnd: ta.selectionEnd, dir: ta.selectionDirection,
    top: sc.scrollTop, left: sc.scrollLeft,
    hist: window.VimCode && VimCode.getHistory ? VimCode.getHistory() : null,
  };
}
// "Scroll past end": pad the bottom so the last line can scroll up to the very
// top of the viewport (VS Code's scrollBeyondLastLine). The gutter gets the
// same padding so its mirrored scrollTop is never clamped short.
const CE_LINE = 19;
function ceSizePad() {
  const sc = $('#ce-scroll'); if (!sc) return;
  const pad = Math.max(10, sc.clientHeight - CE_LINE);
  $('#code-editor').style.setProperty('--ce-pad', pad + 'px');
  gutterSync();
}
function updateGutter() {
  const lines = ($('#ce-ta').value.match(/\n/g) || []).length + 1;
  let s = '';
  for (let i = 1; i <= lines; i++) s += i + '\n';
  $('#ce-gutter').textContent = s;
}
// The outer .ce-scroll is the scroller; keep the line-number gutter aligned to it.
function gutterSync() { $('#ce-gutter').scrollTop = $('#ce-scroll').scrollTop; }
function wireCodeEditor() {
  const ta = $('#ce-ta');
  ta.addEventListener('input', () => {
    if (!ceActive) return;
    ceActive.content = ta.value;
    // Mark dirty and schedule the save FIRST, so a hiccup in the (cosmetic)
    // overlay render can never prevent the file from being saved.
    if (!ceActive.dirty) { ceActive.dirty = true; buildTabs(); markActiveInTree(); }
    ceAutoSave();
    // Repaint only the changed line(s); unchanged lines keep their highlighting,
    // so the code no longer flashes to plain on every keystroke. The debounced
    // highlighter recolors the edited line a moment later.
    try { renderCodeOverlay(); } catch (_) { $('#ce-code').innerHTML = esc(ta.value) + '\n'; }
    updateGutter();
    ceHighlight();
  });
  // Flush any pending changes as soon as focus leaves the editor.
  ta.addEventListener('blur', () => { if (ceActive && ceActive.dirty) saveActiveCode({ auto: true }); });
  $('#ce-scroll').addEventListener('scroll', gutterSync);
  if (window.ResizeObserver) new ResizeObserver(ceSizePad).observe($('#ce-scroll'));
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const s = ta.selectionStart, en = ta.selectionEnd;
      ta.value = ta.value.slice(0, s) + '    ' + ta.value.slice(en);
      ta.selectionStart = ta.selectionEnd = s + 4;
      ta.dispatchEvent(new Event('input'));
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) { e.preventDefault(); saveActiveCode(); }
  });
}
async function saveActiveCode(opts) {
  if (!ceActive) return;
  const tab = ceActive;
  const content = tab.content; // snapshot of exactly what we're persisting
  try {
    const r = await fetch('/api/fswrite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: tab.path, content }) }).then((x) => x.json());
    if (!r.ok) { echoErr('save failed: ' + (r.error || 'unknown')); return; }
    // Clear dirty only if no newer edits arrived while the save was in flight;
    // otherwise the next debounced auto-save will persist those.
    if (tab.content === content) { tab.dirty = false; buildTabs(); markActiveInTree(); }
    flashStatus((opts && opts.auto ? 'Auto-saved ' : 'Saved ') + tab.name);
    if (r.abs) notifyFileSaved(r.abs);
  } catch (e) { echoErr('save failed: ' + e.message); }
}

// ---------------------------------------------------------------------------
// Terminals — multiple real PTY shells (xterm.js), each a persistent server
// session so one can be moved to a separate window without being killed.
// ---------------------------------------------------------------------------
const TERM_FONT = '"JetBrains Mono","Fira Code","SF Mono",Menlo,Consolas,"DejaVu Sans Mono",monospace';
const TERM_THEME = {
  background: '#000000', foreground: '#cccccc', cursor: '#f38518', cursorAccent: '#000000',
  selectionBackground: 'rgba(111,195,223,0.35)',
  black: '#1e1e1e', red: '#f14c4c', green: '#23d18b', yellow: '#f5f543', blue: '#3b8eea',
  magenta: '#d670d6', cyan: '#29b8db', white: '#e5e5e5',
  brightBlack: '#6e6e6e', brightRed: '#f14c4c', brightGreen: '#23d18b', brightYellow: '#f5f543',
  brightBlue: '#3b8eea', brightMagenta: '#d670d6', brightCyan: '#29b8db', brightWhite: '#ffffff',
};
const terms = new Map();   // id -> { id, term, fit, ws, view, item, name, cwd }
let activeTermId = null;

function initTerminal() {
  $('#btn-session-dir').addEventListener('click', () => setSessionDirectory());
  $('#btn-add-term').addEventListener('click', () => createTerminal());
  $('#btn-move-term').addEventListener('click', () => moveActiveToWindow());
  window.addEventListener('resize', fitTerm);
  // Best-effort: kill this window's terminals on close/reload (moved-out
  // terminals live in their own window and are not in `terms`, so they survive).
  window.addEventListener('beforeunload', () => {
    terms.forEach((rec) => {
      try { navigator.sendBeacon('/api/term/kill', new Blob([JSON.stringify({ id: rec.id })], { type: 'application/json' })); } catch (_) {}
    });
  });
  // Pop-out windows call this on their owner to dock back in.
  window.vscrackDockTerminal = (id, name, custom) => attachTerminal(id, name, custom);
  // Popped-out document windows call this to run a command in the focused terminal.
  window.vscrackRunInTerminal = (cmd) => sendToConsole(cmd);
  createTerminal();
}
function activeTermRec() { return terms.get(activeTermId); }
function focusActiveTerm() { const r = activeTermRec(); if (r) r.term.focus(); }

// Create a brand-new shell session, then build its UI.
async function createTerminal() {
  let id;
  try {
    const res = await fetch('/api/term/new', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cols: 80, rows: 24 }) }).then((r) => r.json());
    id = res.id;
  } catch (e) { flashStatus('terminal: ' + e.message); return; }
  addTerminalUI(id);
}
// Build the panel UI around a session id (new, or an existing one being docked
// back in from a pop-out window).
function addTerminalUI(id, name, custom) {
  if (terms.has(id)) { activateTerminal(id); return terms.get(id); }
  const p = $('#panel'); if (p.classList.contains('collapsed')) p.classList.remove('collapsed');
  const view = document.createElement('div'); view.className = 'term-view hidden'; $('#term-views').appendChild(view);
  const term = new Terminal({ fontFamily: TERM_FONT, fontSize: 13, lineHeight: 1.1, cursorBlink: true, scrollback: 8000, theme: TERM_THEME, allowProposedApi: true });
  const fit = new FitAddon.FitAddon(); term.loadAddon(fit);
  term.open(view);
  const rec = { id, term, fit, ws: null, view, item: null, name: name || 'bash', customName: !!custom, cwd: state.workDir };
  terms.set(id, rec);
  rec.ws = connectTermWs(rec);
  term.onData((d) => {
    // Strip terminal focus-report sequences (CSI I = focus-in, CSI O = focus-out).
    // xterm emits these when a program left DECSET 1004 enabled and the terminal
    // gains/loses focus. Forwarding them to the PTY corrupts input: when we focus
    // the terminal to deliver a "Run" command, the \e[I arrives just before the
    // command and readline consumes the command's first char parsing the escape
    // (e.g. `hashcat` → `ashcat`). Nothing on the PTY side needs browser focus
    // events, so drop them. Real keystrokes never produce these sequences.
    const clean = d.replace(/\x1b\[[IO]/g, '');
    if (!clean) return;
    if (rec.ws && rec.ws.readyState === 1) rec.ws.send(JSON.stringify({ i: clean }));
  });
  // Authoritative size sync: whenever xterm's dimensions change, tell the PTY.
  // This keeps the shell's line width (stty cols) equal to what's displayed, so
  // long commands don't wrap at the wrong column and corrupt the readline redraw.
  term.onResize(({ cols, rows }) => { if (rec.ws && rec.ws.readyState === 1) { try { rec.ws.send(JSON.stringify({ r: [cols, rows] })); } catch (_) {} } });
  addTermListItem(rec);
  activateTerminal(id);
  refreshTermList();
  return rec;
}
// Re-attach a pop-out terminal back into the main window (called by the pop-out
// via window.opener). The server session persisted, so the shell is intact.
function attachTerminal(id, name, custom) { addTerminalUI(id, name, custom); }

async function renameTerminal(id) {
  const rec = terms.get(id) || activeTermRec();
  if (!rec) return;
  const val = await showModal('Rename Terminal', rec.name, 'Give this terminal a custom name, or clear it to restore automatic numbering.');
  if (val == null) return;
  const name = val.trim();
  if (name) { rec.name = name; rec.customName = true; const n = rec.item && rec.item.querySelector('.ti-name'); if (n) n.textContent = name; }
  else { rec.customName = false; }
  refreshTermList();
}
// Auto-labels follow position among NON-renamed terminals (bash, bash 2, …);
// user-renamed terminals keep their custom name.
function relabelTerminals() {
  let i = 0;
  terms.forEach((rec) => {
    if (rec.customName) return;
    rec.name = i === 0 ? 'bash' : 'bash ' + (i + 1);
    const n = rec.item && rec.item.querySelector('.ti-name');
    if (n) n.textContent = rec.name;
    i++;
  });
}
// The terminal list is only shown when more than one terminal exists.
function refreshTermList() {
  relabelTerminals();
  $('#term-list').style.display = terms.size > 1 ? '' : 'none';
  fitTerm();
}
function connectTermWs(rec) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/term?id=${encodeURIComponent(rec.id)}`);
  // On (re)connect, immediately push the terminal's current size so the PTY
  // starts matched (an onResize that fired before the socket opened was lost),
  // then fit to the live layout.
  ws.onopen = () => { try { ws.send(JSON.stringify({ r: [rec.term.cols, rec.term.rows] })); } catch (_) {} fitRec(rec); };
  ws.onmessage = (e) => { const s = typeof e.data === 'string' ? e.data : ''; parseTermCwd(rec, s); rec.term.write(s); };
  ws.onclose = () => {};
  return ws;
}
function addTermListItem(rec) {
  const item = document.createElement('div');
  item.className = 'term-item';
  item.innerHTML = `<span class="ti-ico"><svg viewBox="0 0 16 16" width="13" height="13"><path fill="none" stroke="currentColor" stroke-width="1.3" d="M2.2 3.2h11.6v9.6H2.2zM4.6 6l2 2-2 2M8.6 10.3h3.2"/></svg></span><span class="ti-name">${esc(rec.name)}</span><span class="ti-close" title="Kill Terminal">&#10005;</span>`;
  item.title = 'Double-click to rename';
  item.addEventListener('click', (e) => {
    if (e.target.closest('.ti-close')) { e.stopPropagation(); killTerminal(rec.id); }
    else activateTerminal(rec.id);
  });
  item.addEventListener('dblclick', (e) => { e.preventDefault(); renameTerminal(rec.id); });
  $('#term-list').appendChild(item);
  rec.item = item;
}
function activateTerminal(id) {
  activeTermId = id;
  terms.forEach((rec) => {
    const on = rec.id === id;
    rec.view.classList.toggle('hidden', !on);
    rec.item.classList.toggle('active', on);
  });
  const rec = terms.get(id);
  if (rec) { fitRec(rec); rec.term.focus(); state.workDir = rec.cwd || state.workDir; updateStatus(); }
}
function disposeLocal(rec) {
  try { rec.ws && rec.ws.close(); } catch (_) {}
  try { rec.term.dispose(); } catch (_) {}
  rec.view.remove(); if (rec.item) rec.item.remove();
  terms.delete(rec.id);
}
async function killTerminal(id) {
  const rec = terms.get(id); if (!rec) return;
  try { await fetch('/api/term/kill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }); } catch (_) {}
  disposeLocal(rec);
  if (terms.size === 0) createTerminal();
  else if (activeTermId === id) activateTerminal(terms.keys().next().value);
  refreshTermList();
}
// Pop the active terminal out: a new window re-attaches to the same server-side
// PTY (so the shell and its state survive); we then detach the local view.
function moveActiveToWindow() {
  const rec = activeTermRec(); if (!rec) return;
  const id = rec.id;
  const q = `id=${encodeURIComponent(id)}&name=${encodeURIComponent(rec.name)}&custom=${rec.customName ? 1 : 0}`;
  window.open(`/terminal.html?${q}`, `vscrack-term-${id}`, 'width=920,height=560');
  setTimeout(() => {
    const r = terms.get(id); if (!r) return;
    disposeLocal(r);
    if (terms.size === 0) createTerminal();
    else if (activeTermId === id) activateTerminal(terms.keys().next().value);
    refreshTermList();
  }, 450);
  flashStatus('Terminal moved to new window');
}
function fitRec(rec) {
  if (!rec || rec.id !== activeTermId || $('#panel').classList.contains('collapsed')) return;
  // fit() resizes xterm to the view; its term.onResize handler (wired in
  // addTerminalUI) forwards the new size to the PTY. We also push the current
  // size here directly so a fit that doesn't change dimensions still re-syncs a
  // PTY that may have drifted. No dedup — a missed/early send must never leave
  // the PTY stuck at a stale size (the cause of the "broken shell" + dropped-char
  // bug: xterm 144 cols vs PTY 80 cols → readline redraws at the wrong width).
  try { rec.fit.fit(); } catch (_) {}
  if (rec.ws && rec.ws.readyState === 1) { try { rec.ws.send(JSON.stringify({ r: [rec.term.cols, rec.term.rows] })); } catch (_) {} }
}
function fitTerm() { const rec = activeTermRec(); if (rec) fitRec(rec); }
function parseTermCwd(rec, s) {
  const m = /\x1b\]1337;Cwd=([^\x07]*)\x07/.exec(s);
  if (m) { rec.cwd = m[1]; if (rec.id === activeTermId) { state.workDir = m[1]; updateStatus(); } }
}
function termSend(data) { const r = activeTermRec(); if (r && r.ws && r.ws.readyState === 1) r.ws.send(JSON.stringify({ i: data })); }
// Clear the screen client-side (keeps the current prompt line as the new top).
// This works regardless of the shell's readline mode — bash vi-insert does NOT
// bind Ctrl-L to clear-screen (it self-inserts ^L), so sending \f is unreliable.
function clearActiveTerm() { const r = activeTermRec(); if (!r) return; try { r.term.clear(); } catch (_) {} r.term.focus(); }
// True when a full-screen program (vim, less, htop, tmux) is running in the
// active terminal — it uses the alternate screen buffer. We only remap shell
// line-editing keys (Ctrl-A/E/L) at the normal prompt, never while such a
// program owns the terminal (so e.g. tmux's Ctrl-A prefix keeps working).
function termInAltScreen() { const r = activeTermRec(); try { return !!(r && r.term.buffer.active.type === 'alternate'); } catch (_) { return false; } }
// "Run": drop the (substituted) command onto the active shell prompt without
// executing, so the operator can review/edit before pressing Enter.
function sendToConsole(text) {
  const cmd = text.replace(/\n+$/, '');
  if (POPOUT) { runInOpener(cmd); return; }
  const wasCollapsed = $('#panel').classList.contains('collapsed');
  if (wasCollapsed) togglePanel();   // schedules a fit + focus on the next tick
  const rec = activeTermRec();
  if (!rec) { createTerminal().then(() => setTimeout(() => { focusActiveTerm(); termSend(cmd); }, 500)); return; }
  // Focus the terminal, then drop the command on the prompt. The focus-in report
  // that focusing would otherwise send to the PTY is stripped in term.onData, so
  // it no longer collides with the command (that was the dropped-first-char bug).
  // When we just opened a collapsed panel, wait for its open-fit to settle first.
  const deliver = () => { rec.term.focus(); termSend(cmd); };
  if (wasCollapsed) setTimeout(deliver, 140);
  else deliver();
}
// From a popout: hand the command to the main window's focused terminal.
function runInOpener(cmd) {
  try {
    if (window.opener && !window.opener.closed && typeof window.opener.vscrackRunInTerminal === 'function') {
      window.opener.vscrackRunInTerminal(cmd);
      flashStatus('Sent to terminal');
      return;
    }
  } catch (_) {}
  try { navigator.clipboard.writeText(cmd); } catch (_) {}
  flashStatus('Main window unavailable — command copied to clipboard');
}
// App-level notices go to the status bar, never into a live shell.
function echoErr(t) { flashStatus(t); }
function echoInfo(t) { flashStatus(t); }

// ---------------------------------------------------------------------------
// Activity bar / chrome
// ---------------------------------------------------------------------------
function wireActivityBar() {
  $$('.act[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => showView(btn.dataset.view));
  });
}
function showView(view) {
  $$('.act[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $$('.side-view').forEach((v) => v.classList.toggle('hidden', v.dataset.view !== view));
  $('#sidebar').classList.remove('collapsed');
  if (view === 'search') $('#search-input').focus();
  // In keyboard mode, drop straight into the first token field so it can be
  // filled and Tab-cycled without reaching for the mouse (mirrors Search).
  if (view === 'tokens' && window.Keys && Keys.isEnabled()) { const f = $('#global-token-form input'); if (f) { f.focus(); try { f.select(); } catch (_) {} } }
  if (view === 'diagram' && window.Diagram) Diagram.onShow();
}
function wireChrome() {
  $('#btn-toggle-panel').addEventListener('click', togglePanel);
  $('#btn-max-panel').addEventListener('click', toggleMaxPanel);
  $('#btn-clear-console').addEventListener('click', () => { clearActiveTerm(); });
  $('#cmd-center').addEventListener('click', () => showView('search'));
  $('#btn-set-cmd-folder').addEventListener('click', setCommandFolder);
  $('#btn-set-checklist').addEventListener('click', setChecklist);
  $('#btn-open-checklist').addEventListener('click', openChecklist);
  $('#btn-refresh-cmd').addEventListener('click', () => loadCommandTree());
  $('#btn-refresh-files').addEventListener('click', () => loadFilesRoot());
  $('#btn-fs-up').addEventListener('click', () => goUpDir());
  $('#btn-fs-hidedot').addEventListener('click', () => toggleHideDotfiles());
  // Right-click on empty explorer space → New File / New Directory in the current root.
  $('#files-tree').addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openContextMenu(e.clientX, e.clientY, fsContextItems({ type: 'root' }));
  });
  $('#act-settings').addEventListener('click', (e) => openMenuAt('Edit', e.currentTarget.getBoundingClientRect(), 'right'));
  $('#search-input').addEventListener('input', (e) => runSearch(e.target.value));
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && (e.key === 'b' || e.key === 'B')) { e.preventDefault(); $('#sidebar').classList.toggle('collapsed'); }
    if (e.ctrlKey && e.shiftKey && (e.key === 'e' || e.key === 'E')) { e.preventDefault(); showView('explorer'); }
  });

  // Backtick shortcuts — capture phase so the terminal (xterm) can't swallow the
  // key and Chromium can't treat it as a zoom accelerator. Match on key as well
  // as code so layouts where Shift makes '~' (or the physical key differs) work.
  window.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || e.altKey || e.metaKey) return;
    if (!(e.code === 'Backquote' || e.key === '`' || e.key === '~')) return;
    e.preventDefault(); e.stopPropagation();
    if (e.shiftKey) { if (!POPOUT) createTerminal(); } else togglePanel();
  }, true);

  // Terminal clipboard — capture phase so these beat both xterm and Chromium's
  // own accelerators (Ctrl+Shift+C would otherwise open DevTools "Inspect").
  window.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey) return;
    if (e.code === 'KeyC') {            // copy the selection; never open DevTools
      const rec = terms.get(activeTermId);
      let sel = (rec && rec.term) ? rec.term.getSelection() : '';
      if (!sel) sel = (window.getSelection && String(window.getSelection())) || '';
      if (sel) { try { navigator.clipboard.writeText(sel); } catch (_) {} }
      e.preventDefault(); e.stopPropagation();
    } else if (e.code === 'KeyV') {     // paste into the active terminal
      const rec = terms.get(activeTermId);
      if (rec && rec.ws) {
        e.preventDefault(); e.stopPropagation();
        navigator.clipboard.readText().then((t) => { if (t && rec.ws.readyState === 1) rec.ws.send(JSON.stringify({ i: t })); }).catch(() => {});
      }
    }
  }, true);
}
function togglePanel() { const p = $('#panel'); p.classList.remove('max'); p.classList.toggle('collapsed'); if (!p.classList.contains('collapsed')) { setTimeout(() => { fitTerm(); focusActiveTerm(); }, 0); } }
function toggleMaxPanel() {
  const p = $('#panel'); p.classList.remove('collapsed');
  const max = p.classList.toggle('max');
  $('#editor-split').style.display = max ? 'none' : '';
  $('#code-editor').style.display = max ? 'none' : '';
  $('#diagram-editor').style.display = max ? 'none' : '';
  $('#breadcrumbs').style.display = max ? 'none' : '';
  if (max) { p.style.flex = '1 1 auto'; p.style.height = 'auto'; } else { p.style.flex = ''; p.style.height = ''; }
  setTimeout(fitTerm, 0);
}

// ---------------------------------------------------------------------------
// Menus (dropdown)
// ---------------------------------------------------------------------------
const MENUS = {
  File: [
    { label: 'New Terminal', key: 'Ctrl+Shift+`', action: () => createTerminal() },
    { sep: true },
    { label: 'Close Editor', action: () => { const t = activeTab(); if (t) closeTab(t); } },
  ],
  Edit: [
    { label: 'Set Command Folder…', action: setCommandFolder },
    { label: 'Generate Manifest', action: generateManifest },
    { sep: true },
    { label: 'Save', key: 'Ctrl+S', action: () => { const t = activeTab(); if (t && t.kind === 'diagram' && window.Diagram) Diagram.save(t); else saveActiveCode(); } },
  ],
  Selection: [{ label: 'Select All', action: () => { const t = $('#ce-ta'); if (ceActive) { t.focus(); t.select(); } } }],
  View: [
    { label: 'Command Notebook', action: () => showView('commands') },
    { label: 'Explorer', key: 'Ctrl+Shift+E', action: () => showView('explorer') },
    { label: 'Diagram (.drawio)', action: () => showView('diagram') },
    { label: 'Search', action: () => showView('search') },
    { sep: true },
    { label: 'Toggle Sidebar', key: 'Ctrl+B', action: () => $('#sidebar').classList.toggle('collapsed') },
    { label: 'Toggle Terminal', key: 'Ctrl+`', action: togglePanel },
  ],
  Go: [{ label: 'Go to File…', action: () => showView('search') }],
  Run: [{ label: 'Run Focused Code Block', action: () => echoInfo('Open a command page and press ▸ Run on a block.') }],
  Terminal: [
    { label: 'New Terminal', action: () => createTerminal() },
    { label: 'Rename Terminal…', action: () => renameTerminal(activeTermId) },
    { label: 'Move Terminal into New Window', action: () => moveActiveToWindow() },
    { label: 'Clear Terminal', key: 'Ctrl+L', action: () => { clearActiveTerm(); } },
    { label: 'Toggle Terminal', key: 'Ctrl+`', action: togglePanel },
  ],
  Help: [{ label: 'About VSCrack', action: () => echoInfo('VSCrack — VS Code-style reader for crack-source. Commands: ' + state.commandRoot) }],
};
function wireMenus() {
  $$('#menu span').forEach((sp) => {
    sp.addEventListener('click', (e) => {
      e.stopPropagation();
      if (sp.classList.contains('open')) { closeMenu(); return; }
      openMenuAt(sp.dataset.menu, sp.getBoundingClientRect());
      sp.classList.add('open');
    });
    sp.addEventListener('mouseenter', () => {
      if ($$('#menu span.open').length) { closeMenu(); openMenuAt(sp.dataset.menu, sp.getBoundingClientRect()); sp.classList.add('open'); }
    });
  });
  document.addEventListener('click', closeMenu);
}
function openMenuAt(name, rect, align) {
  const items = MENUS[name] || [{ label: '(no items)', disabled: true }];
  const dd = $('#menu-dropdown');
  dd.innerHTML = '';
  items.forEach((it) => {
    if (it.sep) { const s = document.createElement('div'); s.className = 'md-sep'; dd.appendChild(s); return; }
    const el = document.createElement('div');
    el.className = 'md-item';
    el.innerHTML = `<span>${esc(it.label)}</span>${it.key ? `<span class="md-key">${esc(it.key)}</span>` : ''}`;
    if (!it.disabled && it.action) el.addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); it.action(); });
    if (it.disabled) el.style.opacity = '.5';
    dd.appendChild(el);
  });
  dd.classList.remove('hidden');
  const w = dd.offsetWidth;
  let left = rect.left;
  if (align === 'right') left = rect.right - w;
  dd.style.left = clamp(left, 4, window.innerWidth - w - 4) + 'px';
  dd.style.top = (align === 'right' ? rect.top - dd.offsetHeight : rect.bottom + 2) + 'px';
}
function closeMenu() { $('#menu-dropdown').classList.add('hidden'); $$('#menu span.open').forEach((s) => s.classList.remove('open')); }

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------
let modalResolve = null;
const MODAL_RESET = '\u0000__reset__'; // sentinel returned when Reset is clicked
function wireModal() {
  $('#modal-cancel').addEventListener('click', () => closeModal(null));
  $('#modal-ok').addEventListener('click', () => closeModal($('#modal-input').value));
  $('#modal-reset').addEventListener('click', () => closeModal(MODAL_RESET));
  $('#modal-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') closeModal($('#modal-input').value); if (e.key === 'Escape') closeModal(null); });
  $('#modal-overlay').addEventListener('click', (e) => { if (e.target === $('#modal-overlay')) closeModal(null); });
}
function showModal(title, value, hint, opts) {
  $('#modal-title').textContent = title;
  $('#modal-input').value = value || '';
  $('#modal-input').classList.remove('hidden');
  $('#modal-hint').textContent = hint || '';
  $('#modal-reset').classList.toggle('hidden', !(opts && opts.reset));
  $('#modal-overlay').classList.remove('hidden');
  const inp = $('#modal-input'); inp.focus(); inp.select();
  return new Promise((res) => { modalResolve = res; });
}
// A yes/no confirmation (no text field). Resolves true on OK, false on Cancel.
function showConfirm(title, message) {
  $('#modal-title').textContent = title;
  $('#modal-hint').textContent = message;
  $('#modal-input').classList.add('hidden');
  $('#modal-reset').classList.add('hidden');
  $('#modal-overlay').classList.remove('hidden');
  setTimeout(() => $('#modal-ok').focus(), 0);
  return new Promise((res) => { modalResolve = (v) => res(v !== null); });
}
function closeModal(val) { $('#modal-overlay').classList.add('hidden'); if (modalResolve) { modalResolve(val); modalResolve = null; } }

// Session terminal directory: new terminals open here until reset to home.
async function setSessionDirectory() {
  let cur = { dir: null, home: '' };
  try { cur = await fetch('/api/term/sessiondir').then((r) => r.json()); } catch (_) {}
  const hint = `New terminals will open in this directory until you reset it. ` +
    `Reset returns to your home directory${cur.home ? ' (' + cur.home + ')' : ''}.`;
  const val = await showModal('Set Session Directory', cur.dir || '', hint, { reset: true });
  if (val === null) return; // cancelled
  const dir = (val === MODAL_RESET) ? '' : val.trim();
  try {
    const res = await fetch('/api/term/sessiondir', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dir }) }).then((r) => r.json());
    if (res.error) { flashStatus('session dir: ' + res.error); return; }
    flashStatus(res.dir ? ('new terminals → ' + res.dir) : ('session directory reset → ' + res.home));
  } catch (e) { flashStatus('session dir: ' + e.message); }
}

// ---------------------------------------------------------------------------
// Checklist (hamburger menu): one absolute-path .md file, opened as a notebook
// ---------------------------------------------------------------------------
function showChecklistPath() {
  const el = $('#checklist-path');
  el.textContent = state.checklistFile || 'No checklist set';
  el.title = state.checklistFile || '';
  $('#btn-open-checklist').disabled = !state.checklistFile;
}
async function loadChecklist() {
  try { state.checklistFile = (await fetch('/api/checklist').then((r) => r.json())).path || null; }
  catch (_) { state.checklistFile = null; }
  showChecklistPath();
}
async function setChecklist() {
  const val = await showModal('Set Checklist', state.checklistFile || '', 'Absolute path to a Markdown (.md) file to use as your checklist.');
  if (!val || !val.trim()) return;
  try {
    const res = await fetch('/api/checklist', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: val.trim() }) });
    const data = await res.json();
    if (!res.ok) { flashStatus('Set Checklist: ' + (data.error || 'failed')); return; }
    state.checklistFile = data.path;
    showChecklistPath();
    flashStatus('Checklist set → ' + data.path);
  } catch (e) { flashStatus('Set Checklist failed: ' + e.message); }
}
async function openChecklist() {
  if (!state.checklistFile) { flashStatus('No checklist set — use Set Checklist first'); return; }
  // Re-read from disk on every open so edits to the file show up; keep any
  // page-local token values the user already typed.
  const old = state.openTabs.find((t) => t.path === state.checklistFile && t.kind === 'notebook');
  if (old) {
    const doc = await fetch('/api/checklist/file').then((r) => r.json());
    if (doc.error) { flashStatus('Checklist: ' + doc.error); return; }
    doc.localValues = old.doc.localValues || {};
    old.doc = doc; old.name = doc.name;
    activate(old);
    return;
  }
  openFile(state.checklistFile);
}

async function setCommandFolder() {
  const val = await showModal('Set Command Folder', state.commandRoot, 'Absolute path to a folder of .md command packs. The Commands notebook will scan it recursively.');
  if (!val || !val.trim()) return;
  try {
    const res = await fetch('/api/command-root', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: val.trim() }) });
    const data = await res.json();
    if (!res.ok) { echoErr('Set Command Folder: ' + (data.error || 'failed')); flashStatus('Command folder error'); return; }
    state.commandRoot = data.path; state.commandTree = data;
    state.cmdExpanded = new Set([CMD_ROOT_KEY]); // fresh folder → reset expansion
    buildCommandTree();
    state.index = []; buildIndex();
    showView('commands');
    const mf = data.manifest;
    if (mf && mf.written) flashStatus(`Command folder set · manifest generated (${mf.files} files)`);
    else flashStatus('Command folder set' + (mf && mf.error ? ' · manifest not written: ' + mf.error : ''));
  } catch (e) { echoErr('Set Command Folder failed: ' + e.message); }
}
// Regenerate manifest.json for the current command folder, in-app.
async function generateManifest() {
  try {
    const r = await fetch('/api/command-manifest', { method: 'POST' }).then((x) => x.json());
    if (r.ok) flashStatus(`Manifest generated (${r.manifest.files} files) → ${r.manifest.path}`);
    else flashStatus('Manifest error: ' + (r.error || 'failed'));
  } catch (e) { flashStatus('Manifest error: ' + e.message); }
}

// ---------------------------------------------------------------------------
// Wordlists — a catalogue of wordlist paths grouped by use case. The "W" button
// sets/views the catalogue; a <WORDLIST> token in a notebook becomes a clickable
// placeholder that opens a two-step picker (use case → path) to fill the token.
// ---------------------------------------------------------------------------
async function loadWordlists() {
  try {
    const d = await fetch('/api/wordlists').then((r) => r.json());
    state.wordlists = { file: d.file || '', groups: d.groups || [] };
  } catch (_) {}
}
function wireWordlists() {
  $('#btn-wordlists').addEventListener('click', (e) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    openContextMenu(r.right, r.bottom + 2, [
      { label: 'Set Wordlist File…', action: setWordlistFile },
      { label: 'View Wordlist Paths', action: openWordlistViewer },
    ]);
    // Right-anchor the menu under the button.
    const dd = $('#menu-dropdown');
    dd.style.left = clamp(r.right - dd.offsetWidth, 4, window.innerWidth - dd.offsetWidth - 4) + 'px';
  });
  $('#wl-setfile').addEventListener('click', () => { hideWordlistViewer(); setWordlistFile(); });
  $('#wl-close').addEventListener('click', hideWordlistViewer);
  $('#wl-overlay').addEventListener('click', (e) => { if (e.target === $('#wl-overlay')) hideWordlistViewer(); });
  // A <WORDLIST> placeholder anywhere in the rendered page opens the picker.
  const onTokClick = (e) => {
    const span = e.target.closest(`[data-tok="${WORDLIST_TOKEN}"]`);
    if (!span) return;
    e.preventDefault(); e.stopPropagation();
    const tab = activeTab();
    if (!tab || tab.kind !== 'notebook') return;
    openWordlistPicker(span.getBoundingClientRect(), (p) => {
      tab.doc.localValues[WORDLIST_TOKEN] = p;
      syncStripInputs(WORDLIST_TOKEN, p);
      applyActiveTokens(); updateStatus();
    });
  };
  $('#document').addEventListener('click', onTokClick);
  $('#tips-body').addEventListener('click', onTokClick);
}
async function setWordlistFile() {
  const cur = state.wordlists.file || '';
  const val = await showModal('Set Wordlist File', cur,
    'Absolute path to a text file of wordlist paths, grouped with "<!-- USE CASE -->" comment markers (e.g. <!-- DIRECTORY BRUTE-FORCE -->).',
    { reset: !!cur });
  if (val === null) return;
  const p = (val === MODAL_RESET) ? '' : val.trim();
  try {
    const res = await fetch('/api/wordlists', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: p }) });
    const data = await res.json();
    if (!res.ok) { flashStatus('Wordlists: ' + (data.error || 'failed')); return; }
    state.wordlists = { file: data.file || '', groups: data.groups || [] };
    if (!data.file) { flashStatus('Wordlist file cleared'); }
    else {
      const paths = state.wordlists.groups.reduce((a, g) => a + g.paths.length, 0);
      flashStatus(`Wordlists loaded · ${state.wordlists.groups.length} group${state.wordlists.groups.length === 1 ? '' : 's'}, ${paths} path${paths === 1 ? '' : 's'}`);
    }
  } catch (e) { flashStatus('Wordlists: ' + e.message); }
}
// Full read-only viewer: every group (name shown without its delimiters) and its
// paths. Clicking a path copies it to the clipboard.
function openWordlistViewer() {
  $('#wl-file').textContent = state.wordlists.file || 'No wordlist file set.';
  const body = $('#wl-body');
  body.innerHTML = '';
  const groups = state.wordlists.groups || [];
  if (!groups.length) {
    body.innerHTML = '<div class="wl-empty">No wordlists loaded. Use “Set File…” to point at a catalogue of wordlist paths.</div>';
  } else {
    groups.forEach((g) => {
      const wrap = document.createElement('div');
      wrap.className = 'wl-group';
      wrap.innerHTML = `<div class="wl-group-name">${esc(g.name)}</div>`;
      g.paths.forEach((p) => {
        const row = document.createElement('div');
        row.className = 'wl-path-row';
        row.textContent = p; row.title = 'Click to copy';
        row.addEventListener('click', () => { try { navigator.clipboard.writeText(p); flashStatus('Copied ' + p); } catch (_) {} });
        wrap.appendChild(row);
      });
      body.appendChild(wrap);
    });
  }
  $('#wl-overlay').classList.remove('hidden');
}
function hideWordlistViewer() { $('#wl-overlay').classList.add('hidden'); }
// Two-step dropdown anchored at `rect`: choose a use-case group, then a path in
// it (onPick(path)). Group names are shown without their comment delimiters.
function openWordlistPicker(rect, onPick) {
  closeMenu();
  const dd = $('#menu-dropdown');
  const groups = state.wordlists.groups || [];
  const place = () => {
    dd.classList.remove('hidden');
    const w = dd.offsetWidth, h = dd.offsetHeight;
    dd.style.left = clamp(rect.left, 4, window.innerWidth - w - 4) + 'px';
    let top = rect.bottom + 2;
    if (top + h > window.innerHeight - 4) top = Math.max(4, rect.top - h - 2);
    dd.style.top = top + 'px';
  };
  const item = (label, action, opts = {}) => {
    const el = document.createElement('div');
    el.className = 'md-item' + (opts.path ? ' wl-path-item' : '') + (opts.back ? ' wl-back' : '');
    el.innerHTML = `<span class="wl-lbl">${esc(label)}</span>` + (opts.caret ? '<span class="md-key">›</span>' : '');
    el.title = label;
    el.addEventListener('click', (e) => { e.stopPropagation(); action(); });
    return el;
  };
  const header = (text) => { const h = document.createElement('div'); h.className = 'md-head'; h.textContent = text; return h; };
  const renderGroups = () => {
    dd.innerHTML = '';
    dd.appendChild(header('Wordlists — use case'));
    if (!groups.length) dd.appendChild(item('Set wordlist file…', () => { closeMenu(); setWordlistFile(); }));
    else groups.forEach((g) => dd.appendChild(item(g.name, () => renderPaths(g), { caret: true })));
    place();
  };
  const renderPaths = (g) => {
    dd.innerHTML = '';
    dd.appendChild(item('‹ ' + g.name, renderGroups, { back: true }));
    g.paths.forEach((p) => dd.appendChild(item(p, () => { closeMenu(); onPick(p); }, { path: true })));
    place();
  };
  renderGroups();
}

// ---------------------------------------------------------------------------
// Credentials — named {username,password} sets, edited in-app via the "U" menu.
// Selecting a set from the Global-tokens view fills <USER> and <PASSWORD>.
// ---------------------------------------------------------------------------
let credEdit = []; // working copy while the editor overlay is open

async function loadCredentials() {
  try {
    const d = await fetch('/api/credentials').then((r) => r.json());
    state.credentials = { file: d.file || '', creds: d.creds || [] };
  } catch (_) {}
  renderCredPicker();
}
function wireCredentials() {
  $('#btn-credentials').addEventListener('click', (e) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    openContextMenu(r.right, r.bottom + 2, [
      { label: 'Set Credentials File…', action: setCredentialsFile },
      { label: 'Edit Credentials…', action: openCredEditorFlow },
    ]);
    const dd = $('#menu-dropdown');
    dd.style.left = clamp(r.right - dd.offsetWidth, 4, window.innerWidth - dd.offsetWidth - 4) + 'px';
  });
  $('#cred-add').addEventListener('click', () => { credEdit.push({ name: '', username: '', password: '' }); renderCredEditor(true); });
  $('#cred-save').addEventListener('click', saveCredentials);
  $('#cred-cancel').addEventListener('click', hideCredEditor);
  $('#cred-overlay').addEventListener('click', (e) => { if (e.target === $('#cred-overlay')) hideCredEditor(); });
  $('#cred-setfile').addEventListener('click', async () => {
    await setCredentialsFile();
    credEdit = (state.credentials.creds || []).map((c) => ({ ...c }));
    renderCredEditor();
  });
}
// Set (or clear) the credentials file; may be a path that does not exist yet.
async function setCredentialsFile() {
  const cur = state.credentials.file || '';
  const val = await showModal('Set Credentials File', cur,
    'Absolute path to a JSON file of credential sets. It is created on first save if it does not exist.',
    { reset: !!cur });
  if (val === null) return;
  const p = (val === MODAL_RESET) ? '' : val.trim();
  try {
    const res = await fetch('/api/credentials', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: p }) });
    const data = await res.json();
    if (!res.ok) { flashStatus('Credentials: ' + (data.error || 'failed')); return; }
    state.credentials = { file: data.file || '', creds: data.creds || [] };
    renderCredPicker();
    flashStatus(data.file ? `Credentials file set · ${state.credentials.creds.length} set${state.credentials.creds.length === 1 ? '' : 's'}` : 'Credentials file cleared');
  } catch (e) { flashStatus('Credentials: ' + e.message); }
}
// "Edit Credentials": ensure a file is set first, then open the editor.
async function openCredEditorFlow() {
  if (!state.credentials.file) {
    await setCredentialsFile();
    if (!state.credentials.file) return; // cancelled
  }
  credEdit = (state.credentials.creds || []).map((c) => ({ ...c }));
  renderCredEditor();
  $('#cred-overlay').classList.remove('hidden');
}
function hideCredEditor() { $('#cred-overlay').classList.add('hidden'); }
// Render the editor rows from the working copy. `focusLast` puts the cursor in
// the name field of the row just added.
function renderCredEditor(focusLast) {
  $('#cred-file').textContent = state.credentials.file || 'No credentials file set.';
  const list = $('#cred-list');
  list.innerHTML = '';
  if (!credEdit.length) {
    list.innerHTML = '<div class="cred-empty">No credential sets yet. Click “Add Credential Set”.</div>';
    return;
  }
  credEdit.forEach((c, i) => list.appendChild(credRow(c, i)));
  if (focusLast) { const n = list.lastElementChild && list.lastElementChild.querySelector('.cred-name'); if (n) n.focus(); }
}
function credRow(c, i) {
  const row = document.createElement('div');
  row.className = 'cred-row';
  row.innerHTML =
    `<input class="cred-in cred-name" placeholder="Set name" />` +
    `<input class="cred-in cred-user" placeholder="username" />` +
    `<input class="cred-in cred-pass" placeholder="password" />` +
    `<button class="cred-del" title="Remove set">&#10005;</button>`;
  const name = $('.cred-name', row), user = $('.cred-user', row), pass = $('.cred-pass', row);
  name.value = c.name || ''; user.value = c.username || ''; pass.value = c.password || '';
  name.addEventListener('input', () => { c.name = name.value; });
  user.addEventListener('input', () => { c.username = user.value; });
  pass.addEventListener('input', () => { c.password = pass.value; });
  $('.cred-del', row).addEventListener('click', () => { credEdit.splice(i, 1); renderCredEditor(); });
  return row;
}
async function saveCredentials() {
  const creds = credEdit
    .map((c) => ({ name: (c.name || '').trim(), username: (c.username || '').trim(), password: c.password || '' }))
    .filter((c) => c.name || c.username || c.password);
  try {
    const res = await fetch('/api/credentials/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ creds }) });
    const data = await res.json();
    if (!res.ok) { flashStatus('Credentials: ' + (data.error || 'failed')); return; }
    state.credentials = { file: data.file || '', creds: data.creds || [] };
    renderCredPicker();
    flashStatus(`Credentials saved · ${state.credentials.creds.length} set${state.credentials.creds.length === 1 ? '' : 's'}`);
    hideCredEditor();
  } catch (e) { flashStatus('Credentials: ' + e.message); }
}
// Update one global token's value + its form/strip inputs (no-op if the token
// isn't configured as global).
function setGlobalToken(name, value) {
  if (!state.globalTokens.includes(name)) return;
  saveGlobalValue(name, value);
  const inp = $(`#global-token-form input[data-token="${cssEsc(name)}"]`);
  if (inp) { inp.value = value; inp.classList.toggle('filled', !!value); }
  syncStripInputs(name, value);
}
// Apply a credential set: fill <USER> and <PASSWORD> everywhere.
function applyCredentialSet(c) {
  setGlobalToken(CRED_TOKENS.user, c.username || '');
  setGlobalToken(CRED_TOKENS.pass, c.password || '');
  applyActiveTokens(); updateStatus(); renderCredPicker();
  flashStatus('Credentials → ' + (c.name || c.username || 'set'));
}
// Deselecting the active set clears the <USER>/<PASSWORD> inputs.
function clearCredentialSet() {
  setGlobalToken(CRED_TOKENS.user, '');
  setGlobalToken(CRED_TOKENS.pass, '');
  applyActiveTokens(); updateStatus(); renderCredPicker();
  flashStatus('Credentials cleared');
}
// The credential-set chooser shown above the Global-tokens form.
function renderCredPicker() {
  const box = $('#cred-picker');
  if (!box) return;
  box.innerHTML = '';
  const creds = state.credentials.creds || [];
  if (!creds.length) { box.classList.remove('show'); return; }
  box.classList.add('show');
  const label = document.createElement('div');
  label.className = 'cred-pick-label';
  label.textContent = 'Credential set';
  box.appendChild(label);
  const chips = document.createElement('div');
  chips.className = 'cred-chips';
  const activeU = state.globalValues[CRED_TOKENS.user] || '';
  const activeP = state.globalValues[CRED_TOKENS.pass] || '';
  creds.forEach((c) => {
    const b = document.createElement('button');
    const active = (activeU || activeP) && c.username === activeU && c.password === activeP;
    b.className = 'cred-chip' + (active ? ' active' : '');
    b.textContent = c.name || c.username || '(unnamed)';
    b.title = c.username + (c.password ? ' · ••••' : '');
    b.addEventListener('click', () => (active ? clearCredentialSet() : applyCredentialSet(c)));
    chips.appendChild(b);
  });
  box.appendChild(chips);
}

// ---------------------------------------------------------------------------
// Resizers
// ---------------------------------------------------------------------------
function initResizers() {
  const sidebar = $('#sidebar');
  drag($('#resizer-sidebar'), 'col', (e) => {
    const w = clamp(e.clientX - sidebar.getBoundingClientRect().left, 170, 640);
    sidebar.classList.remove('collapsed');
    sidebar.style.flexBasis = w + 'px'; sidebar.style.width = w + 'px';
  });
  const panel = $('#panel');
  drag($('#resizer-panel'), 'row', (e) => {
    const region = $('.editor-region').getBoundingClientRect();
    const h = clamp(region.bottom - e.clientY, 60, region.height - 120);
    panel.classList.remove('max'); $('#editor-split').style.display = ''; $('#code-editor').style.display = '';
    panel.style.flex = ''; panel.style.flexBasis = h + 'px'; panel.style.height = h + 'px';
    panel.classList.remove('collapsed');
    fitTerm();
  });
}
function drag(handle, axis, onMove) {
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    handle.classList.add('drag'); document.body.classList.add('resizing');
    document.body.style.cursor = axis === 'col' ? 'col-resize' : 'row-resize';
    const move = (ev) => onMove(ev);
    const up = () => {
      handle.classList.remove('drag'); document.body.classList.remove('resizing'); document.body.style.cursor = '';
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      if (ceActive) gutterSync();
      fitTerm();
    };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  });
}

// ---------------------------------------------------------------------------
// Search (notebook)
// ---------------------------------------------------------------------------
async function buildIndex() {
  const files = [];
  (function walk(nodes) { (nodes || []).forEach((n) => { if (n.type === 'file') files.push(n); else walk(n.children); }); })(state.commandTree.tree);
  for (const f of files) {
    try {
      const doc = await fetch('/api/file?path=' + encodeURIComponent(f.path)).then((r) => r.json());
      if (!doc.error) state.index.push({ path: f.path, name: f.name, text: (doc.rawText || '').toLowerCase() });
    } catch (_) {}
  }
}
function runSearch(q) {
  const box = $('#search-results');
  box.innerHTML = '';
  q = q.trim().toLowerCase();
  if (q.length < 2) return;
  let hits = 0;
  for (const f of state.index) {
    const inName = f.name.toLowerCase().includes(q);
    const pos = f.text.indexOf(q);
    if (!inName && pos === -1) continue;
    if (++hits > 60) break;
    const el = document.createElement('div');
    el.className = 'search-hit';
    let snip = '';
    if (pos !== -1) { const start = Math.max(0, pos - 30); const raw = f.text.slice(start, pos + q.length + 30); snip = esc(raw).replace(new RegExp(escapeReg(q), 'ig'), (m) => `<mark>${m}</mark>`); }
    el.innerHTML = `<div class="sh-name">${esc(f.name.replace(/\.md$/, ''))}</div><div class="sh-path">${esc(f.path)}</div>` + (snip ? `<div class="sh-snip">…${snip}…</div>` : '');
    el.addEventListener('click', () => openFile(f.path));
    box.appendChild(el);
  }
  if (!hits) box.innerHTML = '<div class="side-note">No results found.</div>';
}
const escapeReg = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------------------------------------------------------------------------
// Status bar
// ---------------------------------------------------------------------------
let statusTimer = null;
function flashStatus(msg) {
  const el = $('#status-cwd');
  el.dataset.flash = '1'; el.textContent = msg;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { el.dataset.flash = ''; updateStatus(); }, 1800);
}
function updateStatus() {
  if ($('#status-cwd').dataset.flash !== '1') $('#status-cwd').textContent = state.workDir;
  $('#panel-cwd').textContent = state.workDir;
  const tab = activeTab();
  const st = $('#status-tokens'), sl = $('#status-lang'), sd = $('#status-doc');
  if (tab && tab.kind === 'notebook') {
    const all = allValues(tab);
    const needed = [...(tab.doc.globalTokensUsed || []), ...(tab.doc.localTokens || [])];
    const unfilled = needed.filter((t) => !all[t]);
    st.textContent = unfilled.length ? `◈ ${unfilled.length} token${unfilled.length > 1 ? 's' : ''} unfilled` : '◈ tokens filled';
    sl.textContent = 'Markdown'; sd.textContent = tab.path;
  } else if (tab && tab.kind === 'code') {
    st.textContent = tab.dirty ? '● unsaved' : '';
    sl.textContent = tab.lang ? tab.lang[0].toUpperCase() + tab.lang.slice(1) : 'Plain Text';
    sd.textContent = tab.path;
  } else if (tab && tab.kind === 'diagram' && window.Diagram) {
    const ds = Diagram.statusText(tab); st.textContent = ds.tokens; sl.textContent = ds.lang; sd.textContent = ds.doc;
  } else { st.textContent = ''; sl.textContent = ''; sd.textContent = ''; }
}

boot();
