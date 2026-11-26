# VSCrack — Keyboard-First (Vim) Mode — Design Plan

> Status: **proposal, not yet implemented.** This document is the single source of
> truth for the key layout and mode machine. The eventual implementation should
> generate its help cheatsheet from the same table it dispatches from, so this doc
> and the app never drift. Date: 2026-11-06.

The goal: **operate 100% of VSCrack from the keyboard**, with a Vim-oriented modal
layout. Nothing becomes mouse-only. Vim fidelity is kept where it helps muscle
memory; deviations are called out with a reason.

---

## 1. Principles

1. **Modal.** A global mode state machine. In `NORMAL`, keys are commands; in
   `INSERT`, keys are text. This is what lets single letters mean "delete"/"open"
   without stealing typing.
2. **Context-aware NORMAL.** The same key does the regionally-sensible thing:
   `j` moves down a tree row, scrolls a notebook, moves the cursor in code, or
   steps to the next shape on the canvas — based on the **focused region**.
3. **Three ways to reach everything**, in order of preference:
   - a **dedicated key** for frequent actions,
   - the **leader menu** (`Space`, which-key) for discoverable namespaced actions,
   - **hint mode** (`f`, Vimium-style labels) + the **command palette**
     (`Space Space`) as exhaustive fallbacks so *no* control is unreachable.
4. **The terminal is sacred.** A real PTY needs raw keys (including Esc, hjkl, and
   Ctrl-anything for shell/tmux/vim running inside it). So a focused terminal is
   its own pass-through mode with exactly **one** interception to leave it.
5. **Never trap the user.** `Esc` always walks outward (field → NORMAL; overlay →
   close). Mouse keeps working. A master toggle disables the whole scheme.
6. **Discoverable.** A status-bar mode indicator, which-key popups after every
   prefix, and a generated cheatsheet (`Space ?`).

---

## 2. Modes & the switch machine

```
                 i / a / o / Enter (context)        : (ex)
     ┌────────────────────────────────────────┐   ┌──────────────┐
     │                                         ▼   ▼              │
  ┌──────┐   v / V / Ctrl-v    ┌────────┐   ┌─────────┐   Esc  ┌──────┐
  │VISUAL│ ◀───────────────────│ NORMAL │──▶│ COMMAND │──────▶ │NORMAL│
  └──────┘ ──── Esc / op ─────▶└────────┘   └─────────┘        └──────┘
                                 │  ▲  │ Space (which-key, auto-returns)
                 focus a field   │  │  │ f / F  (HINT, auto-returns)
                 or editor insert │  │Esc
                                 ▼  │
                             ┌────────┐
                             │ INSERT │   (any text input / code editor insert /
                             └────────┘    label editor / search box has focus)
                                 │  ▲
             focus terminal region│  │ Esc Esc (double)
                                 ▼  │
                             ┌──────────┐
                             │ TERMINAL │  (raw pass-through to the PTY;
                             └──────────┘   only Ctrl-\ Ctrl-n is intercepted)
```

| Mode | What it is | Enter from NORMAL by | Leave to NORMAL by |
|------|------------|----------------------|--------------------|
| **NORMAL** | Home base; keys are commands. | — | — |
| **INSERT** | Raw text entry. Implicit whenever a real `<input>/<textarea>`, the code editor (in insert), a diagram label editor, or a search box holds DOM focus. | `i a o` / `Enter` on an editable; Tab/hint into a field | `Esc` (blurs / exits insert) |
| **VISUAL** | Range selection. Code: charwise `v`, linewise `V`, block `Ctrl-v`. Diagram: `v` multi-select. Notebook: `V` line range. | `v V Ctrl-v` | `Esc`, or an operator (`d y c`) completes |
| **COMMAND** | Ex command line in the status bar. | `:` | `Enter` runs, `Esc` cancels |
| **LEADER** | Transient which-key popup. | `Space` (also `Ctrl-w`, `g`, `z`, `[`, `]` show mini which-key) | auto after a command / `Esc` |
| **HINT** | Vimium labels over targets. | `f` (focused region) / `F` (whole app) | label typed / `Esc` |
| **TERMINAL** | PTY pass-through (a *focus-bound* mode, not reached by a keystroke). | focus the terminal region (`Space j`, `Space t f`, or `i` when panel region active) | **double-`Esc`** (two Escs < 300 ms) |

**Mode indicator:** a status-bar segment — `-- NORMAL --` (teal), `-- INSERT --`
(amber), `-- VISUAL --` (purple), `-- TERMINAL --` (green), `:` for command line —
reusing the theme tokens (see `vscrack-theme`). A tiny region tag follows it,
e.g. `NORMAL · explorer`.

---

## 3. Region model & window navigation

VSCrack's layout maps onto Vim "windows":

```
┌───┬──────────────┬───────────────────────────────┐
│ A │   SIDEBAR    │            EDITOR             │   A = activity bar
│ C │  (tree /     │   (tabs ▸ content: notebook / │   (Ctrl-w a)
│ T │   palette /  │    code / diagram)            │
│   │   search …)  │                               │
│   ├──────────────┴───────────────────────────────┤
│   │               PANEL (terminals)              │
└───┴──────────────────────────────────────────────┘
```

**Window nav lives under the leader, not `Ctrl-w`** — deliberately, to dodge the
Chromium `--app` "`Ctrl-w` = close window" clash entirely (no `preventDefault`
race to lose). The prefix is **`Space W`** (capital W; distinct from `Space w` =
Wordlists). Directional `h/j/k/l` keep the Vim feel; numbers jump directly.

| Key | Action |
|-----|--------|
| `Space W h` | focus **sidebar** |
| `Space W l` | focus **editor** (center) |
| `Space W j` | focus **panel / terminal** (enters TERMINAL) |
| `Space W k` | focus editor from panel |
| `Space W a` | focus **activity bar** (then `j/k` + `Enter` to switch views) |
| `Space W w` / `Space W p` | cycle / previous region |
| `Space W >` `<` | widen / narrow sidebar (drives the existing resizers) |
| `Space W +` `-` | grow / shrink panel |
| `Space W _` / `Space W =` | maximize panel / reset sizes |
| `Space 1 / 2 / 3 / 0` | sidebar / editor / terminal / activity bar (direct, no prefix) |
| `Space h / j / k / l` | directional region focus (shorthand for `Space W` + dir) |

---

## 4. Global NORMAL keys (region-independent)

### Tabs (editor "buffers")
| Key | Action |
|-----|--------|
| `gt` / `gT` | next / previous editor tab |
| `{count}gt` | go to tab *count* (e.g. `2gt`) |
| `g1 … g9` | go to tab N |
| `ZZ` / `:w` then `:q` | save & close / … |
| `ZQ` / `:q!` | close tab, discard |
| `Space b b` | buffer list (which-key picker of open tabs) |
| `Space b d` | close tab · `Space b o` close others |

### Prefixes that open a which-key popup
`Space` (leader; `Space W` = windows), `g` (go/goto), `z` (fold/zoom), `[` `]`
(prev/next of a category), `"` (registers). Each shows its next-key menu after a
short timeout so nothing must be memorized. (`Ctrl-w` is intentionally unused.)

### Always available
| Key | Action |
|-----|--------|
| `:` | ex command line (§8) |
| `/` `?` | search forward / backward in the focused content (notebook, code); in a tree it filters |
| `n` `N` | next / previous match |
| `*` | (code) search word under cursor |
| `u` / `Ctrl-r` | undo / redo (code & diagram) |
| `f` / `F` | hint mode — focused region / whole app (§7) |
| `Space` | leader which-key (§6) |
| `Space Space` | **command palette** — fuzzy list of every named action (ultimate fallback) |
| `Space ?` / `g?` | keymap cheatsheet overlay (generated from the keymap table) |
| `Esc` | leave transient mode / blur field / close overlay → NORMAL |

---

## 5. Per-region NORMAL maps

### 5.1 Explorer (file tree)
| Key | Action | Backed by |
|-----|--------|-----------|
| `j` `k` | move row cursor down / up | *new keyboard cursor* |
| `h` | collapse dir, or jump to parent row | existing tree state |
| `l` / `Enter` / `o` | expand dir, or open file (`.drawio`→diagram, else code) | `openCodeFile`/`Diagram.openPath` |
| `gg` / `G` | first / last row | — |
| `-` | root up to the parent directory | `goUpDir` |
| `_` (Shift+`-`) | root down into the selected directory | `navigateInto` |
| `a` / `A` | new file / new folder here | `fsNewFile`/`fsNewDir` |
| `r` | rename | `fsRename` |
| `dd` | delete (confirm) | `fsDelete` |
| `yy` | yank path · `yp` yank absolute path | `copyPathItems` |
| `R` | refresh · `.` toggle hidden files | `loadFilesRoot`/`toggleHideDotfiles` |
| `m` | open context menu (then `j/k`,`Enter`) | `openContextMenu` |
| `/` | filter tree | — |

### 5.2 Commands notebook tree
Same motion set (`j k h l gg G Enter /`). Extras: `s` set command folder
(`setCommandFolder`), `M` generate manifest (`generateManifest`), `R` refresh.

### 5.3 Notebook document (center, a command page)
| Key | Action |
|-----|--------|
| `j` `k` | scroll line down / up · `Ctrl-d` `Ctrl-u` half page · `Ctrl-f` `Ctrl-b` full page |
| `gg` / `G` | top / bottom |
| `/` `n` `N` | in-page search |
| `Tab` / `Shift-Tab` | focus next / previous code block |
| `Enter` | **Run** the focused code block (drops onto focused terminal) |
| `yy` | copy the focused code block (substituted) |
| `za` | toggle the section fold under cursor · `zR` open all · `zM` close all |
| `Space g` | jump to Global-tokens to fill placeholders · local tokens via the token strip (`Tab` into it = INSERT) |

### 5.4 Code editor — Vim subset
Insert the obvious way (`i a o I A O`), `Esc` back to NORMAL.

- **Motions:** `h j k l`, `w b e`, `0 ^ $`, `gg G`, `{ }`, `%`, `f/F/t/T{char}`,
  `{count}` prefixes.
- **Operators:** `d c y` + motion/textobject, `dd cc yy`, `x`, `p P`, `>> <<`,
  `~`, `r{char}`, `J`.
- **Visual:** `v V Ctrl-v` then operator.
- **Search/replace:** `/ ? n N *`, `:s/…/…/g`, `:%s/…/…/g`.
- **Registers/clipboard:** unnamed register; `"+y` / `"+p` for the system
  clipboard.
- **Save:** `:w` (→ existing `saveActiveCode`), `ZZ`.
- Advanced (`.` repeat, marks ``` ` ```, macros `q`) — **Phase 3, future.**

> Scope note: a faithful full Vim is large. Ship the MVP subset above first; it
> already covers ~90% of editing. Do **not** pull in a heavyweight VM library —
> keep it a focused in-house handler to preserve the offline, dependency-light
> design.

### 5.5 Diagram canvas — the biggest new surface
Selection cursor = the currently-selected shape(s).

| Key | Action |
|-----|--------|
| `h j k l` | **with a selection:** move the selection to the nearest shape in that direction (spatial). **With no selection:** pan the canvas. |
| `H J K L` (shift) | nudge selected shape(s) by one grid step (`{count}` ⇒ more). Arrow keys also nudge (already implemented). |
| `Tab` / `Shift-Tab` | cycle selection to next / previous shape |
| `v` / `V` | visual multi-select (extend with `h j k l` or add via hint) / select-all |
| `i` / `a` / `Enter` / `r` | edit the selected shape's label (opens the inline editor = INSERT) |
| `s` | insert a shape — opens the **palette in hint mode**; type the label to drop it at center |
| `o` / `O` | add a new node **connected from / to** the selection (default rounded box, then label-edit) |
| `c` | **connect**: then hint a target shape ⇒ draw an edge selection→target (ideal for attack paths) |
| `dd` / `x` | delete selection |
| `yy` / `p` | duplicate selection |
| `u` / `Ctrl-r` | undo / redo |
| `=` `-` | zoom in / out · `zz` fit page · `z0` reset 100% |
| `[p` / `]p` | previous / next page · `Space d` for page add/rename |
| `[` `]` | send to back / bring to front (z-order) |
| `f` | hint-select any shape by label |

### 5.6 Terminal (TERMINAL mode)
- You **enter** by focusing the panel (`Space j`, `Space t f`, or `i` when the
  panel region is active). Status shows `-- TERMINAL --`.
- **Every** keystroke goes to the PTY **except `Esc`**, which is intercepted:
  **double-`Esc`** (two within 400 ms) returns to NORMAL (focus leaves the
  terminal; the shell keeps running).
- **`Esc` never leaks to the shell.** (Originally the first Esc passed straight
  through "as a harmless lone Esc at the prompt" — but with `set -o vi` readline
  that silently enters command mode and the next injected Run command is parsed
  as vi editing keys and corrupted, e.g. `nmap`→`:map`. So the Esc key is now
  reserved for exiting the terminal.) **To send a literal Esc to a full-screen
  program running inside the terminal (vim/less), press `Ctrl-[`** — keys.js only
  intercepts `e.key === 'Escape'`, so `Ctrl-[` passes through as `0x1b`.
- From NORMAL (terminal visible but not focused): `Space t n` new, `Space t l/h`
  next/prev, `Space t k` kill, `Space t m` move-to-window, `Space t d` set dir,
  `Space v t` toggle panel, `Space v z` maximize.

### 5.7 Search panel
- Type the query (the box is INSERT). **`Enter`** leaves INSERT and drops the
  cursor onto the results (focus → sidebar, NORMAL). **`j`/`k`** walk the results
  (only while the sidebar is focused), **`Enter`** opens the highlighted result in
  the editor. `Esc` blurs the box without leaving the results.

### 5.7b Global tokens
- `Space g g` opens the form and drops into the first field (INSERT). **`Tab` /
  `Shift+Tab`** move between the token bars (wrapping within the form, not tabbing
  out to the page); type to fill, `Esc` leaves INSERT. Values persist as you type.

### 5.8 Overlays, modals, menus (sub-modes)
- **Generic modal / confirm:** `Enter` OK, `Esc` cancel, `Tab` next field,
  text fields are INSERT.
- **Credential editor / Wordlist viewer:** `j k` move list, `Enter` pick/edit,
  `a` add, `dd` delete, `Enter`/`:w` save, `Esc` close.
- **Menu bar (File/Edit/…):** `Space m` opens a which-key of menus (or `F` hint
  the menu bar); inside a dropdown `j k` + `Enter`, `Esc` closes. Keys shown in
  the menu (e.g. `Ctrl+S`) remain live globally.
- **Context menus:** `m` on a focused item; `j k` + `Enter`.
- **Activity bar:** `Ctrl-w a` then `j k` + `Enter`, or jump directly with the
  leader `Space v` view map.

---

## 6. Leader map (`Space`, which-key)

```
Space
├─ Space   command palette (fuzzy all-actions)        ? cheatsheet
├─ 1/2/3/0 focus sidebar / editor / terminal / activity-bar
├─ h/j/k/l directional region focus     ·     W  Windows ▸ h/j/k/l focus  w cycle  p prev  >/< resize-side  +/- resize-panel  _ max  = reset
├─ f  Files ▸ f open(hint)  s save  S save-as  n new  N newdir  r rename  d delete  e explorer
├─ b  Buffers ▸ b list  n next  p prev  d close  o close-others  1..9 goto
├─ c  Commands ▸ c open  g set-folder  m gen-manifest  / search
├─ d  Diagram ▸ n new  o open  s save  p palette  f fit  a add(hint)  ] next-page  [ prev-page  F to-front  B to-back
├─ t  Terminal ▸ f focus  t toggle  n new  k kill  l next  h prev  m move-window  d set-dir
├─ s  Search ▸ s panel  p in-page
├─ g  Global tokens ▸ g open  e edit  c credential-set
├─ w  Wordlists ▸ w viewer  f set-file  p pick
├─ u  Credentials ▸ u editor  f set-file  a add
├─ k  Checklist ▸ s set  o open
├─ v  View/UI ▸ s sidebar  t terminal  z max-panel  e explorer  c commands  d diagram  g tokens  l library  m menus
├─ m  Menu bar (File/Edit/Selection/View/Go/Run/Terminal/Help)
└─ q  close tab   ·   Q close all   ·   ? cheatsheet
```

Rationale for `Space w` = Wordlists (Spacemacs uses it for windows): region/window
nav is on the Vim-native `Ctrl-w`, which frees `Space w` for a VSCrack-specific
tool. Documented so it is a deliberate, learnable choice.

---

## 7. Hint mode (`f` / `F`) — the completeness guarantee

Press `f` to label every actionable target in the **focused region**; `F` labels
the **whole app** (activity bar, tabs, toolbar, menu bar, `W`/`U` buttons, status
items, palette, tree rows, canvas shapes). Labels use home-row chars
(`asdfghjkl;`), 1 char when few targets, 2 when many. Type the label to activate;
`Esc` cancels. Activating an input/editor enters INSERT; activating a shape
selects it. This is what makes "completely keyboard-operable" true even for
controls with no dedicated binding.

---

## 8. Command line (`:` ex commands)

Core set (fuzzy-completed):

| Command | Does |
|---------|------|
| `:w` | save active (code → disk, diagram → `.drawio`, notebook → persist token values) |
| `:q` `:qa` `:wq` | close tab / close all / save+close |
| `:e {path}` · `:o {path}` | open file (`.drawio`→diagram, else code) |
| `:term` | open/focus a terminal · `:term!` new |
| `:diagram` | new diagram · `:diagram {path}` open |
| `:cd {dir}` | set terminal session dir (`setSessionDirectory`) |
| `:find {q}` · `:grep {q}` | file / full-text search |
| `:tabn :tabp :tabo :bd` | tab next / prev / only / delete |
| `:set {opt}` | toggles: `hidden` (dotfiles), `grid`, `keys vim|off`, … |
| `:help [topic]` | cheatsheet / topic |

---

## 9. Conflicts & technical feasibility

| Risk | Mitigation |
|------|------------|
| **Terminal needs raw keys** | TERMINAL pass-through; only **double-`Esc`** intercepted via `attachCustomKeyEventHandler`; a single Esc passes through for in-terminal Vim/less. |
| **Chromium `--app` `Ctrl-w` closes window** | **avoided by design** — window nav is on `Space W`, not `Ctrl-w`; no `preventDefault` race. |
| **Browser `Ctrl-f/p/s`** | intercept the ones we bind; they map to in-app search / palette / save. |
| **Single letters vs typing** | never dispatch NORMAL keys while an input/editor/terminal holds focus (INSERT/TERMINAL); detected via `focusin/out` + `isContentEditable` + xterm focus. |
| **Multi-key sequences** (`gt`, `dd`, `Ctrl-w h`) | a small key-sequence buffer with ~600 ms timeout; which-key popup renders the pending prefix. |
| **Existing ad-hoc shortcuts** (`Ctrl-S`, `Ctrl-\`` terminal toggle, diagram `Ctrl-Z`) | fold them into the one dispatcher so there's a single source of truth; keep them working in `keys off` mode. |
| **Diagram already owns arrow-nudge & its own keydown** | migrate its handler into the central dispatcher's diagram-region map. |
| **Most actions already exist** | `showView`, `openFile/openCodeFile`, `Diagram.*`, `createTerminal`, `saveActiveCode`, tree ops, menus — the keymap layer is mostly *wiring keys to existing functions*. New work: mode machine, tree/canvas keyboard cursor, hint overlay, which-key, mode indicator, command palette/line. |

---

## 10. Enable / disable & config

- **Top-bar toggle** labeled **`vim`**, sitting next to the `W`/`U` buttons.
  Click (or `:set keys vim|off`) flips it; the button shows its state (amber =
  on). **Default off.**
- **Stateful across app open/close:** persisted to `vscrack.config.json` as
  `"keymap": "vim" | "off"` via `persistConfig`, and restored on boot — the same
  pattern as `commandRoot`/`checklistFile` (see `vscrack-config-persistence`).
- `keys off` restores exactly today's behavior (only the pre-existing shortcuts).
- Optional future: a `~/.vscrackrc`-style remap file, or `:map`/`:nmap` at runtime.

---

## 11. Discoverability

1. **Mode indicator** in the status bar (always visible).
2. **which-key popups** after every prefix (`Space`, `Ctrl-w`, `g`, `z`, `[`, `]`).
3. **`Space ?` cheatsheet** overlay, generated from the keymap table.
4. **`Space Space` command palette** — fuzzy search of every named action, each
   row showing its key; doubles as the "I forgot the key" escape hatch.
5. First-run toast: "Keyboard mode on — press `Space ?` for keys, `i` to type."

---

## 12. Phased roadmap

- **Phase 0 — Foundation:** ✅ **done.** mode machine + status indicator + central
  dispatcher; INSERT/TERMINAL focus tracking; double-`Esc` terminal escape; top-bar
  `vim` toggle persisted to `vscrack.config.json`. Files: `public/js/keys.js`,
  `public/css/keys.css`; server `GET /api/config` returns `keymap`, `POST /api/keymap`.
- **Phase 1 — Navigation:** ✅ **done.** region nav (`Space W` / `Space 1-3` /
  `Space h/j/k/l`), tabs (`gt`/`gT`), leader which-key, tree keyboard cursor
  (Explorer/Commands), `:` command line, `Space Space` palette. Notebook `j/k`
  scroll included. Verified via CDP: toggle+persist+boot, which-key, cmdline,
  palette, gt, tree cursor, INSERT/Esc, terminal single-vs-double-Esc.
- **Phase 2 — Content:** ✅ **done.** Diagram canvas map (spatial `hjkl` /
  pan, `H J K L`+arrows nudge, `Tab` cycle, `v` select-all, `i`/`a`/`Enter`/`r`
  edit label, `x`/`dd`/`Del` delete, `p` duplicate, `yy` duplicate, `u`/`Ctrl-r`
  undo/redo, `o`/`O` add-connected-node, `s` insert-shape hint, `f` select-shape
  hint, `c` connect-to-shape hint, `=`/`-`/`0` zoom, `zz` fit, `[`/`]` z-order,
  `[`/`]` page nav via `Space d`). Notebook map (`Tab`/`n`/`N` code-block cursor,
  `Enter` run focused block, `yy` copy block, `zR`/`zM` open/close all headings,
  `za` fold heading at cursor). Hint mode (`f` focused region / `F` whole app),
  Vimium home-row labels over every clickable; picking an input enters INSERT.
  Diagram API exposed as `Diagram.vim.*`; keys.js owns the overlay + dispatch.
  Verified via CDP (5× green): select-all, shape/palette/app hints, spatial
  move, block cursor, folds — zero console errors.
- **Phase 3 — Editor depth:** ✅ **done** (MVP subset). Self-contained engine
  `public/js/vimcode.js` (`window.VimCode`) owns the `#ce-ta` textarea: modes
  NORMAL/INSERT/VISUAL/VLINE with a visible block cursor (CSS `::selection`).
  Insert `i a I A o O s S c C`; motions `h j k l 0 ^ $ w W b B e E gg G { } %
  f F t T ; , Space Enter Backspace` with counts; operators `d c y > <` + motion
  / doubled (`dd cc yy >> <<`), `x X ~ r J D`; visual `v V` + operator; registers
  (unnamed, mirrored to the system clipboard; `"+`/`"*`), `p P`; `u` / `Ctrl-r`;
  search `/ ? n N *`; ex `:s///` `:%s///` and `:w` `ZZ`; `Ctrl-d/u/f/b` scroll.
  Mutations flow through the textarea's `input` event so app.js's
  highlight/gutter/dirty/autosave pipeline stays authoritative. keys.js routes
  `#ce-ta` keys to `VimCode.key(e)` (Space/`:` still reach the global leader /
  command line); `recompute()` lets VimCode drive the mode indicator.
  Verified via CDP (3× identical, zero console errors) + screenshots: insert,
  `gg`/`w`, `dw`, `dd`, `yy`+`p`, `o`, visual-delete, `r`, `~`, `/`, `:s/e/E/g`,
  undo, leader-from-editor. Advanced (`.` repeat, marks `` ` ``, macros `q`,
  `:map`) remain future.
- **Phase 4 — Polish:** cheatsheet generator, command palette fuzzy, config toggle
  + persistence, docs.

---

## 13. Decisions (locked 2026-11-06)

1. **Leader key:** `Space`. ✅
2. **Region nav:** leader-based (`Space W` + `Space 1/2/3/0` + `Space h/j/k/l`),
   **`Ctrl-w` avoided** to dodge the Chromium `--app` clash. ✅
3. **Terminal escape:** **double-`Esc`** (single Esc still reaches the PTY). ✅
4. **Code editor:** **MVP subset first** (§5.4); advanced Vim is Phase 3. ✅
5. **Default state:** **off**, with a stateful **`vim` toggle in the top bar**,
   persisted across sessions (§10). ✅
6. **`Space w`:** **Wordlists**; windows live on `Space W`. ✅
