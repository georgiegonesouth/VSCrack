// VSCrack standalone launcher — entry point of the Node.js Single Executable
// Application (SEA). The app itself (server.js, public/, node_modules with the
// native node-pty addon) is embedded as a tar.gz asset; on first run it is
// extracted to ~/.cache/vscrack/<build-id>/ and loaded from there.
//
//   vscrack               start the server (if needed) and open the app window
//   vscrack --server      start the server only, no window
//   vscrack --install     copy to ~/.local/bin, add menu entry + desktop shortcut
//   vscrack --uninstall   remove what --install added
'use strict';
const sea = require('node:sea');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');

const META = JSON.parse(sea.getAsset('meta.json', 'utf8'));
const HOME = os.homedir();
const args = process.argv.slice(2);
const has = (...f) => f.some((x) => args.includes(x));

function help() {
  console.log(`VSCrack ${META.version}

Usage: vscrack [option]

  (no option)     start VSCrack and open it in an app window
  --server        start the server only (no window)
  --install       install to ~/.local/bin + app menu entry + desktop shortcut
  --uninstall     remove the installed binary, menu entry and shortcut
  --version       print the version
  --help          show this help

Config: ~/.config/vscrack/vscrack.config.json (override with $VSCRACK_CONFIG)`);
}

// ---------------------------------------------------------------------------
// Install / uninstall (desktop integration)
// ---------------------------------------------------------------------------
function desktopDir() {
  try {
    const d = execFileSync('xdg-user-dir', ['DESKTOP'], { encoding: 'utf8' }).trim();
    if (d && d !== HOME) return d;
  } catch (_) {}
  return path.join(HOME, 'Desktop');
}
const BIN = path.join(HOME, '.local', 'bin', 'vscrack');
const ICON = path.join(HOME, '.local', 'share', 'icons', 'hicolor', 'scalable', 'apps', 'vscrack.svg');
const MENU = path.join(HOME, '.local', 'share', 'applications', 'vscrack.desktop');

function desktopEntry() {
  return `[Desktop Entry]
Type=Application
Name=VSCrack
Comment=VS Code-style IDE for pentest command notebooks
Exec=${BIN}
Icon=${ICON}
Terminal=false
Categories=Development;Security;Utility;
StartupWMClass=VSCrack
StartupNotify=true
`;
}

function install() {
  for (const f of [BIN, ICON, MENU]) fs.mkdirSync(path.dirname(f), { recursive: true });
  if (path.resolve(process.execPath) !== BIN) {
    const tmp = BIN + '.new';
    fs.copyFileSync(process.execPath, tmp);
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, BIN); // atomic: safe even if an old copy is running
  }
  fs.writeFileSync(ICON, Buffer.from(sea.getAsset('vscrack.svg')));
  fs.writeFileSync(MENU, desktopEntry(), { mode: 0o755 });
  const shortcut = path.join(desktopDir(), 'vscrack.desktop');
  let shortcutOk = false;
  if (fs.existsSync(path.dirname(shortcut))) {
    fs.writeFileSync(shortcut, desktopEntry(), { mode: 0o755 });
    fs.chmodSync(shortcut, 0o755);
    // Desktops refuse to launch untrusted .desktop files: GNOME/Nautilus checks
    // metadata::trusted, Xfce (Kali's default) a sha256 of the file's contents.
    const sum = crypto.createHash('sha256').update(fs.readFileSync(shortcut)).digest('hex');
    spawnSync('gio', ['set', shortcut, 'metadata::trusted', 'true'], { stdio: 'ignore' });
    spawnSync('gio', ['set', '-t', 'string', shortcut, 'metadata::xfce-exe-checksum', sum], { stdio: 'ignore' });
    shortcutOk = true;
  }
  spawnSync('update-desktop-database', [path.dirname(MENU)], { stdio: 'ignore' });
  console.log(`Installed VSCrack ${META.version}
  binary    → ${BIN}
  menu      → ${MENU}
  shortcut  → ${shortcutOk ? shortcut : '(no desktop folder found, skipped)'}`);
  if (!(process.env.PATH || '').split(':').includes(path.dirname(BIN))) {
    console.log(`\nNote: ${path.dirname(BIN)} is not on your PATH yet — log out and back in, or run:
  echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc   # or ~/.bashrc`);
  }
}

function uninstall() {
  for (const f of [MENU, path.join(desktopDir(), 'vscrack.desktop'), ICON, BIN]) {
    try { fs.unlinkSync(f); console.log('removed ' + f); } catch (_) {}
  }
  try { fs.rmSync(path.join(HOME, '.cache', 'vscrack'), { recursive: true, force: true }); } catch (_) {}
  console.log('Config left in place: ~/.config/vscrack/');
}

// ---------------------------------------------------------------------------
// Extract the embedded app
// ---------------------------------------------------------------------------
function extractApp() {
  const root = path.join(HOME, '.cache', 'vscrack');
  const dir = path.join(root, META.build);
  if (fs.existsSync(path.join(dir, '.complete'))) return dir;
  fs.mkdirSync(root, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(root, '.extract-'));
  const tgz = path.join(tmp, 'app.tgz');
  fs.writeFileSync(tgz, Buffer.from(sea.getAsset('app.tgz')));
  const r = spawnSync('tar', ['-xzf', tgz, '-C', tmp], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('failed to extract the embedded app (is `tar` installed?)');
  fs.unlinkSync(tgz);
  fs.writeFileSync(path.join(tmp, '.complete'), META.version + '\n');
  try { fs.renameSync(tmp, dir); } catch (e) {
    // Another instance won the race — use its copy.
    fs.rmSync(tmp, { recursive: true, force: true });
    if (!fs.existsSync(path.join(dir, '.complete'))) throw e;
  }
  // Drop extracted copies of older builds.
  for (const d of fs.readdirSync(root)) {
    if (d !== META.build && !d.startsWith('.')) fs.rmSync(path.join(root, d), { recursive: true, force: true });
  }
  return dir;
}

// ---------------------------------------------------------------------------
// Server + window
// ---------------------------------------------------------------------------
function configPath() {
  return process.env.VSCRACK_CONFIG || path.join(HOME, '.config', 'vscrack', 'vscrack.config.json');
}
function serverUrl() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(configPath(), 'utf8')); } catch (_) {}
  const host = cfg.host || '127.0.0.1';
  return `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${process.env.PORT || cfg.port || 8099}`;
}
function ping(url) {
  return new Promise((resolve) => {
    const req = http.get(url + '/api/config', { timeout: 500 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}
async function waitUp(url, ms) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await ping(url)) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}
function which(cmd) {
  for (const d of (process.env.PATH || '').split(':')) {
    const p = path.join(d, cmd);
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch (_) {}
  }
  return null;
}
function openWindow(url) {
  const browsers = ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable',
    'brave-browser', 'microsoft-edge', 'vivaldi'];
  const b = browsers.map(which).find(Boolean);
  const opts = { detached: true, stdio: 'ignore' };
  if (b) {
    spawn(b, [`--app=${url}`, `--user-data-dir=${path.join(HOME, '.config', 'vscrack-chromium')}`,
      '--class=VSCrack', '--window-size=1500,950', '--no-first-run', '--no-default-browser-check'], opts).unref();
  } else if (which('xdg-open')) {
    spawn('xdg-open', [url], opts).unref();
  } else {
    console.log('Open ' + url + ' in your browser.');
  }
}

async function main() {
  if (has('--help', '-h')) return help();
  if (has('--version', '-v')) return console.log(META.version);
  if (has('--install')) return install();
  if (has('--uninstall')) return uninstall();

  const url = serverUrl();
  const serverOnly = has('--server', '--no-browser');
  if (await ping(url)) {
    // Already running (e.g. second launch from the desktop) — just open a window.
    if (serverOnly) console.log('VSCrack is already running → ' + url);
    else openWindow(url);
    return;
  }
  process.env.VSCRACK_CONFIG = configPath();
  const dir = extractApp();
  createRequire(path.join(dir, 'server.js'))(path.join(dir, 'server.js'));
  if (!serverOnly) {
    if (await waitUp(url, 15000)) openWindow(url);
    else fatal(new Error('VSCrack did not come up on ' + url + ' (is the port in use?)'));
  }
}

// Launched from the desktop/menu there is no terminal to show errors in, so
// mirror output to a log file and pop a desktop notification on failure.
const LOG = path.join(HOME, '.cache', 'vscrack', 'vscrack.log');
if (!process.stdout.isTTY) {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    const fd = fs.openSync(LOG, 'w');
    for (const k of ['log', 'error', 'warn']) {
      const orig = console[k];
      console[k] = (...a) => { try { fs.writeSync(fd, a.join(' ') + '\n'); } catch (_) {} orig(...a); };
    }
  } catch (_) {}
}
function fatal(e) {
  const msg = (e && e.message) || String(e);
  console.error(e && e.stack || e);
  if (!process.stdout.isTTY && which('notify-send')) {
    spawnSync('notify-send', ['-u', 'critical', '-i', ICON, 'VSCrack failed to start', msg + '\n\nDetails: ' + LOG]);
  }
  process.exit(1);
}
process.on('uncaughtException', fatal);
main().catch(fatal);
