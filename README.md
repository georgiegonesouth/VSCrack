<p align="center"><img src="vscrack.svg" width="96" alt="VSCrack logo"></p>

<h1 align="center">VSCrack</h1>

<p align="center">
A VS Code–style IDE for pentest command notebooks — beautiful Markdown rendering,
live placeholder substitution and real integrated terminals, in one offline app.
</p>

<p align="center">
<a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-6FC3DF"></a>
<img alt="Platform: Linux x64" src="https://img.shields.io/badge/platform-linux--x64-F38518">
</p>

---

VSCrack turns a folder of Markdown command packs (such as a crack-source-style
knowledge base) into a workbench that looks and feels like VS Code (Dark High
Contrast theme). Fill in `<TARGET_IP>` once and every command on every page is
ready to run — hit **Run** and it lands on the prompt of a real bash shell.

## Download & install

Grab the latest `vscrack-<version>-linux-x64.tar.gz` from the
[**Releases**](https://github.com/georgiegonesouth/VSCrack/releases) page — a
single self-contained binary, no Node.js or npm required.

```bash
tar -xzf vscrack-1.0.1-linux-x64.tar.gz
cd vscrack-1.0.1-linux-x64
./install.sh            # same as: ./vscrack --install
```

This installs, for the current user only (no root needed):

| What | Where |
|---|---|
| Binary | `~/.local/bin/vscrack` |
| App-menu entry | `~/.local/share/applications/vscrack.desktop` |
| **Desktop shortcut** | `~/Desktop/vscrack.desktop` (marked trusted) |
| Icon | `~/.local/share/icons/hicolor/scalable/apps/vscrack.svg` |

Then launch **VSCrack** from the desktop or app menu, or run `vscrack`.
Don't want to install? Just run `./vscrack` from the extracted folder.

```text
vscrack               start VSCrack and open it in an app window
vscrack --server      start the server only (open http://127.0.0.1:8099 yourself)
vscrack --install     install binary, menu entry and desktop shortcut
vscrack --uninstall   remove them again (your config is kept)
vscrack --version
```

The window opens in Chromium / Chrome / Brave / Edge `--app` mode when one is
installed, otherwise in your default browser. Launching again while VSCrack is
running just opens another window onto the same server.

**Requirements:** any x86-64 Linux with glibc ≥ 2.28 (Kali, Debian 10+,
Ubuntu 18.10+, Fedora, Arch, …) — nothing to `apt install`. Optional: a
Chromium-based browser for the app-window experience (otherwise your default
browser is used). Verify downloads with `sha256sum -c SHA256SUMS`.

If launching from the desktop does nothing, the reason is logged to
`~/.cache/vscrack/vscrack.log` (and shown as a desktop notification).

## Features

- 🧭 **Two explorers**, each with its own center view:
  - **Commands** — the command notebook (`.md` packs). Opening a file renders the
    **token-substitution page**. Point it at any folder of command packs via
    **Edit → Set Command Folder** (or the ⚙ in the Commands header) — VSCrack
    **scans it live and auto-generates a crack-source-compatible `manifest.json`**
    inside the folder, no separate build step (regenerate anytime with
    **Edit → Generate Manifest**).
  - **Explorer** — a normal filesystem file tree. Opening a file opens a
    **syntax-highlighted code editor** in the center (edit + `Ctrl+S` to save),
    with VS Code–style file-type icons in the sidebar (Python, JS, Go, Rust, …).
- 🗂 **Menu bar, tabs, breadcrumbs, status bar** — a familiar workbench; the
  sidebar and terminal panel are **drag-resizable**.
- 📝 **Beautiful Markdown rendering** — server-side `marked` + `highlight.js`
  (no CDN, fully offline), collapsible `##`/`###` sections, auto-extracted
  **Tips** panel.
- ◈ **Live placeholder substitution** — global tokens (`<TARGET_IP>`, `<PORT>`,
  `<LHOST>`, `<LPORT>`, `<USER>`, `<PASSWORD>`, `<DOMAIN>`) persist in your
  browser; page-local tokens (e.g. `<NAMESERVER>`, `<WORDLIST>`) get their own
  input strip with suggestion chips parsed from `token-options` / `token-section`
  directives. Unfilled tokens glow red; filled ones turn green — everywhere,
  instantly.
- 📚 **Wordlist catalogue** — the **W** button in the top bar points at a text
  file of wordlist paths grouped by use case (`<!-- DIRECTORY BRUTE-FORCE -->`,
  `<!-- PASSWORD BRUTE FORCE -->`, …) and lets you view the whole list. In any
  page that uses `<WORDLIST>`, the placeholder becomes a dropdown — pick a use
  case, then a path, and the token fills everywhere. Group names render without
  their comment delimiters.
- 👤 **Credential sets** — the **U** button in the top bar points at a JSON file
  of `{name, username, password}` sets and lets you **edit them in-app** (add a
  set, type a username + password, name it, save). In the **Global tokens** view
  a *Credential set* chooser appears: pick a set by name and VSCrack fills the
  `<USER>` and `<PASSWORD>` placeholders everywhere — no retyping per engagement.
- ▸ **Integrated terminal** — **real PTY bash shells** (node-pty + xterm.js),
  exactly like VS Code's: full keyboard control (`Ctrl+C` kills the running
  program, `Ctrl+L` clears to the top, arrows/history/tab-completion all work),
  the prompt starts at the top of the pane and flows downward. Hit **Run** on any
  code block to drop the fully-substituted command onto the prompt for review.
  - **Multiple terminals** — **＋** spins up another shell; a terminal list
    appears on the right to switch/kill between them.
  - **Move to new window** — **↗** pops the active terminal into its own window;
    it re-attaches to the same server-side session, so the running shell and its
    state are preserved, not restarted.
- 🪟 **Move a tab to a new window** — right-click any editor tab (a command page
  or a code file) → **Move to New Window**. The tab opens in its own chrome-free
  window that reuses the full page (token substitution, editing, `Ctrl+S`). A
  command page's **Run** always drops onto the **currently focused terminal** in
  the main window, and global-token values stay in sync across all windows.
- 🔍 **Full-text search** across every cheatsheet.

## Configuration

The binary keeps its settings in **`~/.config/vscrack/vscrack.config.json`**
(created with sensible defaults on first run; override the location with
`$VSCRACK_CONFIG`). A source checkout uses `./vscrack.config.json` if present.
Most settings — command folder, wordlist file, credentials file, checklist, Vim
keymap — are set from the UI and saved automatically.

```json
{
  "repoRoot": "/path/to/crack-source",
  "commandRoot": "/path/to/command-packs",
  "filesRoot": "/path/to/workspace",
  "port": 8099,
  "host": "127.0.0.1",
  "globalTokens": ["TARGET_IP", "PORT", "LHOST", "LPORT", "USER", "PASSWORD", "DOMAIN"],
  "wordlistFile": "/path/to/wordlists.txt",
  "credentialsFile": "/path/to/creds.json",
  "checklistFile": "/path/to/CHECKLIST.md",
  "keymap": "off"
}
```

| Key | Meaning |
|---|---|
| `commandRoot` | Folder of Markdown command packs (Commands explorer) |
| `filesRoot` | Root of the file Explorer |
| `repoRoot` | Optional crack-source checkout (fallback for `commandRoot`) |
| `port` / `host` | Where the server listens (`$PORT` overrides `port`) |
| `globalTokens` | Placeholders shared across every page |
| `wordlistFile` / `credentialsFile` / `checklistFile` | Set via the **W** / **U** / ☰ menus |
| `keymap` | `"vim"` to enable Vim-style keyboard navigation, `"off"` otherwise |

## Shortcuts

| Key | Action |
|---|---|
| `Ctrl` + `` ` `` | Toggle the terminal panel |
| `Ctrl` + `S` | Save the current file / diagram |
| click `##` / `###` | Collapse / expand a section |

Vim-style navigation is documented in [`docs/keyboard-vim-mode.md`](docs/keyboard-vim-mode.md)
(printable cheatsheet: [`docs/vim-cheatsheet.pdf`](docs/vim-cheatsheet.pdf)).

## Diagrams (`.drawio`)

The **flowchart icon** in the activity bar opens an SVG diagram editor in the
center — a from-scratch, dependency-free editor that reads and writes
**app.diagrams.net (`.drawio`) files**, so diagrams round-trip with draw.io for
non-VSCrack users.

- **Shape palette** (sidebar): Basic, Flowchart, **Network** (server, workstation,
  router, switch, firewall, internet, database, AP, mobile, user, storage) and
  **Attack path** (attacker, target, exploit, shell, credential, lock, flag).
  Click to drop at center, or drag onto the canvas. Searchable.
- **Canvas**: infinite pan (Space-drag / middle-drag / wheel), `Ctrl`+wheel zoom,
  grid snap, page outline. Multi-select (rubber-band / Shift-click), move, 8-way
  resize, arrow-key nudge.
- **Connectors**: hover a shape's edge dots and drag to another shape; edges stay
  attached (floating), route orthogonally, and carry arrowheads + labels.
- **Format panel**: fill / line / width / dashed / rounded / opacity, font
  color / size / bold / italic / align, connector line style + arrow ends,
  position & size, order, duplicate, delete.
- **Pages**: multiple `<diagram>` pages per file (bar under the canvas).
- **Undo/redo**, `Ctrl+S` save (auto-saves file-backed diagrams), double-click to
  edit labels. Opening any `.drawio` from the **Explorer** opens it here; the
  sidebar **＋** starts a new one (Save prompts for a path under the Explorer root).

Files are written as **uncompressed mxGraph XML** (draw.io also reads compressed
input, which VSCrack decompresses on open). Network shapes carry draw.io
`shape=mxgraph.networks.*` styles so they render natively there too.

## Security note

VSCrack gives the browser page **full shell access** to your machine (that is
the point of the integrated terminal). The server binds to `127.0.0.1` by
default — it is an **operator-local** tool. Do not change `host` to expose it on
a network.

## Building from source

Requires Node.js ≥ 20 and the toolchain for `node-pty`'s native addon
(`python3`, `make`, `g++`); the release build needs only `g++` and `objdump`.

```bash
git clone https://github.com/georgiegonesouth/VSCrack.git
cd VSCrack
npm install
npm start               # → http://127.0.0.1:8099
./vscrack-app.sh        # …or start it in a Chromium app window
```

To build the standalone binary:

```bash
npm run build           # → dist/vscrack-<version>-linux-x64(.tar.gz) + SHA256SUMS
```

`packaging/build.sh` bundles `server.js`, `public/` and the production
`node_modules` (including the compiled `node-pty` addon) into a
[Node.js Single Executable Application](https://nodejs.org/api/single-executable-applications.html)
on top of an official Node.js runtime (downloaded from nodejs.org and
checksum-verified). The `node-pty` addon is recompiled against that runtime with
glibc symbol versions pinned to the baseline (`packaging/glibc-compat.h`,
`packaging/pty-compat.c`), and the build fails if the result would not run on
glibc 2.28. On first launch the embedded app is unpacked to
`~/.cache/vscrack/<build-id>/`.

## Project layout

```text
server.js                   Express server: rendering, tokens, file API, PTY terminals
public/                     Front-end (app.js, diagram.js, keys.js, vimcode.js, CSS)
packaging/sea-main.js       Standalone-binary launcher (extract, install, open window)
packaging/build.sh          Release build script
vscrack-app.sh              Dev launcher (source checkout → Chromium app window)
vscrack.config.example.json Config template
docs/                       Vim keyboard-mode spec and cheatsheet
```

## License

[MIT](LICENSE) © 2026 georgiegonesouth
