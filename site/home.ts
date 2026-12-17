import qrcode from "qrcode-generator";
import { demoUrl, ensureBoard, newBoardId } from "./browser";

// The home page: two real views of one private board, a QR code that opens the
// second view on a phone, a button that edits the board outside the app, and the
// scroll story that explains what happens in between.

const KEY = "liverow-demo-board";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

function remembered() {
  try {
    const id = localStorage.getItem(KEY);
    if (id && /^[A-Za-z0-9_-]{22}$/.test(id)) return id;
  } catch {}
  return null;
}
function remember(id: string) {
  try {
    localStorage.setItem(KEY, id);
  } catch {}
}

function say(text: string, tone: "" | "bad" = "") {
  const el = $("demo-status");
  el.textContent = text;
  el.dataset.tone = tone;
}

let board = remembered() ?? newBoardId();
let ticking: number | undefined;

async function open(id: string) {
  board = id;
  remember(id);
  const ben = location.origin + demoUrl("ben", id);
  $("host").textContent = location.host + "/demo";
  $<HTMLAnchorElement>("open-ben").href = ben;
  const qr = qrcode(0, "M");
  qr.addData(ben);
  qr.make();
  $("qr").innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  $("qr").querySelector("svg")?.setAttribute("aria-hidden", "true");
  try {
    await ensureBoard(id);
  } catch (error) {
    say((error as Error).message, "bad");
    return;
  }
  for (const p of ["ava", "ben"] as const) $<HTMLIFrameElement>(p + "-frame").src = demoUrl(p, id, "&framed");
}

// The scheduled check runs at the start of each minute.
function countdown(title: string) {
  clearInterval(ticking);
  const tick = () => {
    const left = 60 - new Date().getUTCSeconds();
    if (left >= 58) {
      say(`“${title}” moved to Done in D1. The minute check is running now. Watch both boards.`);
      clearInterval(ticking);
      return;
    }
    say(`“${title}” moved to Done in D1, outside the app. No one was told. The minute check finds it in ${left} s.`);
  };
  tick();
  ticking = window.setInterval(tick, 1000);
}

async function sqlEdit() {
  const button = $<HTMLButtonElement>("sql");
  button.disabled = true;
  try {
    const res = await fetch("/api/sql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ board }),
    });
    const body = (await res.json().catch(() => ({}))) as { title?: string; error?: string };
    if (res.ok && body.title) countdown(body.title);
    else say(body.error ?? "The edit did not run. Try again.", "bad");
  } catch {
    say("The edit did not run. Check your connection and try again.", "bad");
  } finally {
    button.disabled = false;
  }
}

function copy(button: HTMLButtonElement) {
  const text = document.getElementById(button.dataset.copy!)?.textContent ?? "";
  const clean = text.replace(/^\$ /gm, "").trim();
  void navigator.clipboard?.writeText(clean).then(
    () => {
      const label = button.textContent;
      button.textContent = "Copied";
      setTimeout(() => (button.textContent = label), 1500);
    },
    () => {},
  );
}

function launchVideo() {
  const watch = $<HTMLAnchorElement>("watch");
  const dialog = $<HTMLDialogElement>("film");
  const video = dialog.querySelector("video")!;
  if (!dialog.showModal || !video.canPlayType("video/mp4")) return;

  watch.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    dialog.showModal();
    if (!video.src) video.src = watch.href;
    // Native controls remain available if the browser blocks playback.
    void video.play().catch(() => {});
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => video.pause());
}

function qrPopover() {
  const phone = $("phone"),
    toggle = $<HTMLButtonElement>("qr-toggle");
  const set = (open: boolean) => {
    phone.classList.toggle("open", open);
    toggle.setAttribute("aria-expanded", String(open));
  };
  toggle.addEventListener("click", (e) => {
    e.stopPropagation();
    set(!phone.classList.contains("open"));
  });
  document.addEventListener("click", (e) => {
    if (!phone.contains(e.target as Node)) set(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && phone.classList.contains("open")) {
      set(false);
      toggle.focus();
    }
  });
}

function tabs() {
  const list = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const select = (tab: HTMLButtonElement) => {
    for (const t of list) {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute("aria-controls")!).hidden = !on;
    }
  };
  for (const [i, tab] of list.entries()) {
    tab.addEventListener("click", () => select(tab));
    tab.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!step) return;
      const next = list[(i + step + list.length) % list.length];
      select(next);
      next.focus();
    });
  }
  return (n: string) => select($<HTMLButtonElement>("tab-" + n));
}

// Everything tied to scroll position runs from one frame callback. Each effect
// reads a 0..1 progress for its element and writes a CSS variable; the styles
// decide what that progress looks like.
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const ease = (t: number) => 1 - Math.pow(1 - t, 3);

// Wrap each word in spans. The text stays the same for screen readers and copying.
function splitWords(el: HTMLElement, masked: boolean) {
  const words = el.textContent!.trim().split(/\s+/);
  el.textContent = "";
  const spans = words.map((word, i) => {
    const span = document.createElement("span");
    span.className = masked ? "wm" : "w";
    if (masked) {
      const inner = document.createElement("span");
      inner.textContent = word;
      span.appendChild(inner);
    } else span.textContent = word;
    el.appendChild(span);
    if (i < words.length - 1) el.appendChild(document.createTextNode(" "));
    return masked ? (span.firstChild as HTMLElement) : span;
  });
  el.classList.add(masked ? "h-split" : "split");
  return spans;
}

function figure(el: HTMLElement, share: number) {
  const to = Number(el.dataset.to),
    dec = Number(el.dataset.dec);
  el.textContent = (to * ease(share)).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

// Each line of each code file becomes its own block, so a step can light some up.
function codeLines() {
  for (const pre of document.querySelectorAll<HTMLElement>(".editor pre code")) {
    const lines = pre.innerHTML.split("\n");
    pre.innerHTML = lines.map((l) => `<span class="ln">${l || " "}</span>`).join("");
  }
}

// The code walkthrough: whichever step crosses the reading line picks the file
// and the lines to light up.
function walkthrough(show: (n: string) => void) {
  const steps = [...document.querySelectorAll<HTMLElement>("#walk li")];
  const activate = (step: HTMLElement) => {
    for (const s of steps) s.classList.toggle("on", s === step);
    show(step.dataset.tab!);
    const [from, to] = step.dataset.lines!.split("-").map(Number);
    for (const pre of document.querySelectorAll<HTMLElement>(".editor pre")) {
      const mine = pre.id === "file-" + step.dataset.tab;
      pre.classList.toggle("focus", mine);
      pre.querySelectorAll(".ln").forEach((l, i) => l.classList.toggle("hl", mine && i + 1 >= from && i + 1 <= to));
    }
  };
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) if (e.isIntersecting) activate(e.target as HTMLElement);
    },
    { rootMargin: "-50% 0px -49% 0px" },
  );
  for (const s of steps) io.observe(s);
}

function scrollEffects() {
  const root = document.documentElement;
  const nav = $("nav"),
    bar = $("progress"),
    hero = $("hero"),
    headline = $("headline"),
    win = $("window"),
    rail = $("rail"),
    steps = $("steps-col"),
    editor = $("editor"),
    pin = $("pin"),
    track = $("track"),
    meter = $("meter"),
    terminal = $("terminal");
  const tones = [...document.querySelectorAll<HTMLElement>("[data-tone]")].filter((el) => el !== root);
  const statement = $("statement");
  const words = reduced ? [] : splitWords(statement, false);
  const headings = reduced
    ? []
    : [...document.querySelectorAll<HTMLElement>("main h2")].map((h) => ({ h, words: splitWords(h, true) }));
  const bands = [...document.querySelectorAll<HTMLElement>(".band-line")];
  const results = [...document.querySelectorAll<HTMLElement>(".result")];
  const typed = [...terminal.querySelectorAll<HTMLElement>(".tl")];
  const wide = matchMedia("(min-width: 901px)");
  let distance = 0,
    queued = false;

  // The results pin only on wide screens, and only when they are wider than the screen.
  const layout = () => {
    pin.classList.remove("on");
    pin.style.height = "";
    track.style.removeProperty("--x");
    if (reduced || !wide.matches) return;
    pin.classList.add("on");
    distance = Math.max(0, track.scrollWidth - innerWidth);
    if (!distance) return pin.classList.remove("on");
    pin.style.height = innerHeight + distance + "px";
  };

  const update = () => {
    queued = false;
    const vh = innerHeight,
      vw = innerWidth;
    const max = root.scrollHeight - vh;
    nav.classList.toggle("solid", scrollY > 8);
    bar.style.setProperty("--read", (max > 0 ? scrollY / max : 0).toFixed(4));

    // The page takes the tone of whichever section is under the middle of the screen.
    for (const el of tones) {
      const r = el.getBoundingClientRect();
      if (r.top <= vh * 0.5 && r.bottom > vh * 0.5) {
        if (root.dataset.tone !== el.dataset.tone) root.dataset.tone = el.dataset.tone!;
        break;
      }
    }
    if (reduced) return;

    // Ledger lines drift at a third of the scroll speed; the headline lifts and fades.
    if (scrollY < vh * 1.5) {
      hero.style.setProperty("--drift", (scrollY * 0.33).toFixed(1) + "px");
      headline.style.setProperty("--lift", clamp(scrollY / (vh * 0.9)).toFixed(3));
    }

    // The demo window is flat and full size once its top is a fifth of the way down.
    if (wide.matches) {
      const top = win.getBoundingClientRect().top;
      win.style.setProperty("--tilt", clamp((top - vh * 0.2) / (vh * 0.55)).toFixed(3));
    } else win.style.setProperty("--tilt", "0");

    // Headings rise word by word, finishing when the heading is a third of the way up.
    for (const { h, words } of headings) {
      const r = h.getBoundingClientRect();
      if (r.top > vh * 1.1 || r.bottom < -vh * 0.2) continue;
      const p = clamp((vh * 0.98 - r.top) / (vh * 0.4));
      const stagger = Math.min(0.12, 0.6 / words.length);
      const span = 1 - stagger * (words.length - 1);
      words.forEach((w, i) => w.style.setProperty("--q", ease(clamp((p - i * stagger) / span)).toFixed(3)));
    }

    // Words light up between the statement entering low on the screen and reaching the upper third.
    if (words.length) {
      const r = statement.getBoundingClientRect();
      const p = clamp((vh * 0.85 - r.top) / (r.height + vh * 0.45));
      const lit = Math.round(p * words.length);
      words.forEach((w, i) => w.classList.toggle("lit", i < lit));
    }

    // The change-log lines slide in opposite directions while they are on screen.
    for (const line of bands) {
      const r = line.getBoundingClientRect();
      if (r.bottom < 0 || r.top > vh) continue;
      const p = (vh - r.top) / (vh + r.height);
      const reach = line.scrollWidth - vw;
      const dir = Number(line.dataset.dir);
      const x = dir < 0 ? -p * reach * 0.6 : -(1 - p) * reach * 0.6;
      line.style.setProperty("--x", x.toFixed(1) + "px");
    }

    // The rail fills as the reading line moves through the steps.
    const s = steps.getBoundingClientRect();
    rail.style.setProperty("--p", clamp((vh * 0.6 - s.top) / s.height).toFixed(3));

    // The editor settles into place as it rises into view.
    const e = editor.getBoundingClientRect();
    if (wide.matches) editor.style.setProperty("--p", clamp((vh - e.top) / (vh * 0.55)).toFixed(3));
    else editor.style.setProperty("--p", "1");

    // Results slide sideways while the section is pinned. Each figure counts up as
    // its panel crosses into the right half of the screen, and flashes when done.
    if (pin.classList.contains("on")) {
      const p = clamp(-pin.getBoundingClientRect().top / distance);
      track.style.setProperty("--x", (-p * distance).toFixed(1) + "px");
      meter.style.setProperty("--p", p.toFixed(3));
    }
    for (const r of results) {
      const box = r.getBoundingClientRect();
      const share = pin.classList.contains("on")
        ? clamp((vw * 0.98 - box.left) / (vw * 0.4)) * clamp((vh * 0.95 - box.top) / (vh * 0.3))
        : clamp((vh * 0.95 - box.top) / (vh * 0.35));
      const n = r.querySelector<HTMLElement>("[data-to]");
      if (n) figure(n, share);
      if (share >= 1 && !r.classList.contains("hit")) r.classList.add("hit");
    }

    // Each command types out in turn as the terminal comes up the screen.
    const t = terminal.getBoundingClientRect();
    const tp = clamp((vh * 0.95 - t.top) / (vh * 0.45));
    typed.forEach((line, i) => line.style.setProperty("--t", clamp(tp * typed.length - i).toFixed(3)));
  };
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(update);
  };
  addEventListener("scroll", queue, { passive: true });
  addEventListener("resize", () => {
    layout();
    queue();
  });
  layout();
  update();
  // Web fonts change widths, so measure the pinned track again once they arrive.
  void document.fonts?.ready.then(() => {
    layout();
    queue();
  });
}

// The story: whichever step crosses the middle of the screen drives the diagram.
function story() {
  const diagram = $("diagram");
  const steps = [...document.querySelectorAll<HTMLElement>(".step")];
  const activate = (step: HTMLElement) => {
    for (const s of steps) s.classList.toggle("on", s === step);
    diagram.dataset.step = step.dataset.step!;
  };
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) if (e.isIntersecting) activate(e.target as HTMLElement);
    },
    // A line a little below the middle, so it also clears the pinned diagram on phones.
    { rootMargin: "-62% 0px -37% 0px" },
  );
  for (const s of steps) io.observe(s);
}

// Lists that appear once, the first time they scroll into view.
function appearOnce(...ids: string[]) {
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries)
        if (e.isIntersecting) {
          e.target.classList.add("in");
          io.unobserve(e.target);
        }
    },
    { threshold: 0.25 },
  );
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el) reduced ? el.classList.add("in") : io.observe(el);
  }
}

export function startHome() {
  launchVideo();
  $("sql").addEventListener("click", () => void sqlEdit());
  $("new-board").addEventListener("click", () => {
    clearInterval(ticking);
    say("A fresh board with the sample cards.");
    void open(newBoardId());
  });
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) b.addEventListener("click", () => copy(b));
  qrPopover();
  codeLines();
  walkthrough(tabs());
  scrollEffects();
  story();
  appearOnce("lines", "checks", "ledger");
  void open(board);
}
