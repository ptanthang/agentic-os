// Terminals: sessions live on the server (they survive reloads); this module shows them.
// Shell sessions appear in the bottom dock (one tab each).
// Claude Code sessions appear in the resizable right-side panel (one shown at a time).
// A terminal view is created and attached only when a session is opened.
const Terminals = (() => {
  const app = document.querySelector(".app");
  const dock = document.getElementById("dock");
  const tabsEl = document.getElementById("term-tabs");
  const bodyEl = document.getElementById("term-body");
  const emptyEl = document.getElementById("dock-empty");
  const countEl = document.getElementById("dock-count");
  const dockHandle = document.getElementById("dock-handle");

  const side = document.getElementById("side");
  const sideBody = document.getElementById("side-body");
  const sideHandle = document.getElementById("side-handle");
  const sideTitle = document.getElementById("side-title");
  const sideSub = document.getElementById("side-sub");

  const DARK = {
    background: "#1b1e1c",
    foreground: "#f3ecdc",
    cursor: "#a8bf98",
    cursorAccent: "#1b1e1c",
    selectionBackground: "rgba(168, 191, 152, 0.3)",
    black: "#2c312d",
    red: "#d58a6f",
    green: "#a8bf98",
    yellow: "#e3c98a",
    blue: "#8fb3b0",
    magenta: "#c9a3b5",
    cyan: "#9fc7b8",
    white: "#e6dfcd",
    brightBlack: "#666c67",
    brightRed: "#e8a287",
    brightGreen: "#c2d9b1",
    brightYellow: "#f0dca5",
    brightBlue: "#aacdca",
    brightMagenta: "#ddbccb",
    brightCyan: "#bcdccf",
    brightWhite: "#fbf6ea",
  };
  const LIGHT = {
    background: "#fbf9f4",
    foreground: "#1f2621",
    cursor: "#4c6e3f",
    cursorAccent: "#fbf9f4",
    selectionBackground: "rgba(76, 110, 63, 0.22)",
    black: "#2c312d",
    red: "#b4552f",
    green: "#4f7a3a",
    yellow: "#8f6a12",
    blue: "#2f6a8a",
    magenta: "#8e4f72",
    cyan: "#2f7268",
    white: "#8a8f85",
    brightBlack: "#5b6259",
    brightRed: "#c4643c",
    brightGreen: "#5f8a48",
    brightYellow: "#a87b12",
    brightBlue: "#3f7ea0",
    brightMagenta: "#a35f86",
    brightCyan: "#3c857a",
    brightWhite: "#3b443d",
  };
  const theme = () => (document.documentElement.dataset.theme === "light" ? LIGHT : DARK);

  const records = new Map(); // id -> session record from the server
  const views = new Map(); // id -> { tab, pane, term, fit, ws } for sessions shown here
  const projectNames = new Map(); // projectId -> name, for the panel header
  const listeners = new Set();
  let activeDock = null; // shell shown in the dock
  let activeSide = null; // claude session shown in the side panel

  const inSide = (r) => r.mode === "claude";
  // Scope: each page shows only its own sessions (dock tabs, side panel).
  // Inside a project: that project's sessions. Home: only sessions not tied to a project.
  let scope = null;
  const inScope = (r) => !!r && (r.projectId || null) === scope;
  const lastSide = new Map(); // scope -> claude session that was open there when you left
  const running = (r) => r.status === "running";

  // xterm measures glyph size on open, so wait until the Nerd Font is loaded.
  const FONT = '"Grove Nerd", "JetBrainsMono Nerd Font", monospace';
  const fontReady = document.fonts.load('13px "Grove Nerd"').catch(() => {});

  // WebGL draws powerline and box glyphs itself, so they fill the cell exactly.
  // Falls back to the default DOM renderer if WebGL is unavailable.
  function useWebgl(term) {
    if (!window.WebglAddon) return;
    try {
      const gl = new window.WebglAddon.WebglAddon();
      gl.onContextLoss(() => gl.dispose());
      term.loadAddon(gl);
    } catch (err) {
      console.warn("WebGL renderer unavailable, using DOM renderer", err);
    }
  }

  async function api(url, method = "GET", body) {
    const res = await fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function emit(event) {
    const shells = [...records.values()].filter((r) => !inSide(r) && running(r) && inScope(r));
    countEl.textContent = shells.length;
    emptyEl.hidden = shells.length > 0;
    emptyEl.firstChild.textContent = scope ? "No terminals in this project yet. Press " : "No terminals on this page. Project terminals stay in their project. Press ";
    renderSideHead();
    listeners.forEach((fn) => fn(event));
  }

  const toPublic = (r) => ({
    id: r.id, projectId: r.projectId, mode: r.mode, alive: running(r), title: r.title,
    pinned: r.pinned, archived: r.archived, createdAt: r.createdAt, endedAt: r.endedAt,
    agent: running(r) ? r.agent || null : null, agentMsg: r.agentMsg || null,
  });
  const list = () => [...records.values()].filter((r) => !r.archived).map(toPublic);
  const archivedFor = (projectId) =>
    [...records.values()].filter((r) => r.archived && r.projectId === projectId).map(toPublic).sort((a, b) => b.createdAt - a.createdAt);

  // ---------- sync with the server ----------
  let lastSig = "";
  async function sync() {
    const { sessions } = await api("/api/sessions");
    // nothing changed since the last poll: skip the board/rail re-render
    const sig = JSON.stringify(sessions);
    if (sig === lastSig) return;
    lastSig = sig;
    const seen = new Set();
    for (const r of sessions) {
      seen.add(r.id);
      const prev = records.get(r.id);
      records.set(r.id, r);
      if (prev && running(prev) && !running(r)) {
        removeView(r.id);
        emit({ type: "exit", id: r.id, mode: r.mode, projectId: r.projectId });
      }
      // Claude hook state changed (working -> waiting / done): tell the page
      if (prev && running(r) && r.agent !== prev.agent && (r.agent === "waiting" || r.agent === "done")) {
        emit({ type: "agent", id: r.id, state: r.agent, msg: r.agentMsg, title: r.title, projectId: r.projectId });
      }
      if (!inSide(r) && running(r)) ensureTab(r.id);
      const v = views.get(r.id);
      if (v && v.label) v.label.textContent = r.title;
    }
    for (const id of [...records.keys()]) {
      if (!seen.has(id)) { removeView(id); records.delete(id); }
    }
    emit({ type: "sync" });
  }

  // ---------- dock (shells) ----------
  const dockOpen = () => dock.classList.contains("open");
  function setDockOpen(open) {
    dock.classList.toggle("open", open);
    if (open && app.classList.contains("dock-right")) reclamp();
    if (open) requestAnimationFrame(refit);
  }

  function ensureTab(id) {
    const r = records.get(id);
    const v = views.get(id) || {};
    if (v.tab) return v;
    const tab = document.createElement("button");
    tab.className = "term-tab shell";
    tab.type = "button";
    tab.setAttribute("role", "tab");
    const ico = document.createElement("span");
    ico.className = "t-ico";
    ico.textContent = "❯";
    const label = document.createElement("span");
    label.className = "t-label";
    label.textContent = r.title;
    const close = document.createElement("span");
    close.className = "term-close";
    close.textContent = "×";
    close.title = "Close (ends the shell)";
    tab.append(ico, label, close);
    tab.addEventListener("click", (e) => (e.target === close ? kill(id) : focus(id)));
    tab.hidden = !inScope(r);
    tabsEl.appendChild(tab);
    Object.assign(v, { tab, label });
    views.set(id, v);
    return v;
  }

  // ---------- side panel (claude) ----------
  const sideOpen = () => !side.hidden;
  function setSideOpen(open) {
    side.hidden = !open;
    if (!open) app.classList.remove("side-max");
    if (open) reclamp();
    if (open) requestAnimationFrame(refit);
    listeners.forEach((fn) => fn({ type: "panel" }));
  }

  function renderSideHead() {
    const r = records.get(activeSide);
    if (!r) return;
    sideTitle.textContent = r.title;
    sideSub.classList.toggle("ended", !running(r));
    const project = projectNames.get(r.projectId);
    sideSub.lastElementChild.textContent = `${running(r) ? "Running" : "Ended"}${project ? " · " + project : ""}`;
  }

  // ---------- terminal views ----------
  function ensureTerm(id) {
    const r = records.get(id);
    const v = inSide(r) ? views.get(id) || {} : ensureTab(id);
    if (v.term) return v;

    // pane = framed box with padding; host = unpadded box xterm fills exactly
    const pane = document.createElement("div");
    pane.className = "term-pane";
    pane.hidden = true;
    const host = document.createElement("div");
    host.className = "term-host";
    pane.appendChild(host);
    (inSide(r) ? sideBody : bodyEl).appendChild(pane);

    const term = new window.Terminal({
      fontFamily: FONT,
      fontSize: 13,
      lineHeight: 1, // >1 leaves gaps between powerline / box-drawing rows
      cursorBlink: true,
      customGlyphs: true,
      macOptionIsMeta: true, // Option+B/F/D etc. send Meta, like Esc-prefixed keys
      theme: theme(),
    });
    const fit = new window.FitAddon.FitAddon();
    term.loadAddon(fit);
    Object.assign(v, { pane, term, fit, opened: false });
    views.set(id, v);

    const send = (data) => v.ws && v.ws.readyState === WebSocket.OPEN && v.ws.send(JSON.stringify({ type: "input", data }));
    term.onData(send);
    // xterm sends a plain CR for Shift+Enter; Claude Code reads ESC+CR as "insert newline"
    if (r.mode === "claude") {
      term.attachCustomKeyEventHandler((e) => {
        if (e.key !== "Enter" || !e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
        if (e.type === "keydown") send("\x1b\r");
        return false;
      });
    }
    term.onTitleChange((t) => {
      if (inSide(r)) t = t.replace(/^[^\p{L}\p{N}]+/u, ""); // Claude adds its own ✻/spinner glyph
      const rec = records.get(id);
      if (!t || !rec || t === rec.title) return;
      rec.title = t.slice(0, 120);
      if (v.label) v.label.textContent = rec.title;
      emit({ type: "change", id });
    });

    fontReady.then(() => {
      if (views.get(id) !== v || v.term !== term) return; // released meanwhile
      term.open(host);
      useWebgl(term);
      v.opened = true;
      fitOne(v);
      connect(id);
    });
    return v;
  }

  function connect(id) {
    const v = views.get(id);
    if (!v) return;
    v.term.reset(); // the server replays recent output on attach
    const qs = new URLSearchParams({ id, cols: v.term.cols, rows: v.term.rows });
    const ws = new WebSocket(`ws://${location.host}/pty?${qs}`);
    v.ws = ws;
    ws.onopen = () => { v.offline = false; sendResize(v); };
    ws.onmessage = (e) => v.term.write(e.data);
    ws.onclose = () => {
      if (views.get(id) !== v || v.ws !== ws) return; // replaced or closed by us
      // Ended on the server, or the server went away: sync decides which.
      sync()
        .then(() => {
          const r = records.get(id);
          if (r && running(r) && views.get(id) === v) setTimeout(() => connect(id), 800);
        })
        .catch(() => {
          if (!v.offline) v.term.write("\r\n\x1b[2m[server offline, reconnecting...]\x1b[0m\r\n");
          v.offline = true;
          setTimeout(() => views.get(id) === v && connect(id), 3000);
        });
    };
  }

  function sendResize(v) {
    if (v.ws && v.ws.readyState === WebSocket.OPEN) {
      v.ws.send(JSON.stringify({ type: "resize", cols: v.term.cols, rows: v.term.rows }));
    }
  }

  function fitOne(v) {
    if (v && v.opened && !v.pane.hidden) {
      v.fit.fit();
      sendResize(v);
    }
  }

  function refit() {
    if (dockOpen()) fitOne(views.get(activeDock));
    if (sideOpen()) fitOne(views.get(activeSide));
  }

  function focus(id, { reveal = true } = {}) {
    const r = records.get(id);
    if (!r || !running(r) || !inScope(r)) return;
    const v = ensureTerm(id);
    const side_ = inSide(r);
    if (side_) activeSide = id;
    else activeDock = id;
    v.used = performance.now();
    for (const [vid, x] of views) {
      const xr = records.get(vid);
      if (!xr || inSide(xr) !== side_) continue;
      const on = vid === id;
      if (x.pane) x.pane.hidden = !on;
      if (x.tab) {
        x.tab.classList.toggle("active", on);
        x.tab.setAttribute("aria-selected", on);
      }
    }
    if (side_) {
      setSideOpen(true);
      renderSideHead();
    } else if (reveal) {
      setDockOpen(true);
      v.tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    requestAnimationFrame(() => { fitOne(v); if (reveal) v.term.focus(); });
    trimViews();
    listeners.forEach((fn) => fn({ type: "focus", id }));
  }

  // Each opened terminal holds a WebGL context; Chrome allows ~16 before it drops some
  // (they then fall back to the slow DOM renderer). Keep only a few views alive and
  // re-create the rest on demand; the server replays their output on reattach.
  const MAX_VIEWS = 6;
  function releaseView(id) {
    const v = views.get(id);
    if (!v || !v.term) return;
    if (v.ws) { const ws = v.ws; v.ws = null; ws.close(); }
    v.term.dispose();
    v.pane.remove();
    if (v.tab) { delete v.pane; delete v.term; delete v.fit; v.opened = false; }
    else views.delete(id); // claude views have no tab to keep
  }
  function trimViews() {
    const live = [...views.entries()].filter(([, v]) => v.term && !v.pinnedView);
    if (live.length <= MAX_VIEWS) return;
    live
      .filter(([id]) => id !== activeDock && id !== activeSide)
      .sort((a, b) => (a[1].used || 0) - (b[1].used || 0))
      .slice(0, live.length - MAX_VIEWS)
      .forEach(([id]) => releaseView(id));
  }

  function removeView(id) {
    const v = views.get(id);
    const r = records.get(id);
    if (!v) return;
    views.delete(id);
    if (v.ws) { const ws = v.ws; v.ws = null; ws.close(); }
    if (v.term) v.term.dispose();
    if (v.tab) v.tab.remove();
    if (v.pane) v.pane.remove();
    const side_ = r ? inSide(r) : false;
    if ((side_ ? activeSide : activeDock) !== id) return;
    const next = [...views.keys()].filter((k) => {
      const kr = records.get(k);
      return kr && inSide(kr) === side_ && running(kr) && inScope(kr);
    }).pop();
    if (side_) activeSide = null;
    else activeDock = null;
    if (next) return focus(next);
    if (side_) setSideOpen(false);
    else setDockOpen(false);
  }

  // ---------- actions ----------
  const size = () => ({ cols: 100, rows: 30 });

  async function open({ cwd = "", mode = "shell", project = null } = {}) {
    if (project) projectNames.set(project.id, project.name);
    const { session } = await api("/api/sessions", "POST", {
      mode, cwd, projectId: project ? project.id : null, title: project ? project.name : "shell", ...size(),
    });
    records.set(session.id, session);
    focus(session.id);
    emit({ type: "open", id: session.id, mode, projectId: session.projectId });
    return session.id;
  }

  async function resume(id) {
    const { session } = await api(`/api/sessions/${id}/resume`, "POST", size());
    records.set(id, session);
    focus(id);
    emit({ type: "open", id, mode: session.mode, projectId: session.projectId });
  }

  // End the session; it then shows under Finished.
  async function stop(id) {
    await api(`/api/sessions/${id}/stop`, "POST", {});
    setTimeout(() => sync().catch(() => {}), 300);
  }

  // Close a shell for good (dock tab ×).
  async function kill(id) {
    const r = records.get(id);
    await api(`/api/sessions/${id}`, "DELETE", {});
    removeView(id);
    records.delete(id);
    if (r) emit({ type: "close", id, mode: r.mode, projectId: r.projectId });
  }

  async function patch(id, fields) {
    const { session } = await api(`/api/sessions/${id}`, "PATCH", fields);
    records.set(id, session);
    emit({ type: "change", id });
  }
  const setPinned = (id, pinned) => patch(id, { pinned });
  const archive = (id) => patch(id, { archived: true });

  // ---------- resizing ----------
  function dragResize(handle, onMove, onDone) {
    handle.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const start = { x: e.clientX, y: e.clientY };
      const move = (ev) => onMove(ev.clientX - start.x, ev.clientY - start.y);
      if (onMove.begin) onMove.begin();
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", () => {
        handle.removeEventListener("pointermove", move);
        onDone();
      }, { once: true });
    });
  }

  // ---------- dock position: bottom (default) or right ----------
  // On the right the dock is a full-height column beside the Claude panel; its left edge
  // resizes it. Narrow windows always use the bottom layout.
  const posBtn = document.getElementById("dock-pos");
  const posMark = document.getElementById("dock-pos-mark");
  let dockPos = localStorage.getItem("grove.dockPos") === "right" ? "right" : "bottom";
  const isRight = () => dockPos === "right" && window.innerWidth > 720;

  // widths: the board keeps at least BOARD_MIN px next to the rail and any open panels
  const RAIL = 68, BOARD_MIN = 360, PANEL_MIN = 320;
  let sideW = Number(localStorage.getItem("grove.sideW")) || Math.round(window.innerWidth * 0.45);
  let dockW = Number(localStorage.getItem("grove.dockW")) || 520;
  const fitWidth = (w, other) => Math.max(PANEL_MIN, Math.min(window.innerWidth - RAIL - BOARD_MIN - other, w));
  const clampSide = (w) => fitWidth(w, isRight() && dockOpen() ? dockW : 0);
  // a maximized side panel has no board beside it and takes whatever the dock leaves
  const sideMax = () => app.classList.contains("side-max");
  const clampDock = (w) => sideOpen() && sideMax()
    ? Math.max(PANEL_MIN, Math.min(window.innerWidth - RAIL - PANEL_MIN, w))
    : fitWidth(w, sideOpen() ? sideW : 0);
  const applyWidths = () => {
    app.style.setProperty("--side-w", sideW + "px");
    app.style.setProperty("--dock-w", dockW + "px");
  };
  // re-fit both panels after something opened, closed, moved or the window resized
  function reclamp() {
    dockW = clampDock(dockW);
    sideW = clampSide(sideW);
    applyWidths();
  }

  function applyDockPos() {
    const right = isRight();
    app.classList.toggle("dock-right", right);
    const label = right ? "Move terminals to the bottom" : "Move terminals to the right";
    posBtn.title = label;
    posBtn.setAttribute("aria-label", label);
    posMark.setAttribute("d", right ? "M3 14h18" : "M15 4v16");
    reclamp();
    requestAnimationFrame(refit);
    listeners.forEach((fn) => fn({ type: "panel" }));
  }
  posBtn.addEventListener("click", () => {
    dockPos = dockPos === "right" ? "bottom" : "right";
    localStorage.setItem("grove.dockPos", dockPos);
    applyDockPos();
  });

  // dock edge: the top edge at the bottom (height), the left edge on the right (width)
  let dockH = Number(localStorage.getItem("grove.dockH")) || 340;
  const applyDockH = () => dock.style.setProperty("--dock-h", dockH + "px");
  applyDockH();
  let dockStart = 0, dockSideStart = 0;
  const moveDock = (dx, dy) => {
    if (isRight()) {
      if (sideOpen() && !sideMax()) {
        // the dock's left edge is shared with the Claude panel: trade width with it first,
        // then take from the board once the panel is at its minimum
        dockW = Math.max(PANEL_MIN, Math.min(window.innerWidth - RAIL - BOARD_MIN - PANEL_MIN, dockStart - dx));
        sideW = Math.max(PANEL_MIN, dockSideStart + dockStart - dockW);
      } else {
        dockW = clampDock(dockStart - dx);
      }
      applyWidths();
    } else {
      dockH = Math.min(window.innerHeight - 200, Math.max(160, dockStart - dy));
      applyDockH();
    }
  };
  moveDock.begin = () => {
    dockStart = isRight() ? dockW : dockH;
    dockSideStart = sideW;
    if (isRight()) { document.body.classList.add("resizing-x"); dock.classList.add("resizing"); }
  };
  dragResize(dockHandle, moveDock, () => {
    document.body.classList.remove("resizing-x");
    dock.classList.remove("resizing");
    localStorage.setItem(isRight() ? "grove.dockW" : "grove.dockH", isRight() ? dockW : dockH);
    if (isRight()) localStorage.setItem("grove.sideW", sideW);
    refit();
  });

  // side panel: drag the left edge
  let sideStart = sideW;
  const moveSide = (dx) => {
    sideW = clampSide(sideStart - dx);
    applyWidths();
  };
  moveSide.begin = () => {
    sideStart = sideW;
    document.body.classList.add("resizing-x");
    side.classList.add("resizing");
  };
  dragResize(sideHandle, moveSide, () => {
    document.body.classList.remove("resizing-x");
    side.classList.remove("resizing");
    localStorage.setItem("grove.sideW", sideW);
    refit();
  });
  window.addEventListener("resize", () => {
    if (app.classList.contains("dock-right") !== isRight()) applyDockPos();
    else reclamp();
  });
  applyDockPos();

  // side panel buttons
  document.getElementById("side-close").addEventListener("click", () => setSideOpen(false));
  document.getElementById("side-stop").addEventListener("click", () => activeSide && stop(activeSide));
  const maxBtn = document.getElementById("side-max");
  maxBtn.addEventListener("click", () => {
    const on = app.classList.toggle("side-max");
    maxBtn.title = on ? "Restore" : "Maximize";
    reclamp(); // restoring brings the board back: fit both panels beside it again
    requestAnimationFrame(refit);
  });

  const ro = new ResizeObserver(refit);
  ro.observe(bodyEl);
  ro.observe(sideBody);

  // pick up sessions that ended or changed while not attached
  setInterval(() => sync().catch(() => {}), 3000);

  function setScope(projectId) {
    projectId = projectId || null;
    if (projectId === scope) return;
    const prev = scope;
    // remember the Claude session open here, to bring it back when you return
    if (sideOpen() && activeSide) lastSide.set(prev, activeSide);
    else lastSide.delete(prev);
    scope = projectId;

    for (const [id, v] of views) if (v.tab) v.tab.hidden = !inScope(records.get(id));
    // views of other projects are hidden now: free their terminals (WebGL, scrollback)
    for (const id of [...views.keys()]) {
      if (!inScope(records.get(id)) && id !== lastSide.get(prev)) releaseView(id);
    }

    // dock: keep the shell if it belongs here, else switch to one that does (or none)
    if (!inScope(records.get(activeDock))) {
      const cur = views.get(activeDock);
      if (cur && cur.pane) cur.pane.hidden = true;
      if (cur && cur.tab) cur.tab.classList.remove("active");
      activeDock = null;
      const next = [...views.keys()].filter((k) => {
        const r = records.get(k);
        return r && !inSide(r) && running(r) && inScope(r);
      }).pop();
      if (next) focus(next, { reveal: false });
    }

    // side panel: hide another project's Claude session; restore this project's last one
    if (sideOpen() && !inScope(records.get(activeSide))) setSideOpen(false);
    const back = lastSide.get(scope);
    const br = records.get(back);
    if (!sideOpen() && br && running(br) && inScope(br)) focus(back);
    emit({ type: "scope" });
  }

  return {
    ready: sync(),
    setScope,
    open, resume, stop, kill, focus, list, setPinned, archive,
    archived: archivedFor,
    setProjectNames: (projects) => projects.forEach((p) => projectNames.set(p.id, p.name)),
    activeSide: () => (sideOpen() ? activeSide : null),
    // open: show and focus the current shell; close: hand focus back to the page
    toggle: () => {
      const open = !dockOpen();
      setDockOpen(open);
      const v = views.get(activeDock);
      if (open && v && v.term) requestAnimationFrame(() => v.term.focus());
      if (!open && dock.contains(document.activeElement)) document.activeElement.blur();
    },
    onChange: (fn) => listeners.add(fn),
    // re-read the page theme (html[data-theme]) and repaint every open terminal
    applyTheme: () => { for (const v of views.values()) if (v.term) v.term.options.theme = theme(); },
  };
})();
