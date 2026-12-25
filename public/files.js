// ⌘P: fuzzy file finder for the current project (all projects on the home page).
// Enter opens the file in an editor popup (CodeMirror 5) with Save and close.
const Files = (() => {
  const finder = document.getElementById("finder");
  const input = document.getElementById("f-input");
  const listEl = document.getElementById("f-list");
  const countEl = document.getElementById("f-count");
  const scopeEl = document.getElementById("f-scope");
  const editor = document.getElementById("editor");
  const edTitle = document.getElementById("ed-title");
  const edProject = document.getElementById("ed-project");
  const edChars = document.getElementById("ed-chars");
  const edDirty = document.getElementById("ed-dirty");
  const edSave = document.getElementById("ed-save");

  const SHOW_MAX = 200;
  const cache = new Map(); // projectId -> { files, at }
  let getContext = () => ({ projects: [], current: null });
  let items = []; // [{ project, path, name, dir }]
  let shown = [];
  let sel = 0;
  let cm = null;
  let open = null; // { project, path, mtime, saved }

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const recentKey = "grove.recentFiles";
  const recent = () => { try { return JSON.parse(localStorage.getItem(recentKey)) || []; } catch { return []; } };
  const pushRecent = (project, path) => {
    const key = `${project.id}:${path}`;
    localStorage.setItem(recentKey, JSON.stringify([key, ...recent().filter((k) => k !== key)].slice(0, 30)));
  };

  async function api(url, opts) {
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  async function filesOf(project) {
    const hit = cache.get(project.id);
    if (hit && Date.now() - hit.at < 15_000) return hit.files;
    const { files } = await api(`/api/files?project=${encodeURIComponent(project.id)}`);
    cache.set(project.id, { files, at: Date.now() });
    return files;
  }

  // ---------- fuzzy match ----------
  // Subsequence match, scored: consecutive runs, word starts and matches in the file name win.
  function score(q, text, nameStart) {
    let ti = 0, s = 0, run = 0, first = -1, last = -1;
    for (let qi = 0; qi < q.length; qi++) {
      const c = q[qi];
      let found = -1;
      while (ti < text.length) { if (text[ti] === c) { found = ti; break; } ti++; }
      if (found < 0) return -1;
      if (first < 0) first = found;
      const prev = text[found - 1];
      run = found > 0 && text[found - 1] === q[qi - 1] && run > 0 ? run + 1 : 1;
      s += 1 + run * 2;
      if (found === 0 || prev === "/" || prev === "-" || prev === "_" || prev === ".") s += 4;
      if (found >= nameStart) s += 3;
      if (last >= 0) s -= Math.min(found - last - 1, 10) * 0.6; // scattered letters rank lower
      last = found;
      ti = found + 1;
    }
    // whole query as a substring: in the file name beats in the folder path
    const name = text.slice(nameStart);
    const at = name.indexOf(q);
    if (at === 0) s += 60;
    else if (at > 0) s += 40;
    else if (text.includes(q)) s += 20;
    return s - first * 0.05 - text.length * 0.01;
  }

  function filter() {
    const q = input.value.trim().toLowerCase().replace(/\s+/g, "");
    if (!q) {
      const rank = new Map(recent().map((k, i) => [k, i]));
      shown = [...items].sort((a, b) => {
        const ra = rank.get(`${a.project.id}:${a.path}`) ?? 1e9;
        const rb = rank.get(`${b.project.id}:${b.path}`) ?? 1e9;
        return ra - rb || a.depth - b.depth || a.path.localeCompare(b.path);
      });
    } else {
      shown = [];
      for (const it of items) {
        const lower = it.lower;
        const s = score(q, lower, lower.length - it.name.length);
        if (s >= 0) shown.push({ it, s });
      }
      shown.sort((a, b) => b.s - a.s);
      shown = shown.map((x) => x.it);
    }
    const total = shown.length;
    shown = shown.slice(0, SHOW_MAX);
    sel = 0;
    countEl.textContent = `${shown.length} / ${total}`;
    render();
  }

  function render() {
    const multi = new Set(items.map((i) => i.project.id)).size > 1;
    listEl.innerHTML = shown.length
      ? shown.map((it, i) => `
        <li class="f-item ${i === sel ? "on" : ""}" data-i="${i}" role="option" aria-selected="${i === sel}">
          <span class="f-name">${esc(it.name)}</span>
          <span class="f-dir">${esc(it.dir)}</span>
          ${multi ? `<span class="f-proj">${esc(it.project.name)}</span>` : ""}
        </li>`).join("")
      : `<li class="f-none">${items.length ? "No matching files" : "No files"}</li>`;
    const on = listEl.querySelector(".on");
    if (on) on.scrollIntoView({ block: "nearest" });
  }

  function move(d) {
    if (!shown.length) return;
    sel = (sel + d + shown.length) % shown.length;
    listEl.querySelector(".on")?.classList.remove("on");
    const el = listEl.querySelector(`[data-i="${sel}"]`);
    el.classList.add("on");
    el.scrollIntoView({ block: "nearest" });
  }

  // ---------- finder ----------
  async function openFinder() {
    if (editor.open) return;
    const { projects, current } = getContext();
    const scope = (current ? projects.filter((p) => p.id === current) : projects).filter((p) => p.exists !== false);
    scopeEl.textContent = current && scope[0] ? scope[0].name : "All projects";
    if (!finder.open) finder.showModal();
    input.value = "";
    input.focus();
    if (!scope.length) {
      items = [];
      countEl.textContent = "0 / 0";
      listEl.innerHTML = `<li class="f-none">No project folders to search. Add a project first.</li>`;
      return;
    }
    listEl.innerHTML = `<li class="f-none">Loading files...</li>`;
    try {
      const lists = await Promise.all(scope.map(async (p) => (await filesOf(p)).map((path) => {
        const cut = path.lastIndexOf("/");
        return { project: p, path, name: path.slice(cut + 1), dir: cut > 0 ? path.slice(0, cut) : "", lower: path.toLowerCase(), depth: path.split("/").length };
      })));
      items = lists.flat();
      filter();
    } catch (err) {
      listEl.innerHTML = `<li class="f-none err">${esc(err.message)}</li>`;
    }
  }

  input.addEventListener("input", filter);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) { e.preventDefault(); move(-1); }
    else if (e.key === "Enter") { e.preventDefault(); if (shown[sel]) openFile(shown[sel].project, shown[sel].path); }
  });
  listEl.addEventListener("click", (e) => {
    const li = e.target.closest(".f-item");
    if (li) openFile(shown[li.dataset.i].project, shown[li.dataset.i].path);
  });
  listEl.addEventListener("mousemove", (e) => {
    const li = e.target.closest(".f-item");
    if (!li || Number(li.dataset.i) === sel) return;
    listEl.querySelector(".on")?.classList.remove("on");
    sel = Number(li.dataset.i);
    li.classList.add("on");
  });
  document.getElementById("f-close").addEventListener("click", () => finder.close());
  finder.addEventListener("click", (e) => { if (e.target === finder) finder.close(); }); // backdrop

  // ---------- editor ----------
  window.CodeMirror.modeURL = "/vendor/cm/mode/%N/%N.js";

  // CodeMirror 5 has no HCL/Terraform mode; a small one built on its simple-mode addon.
  window.CodeMirror.defineSimpleMode("hcl", {
    start: [
      { regex: /(?:#|\/\/).*/, token: "comment" },
      { regex: /\/\*/, token: "comment", next: "comment" },
      { regex: /<<-?\s*([A-Z_]+)/, token: "string" },
      { regex: /"(?:[^\\"]|\\.)*?"/, token: "string" },
      { regex: /\b(?:resource|data|variable|output|locals|module|provider|terraform|backend|required_providers|dynamic|content|for_each|count|depends_on|lifecycle)\b/, token: "keyword" },
      { regex: /\b(?:true|false|null)\b/, token: "atom" },
      { regex: /\b(?:for|in|if)\b/, token: "keyword" },
      { regex: /-?\d+(?:\.\d+)?/, token: "number" },
      { regex: /[a-zA-Z_][\w-]*(?=\s*=)/, token: "attribute" },
      { regex: /[a-zA-Z_][\w-]*(?=\s*\()/, token: "builtin" },
      { regex: /[{[(]/, indent: true },
      { regex: /[}\])]/, dedent: true },
    ],
    comment: [{ regex: /.*?\*\//, token: "comment", next: "start" }, { regex: /.*/, token: "comment" }],
    meta: { lineComment: "#", fold: "brace" },
  });

  function modeFor(name) {
    if (/\.(tf|tfvars|hcl)$/i.test(name)) return { mode: null, mime: "hcl" };
    const info = window.CodeMirror.findModeByFileName(name);
    if (!info) return { mode: null, mime: "text/plain" };
    return { mode: info.mode, mime: info.mime || info.mode };
  }

  function ensureCm() {
    if (cm) return cm;
    cm = window.CodeMirror(document.getElementById("ed-host"), {
      lineNumbers: true,
      foldGutter: true,
      gutters: ["CodeMirror-linenumbers", "CodeMirror-foldgutter"],
      indentUnit: 2,
      tabSize: 2,
      styleActiveLine: true,
      theme: "grove",
      extraKeys: {
        "Cmd-S": () => save(true),
        "Ctrl-S": () => save(true),
        "Cmd-P": () => back(),
        "Ctrl-Q": (c) => c.foldCode(c.getCursor()),
      },
    });
    cm.on("change", updateStatus);
    return cm;
  }

  function updateStatus() {
    const n = cm.getValue().length;
    edChars.textContent = `${n.toLocaleString()} chars`;
    const dirty = open && cm.getValue() !== open.saved;
    edDirty.hidden = !dirty;
    edSave.disabled = !dirty;
  }

  async function openFile(project, path) {
    try {
      const { content, mtime } = await api(`/api/file?project=${encodeURIComponent(project.id)}&path=${encodeURIComponent(path)}`);
      pushRecent(project, path);
      finder.close();
      open = { project, path, mtime, saved: content };
      edTitle.textContent = path;
      edTitle.title = path;
      edProject.textContent = project.name;
      editor.showModal();
      const c = ensureCm();
      const { mode, mime } = modeFor(path);
      c.setOption("mode", mime);
      if (mode) window.CodeMirror.autoLoadMode(c, mode);
      c.setValue(content);
      c.clearHistory();
      c.setCursor(0, 0);
      updateStatus();
      requestAnimationFrame(() => { c.refresh(); c.focus(); });
    } catch (err) {
      window.toast ? window.toast(err.message, true) : alert(err.message);
    }
  }

  async function save(andClose) {
    if (!open) return;
    const content = cm.getValue();
    if (content === open.saved) { if (andClose) closeEditor(true); return; }
    edSave.disabled = true;
    try {
      const { mtime } = await api("/api/file", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: open.project.id, path: open.path, content, mtime: open.mtime }),
      });
      open.mtime = mtime;
      open.saved = content;
      window.toast && window.toast(`Saved ${open.path}`);
      window.Git && Git.refresh();
      if (andClose) closeEditor(true); else updateStatus();
    } catch (err) {
      window.toast ? window.toast(err.message, true) : alert(err.message);
      updateStatus();
    }
  }

  async function closeEditor(force) {
    if (!force && open && cm.getValue() !== open.saved &&
        !(await ask({ title: "Discard unsaved changes?", message: `Your edits to ${open.path} will be lost.`, ok: "Discard", danger: true }))) return false;
    open = null;
    editor.close();
    return true;
  }

  async function back() {
    if (await closeEditor(false)) openFinder();
  }

  edSave.addEventListener("click", () => save(true));
  document.getElementById("ed-close").addEventListener("click", () => closeEditor(false));
  document.getElementById("ed-x").addEventListener("click", () => closeEditor(false));
  document.getElementById("ed-back").addEventListener("click", back);
  editor.addEventListener("cancel", (e) => { e.preventDefault(); closeEditor(false); }); // Esc

  // ⌘P anywhere, even while a terminal has focus (capture runs before xterm).
  // Ctrl+P is left alone: shells and Claude use it (previous history line).
  window.addEventListener("keydown", (e) => {
    if (e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "p") {
      if (editor.open) return; // the editor's own Cmd-P goes back to the finder
      e.preventDefault();
      e.stopPropagation();
      finder.open ? finder.close() : openFinder();
    }
  }, true);

  return {
    open: openFinder,
    openFile,
    invalidate: (projectId) => cache.delete(projectId),
    setContext: (fn) => { getContext = fn; },
  };
})();
