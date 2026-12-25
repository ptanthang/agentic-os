// Navbar git controls for the current project: branch dropdown (search, switch,
// create a new branch from the typed name) and a changes popover (click a file to edit it).
const Git = (() => {
  const bar = document.getElementById("git-bar");
  const branchBtn = document.getElementById("git-branch");
  const branchName = document.getElementById("git-branch-name");
  const changesBtn = document.getElementById("git-changes");
  const changesN = document.getElementById("git-changes-n");
  const pop = document.getElementById("git-pop");

  let ctx = { project: () => null };
  let state = null; // last /api/git answer for the current project
  let projectId = null;
  let openKind = null; // "branch" | "changes"
  let sel = 0;
  let timer = null;

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const BRANCH_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="5.5" r="2.2" /><circle cx="6" cy="18.5" r="2.2" /><circle cx="17.5" cy="7.5" r="2.2" /><path d="M6 7.7v8.6M17.5 9.7c0 4-5.5 3.3-10.3 7" /></svg>';
  const say = (msg, err) => (window.toast ? window.toast(msg, err) : alert(msg));

  async function api(url, body) {
    const res = await fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  // ---------- state ----------
  async function refresh() {
    const p = ctx.project();
    if (!p || p.exists === false) { state = null; return render(); }
    const id = p.id;
    try {
      const s = await api(`/api/git?project=${encodeURIComponent(id)}`);
      if (projectId !== id) return; // switched project meanwhile
      state = s;
    } catch {
      state = null;
    }
    render();
  }

  function render() {
    const p = ctx.project();
    bar.hidden = !state || !state.repo;
    if (bar.hidden) return closePop();
    const name = state.branch || `detached @ ${state.head}`;
    branchName.textContent = name;
    branchBtn.title = `${p.path} · ${state.branch ? "branch " + state.branch : "detached HEAD " + state.head}`;
    changesN.textContent = `${state.total} ${state.total === 1 ? "Change" : "Changes"}`;
    changesBtn.classList.toggle("clean", state.total === 0);
    if (openKind === "branch") renderBranchList();
    if (openKind === "changes") renderChanges();
  }

  function setProject(id) {
    if (id === projectId) return;
    projectId = id;
    state = null;
    closePop();
    bar.hidden = true;
    clearInterval(timer);
    if (id) {
      refresh();
      timer = setInterval(() => document.visibilityState === "visible" && !openKind && refresh(), 8000);
    }
  }

  // ---------- popover ----------
  function placePop(anchor) {
    const r = anchor.getBoundingClientRect();
    pop.style.top = `${r.bottom + 8}px`;
    pop.style.left = `${Math.max(12, Math.min(r.left, window.innerWidth - pop.offsetWidth - 12))}px`;
  }

  function closePop() {
    openKind = null;
    pop.hidden = true;
    branchBtn.classList.remove("open");
    changesBtn.classList.remove("open");
  }

  function openBranch() {
    if (openKind === "branch") return closePop();
    openKind = "branch";
    changesBtn.classList.remove("open");
    branchBtn.classList.add("open");
    pop.className = "git-pop branch";
    pop.innerHTML = `
      <div class="gp-search"><input id="gp-q" type="text" placeholder="Search branches or type a new name..." autocomplete="off" spellcheck="false" /></div>
      <ul class="gp-list" id="gp-list" role="listbox"></ul>
      <div class="gp-foot"><button class="gp-item" id="gp-new" type="button"><span class="gp-plus">+</span><span>New branch</span><em id="gp-new-hint"></em></button></div>`;
    pop.hidden = false;
    const q = pop.querySelector("#gp-q");
    q.addEventListener("input", () => { sel = 0; renderBranchList(); });
    q.addEventListener("keydown", onBranchKey);
    pop.querySelector("#gp-new").addEventListener("click", newBranch);
    sel = 0;
    renderBranchList();
    placePop(branchBtn);
    q.focus();
    refresh();
  }

  // rows: branches matching the typed text
  function branchRows() {
    const q = (pop.querySelector("#gp-q")?.value || "").trim();
    const lower = q.toLowerCase();
    const rows = state.branches.filter((b) => b.toLowerCase().includes(lower)).map((b) => ({ kind: "branch", name: b }));
    return rows;
  }

  function renderBranchList() {
    const list = pop.querySelector("#gp-list");
    if (!list || !state) return;
    const rows = branchRows();
    const q0 = (pop.querySelector("#gp-q")?.value || "").trim();
    sel = Math.min(sel, Math.max(0, rows.length - 1));
    list.innerHTML = rows.length ? rows.map((r, i) => `
      <li class="gp-item ${r.kind} ${r.name === state.branch && r.kind === "branch" ? "current" : ""} ${i === sel ? "on" : ""}" data-i="${i}" role="option">
        ${r.kind === "create" ? '<span class="gp-plus">+</span>' : BRANCH_SVG}
        <span>${r.kind === "create" ? `Create branch <b>${esc(r.name)}</b>` : esc(r.name)}</span>
        ${r.name === state.branch && r.kind === "branch" ? "<em>current</em>" : ""}
      </li>`).join("") : `<li class="gp-none">${q0 ? "No matching branch. Enter creates it." : "No branches"}</li>`;
    list.onclick = (e) => {
      const li = e.target.closest(".gp-item");
      if (li) pickBranch(rows[li.dataset.i]);
    };
    const q = (pop.querySelector("#gp-q")?.value || "").trim();
    const hint = pop.querySelector("#gp-new-hint");
    if (hint) hint.textContent = q ? (state.branches.includes(q) ? "already exists" : `from ${state.branch || state.head}`) : "type a name above";
    list.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  }

  function onBranchKey(e) {
    const rows = branchRows();
    if (e.key === "ArrowDown") { e.preventDefault(); sel = (sel + 1) % Math.max(rows.length, 1); renderBranchList(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); sel = (sel - 1 + rows.length) % Math.max(rows.length, 1); renderBranchList(); }
    else if (e.key === "Enter") { e.preventDefault(); rows[sel] ? pickBranch(rows[sel]) : newBranch(); }
    else if (e.key === "Escape") { e.preventDefault(); closePop(); }
  }

  async function pickBranch(row) {
    if (!row) return;
    if (row.kind === "branch" && row.name === state.branch) return closePop();
    try {
      state = await api("/api/git/switch", { project: projectId, branch: row.name, create: row.kind === "create" });
      closePop();
      render();
      window.Files && Files.invalidate(projectId);
      say(row.kind === "create" ? `Created and switched to ${row.name}` : `Switched to ${row.name}`);
    } catch (err) {
      say(err.message, true);
    }
  }

  // create a branch from the typed name (off the current one) and switch to it
  function newBranch() {
    const q = pop.querySelector("#gp-q");
    const name = q.value.trim();
    if (!name) { q.placeholder = "New branch name, then Enter..."; return q.focus(); }
    if (state.branches.includes(name)) return say(`Branch ${name} already exists`, true);
    pickBranch({ kind: "create", name });
  }

  // ---------- changes ----------
  const STATUS = { M: ["modified", "M"], A: ["added", "A"], D: ["deleted", "D"], R: ["renamed", "R"], C: ["copied", "C"], U: ["conflict", "!"], "??": ["untracked", "U"] };
  function statusOf(s) {
    if (s === "??") return STATUS["??"];
    const k = s.replace(/\s/g, "")[0];
    return STATUS[k] || ["modified", k || "M"];
  }

  function openChanges() {
    if (openKind === "changes") return closePop();
    openKind = "changes";
    branchBtn.classList.remove("open");
    changesBtn.classList.add("open");
    pop.className = "git-pop changes";
    pop.hidden = false;
    renderChanges();
    placePop(changesBtn);
    refresh();
  }

  function renderChanges() {
    if (!state) return;
    const rows = state.changes;
    pop.innerHTML = `
      <div class="gp-title">${state.total ? `${state.total} changed ${state.total === 1 ? "file" : "files"}` : "Working tree clean"} <em>on ${esc(state.branch || state.head)}</em></div>
      ${rows.length ? `<ul class="gp-list">${rows.map((c, i) => {
        const [cls, letter] = statusOf(c.status);
        const cut = c.file.lastIndexOf("/");
        const canOpen = c.path && cls !== "deleted";
        return `<li class="gp-item change ${canOpen ? "" : "muted"}" data-i="${i}" title="${esc(c.file)}${canOpen ? "" : cls === "deleted" ? " (deleted)" : " (outside this project folder)"}">
          <span class="gp-st ${cls}">${letter}</span>
          <span class="gp-file">${esc(c.file.slice(cut + 1))}</span>
          <span class="gp-dir">${esc(cut > 0 ? c.file.slice(0, cut) : "")}</span>
        </li>`;
      }).join("")}</ul>` : ""}
      ${state.total > rows.length ? `<div class="gp-more">+ ${state.total - rows.length} more</div>` : ""}`;
    pop.querySelector(".gp-list")?.addEventListener("click", (e) => {
      const li = e.target.closest(".gp-item");
      if (!li || li.classList.contains("muted")) return;
      const c = rows[li.dataset.i];
      closePop();
      Files.openFile(ctx.project(), c.path);
    });
  }

  branchBtn.addEventListener("click", openBranch);
  changesBtn.addEventListener("click", openChanges);
  document.addEventListener("pointerdown", (e) => {
    if (openKind && !pop.contains(e.target) && !bar.contains(e.target)) closePop();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && openKind) closePop(); });
  window.addEventListener("resize", closePop);
  window.addEventListener("focus", () => projectId && refresh());

  return {
    setProject,
    refresh,
    setContext: (c) => { ctx = { ...ctx, ...c }; },
  };
})();
