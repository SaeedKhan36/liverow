import qrcode from "qrcode-generator";
import { demoUrl, ensureBoard, newBoardId } from "./browser";

// The home page: two real views of one private board, a QR code that opens the
// second view on a phone, and a button that edits the board outside the app.

const KEY = "liverow-demo-board";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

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
  for (const p of ["ava", "ben"] as const)
    $<HTMLIFrameElement>(p + "-frame").src = demoUrl(p, id, "&framed");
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
  void navigator.clipboard?.writeText(text.trim()).then(
    () => {
      const label = button.textContent;
      button.textContent = "Copied";
      setTimeout(() => (button.textContent = label), 1500);
    },
    () => {},
  );
}

export function startHome() {
  $("sql").addEventListener("click", () => void sqlEdit());
  $("new-board").addEventListener("click", () => {
    clearInterval(ticking);
    say("");
    void open(newBoardId());
  });
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-copy]"))
    b.addEventListener("click", () => copy(b));
  void open(board);
}
