# Grove

Cozy dark-forest dashboard for your agentic workflow: organize projects, open terminals and Claude Code sessions inside the page, and keep Sprig the moss sprite company.

![Grove project view with running sessions and the Claude Code panel open](docs/screenshot.png)

## Contents

- [Run](#run)
- [Features](#features)
- [Shortcuts](#shortcuts)
- [How it works](#how-it-works)
- [Customize](#customize)

## Run

```bash
pnpm install
```

```bash
pnpm start
```

Open http://127.0.0.1:4321.

## Features

- Projects dashboard: pinned section, groups, ungrouped, search, grid/list view, collapsible sections
- Project cards: status (idle, active, folder missing) and live session chips
- Sidebar: pinned projects with live session badges
- Project view: session board (Pinned, Running, Finished), + New session menu, pin / stop / archive per session, Archive all, View archived, project switcher
- Claude Code panel: local Claude sessions open on the right; drag its left edge to resize, maximize, hide (keeps running) or stop
- File finder: `⌘P` fuzzy-searches the current project's files (all projects on the home page; uses `git ls-files`, so `.gitignore` is respected); Enter opens an editor popup with line numbers, syntax colors and folding, then Save and close (`⌘S`)
- Git in the navbar: current branch (hover for path), a dropdown to search and switch branches, or create a new branch from the typed name (New branch); "N Changes" lists changed files, click one to edit it
- Claude status and notifications: each Claude session shows working / needs input / done; when one finishes or waits on you, you get a macOS notification (allow it on first click; click it to jump to the session) and Sprig tells you
- Persistent sessions: sessions keep running on the server when you reload; Claude sessions are saved and can be resumed (▶) after a server restart
- Terminal dock: shell sessions as tabs, at the bottom (drag the top edge to resize) or on the right (drag the left edge); the panel button in the dock bar switches sides and the choice is remembered (narrow windows always use the bottom); ended sessions leave automatically
- Sprig, the pet: wanders the dock, works while Claude runs, hops when a session starts, sleeps after 2 idle minutes, talks when clicked. Hide it with the paw button.

## Shortcuts

| Key | Action |
| --- | --- |
| `Ctrl+\` | Toggle terminal dock (works inside terminals too) |
| `/` | Search projects |
| `⌘P` | Search files, Enter opens the editor |
| `⌘S` | In the editor: save |
| `1` `2` | In a project: new terminal, Claude Code |

## How it works

```text
browser (public/)
  |- projects   --GET/PUT /api/projects-->          server.js -> data/projects.json
  |- sessions   --GET/POST/PATCH /api/sessions-->   server.js -> data/sessions.json (Claude only)
  |- attach     --WebSocket /pty?id=<session>-->    live pty (output replayed on attach)
  |     shell:  node-pty -> your $SHELL
  |     claude: node-pty -> $SHELL -> exec claude --settings data/claude-hooks.json --session-id <uuid>   (new)
  |                                    exec claude --resume <uuid>       (after restart)
```

Claude status comes from Claude Code's own hooks: `data/claude-hooks.json` (written on start, loaded with `--settings`) POSTs each UserPromptSubmit, PostToolUse, Notification and Stop event to `/api/hook/<session>` with a per-start token. Your own hooks still run.

Sessions run on the server, not in the page: closing or reloading the tab only detaches. A server restart ends running processes; Claude sessions then show under Finished and resume the same conversation via `claude --resume`. Shell sessions are not resumable after a restart.

Node has no built-in pseudo-terminal or WebSocket server, and browsers have no terminal renderer, so it uses `node-pty`, `ws` and `xterm.js`. The editor is CodeMirror 5 (served straight from node_modules, no build step). Server listens on 127.0.0.1 only and rejects requests from other websites. Tested on macOS.

## Customize

- Colors and fonts: CSS variables at the top of `public/styles.css`
- Font: JetBrains Mono Nerd Font (installed copy first, else bundled in `public/fonts/`, OFL license)
- Projects: edit in the UI, or directly in `data/projects.json`
- Port: `PORT=5000 pnpm start`
- Claude command: `CLAUDE_CMD="claude --continue" pnpm start`
- Data folder: `GROVE_DATA_DIR=data-preview pnpm start` keeps a second server (like a test preview) away from your real `data/` (projects and saved sessions)
