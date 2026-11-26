'use strict';

/*
 * VSCrack — Express server
 *
 * Two explorers:
 *   - Command notebook  (commandRoot): .md cheatsheets → token-substitution page
 *   - File explorer     (filesRoot):   any files       → syntax-highlighted editor
 *
 * Bound to 127.0.0.1 — an operator-local tool.
 */

const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { marked } = require('marked');
const hljs = require('highlight.js');
const pty = require('node-pty');
const { WebSocketServer } = require('ws');

// ---------------------------------------------------------------------------
// Config / roots
// ---------------------------------------------------------------------------
// Config lookup order: $VSCRACK_CONFIG → ./vscrack.config.json next to server.js
// (source checkout) → ~/.config/vscrack/vscrack.config.json (standalone binary).
// A missing config is created with defaults on first run.
const CONFIG_PATH = process.env.VSCRACK_CONFIG
  || (fs.existsSync(path.join(__dirname, 'vscrack.config.json'))
    ? path.join(__dirname, 'vscrack.config.json')
    : path.join(os.homedir(), '.config', 'vscrack', 'vscrack.config.json'));
const DEFAULT_CONFIG = {
  repoRoot: os.homedir(),
  filesRoot: os.homedir(),
  port: 8099,
  host: '127.0.0.1',
  globalTokens: ['TARGET_IP', 'PORT', 'LHOST', 'LPORT', 'USER', 'PASSWORD', 'DOMAIN'],
};
let CONFIG;
try {
  CONFIG = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
  CONFIG = Object.assign({}, DEFAULT_CONFIG);
  try {
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(CONFIG, null, 2) + '\n', 'utf8');
  } catch (_) {}
}
const REPO_ROOT = path.resolve(CONFIG.repoRoot || os.homedir());
const PORT = process.env.PORT || CONFIG.port || 8099;
const HOST = CONFIG.host || '127.0.0.1';
const GLOBAL_TOKENS = CONFIG.globalTokens || [];

// Mutable roots.
let commandRoot = path.resolve(CONFIG.commandRoot
  ? CONFIG.commandRoot
  : path.join(REPO_ROOT, CONFIG.commandDir || 'CONTENT/KNOWLEDGE'));
let filesRoot = path.resolve(CONFIG.filesRoot || path.dirname(REPO_ROOT));
let workDir = fs.existsSync(commandRoot) ? commandRoot : REPO_ROOT;
// Wordlist catalogue: a text file of wordlist paths grouped by `<!-- USE CASE -->`
// comment markers. Drives the <WORDLIST> token picker and the "W" menu viewer.
let wordlistFile = CONFIG.wordlistFile ? path.resolve(CONFIG.wordlistFile) : null;
// Credential sets: a JSON file of {name, username, password} objects, edited
// in-app via the "U" menu. Selecting a set fills the <USER>/<PASSWORD> tokens.
let credentialsFile = CONFIG.credentialsFile ? path.resolve(CONFIG.credentialsFile) : null;
// Checklist: one absolute-path .md file, set from the hamburger menu and opened
// as a rendered notebook page (token substitution included). Persisted.
let checklistFile = CONFIG.checklistFile ? path.resolve(CONFIG.checklistFile) : null;

// Persist a patch to vscrack.config.json so UI-set preferences (e.g. the command
// notebook folder) survive app restarts. Keeps all other config keys intact.
function persistConfig(patch) {
  try {
    Object.assign(CONFIG, patch);
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(CONFIG, null, 2) + '\n', 'utf8');
    return true;
  } catch (e) { console.error('config persist failed:', e.message); return false; }
}
// Default terminal directory is the user's home; a session-specific override can
// be set from the UI ("set session directory") and is used for every new
// terminal until it is reset back to home.
let sessionDir = null;
function termCwd() {
  if (sessionDir) { try { if (fs.statSync(sessionDir).isDirectory()) return sessionDir; } catch (_) {} }
  return os.homedir();
}

// ---------------------------------------------------------------------------
// Tokens / placeholders
// ---------------------------------------------------------------------------
const SENTINEL_PREFIX = '\u0001VSCRKTOK_';
const SENTINEL_SUFFIX = '_KOTKRCSV\u0001';
const HTML_TAGS = new Set([
  'a', 'abbr', 'b', 'br', 'code', 'div', 'em', 'i', 'img', 'kbd', 'li', 'ol',
  'p', 'pre', 'q', 's', 'small', 'span', 'strong', 'sub', 'sup', 'table',
  'tbody', 'td', 'th', 'thead', 'tr', 'u', 'ul', 'hr', 'blockquote', 'h1',
  'h2', 'h3', 'h4', 'h5', 'h6', 'details', 'summary', 'mark', 'del', 'ins',
]);
const TOKEN_RE = /<([A-Za-z][A-Za-z0-9_]*)>/g;
function isToken(name) {
  if (/[A-Z]/.test(name) || name.includes('_')) return true;
  return !HTML_TAGS.has(name.toLowerCase());
}
function protectTokens(src, found) {
  return src.replace(TOKEN_RE, (m, name) => {
    if (!isToken(name)) return m;
    found.add(name);
    return SENTINEL_PREFIX + name + SENTINEL_SUFFIX;
  });
}

// ---------------------------------------------------------------------------
// Syntax highlighting
// ---------------------------------------------------------------------------
const EXT_LANG = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript', py: 'python', rb: 'ruby', go: 'go',
  rs: 'rust', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp', cs: 'csharp',
  java: 'java', php: 'php', sh: 'bash', bash: 'bash', zsh: 'bash',
  ps1: 'powershell', psm1: 'powershell', sql: 'sql', json: 'json',
  yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', conf: 'ini', cfg: 'ini',
  xml: 'xml', html: 'xml', htm: 'xml', svg: 'xml', css: 'css', scss: 'scss',
  less: 'less', md: 'markdown', markdown: 'markdown', dockerfile: 'dockerfile',
  makefile: 'makefile', lua: 'lua', pl: 'perl', pm: 'perl', r: 'r',
  swift: 'swift', kt: 'kotlin', vim: 'vim', diff: 'diff', patch: 'diff',
  env: 'bash', gitignore: 'bash', txt: 'plaintext', log: 'plaintext',
};
function langForName(name) {
  const base = name.toLowerCase();
  if (base === 'dockerfile') return 'dockerfile';
  if (base === 'makefile') return 'makefile';
  const ext = base.includes('.') ? base.split('.').pop() : base;
  return EXT_LANG[ext] || null;
}
function highlightCode(code, lang) {
  try {
    if (lang && lang !== 'plaintext' && hljs.getLanguage(lang)) {
      return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    }
    if (lang === 'plaintext') return escapeHtml(code);
    return hljs.highlightAuto(code).value;
  } catch (_) { return escapeHtml(code); }
}
function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ---------------------------------------------------------------------------
// Markdown (notebook) pipeline
// ---------------------------------------------------------------------------
marked.setOptions({
  gfm: true, breaks: false,
  highlight(code, lang) { return highlightCode(code, lang || null); },
});

function stripFrontMatter(src) {
  if (src.startsWith('---')) {
    const end = src.indexOf('\n---', 3);
    if (end !== -1) { const nl = src.indexOf('\n', end + 1); return nl !== -1 ? src.slice(nl + 1) : ''; }
  }
  return src;
}
function extractDirectives(src) {
  const options = {}; const exclude = new Set();
  const optRe = /<!--\s*token-options:([A-Za-z][A-Za-z0-9_]*)\s*\n([\s\S]*?)-->/g;
  let m;
  while ((m = optRe.exec(src)) !== null) {
    const vals = m[2].split('\n').map((s) => s.trim()).filter(Boolean);
    options[m[1]] = (options[m[1]] || []).concat(vals);
  }
  const secRe = /<!--\s*token-section:([A-Za-z][A-Za-z0-9_]*)\s*-->\s*\n([\s\S]*?)(?=\n#{1,6}\s|\n<!--|$)/g;
  while ((m = secRe.exec(src)) !== null) {
    const blockRe = /```[^\n]*\n([\s\S]*?)```/g; let b; const vals = [];
    while ((b = blockRe.exec(m[2])) !== null) {
      b[1].split('\n').forEach((line) => { const v = line.replace(/^[\s>*-]+/, '').trim(); if (v) vals.push(v); });
    }
    if (vals.length) options[m[1]] = (options[m[1]] || []).concat(vals);
  }
  const excRe = /<!--\s*token-exclude:([^>]*?)-->/g;
  while ((m = excRe.exec(src)) !== null) {
    m[1].split(',').forEach((t) => { const v = t.trim(); if (v) exclude.add(v); });
  }
  return { options, exclude };
}
function stripDirectiveComments(src) {
  return src.replace(/<!--\s*token-(?:options|table|section|exclude):[\s\S]*?-->/g, '');
}
function splitTips(src) {
  const re = /\n#{2,3}\s+Tips\s*\n/i;
  const m = src.match(re);
  if (!m) return { body: src, tips: '' };
  const after = src.slice(m.index + m[0].length);
  const nextHeading = after.search(/\n#{1,3}\s+/);
  const tips = nextHeading === -1 ? after : after.slice(0, nextHeading);
  const body = src.slice(0, m.index) + (nextHeading === -1 ? '' : after.slice(nextHeading));
  return { body: body.trim(), tips: tips.trim() };
}
// ---- Images in notes ----
// <img src> / ![](…) paths are resolved relative to the .md file's folder (an
// absolute filesystem path also works) and rewritten to /api/asset, which only
// serves image files from inside the allowed roots. URLs (http:, data:, …) and
// app-absolute /api/… paths are left untouched.
const IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif' };
function assetRoots() {
  const roots = [commandRoot];
  if (checklistFile) roots.push(path.dirname(checklistFile));
  return roots.map(realOr);
}
function isInside(root, p) { return p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep); }
function resolveAssetSrc(src, baseDir) {
  if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//') || src.startsWith('#') || src.startsWith('/api/')) return null;
  let p = src.split(/[?#]/)[0];
  try { p = decodeURIComponent(p); } catch (_) {}
  p = p.replace(/^~(?=$|\/)/, os.homedir());
  return path.resolve(baseDir, p);
}
function rewriteImageSrcs(html, baseDir) {
  return html.replace(/(<img\b[^>]*?\ssrc\s*=\s*)(["'])(.*?)\2/gi, (m, pre, q, src) => {
    let abs = resolveAssetSrc(src.replace(/&amp;/g, '&'), baseDir);
    if (!abs) return m;
    abs = realOr(abs);
    watchPath(abs);
    return pre + q + '/api/asset?path=' + encodeURIComponent(abs) + q;
  });
}

// ---- File change notifications (Server-Sent Events) ----
// Every rendered note and every image it references is polled with
// fs.watchFile (stat-based, so it survives editors that save via rename, e.g.
// vim). A change is pushed to all open windows, which re-render the note or
// re-fetch the image. Works for in-app saves and external editors alike.
const sseClients = new Set();
const watchedFiles = new Map(); // abs -> last-used timestamp
const MAX_WATCHED = 400;
function broadcastEvent(obj) {
  const msg = 'data: ' + JSON.stringify(obj) + '\n\n';
  sseClients.forEach((res) => { try { res.write(msg); } catch (_) {} });
}
function watchPath(abs) {
  if (watchedFiles.has(abs)) { watchedFiles.set(abs, Date.now()); return; }
  if (watchedFiles.size >= MAX_WATCHED) {               // drop the least recently used
    const oldest = [...watchedFiles.entries()].sort((a, b) => a[1] - b[1])[0][0];
    fs.unwatchFile(oldest); watchedFiles.delete(oldest);
  }
  watchedFiles.set(abs, Date.now());
  fs.watchFile(abs, { interval: 500, persistent: false }, (cur, prev) => {
    if (cur.mtimeMs !== prev.mtimeMs || cur.size !== prev.size || cur.ino !== prev.ino) broadcastEvent({ changed: abs });
  });
}

function renderNotebook(relPath) {
  return renderMarkdownDoc(safeJoin(commandRoot, relPath), relPath);
}
// Render any .md file on disk; `docPath` is the path reported back to the UI.
function renderMarkdownDoc(resolved, docPath) {
  const relPath = docPath;
  const raw = fs.readFileSync(resolved, 'utf8');
  watchPath(realOr(resolved));
  let src = stripFrontMatter(raw);
  const { options, exclude } = extractDirectives(src);
  src = stripDirectiveComments(src);
  const { body, tips } = splitTips(src);
  const found = new Set();
  const baseDir = path.dirname(resolved);
  const bodyHtml = rewriteImageSrcs(marked.parse(protectTokens(body, found)), baseDir);
  const tipsHtml = tips ? rewriteImageSrcs(marked.parse(protectTokens(tips, found)), baseDir) : '';
  const local = [...found].filter((t) => !GLOBAL_TOKENS.includes(t) && !exclude.has(t));
  const usedGlobal = GLOBAL_TOKENS.filter((t) => found.has(t));
  return {
    path: relPath, abs: realOr(resolved), name: path.basename(relPath), html: bodyHtml, tips: tipsHtml,
    rawText: raw, localTokens: local, globalTokensUsed: usedGlobal, tokenOptions: options,
  };
}

// ---------------------------------------------------------------------------
// Wordlists
// ---------------------------------------------------------------------------
// Parse a wordlist catalogue into ordered groups. A line of the form
// `<!-- DIRECTORY BRUTE-FORCE -->` opens a group (its name is the delimiter's
// inner text, trimmed); every following non-empty line is a path in that group.
// Paths that appear before any marker fall into an implicit "Ungrouped" group.
function parseWordlists(text) {
  const groups = [];
  let cur = null;
  const markerRe = /^<!--\s*(.+?)\s*-->$/;
  text.split(/\r?\n/).forEach((line) => {
    const t = line.trim();
    if (!t) return;
    const m = markerRe.exec(t);
    if (m) { cur = { name: m[1], paths: [] }; groups.push(cur); return; }
    if (!cur) { cur = { name: 'Ungrouped', paths: [] }; groups.push(cur); }
    cur.paths.push(t);
  });
  return groups.filter((g) => g.paths.length);
}
function readWordlists() {
  if (!wordlistFile) return { file: null, groups: [] };
  try { return { file: wordlistFile, groups: parseWordlists(fs.readFileSync(wordlistFile, 'utf8')) }; }
  catch (e) { return { file: wordlistFile, groups: [], error: e.message }; }
}

// ---------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------
// Normalise one credential object: name/username/password as strings. A row is
// kept only if at least one field is non-empty.
function normCred(c) {
  return {
    name: String(c && c.name != null ? c.name : '').trim(),
    username: String(c && c.username != null ? c.username : '').trim(),
    password: String(c && c.password != null ? c.password : ''),
  };
}
function sanitizeCreds(arr) {
  return (Array.isArray(arr) ? arr : []).map(normCred).filter((c) => c.name || c.username || c.password);
}
// Parse a credentials file: a JSON array of credential objects. Returns null on
// invalid JSON so the caller can report it distinctly from an empty file.
function parseCredentials(text) {
  let data;
  try { data = JSON.parse(text); } catch (_) { return null; }
  return sanitizeCreds(data);
}
function readCredentials() {
  if (!credentialsFile) return { file: null, creds: [] };
  try {
    const text = fs.readFileSync(credentialsFile, 'utf8').trim();
    if (!text) return { file: credentialsFile, creds: [] };
    const creds = parseCredentials(text);
    if (creds === null) return { file: credentialsFile, creds: [], error: 'invalid JSON' };
    return { file: credentialsFile, creds };
  } catch (e) {
    if (e.code === 'ENOENT') return { file: credentialsFile, creds: [] }; // not created yet
    return { file: credentialsFile, creds: [], error: e.message };
  }
}

// ---------------------------------------------------------------------------
// Directory scanning / fs helpers
// ---------------------------------------------------------------------------
// Canonical path (symlinks resolved) so the same file matches across roots.
function realOr(p) { try { return fs.realpathSync(p); } catch (_) { return p; } }
function safeJoin(root, rel) {
  const resolved = path.resolve(root, rel || '');
  // When root is the filesystem root ('/'), it already ends with the separator,
  // so every absolute path is a legitimate child.
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (resolved !== root && !resolved.startsWith(prefix)) {
    throw new Error('path escapes root');
  }
  return resolved;
}
const IGNORE_DIRS = new Set(['.git', 'node_modules', '.DS_Store']);

// Recursively scan commandRoot for a notebook tree (dirs + .md files).
// Scan a directory into a tree of {name,type,path,children}, paths relative to
// `root`. mdOnly keeps just Markdown files (the notebook view); full scans
// everything (the written manifest). manifest.json itself is never included.
function scanTree(absDir, root, mdOnly) {
  let entries;
  try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch (_) { return []; }
  const dirs = []; const files = [];
  for (const e of entries) {
    if (IGNORE_DIRS.has(e.name) || e.name.startsWith('.') || e.name === 'manifest.json') continue;
    const abs = path.join(absDir, e.name);
    const rel = path.relative(root, abs);
    if (e.isDirectory()) {
      const children = scanTree(abs, root, mdOnly);
      if (children.length || !mdOnly) dirs.push({ name: e.name, type: 'dir', path: rel, children });
    } else if (!mdOnly || /\.(md|markdown)$/i.test(e.name)) {
      files.push({ name: e.name, type: 'file', path: rel });
    }
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name));
  files.sort((a, b) => a.name.localeCompare(b.name));
  return [...dirs, ...files];
}
function scanCommandTree() {
  return { root: path.basename(commandRoot), path: commandRoot, tree: scanTree(commandRoot, commandRoot, true) };
}
function countFiles(tree) {
  return tree.reduce((n, node) => n + (node.type === 'file' ? 1 : countFiles(node.children || [])), 0);
}
// Generate a crack-source-compatible manifest.json inside a command folder —
// in-app, so the pack is self-describing and usable by crack-source-web/tui too.
function writeManifest(root) {
  const tree = scanTree(root, root, false);
  const manifest = {
    generated: new Date().toISOString().slice(0, 19),
    generator: 'VSCrack',
    root: path.basename(root),
    tree,
  };
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return { path: path.join(root, 'manifest.json'), files: countFiles(tree) };
}

// List one directory level for the file explorer (lazy).
function listDir(rel) {
  const abs = safeJoin(filesRoot, rel);
  const entries = fs.readdirSync(abs, { withFileTypes: true });
  const dirs = []; const files = [];
  for (const e of entries) {
    if (e.name === '.git' || e.name === '.DS_Store') continue;
    const childAbs = path.join(abs, e.name);
    const childRel = path.relative(filesRoot, childAbs);
    const isDir = e.isDirectory() || (e.isSymbolicLink() && safeIsDir(childAbs));
    (isDir ? dirs : files).push({ name: e.name, type: isDir ? 'dir' : 'file', path: childRel });
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name));
  files.sort((a, b) => a.name.localeCompare(b.name));
  return [...dirs, ...files];
}
function safeIsDir(p) { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } }

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------
const app = express();
app.use(express.json({ limit: '4mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/vendor/hljs', express.static(path.join(__dirname, 'node_modules/highlight.js/styles')));
app.use('/vendor/xterm', express.static(path.join(__dirname, 'node_modules/@xterm/xterm/lib')));
app.use('/vendor/xterm', express.static(path.join(__dirname, 'node_modules/@xterm/xterm/css')));
app.use('/vendor/xterm', express.static(path.join(__dirname, 'node_modules/@xterm/addon-fit/lib')));

app.get('/api/config', (req, res) => {
  res.json({ globalTokens: GLOBAL_TOKENS, repoRoot: REPO_ROOT, commandRoot, filesRoot, workDir,
    keymap: (CONFIG.keymap === 'vim' ? 'vim' : 'off') });
});
// Persist the keyboard mode ("vim" | "off") so the top-bar toggle survives restarts.
app.post('/api/keymap', (req, res) => {
  const m = (req.body && req.body.mode) === 'vim' ? 'vim' : 'off';
  persistConfig({ keymap: m });
  res.json({ keymap: m });
});

// ---- Command notebook ----
app.get('/api/command-tree', (req, res) => {
  try { res.json(scanCommandTree()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/command-root', (req, res) => {
  const p = (req.body && req.body.path || '').trim();
  if (!p) return res.status(400).json({ error: 'missing path' });
  const abs = path.resolve(p.replace(/^~(?=$|\/)/, os.homedir()));
  try {
    if (!fs.statSync(abs).isDirectory()) return res.status(400).json({ error: 'not a directory' });
  } catch (_) { return res.status(400).json({ error: 'no such directory: ' + abs }); }
  commandRoot = abs;
  // Remember this folder so it reopens on the next launch.
  persistConfig({ commandRoot: abs });
  // Generate the manifest in-app, automatically — no separate build step.
  let manifest;
  try { const m = writeManifest(abs); manifest = { written: true, path: m.path, files: m.files }; }
  catch (e) { manifest = { written: false, error: e.message }; }
  res.json(Object.assign(scanCommandTree(), { manifest }));
});
// Regenerate the manifest for the current command folder on demand.
app.post('/api/command-manifest', (req, res) => {
  try { res.json({ ok: true, manifest: Object.assign({ written: true }, writeManifest(commandRoot)) }); }
  catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
app.get('/api/file', (req, res) => {
  const rel = req.query.path;
  if (!rel) return res.status(400).json({ error: 'missing path' });
  try { res.json(renderNotebook(rel)); }
  catch (e) { res.status(404).json({ error: e.message }); }
});

app.get('/api/events', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write('retry: 2000\n\n');
  sseClients.add(res);
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) {} }, 25000);
  req.on('close', () => { clearInterval(ping); sseClients.delete(res); });
});

// Serve an image referenced from a note — image types only, allowed roots only.
app.get('/api/asset', (req, res) => {
  const raw = req.query.path;
  if (!raw || !path.isAbsolute(raw)) return res.status(400).end();
  const mime = IMAGE_MIME[path.extname(raw).slice(1).toLowerCase()];
  if (!mime) return res.status(415).end();
  const real = realOr(path.resolve(raw));   // follows symlinks, so a link can't escape the roots
  if (!assetRoots().some((r) => isInside(r, real))) return res.status(403).end();
  fs.stat(real, (err, st) => {
    if (err || !st.isFile()) return res.status(404).end();
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'no-cache');            // revalidate so a replaced screenshot shows up
    if (mime === 'image/svg+xml') res.setHeader('Content-Security-Policy', "script-src 'none'");
    res.sendFile(real, { lastModified: true, etag: true });
  });
});

// ---- Checklist ----
app.get('/api/checklist', (req, res) => { res.json({ path: checklistFile }); });
app.post('/api/checklist', (req, res) => {
  const p = (req.body && req.body.path || '').trim();
  if (!p) return res.status(400).json({ error: 'missing path' });
  const expanded = p.replace(/^~(?=$|\/)/, os.homedir());
  if (!path.isAbsolute(expanded)) return res.status(400).json({ error: 'path must be absolute' });
  const abs = path.resolve(expanded);
  if (!/\.(md|markdown)$/i.test(abs)) return res.status(400).json({ error: 'not a Markdown (.md) file' });
  try {
    if (!fs.statSync(abs).isFile()) return res.status(400).json({ error: 'not a file: ' + abs });
  } catch (_) { return res.status(400).json({ error: 'no such file: ' + abs }); }
  checklistFile = abs;
  persistConfig({ checklistFile: abs });
  res.json({ path: abs });
});
// Only ever serves the configured checklist file, never an arbitrary path.
app.get('/api/checklist/file', (req, res) => {
  if (!checklistFile) return res.status(400).json({ error: 'no checklist set' });
  try { res.json(renderMarkdownDoc(checklistFile, checklistFile)); }
  catch (e) { res.status(404).json({ error: e.message }); }
});

// ---- Wordlists ----
app.get('/api/wordlists', (req, res) => { res.json(readWordlists()); });
// Set (or, with an empty path, clear) the wordlist catalogue file. The choice
// persists to vscrack.config.json so it survives restarts.
app.post('/api/wordlists', (req, res) => {
  const raw = (req.body && typeof req.body.path === 'string') ? req.body.path.trim() : '';
  if (!raw) { wordlistFile = null; persistConfig({ wordlistFile: null }); return res.json({ file: null, groups: [] }); }
  const abs = path.resolve(raw.replace(/^~(?=$|\/)/, os.homedir()));
  let stat;
  try { stat = fs.statSync(abs); } catch (_) { return res.status(400).json({ error: 'No such file: ' + abs }); }
  if (!stat.isFile()) return res.status(400).json({ error: 'Not a file: ' + abs });
  wordlistFile = abs;
  persistConfig({ wordlistFile: abs });
  res.json(readWordlists());
});

// ---- Credentials ----
app.get('/api/credentials', (req, res) => { res.json(readCredentials()); });
// Set (or, with an empty path, clear) the credentials file. A path that does
// not exist yet is accepted as long as its parent directory does — it is
// created on the first save. Persisted to vscrack.config.json.
app.post('/api/credentials', (req, res) => {
  const raw = (req.body && typeof req.body.path === 'string') ? req.body.path.trim() : '';
  if (!raw) { credentialsFile = null; persistConfig({ credentialsFile: null }); return res.json({ file: null, creds: [] }); }
  const abs = path.resolve(raw.replace(/^~(?=$|\/)/, os.homedir()));
  try {
    const stat = fs.statSync(abs);
    if (!stat.isFile()) return res.status(400).json({ error: 'Not a file: ' + abs });
  } catch (_) {
    const dir = path.dirname(abs);
    try { if (!fs.statSync(dir).isDirectory()) return res.status(400).json({ error: 'No such directory: ' + dir }); }
    catch (_) { return res.status(400).json({ error: 'No such directory: ' + dir }); }
  }
  credentialsFile = abs;
  persistConfig({ credentialsFile: abs });
  res.json(readCredentials());
});
// Overwrite the credentials file with the edited set list.
app.post('/api/credentials/save', (req, res) => {
  if (!credentialsFile) return res.status(400).json({ error: 'no credentials file set' });
  const creds = sanitizeCreds(req.body && req.body.creds);
  try {
    fs.writeFileSync(credentialsFile, JSON.stringify(creds, null, 2) + '\n', 'utf8');
    res.json({ ok: true, file: credentialsFile, creds });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ---- File explorer + code editor ----
app.get('/api/fs', (req, res) => {
  try { res.json({ path: req.query.path || '', entries: listDir(req.query.path || '') }); }
  catch (e) {
    if (e.code === 'EACCES' || e.code === 'EPERM') return res.status(403).json({ error: 'Permission Denied' });
    res.status(400).json({ error: e.message });
  }
});
// Move the explorer's base directory up/down the filesystem (absolute path).
// Reports the new root, whether it is the filesystem root, and its entries.
app.post('/api/fs-root', (req, res) => {
  const p = (req.body && req.body.path || '').trim();
  if (!p) return res.status(400).json({ error: 'missing path' });
  const abs = path.resolve(p.replace(/^~(?=$|\/)/, os.homedir()));
  try {
    if (!fs.statSync(abs).isDirectory()) return res.status(400).json({ error: 'Not a directory: ' + abs });
    const savedRoot = filesRoot;
    filesRoot = abs;                 // set so listDir('') lists the new root…
    let entries;
    try { entries = listDir(''); }   // …but revert if it turns out to be unreadable
    catch (e) { filesRoot = savedRoot; throw e; }
    res.json({ filesRoot, atRoot: filesRoot === path.parse(filesRoot).root, entries });
  } catch (e) {
    if (e.code === 'EACCES' || e.code === 'EPERM') return res.status(403).json({ error: 'Permission Denied' });
    if (e.code === 'ENOENT') return res.status(404).json({ error: 'No such directory: ' + abs });
    res.status(400).json({ error: e.message });
  }
});
app.get('/api/fsfile', (req, res) => {
  const rel = req.query.path;
  if (!rel) return res.status(400).json({ error: 'missing path' });
  try {
    const abs = safeJoin(filesRoot, rel);
    const stat = fs.statSync(abs);
    if (stat.size > 3_000_000) return res.status(413).json({ error: 'file too large to edit (>3MB)' });
    const content = fs.readFileSync(abs, 'utf8');
    const lang = langForName(path.basename(abs));
    res.json({ path: rel, name: path.basename(abs), content, lang, highlighted: highlightCode(content, lang) });
  } catch (e) { res.status(404).json({ error: e.message }); }
});
app.post('/api/fswrite', (req, res) => {
  const rel = req.body && req.body.path;
  if (!rel) return res.status(400).json({ error: 'missing path' });
  try {
    const abs = safeJoin(filesRoot, rel);
    fs.writeFileSync(abs, req.body.content != null ? req.body.content : '', 'utf8');
    res.json({ ok: true, abs: realOr(abs) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Map common filesystem errors to friendly messages / status codes.
function fsOpError(res, e) {
  if (e.message === 'path escapes root') return res.status(400).json({ error: 'invalid name' });
  if (e.code === 'EACCES' || e.code === 'EPERM') return res.status(403).json({ error: 'Permission Denied' });
  if (e.code === 'EEXIST') return res.status(409).json({ error: 'Already exists' });
  if (e.code === 'ENOENT') return res.status(404).json({ error: 'No such file or directory' });
  if (e.code === 'ENOTEMPTY') return res.status(409).json({ error: 'Directory not empty' });
  return res.status(400).json({ error: e.message });
}
// Create a new empty file (never clobbers an existing one).
app.post('/api/fscreate', (req, res) => {
  const rel = req.body && req.body.path;
  if (!rel) return res.status(400).json({ error: 'missing path' });
  try { fs.writeFileSync(safeJoin(filesRoot, rel), '', { flag: 'wx' }); res.json({ ok: true }); }
  catch (e) { fsOpError(res, e); }
});
// Create a new directory (never clobbers).
app.post('/api/fsmkdir', (req, res) => {
  const rel = req.body && req.body.path;
  if (!rel) return res.status(400).json({ error: 'missing path' });
  try { fs.mkdirSync(safeJoin(filesRoot, rel)); res.json({ ok: true }); }
  catch (e) { fsOpError(res, e); }
});
// Rename a file or directory within its parent directory (name has no path
// separators). Never clobbers an existing entry.
app.post('/api/fsrename', (req, res) => {
  const rel = req.body && req.body.path;
  const name = (req.body && req.body.name || '').trim();
  if (!rel) return res.status(400).json({ error: 'missing path' });
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0')) {
    return res.status(400).json({ error: 'invalid name' });
  }
  try {
    const src = safeJoin(filesRoot, rel);
    if (src === filesRoot) return res.status(400).json({ error: 'cannot rename the explorer root' });
    const dest = safeJoin(filesRoot, path.join(path.dirname(rel), name));
    if (fs.existsSync(dest)) return res.status(409).json({ error: 'Already exists' });
    fs.renameSync(src, dest);
    res.json({ ok: true });
  } catch (e) { fsOpError(res, e); }
});
// Delete a file or directory (directories removed recursively).
app.post('/api/fsdelete', (req, res) => {
  const rel = req.body && req.body.path;
  if (!rel) return res.status(400).json({ error: 'missing path' });
  try {
    const abs = safeJoin(filesRoot, rel);
    if (abs === filesRoot) return res.status(400).json({ error: 'cannot delete the explorer root' });
    fs.rmSync(abs, { recursive: true, force: false });
    res.json({ ok: true });
  } catch (e) { fsOpError(res, e); }
});
app.post('/api/highlight', (req, res) => {
  const code = (req.body && req.body.code) || '';
  const lang = (req.body && req.body.lang) || null;
  res.json({ highlighted: highlightCode(code, lang) });
});

// ---------------------------------------------------------------------------
// Terminals — persistent PTY sessions addressable by id.
//
// A session outlives the WebSocket that drives it, so a terminal can be
// detached from one window and re-attached in another (move to new window),
// and many sessions can run at once (multiple terminals).
// ---------------------------------------------------------------------------
const terminals = new Map(); // id -> { pty, buf, client }
let termSeq = 0;

function spawnTerm(cols, rows) {
  const shell = process.env.SHELL || '/bin/bash';
  const cwdHook = `printf '\\033]1337;Cwd=%s\\007' "$PWD"`; // report cwd to the UI
  const pterm = pty.spawn(shell, [], {
    name: 'xterm-256color',
    cols: cols || 80, rows: rows || 24,
    cwd: termCwd(),
    env: Object.assign({}, process.env, {
      TERM: 'xterm-256color',
      PROMPT_COMMAND: `${cwdHook}; ${process.env.PROMPT_COMMAND || ''}`,
    }),
  });
  const id = 't' + (++termSeq);
  const t = { pty: pterm, buf: '', client: null, idleSince: Date.now() };
  terminals.set(id, t);
  pterm.onData((d) => {
    t.buf = (t.buf + d).slice(-200000); // replay buffer for re-attach
    if (t.client && t.client.readyState === 1) { try { t.client.send(d); } catch (_) {} }
  });
  pterm.onExit(() => { if (t.client) { try { t.client.close(); } catch (_) {} } terminals.delete(id); });
  return id;
}

app.post('/api/term/new', (req, res) => {
  const b = req.body || {};
  res.json({ id: spawnTerm(b.cols, b.rows) });
});
// Session terminal directory: GET current, POST to set/reset. New terminals use
// it until reset (empty/omitted dir) snaps back to the user's home directory.
app.get('/api/term/sessiondir', (req, res) => {
  res.json({ dir: sessionDir, home: os.homedir() });
});
app.post('/api/term/sessiondir', (req, res) => {
  const raw = (req.body && typeof req.body.dir === 'string') ? req.body.dir.trim() : '';
  if (!raw) { sessionDir = null; return res.json({ dir: null, home: os.homedir() }); }
  const abs = path.resolve(raw.replace(/^~(?=$|\/)/, os.homedir()));
  let stat;
  try { stat = fs.statSync(abs); } catch (_) { return res.status(400).json({ error: 'No such directory: ' + abs }); }
  if (!stat.isDirectory()) return res.status(400).json({ error: 'Not a directory: ' + abs });
  sessionDir = abs;
  res.json({ dir: sessionDir, home: os.homedir() });
});
app.post('/api/term/kill', (req, res) => {
  const t = terminals.get(req.body && req.body.id);
  if (t) { try { t.pty.kill(); } catch (_) {} terminals.delete(req.body.id); }
  res.json({ ok: true });
});

const server = app.listen(PORT, HOST, () => {
  console.log(`\n  VSCrack running → http://${HOST}:${PORT}`);
  console.log(`  command notebook → ${commandRoot}`);
  console.log(`  file explorer    → ${filesRoot}`);
  console.log(`  shell cwd        → ${workDir}\n`);
});

// WebSocket drives one terminal session, chosen by ?id=. Server→client is raw
// terminal data; client→client is JSON ({i: input} / {r: [cols,rows]}).
const wss = new WebSocketServer({ server, path: '/term' });
wss.on('connection', (ws, req) => {
  let id;
  try { id = new URL(req.url, 'http://localhost').searchParams.get('id'); } catch (_) {}
  const t = id && terminals.get(id);
  if (!t) { try { ws.close(); } catch (_) {} return; }
  t.client = ws; t.idleSince = 0;
  if (t.buf) { try { ws.send(t.buf); } catch (_) {} } // replay history on (re)attach
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch (_) { return; }
    if (m.i != null) t.pty.write(m.i);
    else if (m.r) { try { t.pty.resize(m.r[0] || 80, m.r[1] || 24); } catch (_) {} }
  });
  ws.on('close', () => { if (t.client === ws) { t.client = null; t.idleSince = Date.now(); } }); // detach, keep shell alive
});

// Reap detached shells that nobody has reattached to for a while, so reloads
// and closed pop-out windows don't leak PTYs.
const TERM_IDLE_MS = 10 * 60 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [id, t] of terminals) {
    if (!t.client && t.idleSince && now - t.idleSince > TERM_IDLE_MS) {
      try { t.pty.kill(); } catch (_) {}
      terminals.delete(id);
    }
  }
}, 60 * 1000).unref();
