// Grove page: projects dashboard, project view, sidebar and wiring to the terminal dock and pet.
const COLORS = ["moss", "fern", "mist", "bark", "mushroom", "berry", "sun"];

const $ = (sel, root = document) => root.querySelector(sel);
const view = $("#view");

const state = {
  projects: [],
  loaded: false,
  server: false,
  current: null, // project id in project view
  filter: "all", // "all" | group name | "__none"
  query: "",
  layout: localStorage.getItem("grove.layout") || "grid",
  showArchived: false,
  collapsed: new Set(JSON.parse(localStorage.getItem("grove.collapsed") || "[]")),
};

// ---------- small helpers ----------
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const initials = (name) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "?";
const iconOf = (p) => p.icon || initials(p.name);
// Nerd Font glyphs live in Private Use Areas; wrap them so CSS can size them like an icon, not a letter
const NF_RE = /^[\uE000-\uF8FF\u{F0000}-\u{FFFFD}]$/u;
const iconHtml = (p) => { const i = iconOf(p); return NF_RE.test(i) ? `<span class="nf">${esc(i)}</span>` : esc(i); };
const findProject = (id) => state.projects.find((p) => p.id === id);
const uid = () => Math.random().toString(36).slice(2, 9);
const groupColor = (name) => COLORS[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

const SVG = {
  pin: '<svg viewBox="0 0 24 24"><path d="M9 4h6l-1 6 3 3H7l3-3z" /><path d="M12 13v7" /></svg>',
  more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="19" cy="12" r="1.2" /></svg>',
  chev: '<svg class="chev" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" /></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4-4" /></svg>',
  grid: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" /></svg>',
  list: '<svg viewBox="0 0 24 24"><path d="M5 7h14M5 12h14M5 17h14" /></svg>',
  home: '<svg viewBox="0 0 24 24"><path d="M3.5 18.5 L9.5 8.5 L13 14 L15.5 10.5 L20.5 18.5 Z" /></svg>',
  terminal: '<svg viewBox="0 0 24 24"><path d="M5 8l4 4-4 4" /><path d="M12 17h7" /></svg>',
  claude: '<svg viewBox="0 0 24 24"><path d="M10 4c.6 3.6 2.4 5.4 6 6-3.6.6-5.4 2.4-6 6-.6-3.6-2.4-5.4-6-6 3.6-.6 5.4-2.4 6-6z" stroke-linejoin="round" /><path d="M18 14.5c.3 1.6 1 2.3 2.5 2.5-1.5.2-2.2.9-2.5 2.5-.3-1.6-1-2.3-2.5-2.5 1.5-.2 2.2-.9 2.5-2.5z" stroke-linejoin="round" /></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="M14 6l4 4" /></svg>',
  archive: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="4" rx="1" /><path d="M5.5 8.5V18a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5V8.5" /><path d="M10 12.5h4" /></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" /></svg>',
  stop: '<svg viewBox="0 0 24 24"><rect x="6.5" y="6.5" width="11" height="11" rx="2" /></svg>',
};

// ---------- confirm popup (replaces window.confirm) ----------
// ask({ title, message, ok, danger }) -> Promise<boolean>
function ask({ title, message = "", ok = "OK", danger = false }) {
  const dlg = $("#confirm-dialog");
  const okBtn = $("#cf-ok");
  $("#cf-title").textContent = title;
  $("#cf-msg").textContent = message;
  $("#cf-msg").hidden = !message;
  okBtn.textContent = ok;
  okBtn.classList.toggle("danger-fill", danger);
  dlg.returnValue = "";
  dlg.showModal();
  okBtn.focus();
  return new Promise((resolve) => dlg.addEventListener("close", () => resolve(dlg.returnValue === "ok"), { once: true }));
}

// ---------- toast ----------
let toastTimer;
function toast(msg, error = false) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.toggle("error", error);
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}

// ---------- fireflies ----------
(function spawnFireflies() {
  const box = $(".fireflies");
  for (let i = 0; i < 16; i++) {
    const f = document.createElement("span");
    f.className = "firefly";
    f.style.left = Math.random() * 100 + "vw";
    f.style.top = Math.random() * 100 + "vh";
    f.style.setProperty("--dur", 10 + Math.random() * 10 + "s");
    f.style.setProperty("--delay", -Math.random() * 10 + "s");
    f.style.setProperty("--dx", (Math.random() - 0.5) * 120 + "px");
    f.style.setProperty("--dy", (Math.random() - 0.5) * 120 + "px");
    box.appendChild(f);
  }
})();

// ---------- server ----------
async function api(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function loadProjects() {
  try {
    state.projects = (await api("/api/projects")).projects;
    state.server = true;
  } catch {
    state.server = false;
  }
  state.loaded = true;
}

async function saveProjects() {
  const projects = state.projects.map(({ exists, ...p }) => p);
  const data = await api("/api/projects", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projects }),
  });
  state.projects = data.projects;
}

async function persist(okMsg) {
  try {
    await saveProjects();
    if (okMsg) toast(okMsg);
  } catch (err) {
    toast(err.message, true);
    await loadProjects();
  }
  route();
}

async function checkServer() {
  const el = $("#status");
  try {
    await api("/api/health");
    state.server = true;
    el.className = "status ok";
    el.lastElementChild.textContent = "server ready";
  } catch {
    state.server = false;
    el.className = "status off";
    el.lastElementChild.textContent = "server offline";
  }
}

// ---------- sessions per project ----------
const aliveFor = (id) => Terminals.list().filter((s) => s.projectId === id && s.alive);

function statusOf(p) {
  if (p.exists === false) return { cls: "missing", text: "folder missing" };
  return aliveFor(p.id).length ? { cls: "on", text: "active" } : { cls: "off", text: "idle" };
}

function chipsOf(p) {
  const alive = aliveFor(p.id);
  const claude = alive.filter((s) => s.mode === "claude").length;
  const shells = alive.length - claude;
  const chips = [];
  const waiting = alive.filter((s) => s.agent === "waiting").length;
  if (waiting) chips.push(`<span class="chip waiting"><i></i>${waiting} needs input</span>`);
  if (claude) chips.push(`<span class="chip claude"><i></i>${claude} claude</span>`);
  if (shells) chips.push(`<span class="chip"><i></i>${plural(shells, "shell")}</span>`);
  return chips.join("") || '<span class="muted small">no active sessions</span>';
}

function launch(action, p) {
  if (!state.server) return toast("Server offline. Run: pnpm start", true);
  if (p && p.exists === false) return toast(`Folder not found: ${p.path}`, true);
  Terminals.open({
    cwd: p ? p.path : "",
    mode: action === "claude" ? "claude" : "shell",
    project: p ? { id: p.id, name: p.name, icon: iconOf(p) } : null,
  }).catch((err) => toast(err.message, true));
}

// ---------- routing ----------
function route() {
  const m = location.hash.match(/^#\/p\/(.+)$/);
  const p = m && findProject(decodeURIComponent(m[1]));
  if (m && !p && state.loaded) {
    location.hash = "#/";
    return;
  }
  state.current = p ? p.id : null;
  Terminals.setScope(state.current);
  Git.setProject(state.current);
  renderCrumbs();
  renderRail();
  if (p) renderProject(p);
  else renderHome();
}
window.addEventListener("hashchange", route);

// ---------- topbar + rail ----------
function renderCrumbs() {
  const p = state.current && findProject(state.current);
  $("#crumbs").innerHTML =
    `<a href="#/">All projects</a>` +
    (p ? `<span class="sep">›</span><span class="crumb-cur"><span>${esc(iconOf(p))}</span>${esc(p.name)}</span>` : "");
}

function renderRail() {
  const pinned = state.projects.filter((p) => p.pinned);
  $("#rail").innerHTML = `
    <button class="rail-btn ${state.current ? "" : "active"}" data-home title="All projects">${SVG.home}</button>
    <div class="rail-sep"></div>
    ${pinned.map((p) => {
      const n = aliveFor(p.id).length;
      return `<button class="rail-btn ${state.current === p.id ? "active" : ""}" data-id="${esc(p.id)}" title="${esc(p.name)}">
        <span class="picon c-${p.color}">${iconHtml(p)}</span>${n ? `<span class="badge">${n}</span>` : ""}
      </button>`;
    }).join("")}
    <button class="rail-btn add" data-add title="Add project">+</button>`;
}

$("#rail").addEventListener("click", (e) => {
  const b = e.target.closest(".rail-btn");
  if (!b) return;
  if ("home" in b.dataset) location.hash = "#/";
  else if ("add" in b.dataset) openDialog();
  else location.hash = `#/p/${encodeURIComponent(b.dataset.id)}`;
});

// ---------- home: projects dashboard ----------
function groupNames() {
  return [...new Set(state.projects.map((p) => p.group).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

function renderHome() {
  if (!state.loaded) {
    view.innerHTML = "";
    return;
  }
  if (!state.server) {
    view.innerHTML = `<div class="empty-state"><h2>The grove is asleep</h2><p>Start the local server, then reload this page.</p><code>pnpm start</code></div>`;
    return;
  }
  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Projects</h1>
        <p class="sub" id="home-sub"></p>
      </div>
      <div class="head-actions">
        <label class="search">${SVG.search}<input id="search" type="search" placeholder="Search projects...  /" value="${esc(state.query)}" /></label>
        <div class="seg" role="group" aria-label="Layout">
          <button type="button" data-layout="grid" title="Grid" class="${state.layout === "grid" ? "on" : ""}">${SVG.grid}</button>
          <button type="button" data-layout="list" title="List" class="${state.layout === "list" ? "on" : ""}">${SVG.list}</button>
        </div>
        <button class="btn primary" id="add-project" type="button">+ Add project</button>
      </div>
    </div>
    <div class="filters" id="filters"></div>
    <div id="sections"></div>`;

  $("#search").addEventListener("input", (e) => { state.query = e.target.value; renderHomeBody(); });
  $("#add-project").addEventListener("click", () => openDialog());
  view.querySelectorAll("[data-layout]").forEach((b) =>
    b.addEventListener("click", () => {
      state.layout = b.dataset.layout;
      localStorage.setItem("grove.layout", state.layout);
      view.querySelectorAll("[data-layout]").forEach((x) => x.classList.toggle("on", x === b));
      renderHomeBody();
    })
  );
  renderHomeBody();
}

function renderHomeBody() {
  const sections = $("#sections");
  if (!sections) return;
  const groups = groupNames();
  if (state.filter !== "all" && state.filter !== "__none" && !groups.includes(state.filter)) state.filter = "all";

  const pinnedCount = state.projects.filter((p) => p.pinned).length;
  $("#home-sub").textContent = `${plural(state.projects.length, "project")}, ${plural(groups.length, "group")}, ${pinnedCount} pinned`;

  // filter chips
  const ungrouped = state.projects.filter((p) => !p.group).length;
  const chip = (key, label, n, color) =>
    `<button class="fchip ${state.filter === key ? "on" : ""}" data-filter="${esc(key)}">${color ? `<span class="dot-c c-${color}"></span>` : ""}${esc(label)} <span class="n">${n}</span></button>`;
  $("#filters").innerHTML =
    chip("all", "All", state.projects.length) +
    groups.map((g) => chip(g, g, state.projects.filter((p) => p.group === g).length, groupColor(g))).join("") +
    (ungrouped ? chip("__none", "Ungrouped", ungrouped, "mist") : "");

  if (!state.projects.length) {
    sections.innerHTML = `<div class="empty-state"><h2>Plant your first project</h2><p>Add a folder you work in. You can open a terminal or a Claude Code session there with one click.</p><button class="btn primary" data-add type="button">+ Add project</button></div>`;
    return;
  }

  const q = state.query.trim().toLowerCase();
  const shown = state.projects.filter((p) => {
    if (state.filter === "__none" && p.group) return false;
    if (state.filter !== "all" && state.filter !== "__none" && p.group !== state.filter) return false;
    return !q || p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q) || (p.group || "").toLowerCase().includes(q);
  });

  if (!shown.length) {
    sections.innerHTML = `<div class="empty-state"><h2>Nothing here</h2><p>No project matches that search.</p></div>`;
    return;
  }

  const list = [];
  const pinned = shown.filter((p) => p.pinned);
  if (pinned.length) list.push({ key: "pinned", title: "Pinned", color: "moss", items: pinned });
  for (const g of groups) {
    const items = shown.filter((p) => !p.pinned && p.group === g);
    if (items.length) list.push({ key: "g:" + g, title: g, color: groupColor(g), items });
  }
  const loose = shown.filter((p) => !p.pinned && !p.group);
  if (loose.length) list.push({ key: "ungrouped", title: "Ungrouped", color: null, items: loose });

  sections.innerHTML = list.map((sec) => `
    <section class="psection ${state.collapsed.has(sec.key) ? "collapsed" : ""}" data-key="${esc(sec.key)}">
      <button class="psection-head" type="button">
        ${sec.color ? `<span class="dot-c c-${sec.color}"></span>` : ""}${esc(sec.title.toUpperCase())} <span class="n">${sec.items.length}</span>${SVG.chev}
      </button>
      <div class="pgrid ${state.layout}">${sec.items.map(cardHtml).join("")}</div>
    </section>`).join("");
}

function cardHtml(p) {
  const st = statusOf(p);
  return `
    <article class="pcard ${st.cls === "on" ? "is-active" : ""}" data-id="${esc(p.id)}" tabindex="0">
      <div class="pcard-top">
        <div class="picon c-${p.color}">${iconHtml(p)}</div>
        <div class="pmeta">
          <h3>${esc(p.name)}</h3>
          <span class="pstatus ${st.cls}"><i></i>${st.text}</span>
          <span class="ppath">${esc(p.path)}</span>
        </div>
        <button class="pin ${p.pinned ? "on" : ""}" type="button" title="${p.pinned ? "Unpin" : "Pin"}">${SVG.pin}</button>
        <button class="more" type="button" title="More">${SVG.more}</button>
      </div>
      <div class="pcard-foot">${chipsOf(p)}</div>
    </article>`;
}

view.addEventListener("click", (e) => {
  const t = e.target;
  if (t.closest("[data-add]")) return openDialog();
  const f = t.closest("[data-filter]");
  if (f) { state.filter = f.dataset.filter; return renderHomeBody(); }
  const head = t.closest(".psection-head");
  if (head) {
    const sec = head.parentElement;
    const key = sec.dataset.key;
    state.collapsed.has(key) ? state.collapsed.delete(key) : state.collapsed.add(key);
    localStorage.setItem("grove.collapsed", JSON.stringify([...state.collapsed]));
    sec.classList.toggle("collapsed");
    return;
  }
  const card = t.closest(".pcard");
  if (!card) return;
  const p = findProject(card.dataset.id);
  if (t.closest(".pin")) return togglePin(p);
  if (t.closest(".more")) return showMenu(t.closest(".more"), projectMenu(p));
  location.hash = `#/p/${encodeURIComponent(p.id)}`;
});

view.addEventListener("keydown", (e) => {
  const card = e.target.closest && e.target.closest(".pcard");
  if (card && e.target === card && e.key === "Enter") location.hash = `#/p/${encodeURIComponent(card.dataset.id)}`;
});

function togglePin(p) {
  p.pinned = !p.pinned;
  persist(p.pinned ? `Pinned ${p.name}` : `Unpinned ${p.name}`);
}

function projectMenu(p) {
  return [
    { label: "Open terminal", run: () => launch("terminal", p) },
    { label: "Start Claude Code", run: () => launch("claude", p) },
    "-",
    { label: p.pinned ? "Unpin" : "Pin to sidebar", run: () => togglePin(p) },
    { label: "Edit project", run: () => openDialog(p) },
    { label: "Delete project", danger: true, run: () => deleteProject(p) },
  ];
}

async function deleteProject(p) {
  const yes = await ask({ title: `Remove "${p.name}"?`, message: "It is removed from Grove only. Its folder is not touched.", ok: "Remove", danger: true });
  if (!yes) return;
  state.projects = state.projects.filter((x) => x !== p);
  if (state.current === p.id) location.hash = "#/";
  persist(`Removed ${p.name}`);
}

// ---------- project view: session board ----------
const MODE_LABEL = { claude: "Claude Code", shell: "Terminal" };

function relTime(ts) {
  const sec = Math.round((Date.now() - ts) / 1000);
  if (sec < 45) return "just now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${plural(min, "minute")} ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${plural(hr, "hour")} ago`;
  return `${plural(Math.round(hr / 24), "day")} ago`;
}

function newSessionMenu(p) {
  return [
    { label: "Terminal", icon: SVG.terminal, hint: "1", run: () => launch("terminal", p) },
    { label: "Claude Code", icon: SVG.claude, hint: "2", run: () => launch("claude", p) },
  ];
}

function renderProject(p) {
  view.innerHTML = `
    <div class="board-head">
      <button class="proj-switch" id="p-switch" data-menu type="button" title="Switch project">
        <span class="picon c-${p.color}">${iconHtml(p)}</span>
        <span class="ps-name">${esc(p.name)}</span>
        ${SVG.chev}
      </button>
      ${p.group ? `<span class="fchip static"><span class="dot-c c-${groupColor(p.group)}"></span>${esc(p.group)}</span>` : ""}
      <span class="pstatus" id="p-status"></span>
      <span class="board-path" title="${esc(p.path)}">${esc(p.path)}</span>
      <div class="head-actions">
        <button class="icon-btn ${p.pinned ? "on" : ""}" id="p-pin" type="button" title="${p.pinned ? "Unpin from sidebar" : "Pin to sidebar"}">${SVG.pin}</button>
        <button class="icon-btn" id="p-edit" type="button" title="Edit project">${SVG.edit}</button>
        <button class="btn outline" id="p-new" data-menu type="button">+ New session</button>
      </div>
    </div>
    <div id="board"></div>`;

  $("#p-switch").addEventListener("click", (e) =>
    showMenu(e.currentTarget, state.projects.map((x) => ({
      label: `${iconOf(x)}  ${x.name}${x.id === p.id ? "  ✓" : ""}`,
      run: () => (location.hash = `#/p/${encodeURIComponent(x.id)}`),
    })))
  );
  $("#p-pin").addEventListener("click", () => togglePin(p));
  $("#p-edit").addEventListener("click", () => openDialog(p));
  $("#p-new").addEventListener("click", (e) => showMenu(e.currentTarget, newSessionMenu(p)));
  renderSessions(p);
}

const AGENT_BADGE = {
  working: '<span class="abadge working">working</span>',
  waiting: '<span class="abadge waiting">needs input</span>',
  done: '<span class="abadge done">done</span>',
};

function sessionCard(s, { archived = false } = {}) {
  const status = archived ? "Archived" : s.alive ? "Running" : "Finished";
  const when = s.alive ? `started ${relTime(s.createdAt)}` : `ended ${relTime(s.endedAt || s.createdAt)}`;
  const resumable = !s.alive && s.mode === "claude";
  const title = s.mode === "claude" && /^claude code$/i.test(s.title) ? "Claude Code" : s.title;
  return `
    <article class="scard ${s.mode} ${s.alive ? "running" : "done"} ${archived ? "archived" : ""} ${resumable ? "resumable" : ""} ${!archived && Terminals.activeSide() === s.id ? "selected" : ""}" data-sid="${esc(s.id)}" tabindex="0" title="${resumable ? "Click to resume this conversation" : ""}">
      <div class="s-ico">${s.mode === "claude" ? SVG.claude : SVG.terminal}</div>
      <div class="s-meta">
        <h4>${esc(title)}</h4>
        <span class="s-sub">${AGENT_BADGE[s.agent] || ""}<b>${MODE_LABEL[s.mode]}</b>${archived ? ` · ${status}` : ""} · <time>${when}</time></span>
      </div>
      <div class="s-actions">
        ${resumable ? `<button class="pin" data-sresume type="button" title="Resume conversation">${SVG.play}</button>` : ""}
        ${archived ? "" : `<button class="pin ${s.pinned ? "on" : ""}" data-spin type="button" title="${s.pinned ? "Unpin" : "Pin"}">${SVG.pin}</button>`}
        ${archived ? "" : s.alive
          ? `<button class="pin" data-sstop type="button" title="Stop session">${SVG.stop}</button>`
          : `<button class="pin" data-sarch type="button" title="Archive">${SVG.archive}</button>`}
      </div>
    </article>`;
}

function renderSessions(p) {
  const st = statusOf(p);
  const status = $("#p-status");
  if (!status) return;
  status.className = `pstatus ${st.cls}`;
  status.innerHTML = `<i></i>${st.text}`;

  const all = Terminals.list().filter((s) => s.projectId === p.id);
  const archived = Terminals.archived(p.id);
  const byNew = (a, b) => b.createdAt - a.createdAt;
  const sections = [
    { key: "pinned", title: "Pinned", color: "moss", items: all.filter((s) => s.pinned).sort(byNew) },
    { key: "running", title: "Running", color: "fern", items: all.filter((s) => !s.pinned && s.alive).sort(byNew) },
    { key: "finished", title: "Finished", color: "mist", items: all.filter((s) => !s.pinned && !s.alive).sort(byNew) },
  ].filter((sec) => sec.items.length);

  const board = $("#board");
  let html = sections.map((sec) => `
    <section class="psection">
      <div class="psection-head static">
        <span class="dot-c c-${sec.color}"></span>${sec.title.toUpperCase()} <span class="n">${sec.items.length}</span>
        ${sec.key === "finished" ? `<button class="link-btn" data-archive-all type="button">${SVG.archive} Archive all</button>` : ""}
      </div>
      <div class="sgrid">${sec.items.map((s) => sessionCard(s)).join("")}</div>
    </section>`).join("");

  if (!all.length) {
    html += `
      <div class="board-empty">
        <h2>No sessions yet</h2>
        <p>Start one in <code>${esc(p.path)}</code></p>
        <div class="be-actions">
          <button class="btn ghost" data-new="terminal" type="button">${SVG.terminal} Terminal <kbd>1</kbd></button>
          <button class="btn ghost" data-new="claude" type="button">${SVG.claude} Claude Code <kbd>2</kbd></button>
        </div>
      </div>`;
  }

  if (archived.length) {
    html += `<div class="archived-toggle"><button class="link-btn" data-toggle-archived type="button">${SVG.archive} ${state.showArchived ? "Hide" : "View"} archived <span class="n">${archived.length}</span></button></div>`;
    if (state.showArchived) {
      html += `
        <section class="psection">
          <div class="psection-head static"><span class="dot-c c-bark"></span>ARCHIVED <span class="n">${archived.length}</span></div>
          <div class="sgrid">${archived.map((s) => sessionCard(s, { archived: true })).join("")}</div>
        </section>`;
    }
  }
  board.innerHTML = html;
}

$("#view").addEventListener("click", (e) => {
  const p = state.current && findProject(state.current);
  if (!p) return;
  const t = e.target;
  const nb = t.closest("[data-new]");
  if (nb) return launch(nb.dataset.new, p);
  if (t.closest("[data-archive-all]")) {
    Terminals.list().filter((s) => s.projectId === p.id && !s.alive && !s.pinned).forEach((s) => Terminals.archive(s.id).catch(() => {}));
    return;
  }
  if (t.closest("[data-toggle-archived]")) {
    state.showArchived = !state.showArchived;
    return renderSessions(p);
  }
  const card = t.closest(".scard");
  if (!card) return;
  const id = card.dataset.sid;
  const s = [...Terminals.list(), ...Terminals.archived(p.id)].find((x) => x.id === id);
  if (!s) return;
  const run = (promise) => Promise.resolve(promise).catch((err) => toast(err.message, true));
  if (t.closest("[data-spin]")) return run(Terminals.setPinned(id, !s.pinned));
  if (t.closest("[data-sstop]")) return run(Terminals.stop(id));
  if (t.closest("[data-sarch]")) return run(Terminals.archive(id));
  if (s.alive) return Terminals.focus(id);
  if (s.mode === "claude") return run(Terminals.resume(id));
});

$("#view").addEventListener("keydown", (e) => {
  const card = e.target.closest && e.target.closest(".scard");
  if (card && e.target === card && e.key === "Enter") card.click();
});

// keep "x minutes ago" fresh
setInterval(() => {
  const p = state.current && findProject(state.current);
  if (p) renderSessions(p);
}, 30000);

// ---------- menu ----------
const menu = $("#menu");
function showMenu(anchor, items) {
  menu.innerHTML = items.map((it, i) =>
    it === "-" ? "<hr />" : `<button type="button" data-i="${i}" class="${it.danger ? "danger" : ""}">${it.icon || ""}<span class="m-label">${esc(it.label)}</span>${it.hint ? `<kbd>${esc(it.hint)}</kbd>` : ""}</button>`
  ).join("");
  menu.hidden = false;
  const r = anchor.getBoundingClientRect();
  const h = menu.offsetHeight;
  menu.style.left = Math.min(r.left, innerWidth - menu.offsetWidth - 8) + "px";
  menu.style.top = (r.bottom + h + 8 > innerHeight ? r.top - h - 6 : r.bottom + 6) + "px";
  menu.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    menu.hidden = true;
    items[b.dataset.i].run();
  };
}
document.addEventListener("click", (e) => { if (!e.target.closest("#menu, .more, [data-menu]")) menu.hidden = true; });

// ---------- add / edit dialog ----------
const dialog = $("#project-dialog");
const form = $("#project-form");
const F = form.elements;
let editing = null;

$("#swatches").insertAdjacentHTML("beforeend", COLORS.map((c) =>
  `<label title="${c}"><input type="radio" name="color" value="${c}" /><span class="c-${c}"></span></label>`
).join(""));

function openDialog(p = null) {
  editing = p;
  $("#dlg-title").textContent = p ? "Edit project" : "Add project";
  $("#dlg-delete").hidden = !p;
  $("#group-list").innerHTML = groupNames().map((g) => `<option value="${esc(g)}"></option>`).join("");
  F.name.value = p ? p.name : "";
  F.path.value = p ? p.path : "";
  F.icon.value = p ? p.icon : "";
  F.group.value = p ? p.group || "" : state.filter !== "all" && state.filter !== "__none" ? state.filter : "";
  F.pinned.checked = p ? p.pinned : false;
  const color = p ? p.color : COLORS[state.projects.length % COLORS.length];
  form.querySelector(`input[name="color"][value="${color}"]`).checked = true;
  dialog.showModal();
  F.name.focus();
}

// Native folder picker runs on the server (browsers never expose a folder's full path)
$("#f-browse").addEventListener("click", async () => {
  const btn = $("#f-browse");
  btn.disabled = true;
  try {
    const { path } = await api("/api/pick-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ start: F.path.value.trim() }),
    });
    if (!path) return; // cancelled
    F.path.value = path;
    if (!F.name.value.trim()) F.name.value = path.replace(/\/+$/, "").split("/").pop();
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    F.path.focus();
  }
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const data = {
    name: F.name.value.trim(),
    path: F.path.value.trim(),
    icon: F.icon.value.trim(),
    group: F.group.value.trim() || null,
    color: F.color.value,
    pinned: F.pinned.checked,
  };
  if (!data.name || !data.path) return;
  let id;
  if (editing) {
    Object.assign(editing, data);
    id = editing.id;
  } else {
    id = uid();
    state.projects.push({ id, ...data });
  }
  dialog.close();
  await persist(editing ? "Project saved" : `Added ${data.name}`);
  const saved = findProject(id);
  if (saved && saved.exists === false) toast(`Saved, but the folder was not found: ${saved.path}`, true);
});
$("#dlg-cancel").addEventListener("click", () => dialog.close());
$("#dlg-delete").addEventListener("click", () => { dialog.close(); if (editing) deleteProject(editing); });

// ---------- dock + pet wiring ----------
$("#dock-toggle").addEventListener("click", () => Terminals.toggle());
$("#dock-chevron").addEventListener("click", () => Terminals.toggle());
$("#term-new").addEventListener("click", () => launch("terminal", state.current && findProject(state.current)));

// ---------- light / dark theme ----------
// html[data-theme] is set before first paint by the inline script in index.html
const setTheme = (t) => {
  document.documentElement.dataset.theme = t;
  localStorage.setItem("grove.theme", t);
  Terminals.applyTheme();
};
$("#theme-toggle").addEventListener("click", () =>
  setTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light"));
// follow the system setting until you pick one yourself
matchMedia("(prefers-color-scheme: light)").addEventListener("change", (e) => {
  if (localStorage.getItem("grove.theme")) return;
  document.documentElement.dataset.theme = e.matches ? "light" : "dark";
  Terminals.applyTheme();
});

const petBtn = $("#pet-toggle");
petBtn.classList.toggle("on", Pet.isVisible());
petBtn.addEventListener("click", () => {
  Pet.setVisible(!Pet.isVisible());
  petBtn.classList.toggle("on", Pet.isVisible());
});

Terminals.onChange((ev) => {
  Pet.update(Terminals.list());
  if (Terminals.activeSide()) Pet.seen(Terminals.activeSide());
  // "here": you are already looking at that session, so Sprig just tells you
  if (ev.type === "agent") Pet.react({ ...ev, here: !document.hidden && Terminals.activeSide() === ev.id });
  if (ev.type === "open" || ev.type === "exit") Pet.react(ev);
  if (ev.type === "agent") notifyAgent(ev);
  renderRail();
  const p = state.current && findProject(state.current);
  if (p) renderSessions(p);
  else renderHomeBody();
});

// ---------- notifications (Claude finished / needs input) ----------
// Browser Notification API: shows as a macOS notification. Skipped when you are already
// looking at that session. Permission is asked on your first click (browsers want a gesture).
if ("Notification" in window && Notification.permission === "default") {
  document.addEventListener("click", () => Notification.requestPermission(), { once: true });
}

function notifyAgent(ev) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  if (!document.hidden && Terminals.activeSide() === ev.id) return;
  const project = ev.projectId && findProject(ev.projectId);
  const title = ev.title && !/^claude code$/i.test(ev.title) ? ev.title : "Claude Code";
  const n = new Notification(ev.state === "waiting" ? `Needs input: ${title}` : `Done: ${title}`, {
    body: [project && project.name, ev.state === "waiting" ? ev.msg : "Turn finished"].filter(Boolean).join(" - "),
    tag: `grove-${ev.id}`,
  });
  n.onclick = () => {
    window.focus();
    goToSession(ev);
    n.close();
  };
}

// open the session an event is about: its project page, then the session itself
function goToSession(ev) {
  const project = ev.projectId && findProject(ev.projectId);
  const hash = project ? `#/p/${encodeURIComponent(project.id)}` : "#/";
  if (location.hash !== hash) {
    location.hash = hash;
    route(); // re-scope now (hashchange comes later), so the focus below sticks
  }
  Pet.seen(ev.id);
  Terminals.focus(ev.id);
}
Pet.onGo(goToSession);

// ---------- keyboard ----------
// Ctrl+\ toggles the terminal dock from anywhere, terminals included (capture runs before
// xterm). It takes the key from the shell, where it would send SIGQUIT.
window.addEventListener("keydown", (e) => {
  if (e.ctrlKey && !e.metaKey && !e.altKey && e.code === "Backslash") {
    if (document.querySelector("dialog[open]")) return;
    e.preventDefault();
    e.stopPropagation();
    Terminals.toggle();
  }
}, true);

document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest("input, textarea, select, dialog, .xterm")) return;
  if (e.key === "/" && !state.current) { e.preventDefault(); return $("#search")?.focus(); }
  if (state.current) {
    const action = { 1: "terminal", 2: "claude" }[e.key];
    if (action) launch(action, findProject(state.current));
  }
});

// ---------- file finder (⌘P) ----------
Files.setContext(() => ({ projects: state.projects, current: state.current }));
$("#find-btn").addEventListener("click", () => Files.open());

// ---------- git (navbar) ----------
Git.setContext({
  project: () => state.current && findProject(state.current),
});

// ---------- start ----------
(async () => {
  await Promise.all([loadProjects(), checkServer(), Terminals.ready.catch(() => {})]);
  Terminals.setProjectNames(state.projects);
  route();
  setInterval(checkServer, 10000);
})();
