// Sprig: a little moss sprite who lives on the terminal dock.
// States: idle (wanders, blinks), work (a Claude session is running),
// happy (a session just started / you clicked), sleep (nothing running for a while).
const Pet = (() => {
  const el = document.getElementById("pet");
  const SLEEP_AFTER = 2 * 60 * 1000;
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  el.innerHTML = `
    <div class="pet-sprite">
      <svg viewBox="0 0 64 64" aria-hidden="true">
        <ellipse cx="32" cy="60" rx="15" ry="2.6" fill="rgba(0,0,0,0.35)" />
        <g class="p-body">
          <ellipse cx="23" cy="56" rx="5" ry="3" fill="#6d8c5e" />
          <ellipse cx="41" cy="56" rx="5" ry="3" fill="#6d8c5e" />
          <g class="p-sprout">
            <path d="M32 25 Q32 17 30 12" stroke="#6d8c5e" stroke-width="2.2" fill="none" stroke-linecap="round" />
            <path d="M30 13 C24 7 18 11 21 15 C24 17 28 16 30 13Z" fill="#b5d49b" />
            <path d="M31 14 C36 6 43 9 41 14 C38 17 34 17 31 14Z" fill="#9cc283" />
          </g>
          <ellipse cx="32" cy="40" rx="20" ry="17" fill="#8fb07c" />
          <ellipse cx="26" cy="30" rx="7" ry="3.5" fill="#a7c695" opacity="0.7" />
          <ellipse cx="32" cy="46" rx="12" ry="8.5" fill="#efe6d2" opacity="0.92" />
          <g class="p-eyes">
            <circle cx="25" cy="37" r="2.7" fill="#1f2b24" />
            <circle cx="39" cy="37" r="2.7" fill="#1f2b24" />
            <circle cx="26" cy="36" r="0.9" fill="#fff" />
            <circle cx="40" cy="36" r="0.9" fill="#fff" />
          </g>
          <g class="p-eyes-closed" stroke="#1f2b24" stroke-width="1.8" fill="none" stroke-linecap="round">
            <path d="M22 37.5 q3 2.2 6 0" /><path d="M36 37.5 q3 2.2 6 0" />
          </g>
          <g class="p-eyes-happy" stroke="#1f2b24" stroke-width="1.9" fill="none" stroke-linecap="round">
            <path d="M22 38.5 q3 -4 6 0" /><path d="M36 38.5 q3 -4 6 0" />
          </g>
          <ellipse cx="19.5" cy="42" rx="3" ry="1.8" fill="#d58a6f" opacity="0.55" />
          <ellipse cx="44.5" cy="42" rx="3" ry="1.8" fill="#d58a6f" opacity="0.55" />
          <path d="M30 42 q2 2 4 0" stroke="#1f2b24" stroke-width="1.5" fill="none" stroke-linecap="round" />
          <g class="p-sparkles" fill="#f4e7a1">
            <path d="M52 22 l1.2 3 3 1.2 -3 1.2 -1.2 3 -1.2 -3 -3 -1.2 3 -1.2Z" />
            <path d="M10 26 l0.8 2 2 0.8 -2 0.8 -0.8 2 -0.8 -2 -2 -0.8 2 -0.8Z" />
          </g>
        </g>
        <g class="p-zz"><text x="46" y="20" font-size="9">z</text><text x="52" y="12" font-size="7">z</text></g>
      </svg>
    </div>
    <div class="pet-bubble" hidden></div>`;

  const sprite = el.querySelector(".pet-sprite");
  const bubble = el.querySelector(".pet-bubble");

  const LINES = [
    "The forest is quiet today.",
    "Remember to stretch those paws.",
    "Press Ctrl+\\ to peek at the terminals.",
    "I'll keep watch while you work.",
    "Tea break? The code can wait a minute.",
    "Pin a project and it lives in the sidebar.",
    "Small steps grow tall trees.",
  ];

  let x = 24;
  let base = "idle";
  let mood = null;
  let sessions = [];
  let lastActive = Date.now();
  let moodTimer, bubbleTimer, walkTimer;

  const state = () => mood || base;
  const render = () => { el.dataset.state = state(); };

  function setMood(m, ms) {
    mood = m;
    render();
    clearTimeout(moodTimer);
    moodTimer = setTimeout(() => { mood = null; render(); }, ms);
  }

  function say(text, ms = 3400) {
    bubble.textContent = text;
    bubble.hidden = false;
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => (bubble.hidden = true), ms);
  }

  function moveTo(nx) {
    const dist = Math.abs(nx - x);
    if (dist < 8) return;
    const secs = dist / 38;
    sprite.classList.toggle("flip", nx < x);
    el.classList.add("walking");
    el.style.transitionDuration = secs + "s";
    x = nx;
    el.style.transform = `translateX(${x}px)`;
    clearTimeout(walkTimer);
    walkTimer = setTimeout(() => el.classList.remove("walking"), secs * 1000);
  }

  function wander() {
    if (state() === "idle" && !document.hidden && !el.hidden) {
      // bottom dock: wander along the dock; right dock: along the board (Sprig sits there)
      const area = document.querySelector(".app.dock-right") ? document.getElementById("view") : el.parentElement;
      const max = Math.min(460, area.clientWidth * 0.4);
      moveTo(16 + Math.random() * max);
    }
    setTimeout(wander, 6000 + Math.random() * 8000);
  }

  function update(list = sessions) {
    sessions = list;
    const alive = list.filter((s) => s.alive);
    if (alive.length) lastActive = Date.now();
    if (alive.some((s) => s.mode === "claude")) base = "work";
    else base = Date.now() - lastActive > SLEEP_AFTER ? "sleep" : "idle";
    render();
  }

  function react(ev) {
    lastActive = Date.now();
    if (ev.type === "open") {
      setMood("happy", 1600);
      say(ev.mode === "claude" ? "Claude is in the grove! ✻" : "Fresh shell, ready to go.");
    } else if (ev.type === "exit") {
      say("A session ended. All tidy.");
    }
  }

  function poke() {
    if (state() === "sleep") {
      lastActive = Date.now();
      update();
      setMood("happy", 900);
      say("Mm? Oh! I'm awake.");
      return;
    }
    setMood("happy", 1100);
    const alive = sessions.filter((s) => s.alive);
    const claude = alive.filter((s) => s.mode === "claude").length;
    if (claude) say(`${claude} Claude session${claude > 1 ? "s" : ""} busy. I'm cheering!`);
    else if (alive.length) say(`${alive.length} session${alive.length > 1 ? "s" : ""} humming along.`);
    else say(LINES[Math.floor(Math.random() * LINES.length)]);
  }

  el.addEventListener("click", poke);
  el.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), poke()));

  function setVisible(v) {
    el.hidden = !v;
    localStorage.setItem("grove.pet", v ? "1" : "0");
  }

  setVisible(localStorage.getItem("grove.pet") !== "0");
  el.style.transform = `translateX(${x}px)`;
  render();
  setInterval(() => update(), 15000);
  if (!reduceMotion) setTimeout(wander, 4000);
  if (!localStorage.getItem("grove.petHello")) {
    localStorage.setItem("grove.petHello", "1");
    setTimeout(() => say("Hi, I'm Sprig! Click me anytime.", 4500), 1200);
  }

  return { update, react, say, setVisible, isVisible: () => !el.hidden };
})();
