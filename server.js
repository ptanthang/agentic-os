// Grove - local server.
// Serves ./public, stores projects in data/projects.json and runs terminal sessions
// (node-pty over WebSocket): plain shells and Claude Code. Sessions outlive the page;
// Claude sessions are saved in data/sessions.json and resumable after a restart.
// Node has no built-in pseudo-terminal or WebSocket server, hence node-pty and ws.

const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const pty = require("node-pty");
const { WebSocketServer } = require("ws");

const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT) || 4321;
const PUBLIC_DIR = path.join(__dirname, "public");
const CLAUDE_CMD = process.env.CLAUDE_CMD || "claude";
// GROVE_DATA_DIR: keep a second server (e.g. a test preview) away from your real data
const DATA_DIR = path.resolve(process.env.GROVE_DATA_DIR || path.join(__dirname, "data"));
const DATA_FILE = path.join(DATA_DIR, "projects.json");
// Claude Code hooks report each Claude session's state (working, waiting, done) back here.
// The token keeps other local processes from faking it; it changes on every start.
const HOOK_TOKEN = crypto.randomUUID();
const HOOKS_FILE = path.join(DATA_DIR, "claude-hooks.json");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
};

// ---------- helpers ----------
function expandPath(input) {
  let dir = (input || "").trim() || os.homedir();
  if (dir.startsWith("~")) dir = path.join(os.homedir(), dir.slice(1));
  return path.resolve(dir);
}
const isDir = (dir) => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } };

function resolveCwd(input) {
  const dir = expandPath(input);
  if (!isDir(dir)) throw new Error(`Folder not found: ${dir}`);
  return dir;
}

function readBody(req, limit = 500_000) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > limit) { reject(new Error("Too large")); req.destroy(); }
    });
    req.on("end", () => {
      try { resolve(JSON.parse(data || "{}")); } catch { reject(new Error("Bad JSON")); }
    });
  });
}

// ---------- projects ----------
const COLORS = ["moss", "fern", "mist", "bark", "mushroom", "berry", "sun"];
const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

function cleanProject(p) {
  const name = str(p.name, 60);
  const dir = str(p.path, 500);
  if (!name || !dir) throw new Error("Each project needs a name and a folder");
  return {
    id: str(p.id, 40) || Math.random().toString(36).slice(2, 9),
    name,
    path: dir,
    icon: str(p.icon, 8),
    color: COLORS.includes(p.color) ? p.color : "moss",
    group: str(p.group, 40) || null,
    pinned: !!p.pinned,
  };
}

function loadProjects() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, "utf8")).projects;
  } catch {
    return [{ id: "grove", name: "Grove", path: __dirname, icon: "🌲", color: "moss", group: null, pinned: true }];
  }
}

function saveProjects(projects) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify({ projects }, null, 2) + "\n");
}

// Adds `exists` so the page can flag missing folders.
const withStatus = (projects) => projects.map((p) => ({ ...p, exists: isDir(expandPath(p.path)) }));

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

// Only accept requests from this page, not from other websites (incl. DNS rebinding).
const ALLOWED_HOSTS = [`${HOST}:${PORT}`, `localhost:${PORT}`];
const allowedHost = (req) => ALLOWED_HOSTS.includes(req.headers.host);
function sameOrigin(req) {
  if (!allowedHost(req)) return false;
  const origin = req.headers.origin;
  return !!origin && ALLOWED_HOSTS.some((h) => origin === `http://${h}`);
}

// ---------- project files (⌘P finder + editor) ----------
const { execFile } = require("node:child_process");
const FILE_MAX = 2_000_000; // bytes the editor opens
const LIST_MAX = 50_000;
const SKIP_DIRS = new Set([".git", "node_modules", ".terraform", ".venv", "venv", "dist", "build", ".next", "target", "__pycache__", ".cache"]);

function projectRoot(id) {
  const p = loadProjects().find((x) => x.id === id);
  if (!p) throw new Error("Unknown project");
  return fs.realpathSync(resolveCwd(p.path));
}

// Resolve a path inside a project; refuses anything that ends up outside it (.., symlinks).
function projectFile(root, rel) {
  if (typeof rel !== "string" || !rel || path.isAbsolute(rel)) throw new Error("Bad path");
  const full = path.resolve(root, rel);
  let real = full;
  try { real = fs.realpathSync(full); } catch {}
  if (real !== root && !real.startsWith(root + path.sep)) throw new Error("Path is outside the project");
  return real;
}

// git ls-files respects .gitignore; folders that are not git repos get a plain walk.
function listFiles(root) {
  return new Promise((resolve) => {
    execFile("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: root, maxBuffer: 64 << 20 }, (err, out) => {
      if (!err) return resolve(out.split("\0").filter(Boolean).slice(0, LIST_MAX));
      const files = [];
      const walk = (dir, rel) => {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          if (files.length >= LIST_MAX) return;
          const r = rel ? `${rel}/${e.name}` : e.name;
          if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), r); }
          else if (e.isFile()) files.push(r);
        }
      };
      walk(root, "");
      resolve(files);
    });
  });
}

async function handleFiles(req, res, url) {
  try {
    if (url.pathname === "/api/files" && req.method === "GET") {
      const root = projectRoot(url.searchParams.get("project"));
      return send(res, 200, { files: await listFiles(root) });
    }
    if (url.pathname === "/api/file" && req.method === "GET") {
      const root = projectRoot(url.searchParams.get("project"));
      const file = projectFile(root, url.searchParams.get("path"));
      const st = fs.statSync(file);
      if (!st.isFile()) throw new Error("Not a file");
      if (st.size > FILE_MAX) throw new Error(`File is too large to open (${Math.round(st.size / 1024)} KB)`);
      const buf = fs.readFileSync(file);
      if (buf.subarray(0, 8000).includes(0)) throw new Error("Binary file, not opened");
      return send(res, 200, { content: buf.toString("utf8"), mtime: st.mtimeMs });
    }
    if (url.pathname === "/api/file" && req.method === "PUT") {
      if (!sameOrigin(req) || !String(req.headers["content-type"]).startsWith("application/json")) {
        return send(res, 403, { error: "Forbidden" });
      }
      const body = await readBody(req, FILE_MAX + 100_000);
      if (typeof body.content !== "string") throw new Error("content must be text");
      const file = projectFile(projectRoot(body.project), body.path);
      if (!fs.statSync(file).isFile()) throw new Error("Not a file");
      // refuse to overwrite changes made on disk since the editor opened the file
      if (body.mtime && Math.abs(fs.statSync(file).mtimeMs - body.mtime) > 1) {
        return send(res, 409, { error: "File changed on disk since you opened it" });
      }
      fs.writeFileSync(file, body.content);
      return send(res, 200, { ok: true, mtime: fs.statSync(file).mtimeMs });
    }
    return send(res, 405, { error: "Method not allowed" });
  } catch (err) {
    return send(res, 400, { error: err.message });
  }
}

// ---------- git (navbar branch + changes) ----------
function git(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, maxBuffer: 16 << 20 }, (err, out, errOut) => {
      if (err) reject(new Error((errOut || err.message).trim().split("\n").slice(-3).join(" ")));
      else resolve(out);
    });
  });
}

async function gitState(root) {
  try { await git(root, ["rev-parse", "--is-inside-work-tree"]); } catch { return { repo: false }; }
  const [branch, heads, status, top] = await Promise.all([
    git(root, ["branch", "--show-current"]).then((s) => s.trim()),
    git(root, ["for-each-ref", "--format=%(refname:short)", "--sort=-committerdate", "refs/heads"]).then((s) => s.split("\n").filter(Boolean)),
    git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
    git(root, ["rev-parse", "--show-toplevel"]).then((s) => s.trim()),
  ]);
  const short = branch ? "" : (await git(root, ["rev-parse", "--short", "HEAD"]).catch(() => "")).trim();
  // porcelain -z: "XY path\0", renames add "\0orig"
  const changes = [];
  const parts = status.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e) continue;
    const xy = e.slice(0, 2);
    changes.push({ status: xy.trim() || xy, file: e.slice(3) });
    if (xy[0] === "R" || xy[0] === "C") i++;
  }
  // paths in status are relative to the repo top; editor paths are relative to the project folder
  const prefix = path.relative(top, root);
  for (const c of changes) {
    c.path = prefix && c.file.startsWith(prefix + "/") ? c.file.slice(prefix.length + 1) : prefix ? null : c.file;
  }
  return { repo: true, branch: branch || null, detached: !branch, head: short, branches: heads, changes: changes.slice(0, 500), total: changes.length };
}

async function checkBranch(root, name) {
  if (typeof name !== "string" || !name || name.startsWith("-") || name.length > 200) throw new Error("Bad branch name");
  await git(root, ["check-ref-format", "--branch", name]).catch(() => { throw new Error(`Not a valid branch name: ${name}`); });
}

async function handleGit(req, res, url) {
  try {
    if (req.method === "GET" && url.pathname === "/api/git") {
      return send(res, 200, await gitState(projectRoot(url.searchParams.get("project"))));
    }
    if (req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
    if (!sameOrigin(req) || !String(req.headers["content-type"]).startsWith("application/json")) {
      return send(res, 403, { error: "Forbidden" });
    }
    const body = await readBody(req);
    const root = projectRoot(body.project);
    await checkBranch(root, body.branch);
    if (url.pathname === "/api/git/switch") {
      // git refuses to switch if it would lose uncommitted changes; its message is passed on
      await git(root, body.create ? ["switch", "-c", body.branch] : ["switch", body.branch]);
      return send(res, 200, await gitState(root));
    }
    return send(res, 404, { error: "Not found" });
  } catch (err) {
    return send(res, 400, { error: err.message });
  }
}

// ---------- native folder picker (macOS) ----------
// A warm JXA helper (pick-folder.jxa) keeps AppKit loaded so the dialog opens instantly.
// If it is unavailable, fall back to a one-shot AppleScript `choose folder`.
const { spawn } = require("node:child_process");
const picker = { proc: null, ready: null, pending: null, busy: false };

function startPicker() {
  if (picker.proc) return picker.ready;
  const proc = spawn("osascript", ["-l", "JavaScript", path.join(__dirname, "pick-folder.jxa")], { stdio: ["pipe", "pipe", "ignore"] });
  picker.proc = proc;
  let buf = "";
  let onReady;
  picker.ready = new Promise((resolve) => { onReady = resolve; });
  proc.stdout.on("data", (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.ready) { onReady(true); continue; }
      const p = picker.pending;
      picker.pending = null;
      if (p) p.resolve(msg.path || null);
    }
  });
  const dead = () => {
    if (picker.proc !== proc) return;
    picker.proc = null;
    onReady(false);
    const p = picker.pending;
    picker.pending = null;
    if (p) p.reject(new Error("Folder picker stopped"));
  };
  proc.on("exit", dead);
  proc.on("error", dead);
  proc.stdin.on("error", () => {}); // helper gone: handled by "exit"
  return picker.ready;
}

function pickFolderOnce(from) {
  return new Promise((resolve, reject) => {
    const script = [
      "on run argv",
      "  activate",
      "  return POSIX path of (choose folder with prompt \"Choose project folder\" default location (POSIX file (item 1 of argv)))",
      "end run",
    ].join("\n");
    execFile("osascript", ["-e", script, from], { timeout: 10 * 60_000 }, (err, stdout, stderr) => {
      if (err) return /-128/.test(stderr) ? resolve(null) : reject(new Error(stderr.trim() || err.message));
      resolve(stdout.trim());
    });
  });
}

async function pickFolder(start) {
  if (process.platform !== "darwin") throw new Error("Folder browsing is only supported on macOS");
  if (picker.busy) throw new Error("A folder dialog is already open");
  let from = os.homedir();
  try { if (typeof start === "string" && start) from = resolveCwd(start); } catch {}
  picker.busy = true;
  try {
    let chosen;
    if (await startPicker()) {
      chosen = await new Promise((resolve, reject) => {
        picker.pending = { resolve, reject };
        picker.proc.stdin.write(JSON.stringify({ start: from }) + "\n");
      }).catch(() => pickFolderOnce(from));
    } else {
      chosen = await pickFolderOnce(from);
    }
    if (!chosen) return null;
    let p = chosen.replace(/\/+$/, "") || "/";
    const home = os.homedir();
    if (p === home || p.startsWith(home + "/")) p = "~" + p.slice(home.length);
    return p;
  } finally {
    picker.busy = false;
  }
}
if (process.platform === "darwin") startPicker(); // warm up at boot

// Files served from node_modules for the browser terminal.
const VENDOR = {
  "/vendor/xterm.js": "node_modules/@xterm/xterm/lib/xterm.js",
  "/vendor/xterm.css": "node_modules/@xterm/xterm/css/xterm.css",
  "/vendor/addon-fit.js": "node_modules/@xterm/addon-fit/lib/addon-fit.js",
  "/vendor/addon-webgl.js": "node_modules/@xterm/addon-webgl/lib/addon-webgl.js",
};

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  if (!allowedHost(req)) return send(res, 403, { error: "Forbidden" });
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === "/api/health") {
    return send(res, 200, { ok: true, home: os.homedir(), platform: process.platform });
  }

  if (url.pathname.startsWith("/api/hook/")) return handleHook(req, res, url);

  if (url.pathname === "/api/sessions" || url.pathname.startsWith("/api/sessions/")) {
    return handleSessions(req, res, url);
  }

  if (url.pathname === "/api/files" || url.pathname === "/api/file") return handleFiles(req, res, url);
  if (url.pathname === "/api/git" || url.pathname.startsWith("/api/git/")) return handleGit(req, res, url);

  if (url.pathname === "/api/pick-folder") {
    if (req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
    if (!sameOrigin(req) || !String(req.headers["content-type"]).startsWith("application/json")) {
      return send(res, 403, { error: "Forbidden" });
    }
    try {
      const body = await readBody(req);
      return send(res, 200, { path: await pickFolder(body.start) });
    } catch (err) {
      return send(res, 400, { error: err.message });
    }
  }

  if (url.pathname === "/api/projects") {
    if (req.method === "GET") return send(res, 200, { projects: withStatus(loadProjects()) });
    if (req.method === "PUT") {
      if (!sameOrigin(req) || !String(req.headers["content-type"]).startsWith("application/json")) {
        return send(res, 403, { error: "Forbidden" });
      }
      try {
        const body = await readBody(req);
        if (!Array.isArray(body.projects)) throw new Error("projects must be a list");
        const projects = body.projects.slice(0, 500).map(cleanProject);
        saveProjects(projects);
        return send(res, 200, { projects: withStatus(projects) });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }
    return send(res, 405, { error: "Method not allowed" });
  }

  // static files
  let file;
  if (VENDOR[url.pathname]) {
    file = path.join(__dirname, VENDOR[url.pathname]);
  } else if (url.pathname.startsWith("/vendor/cm/")) {
    // CodeMirror 5: lib, addons and language modes (loaded on demand)
    const cmDir = path.join(__dirname, "node_modules", "codemirror");
    file = path.join(cmDir, decodeURIComponent(url.pathname.slice("/vendor/cm/".length)));
    if (!/^(lib|addon|mode)$/.test(path.relative(cmDir, file).split(path.sep)[0])) return send(res, 403, { error: "Forbidden" });
  } else {
    const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
    file = path.join(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, { error: "Forbidden" });
  }
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { error: "Not found" });
    // no-cache: browser revalidates, so page updates show up on reload
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(buf);
  });
});

// ---------- sessions ----------
// A session is a shell (or `claude` inside a login shell) running in a pty on this server.
// It keeps running when the browser disconnects; the page reattaches by id and gets the
// recent output replayed. Claude records are saved to data/sessions.json with a fixed
// Claude conversation id, so after a server restart they can be resumed (`claude --resume`).
const SESSIONS_FILE = path.join(DATA_DIR, "sessions.json");
const BUFFER_MAX = 400_000; // chars of output kept per session for replay
const live = new Map(); // id -> { term, buffer, clients:Set<ws> }

function loadSessions() {
  try {
    const list = JSON.parse(fs.readFileSync(SESSIONS_FILE, "utf8")).sessions;
    // Anything marked running died with the previous server process.
    return list.map((r) => (r.status === "running" ? { ...r, status: "ended", endedAt: r.endedAt || Date.now(), agent: null, agentMsg: null } : r));
  } catch {
    return [];
  }
}
let sessions = loadSessions();

let saveTimer;
function saveSessions() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdirSync(path.dirname(SESSIONS_FILE), { recursive: true });
    // shells are not resumable, so only Claude sessions are kept on disk
    const keep = sessions.filter((r) => r.mode === "claude");
    fs.writeFileSync(SESSIONS_FILE, JSON.stringify({ sessions: keep }, null, 2) + "\n");
  }, 200);
}

const findSession = (id) => sessions.find((r) => r.id === id);
const publicSession = (r) => ({ ...r, live: live.has(r.id) });

// Claude only writes its conversation file after the first message.
function claudeConversationExists(claudeId) {
  const root = path.join(os.homedir(), ".claude", "projects");
  try {
    return fs.readdirSync(root).some((d) => fs.existsSync(path.join(root, d, `${claudeId}.jsonl`)));
  } catch {
    return false;
  }
}

const TITLE_RE = /\x1b\][02];([^\x07\x1b]*)(?:\x07|\x1b\\)/g;

// Built-in Claude Code hooks, loaded with --settings: each event POSTs its JSON (stdin) to
// /api/hook/<session>. UserPromptSubmit/PostToolUse = working, Notification = needs you
// (permission prompt), Stop = turn finished.
function writeHooksFile() {
  const cmd = 'curl -s -m 2 -X POST -H "content-type: application/json" --data-binary @- "$GROVE_HOOK_URL" >/dev/null 2>&1 || true';
  const hook = (matcher) => [{ ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command: cmd, timeout: 5 }] }];
  const settings = {
    hooks: {
      UserPromptSubmit: hook(),
      PostToolUse: hook("*"),
      Notification: hook(),
      Stop: hook(),
    },
  };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(HOOKS_FILE, JSON.stringify(settings, null, 2) + "\n");
}
writeHooksFile();

const AGENT_BY_EVENT = { UserPromptSubmit: "working", PostToolUse: "working", Notification: "waiting", Stop: "done" };

async function handleHook(req, res, url) {
  const id = url.pathname.split("/")[3];
  if (req.method !== "POST" || url.searchParams.get("t") !== HOOK_TOKEN) {
    return send(res, 403, { error: "Forbidden" });
  }
  const r = findSession(id);
  if (!r || r.mode !== "claude") return send(res, 404, { error: "No such session" });
  let body = {};
  try { body = await readBody(req, 200_000); } catch {}
  const next = AGENT_BY_EVENT[body.hook_event_name];
  if (!next) return send(res, 200, { ok: true });
  // PostToolUse only matters to leave "waiting" (a permission was granted); the idle
  // reminder Notification after Stop must not turn a finished turn into "needs input".
  if (body.hook_event_name === "PostToolUse" && r.agent !== "waiting") return send(res, 200, { ok: true });
  if (next === "waiting" && r.agent === "done") return send(res, 200, { ok: true });
  r.agent = next;
  r.agentMsg = next === "waiting" ? str(body.message, 200) || "Claude needs your input" : null;
  r.agentAt = Date.now();
  saveSessions();
  return send(res, 200, { ok: true });
}

function startSession(r, { cols = 100, rows = 30 } = {}) {
  const cwd = resolveCwd(r.cwd);
  const env = { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" };
  if (r.mode === "claude") env.GROVE_HOOK_URL = `http://${HOST}:${PORT}/api/hook/${r.id}?t=${HOOK_TOKEN}`;
  delete env.CLAUDECODE; // let claude start even if this server was launched from a Claude session
  const shell = process.env.SHELL || "/bin/zsh";
  // zsh picks vi mode when an inherited $EDITOR/$VISUAL contains "vi" (e.g. nvim).
  // -o emacs keeps the usual emacs keys; a `bindkey -v` in your .zshrc still wins.
  const args = path.basename(shell) === "zsh" ? ["-l", "-o", "emacs"] : ["-l"];
  const term = pty.spawn(shell, args, { name: "xterm-256color", cols, rows, cwd, env });
  // replay buffer: chunks + running size, compacted only when it grows well past the cap
  const entry = { term, chunks: [], size: 0, clients: new Set() };
  live.set(r.id, entry);
  r.status = "running";
  r.endedAt = null;
  r.agent = null;
  r.agentMsg = null;

  if (r.mode === "claude") {
    const resume = r.claudeId && claudeConversationExists(r.claudeId);
    if (!r.claudeId) r.claudeId = crypto.randomUUID();
    // exec: when Claude quits, the session ends
    term.write(`exec ${CLAUDE_CMD} --settings '${HOOKS_FILE.replace(/'/g, "'\\''")}' ${resume ? "--resume" : "--session-id"} ${r.claudeId}\r`);
  }
  console.log(`[session] ${r.id} ${r.mode} started in ${cwd} (pid ${term.pid})`);

  term.onData((data) => {
    entry.chunks.push(data);
    entry.size += data.length;
    if (entry.size > BUFFER_MAX * 1.5) {
      const kept = entry.chunks.join("").slice(-BUFFER_MAX);
      entry.chunks = [kept];
      entry.size = kept.length;
    }
    let m, title;
    TITLE_RE.lastIndex = 0;
    while ((m = TITLE_RE.exec(data))) title = m[1];
    if (title) {
      title = r.mode === "claude" ? title.replace(/^[^\p{L}\p{N}]+/u, "") : title;
      if (title && title !== r.title) { r.title = title.slice(0, 120); saveSessions(); }
    }
    for (const ws of entry.clients) if (ws.readyState === ws.OPEN) ws.send(data);
  });
  term.onExit(({ exitCode }) => {
    console.log(`[session] ${r.id} exited (${exitCode})`);
    live.delete(r.id);
    r.status = "ended";
    r.endedAt = Date.now();
    r.agent = null;
    r.agentMsg = null;
    saveSessions();
    for (const ws of entry.clients) if (ws.readyState === ws.OPEN) ws.close(1000, "exited");
  });
  saveSessions();
  return r;
}

function stopSession(id) {
  const entry = live.get(id);
  if (entry) { try { entry.term.kill(); } catch {} }
}

async function handleSessions(req, res, url) {
  const [, , , id, action] = url.pathname.split("/"); // /api/sessions/:id/:action
  if (req.method === "GET" && !id) return send(res, 200, { sessions: sessions.map(publicSession) });
  if (!sameOrigin(req) || !String(req.headers["content-type"]).startsWith("application/json")) {
    return send(res, 403, { error: "Forbidden" });
  }
  try {
    const body = await readBody(req);
    if (req.method === "POST" && !id) {
      const mode = body.mode === "claude" ? "claude" : "shell";
      const r = {
        id: crypto.randomUUID().slice(0, 8),
        projectId: str(body.projectId, 40) || null,
        mode,
        cwd: str(body.cwd, 500) || os.homedir(),
        claudeId: mode === "claude" ? crypto.randomUUID() : null,
        title: mode === "claude" ? "Claude Code" : str(body.title, 120) || "shell",
        pinned: false,
        archived: false,
        status: "starting",
        createdAt: Date.now(),
        endedAt: null,
      };
      resolveCwd(r.cwd); // fail early on a missing folder
      sessions.push(r);
      startSession(r, body);
      return send(res, 200, { session: publicSession(r) });
    }
    const r = id && findSession(id);
    if (!r) return send(res, 404, { error: "No such session" });
    if (req.method === "POST" && action === "resume") {
      if (r.mode !== "claude") throw new Error("Only Claude sessions can be resumed");
      if (!live.has(r.id)) startSession(r, body);
      r.archived = false;
      saveSessions();
      return send(res, 200, { session: publicSession(r) });
    }
    if (req.method === "POST" && action === "stop") {
      stopSession(r.id);
      return send(res, 200, { ok: true });
    }
    if (req.method === "PATCH") {
      if (typeof body.pinned === "boolean") r.pinned = body.pinned;
      if (typeof body.archived === "boolean") r.archived = body.archived;
      saveSessions();
      return send(res, 200, { session: publicSession(r) });
    }
    if (req.method === "DELETE") {
      stopSession(r.id);
      sessions = sessions.filter((x) => x !== r);
      saveSessions();
      return send(res, 200, { ok: true });
    }
    return send(res, 405, { error: "Method not allowed" });
  } catch (err) {
    return send(res, 400, { error: err.message });
  }
}

// ws://host/pty?id=<session>&cols=..&rows=..
// Client -> server: {"type":"input","data":"..."} | {"type":"resize","cols":80,"rows":24}
// Server -> client: raw terminal output (recent output replayed first)
const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const entry = live.get(url.searchParams.get("id"));
  if (url.pathname !== "/pty" || !sameOrigin(req) || !entry) {
    socket.write(`HTTP/1.1 ${entry ? 403 : 404} ${entry ? "Forbidden" : "Not Found"}\r\n\r\n`);
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => attach(ws, entry, url.searchParams));
});

function attach(ws, entry, params) {
  entry.clients.add(ws);
  if (entry.size) ws.send(entry.chunks.join("").slice(-BUFFER_MAX));
  // nudge the size so full-screen apps (Claude) redraw cleanly for the new viewer
  const cols = Number(params.get("cols")) || entry.term.cols;
  const rows = Number(params.get("rows")) || entry.term.rows;
  try {
    entry.term.resize(Math.max(2, cols - 1), rows);
    setTimeout(() => { try { entry.term.resize(cols, rows); } catch {} }, 60);
  } catch {}

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === "input" && typeof msg.data === "string") entry.term.write(msg.data);
    if (msg.type === "resize" && msg.cols > 0 && msg.rows > 0) {
      try { entry.term.resize(Math.floor(msg.cols), Math.floor(msg.rows)); } catch {}
    }
  });
  ws.on("close", () => entry.clients.delete(ws)); // detach only, the session keeps running
}

server.listen(PORT, HOST, () => console.log(`Grove running at http://${HOST}:${PORT}`));
