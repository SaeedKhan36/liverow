import {
  createElement as h,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as KeyEvent,
  type PointerEvent as PointerEv,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { createClient } from "@liverow/client";
import { createLiveQueryHook } from "@liverow/react";
import type { Activity, BoardApi, Status, Task } from "./worker";

type Person = "ava" | "ben";
const PEOPLE: Record<Person, { name: string; color: string }> = {
  ava: { name: "Ava", color: "#a78bfa" },
  ben: { name: "Ben", color: "#fb923c" },
};
const COLUMNS: { id: Status; name: string; color: string }[] = [
  { id: "backlog", name: "Backlog", color: "#8b90a5" },
  { id: "doing", name: "In progress", color: "#60a5fa" },
  { id: "review", name: "Review", color: "#fbbf24" },
  { id: "done", name: "Done", color: "#34d399" },
];
const columnOf = (s: string) => COLUMNS.find((c) => c.id === s) ?? COLUMNS[0];
const isPerson = (id: string | null): id is Person => id === "ava" || id === "ben";
const personOf = (id: string) =>
  isPerson(id) ? PEOPLE[id] : id === "sql" ? { name: "Raw SQL", color: "#94a3b8" } : { name: id, color: "#64748b" };

const params = new URLSearchParams(location.search);
const who = params.get("as");
const me: Person | null = isPerson(who) ? who : null;
const framed = params.has("framed");
const home = document.body.dataset.page === "home";

// The board ID is the only key to a board, so make it unguessable: 128 random bits.
export function newBoardId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const given = params.get("b");
const BOARD = given && /^[A-Za-z0-9_-]{22}$/.test(given) ? given : newBoardId();
if (!home && given !== BOARD) {
  params.set("b", BOARD);
  history.replaceState(null, "", "?" + params);
}
const args = { board: BOARD };
export const demoUrl = (p: Person | null, board = BOARD, extra = "") =>
  "/demo/?b=" + board + (p ? "&as=" + p : "") + extra;
// Creates the board with its sample cards, or brings back one that expired.
export async function ensureBoard(board: string) {
  const res = await fetch("/api/board", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ board }),
  });
  if (!res.ok) throw Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "The demo is unavailable.");
}

const client = createClient<BoardApi>({
  headers: (): Record<string, string> => (me ? { "X-Demo-User": me } : {}),
});
const useLiveQuery = createLiveQueryHook(client);

// Tabs in this browser tell each other when they start a save, so the tab that
// receives the change can show how long it took to arrive.
const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("liverow-board:" + BOARD) : null;
const sentAt = new Map<number, number>();
channel?.addEventListener("message", (e: MessageEvent) => {
  const d = e.data as { task?: unknown; t?: unknown } | null;
  if (typeof d?.task === "number" && typeof d.t === "number") sentAt.set(d.task, d.t);
});
const announce = (task: number) => channel?.postMessage({ task, t: Date.now() });

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const EASE = "cubic-bezier(.2,.8,.2,1)";

// ---------- Small parts ----------

const icon = (d: string, size = 16, width = 2) =>
  h(
    "svg",
    {
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: width,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": true,
    },
    h("path", { d }),
  );
const Icons = {
  plus: () => icon("M12 5v14M5 12h14"),
  x: () => icon("M18 6 6 18M6 6l12 12", 14),
  bolt: () => icon("M13 2 4 14h7l-1 8 9-12h-7l1-8z", 12, 2.2),
  reset: () => icon("M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5", 15),
  out: () => icon("M7 17 17 7M8 7h9v9", 15),
  check: () => icon("M20 6 9 17l-5-5", 14, 2.6),
  db: () => icon("M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3", 14),
  drag: () => icon("M5 9l-3 3 3 3M19 9l3 3-3 3M2 12h20", 13),
};

function Logo({ size = 24 }: { size?: number }) {
  return h(
    "svg",
    { width: size, height: size, viewBox: "0 0 32 32", "aria-hidden": true },
    h(
      "defs",
      null,
      h(
        "linearGradient",
        { id: "lr-logo", x1: 0, y1: 0, x2: 1, y2: 1 },
        h("stop", { offset: 0, stopColor: "#67e8f9" }),
        h("stop", { offset: 1, stopColor: "#0891b2" }),
      ),
    ),
    h("rect", { width: 32, height: 32, rx: 9, fill: "url(#lr-logo)" }),
    h("rect", { x: 8, y: 9, width: 16, height: 3.4, rx: 1.7, fill: "#fff", opacity: 0.45 }),
    h("rect", { x: 8, y: 14.3, width: 16, height: 3.4, rx: 1.7, fill: "#fff" }),
    h("rect", { x: 8, y: 19.6, width: 10, height: 3.4, rx: 1.7, fill: "#fff", opacity: 0.45 }),
  );
}

function Avatar({ id, size }: { id: string; size?: number }) {
  const p = personOf(id);
  return h(
    "span",
    {
      className: "avatar",
      title: p.name,
      style: { background: p.color, ...(size ? { "--size": size + "px" } : {}) } as CSSProperties,
    },
    id === "sql" ? Icons.db() : p.name.slice(0, 1).toUpperCase(),
  );
}

const Chip = ({ status }: { status: string }) => {
  const c = columnOf(status);
  return h("span", { className: "chip", style: { "--c": c.color } as CSSProperties }, c.name);
};

function ago(t: number, now: number) {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return s + "s ago";
  const m = Math.round(s / 60);
  if (m < 60) return m + "m ago";
  const hr = Math.round(m / 60);
  return hr < 24 ? hr + "h ago" : Math.round(hr / 24) + "d ago";
}

function useNow(every = 5000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}

const between = (a?: number, b?: number) =>
  a === undefined && b === undefined ? 1024 : a === undefined ? b! - 1024 : b === undefined ? a + 1024 : (a + b) / 2;

function newId() {
  const [hi, lo] = crypto.getRandomValues(new Uint32Array(2));
  return (hi & 0x1fffff) * 2 ** 32 + lo + 1;
}

function group(rows: Task[]) {
  const g = Object.fromEntries(COLUMNS.map((c) => [c.id, [] as Task[]])) as Record<Status, Task[]>;
  for (const r of rows) (g[r.status] ?? g.backlog).push(r);
  for (const c of COLUMNS) g[c.id].sort((a, b) => a.rank - b.rank || a.id - b.id);
  return g;
}

// ---------- Motion ----------

// Animates every [data-flip] element from where it was drawn last time to where it is now,
// including cards that moved to another column. Positions are page coordinates.
function useFlip(root: { current: HTMLElement | null }, deps: unknown[]) {
  const layouts = useRef(new Map<string, { left: number; top: number }>());
  const ready = useRef(false);
  useEffect(() => {
    const clear = () => layouts.current.clear();
    addEventListener("resize", clear);
    return () => removeEventListener("resize", clear);
  }, []);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const seen = new Set<string>();
    let entering = 0;
    for (const node of el.querySelectorAll<HTMLElement>("[data-flip]")) {
      const id = node.dataset.flip!;
      seen.add(id);
      let tx = 0;
      let ty = 0;
      const running = node.getAnimations().filter((a) => a.id === "flip");
      if (running.length) {
        const t = getComputedStyle(node).transform;
        if (t && t !== "none") {
          const m = new DOMMatrixReadOnly(t);
          tx = m.m41;
          ty = m.m42;
        }
        running.forEach((a) => a.cancel());
      }
      const r = node.getBoundingClientRect();
      const prev = layouts.current.get(id);
      layouts.current.set(id, { left: r.left + scrollX, top: r.top + scrollY });
      if (reduced) continue;
      if (!prev) {
        if (!ready.current) continue;
        const a = node.animate(
          [{ opacity: 0, transform: "scale(.94)" }, { opacity: 1, transform: "none" }],
          { duration: 320, easing: EASE, delay: Math.min(entering++, 10) * 24, fill: "backwards" },
        );
        a.id = "flip";
        continue;
      }
      const dx = prev.left + tx - (r.left + scrollX);
      const dy = prev.top + ty - (r.top + scrollY);
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      const a = node.animate(
        [{ transform: `translate(${dx}px,${dy}px)` }, { transform: "none" }],
        { duration: 460, easing: EASE },
      );
      a.id = "flip";
    }
    for (const id of [...layouts.current.keys()]) if (!seen.has(id)) layouts.current.delete(id);
    if (seen.size) ready.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return {
    // Start a card's next move from a given point on screen, such as where it was dropped.
    from: (id: number, left: number, top: number) =>
      layouts.current.set(String(id), { left: left + scrollX, top: top + scrollY }),
  };
}

// ---------- Board ----------

type Drag = { task: Task; w: number; h: number; status: Status; index: number };
type Toast = { id: number; who: string; text: ReactNode; ms?: number; error?: boolean };
let toastSeq = 0;

function Board({ me }: { me: Person }) {
  const tasksView = useLiveQuery("tasks", args);
  const activityView = useLiveQuery("activity", args);
  const now = useNow();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [flash, setFlash] = useState<Record<number, string>>({});
  const [drag, setDrag] = useState<Drag | null>(null);
  const [adding, setAdding] = useState<Status | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const ghostAt = useRef({ x: 0, y: 0 });
  const focusId = useRef<number | null>(null);

  const groups = group(tasksView.data ?? []);
  const latest = useRef(groups);
  latest.current = groups;
  const flip = useFlip(boardRef, [tasksView.data, drag?.status, drag?.index, adding]);

  useLayoutEffect(() => {
    if (focusId.current === null) return;
    boardRef.current?.querySelector<HTMLElement>(`[data-card="${focusId.current}"]`)?.focus({ preventScroll: true });
    focusId.current = null;
  });

  function toast(t: Omit<Toast, "id">) {
    const id = ++toastSeq;
    setToasts((all) => [...all.slice(-2), { ...t, id }]);
    setTimeout(() => setToasts((all) => all.filter((x) => x.id !== id)), 3800);
  }

  // Cards someone else changed glow in that person's colour.
  const seenTasks = useRef<Map<number, Task> | null>(null);
  useEffect(() => {
    const rows = tasksView.data;
    if (!rows) return;
    const prev = seenTasks.current;
    seenTasks.current = new Map(rows.map((t) => [t.id, t]));
    if (!prev) return;
    const lit: Record<number, string> = {};
    for (const t of rows) {
      const p = prev.get(t.id);
      if (t.by === me || (p && p.status === t.status && p.rank === t.rank && p.title === t.title)) continue;
      lit[t.id] = personOf(t.by).color;
      if (t.by === "sql")
        toast({
          who: "sql",
          text: h("span", null, h("b", null, "Direct SQL edit"), " · ", t.title, p?.status !== t.status ? [" → ", h(Chip, { key: "c", status: t.status })] : null),
        });
    }
    const ids = Object.keys(lit).map(Number);
    if (!ids.length) return;
    setFlash((f) => ({ ...f, ...lit }));
    setTimeout(
      () =>
        setFlash((f) => {
          const n = { ...f };
          for (const id of ids) if (n[id] === lit[id]) delete n[id];
          return n;
        }),
      1800,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasksView.data]);

  // New activity from someone else becomes a toast, with the delivery time when known.
  const lastActivity = useRef<number | null>(null);
  useEffect(() => {
    const rows = activityView.data;
    if (!rows) return;
    const top = rows.reduce((m, r) => Math.max(m, r.id), 0);
    const last = lastActivity.current;
    lastActivity.current = Math.max(last ?? 0, top);
    if (last === null) return;
    for (const r of rows.filter((r) => r.id > last).sort((a, b) => a.id - b.id)) {
      if (r.actor === me) continue;
      const t = sentAt.get(r.task_id ?? 0);
      sentAt.delete(r.task_id ?? 0);
      const ms = t !== undefined && Date.now() - t < 15000 ? Math.max(1, Date.now() - t) : undefined;
      toast({ who: r.actor, text: describe(r), ms });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activityView.data]);

  async function save(task: number, run: () => Promise<unknown>) {
    announce(task);
    try {
      await run();
    } catch {
      toast({ who: me, error: true, text: h("span", null, h("b", null, "Not saved."), " The change was undone.") });
    }
  }
  const stamp = { by: me } as const;
  function move(t: Task, status: Status, rank: number) {
    void save(t.id, () =>
      client.mutate(
        "move",
        { board: BOARD, id: t.id, status, rank },
        {
          optimistic: (show) =>
            show("tasks", args, (rows) => rows.map((r) => (r.id === t.id ? { ...r, status, rank, ...stamp, at: Date.now() } : r))),
        },
      ),
    );
  }
  function add(status: Status, title: string) {
    const id = newId();
    const col = latest.current[status];
    const rank = col.length ? col[0].rank - 1024 : 1024;
    void save(id, () =>
      client.mutate(
        "add",
        { board: BOARD, id, title, status, rank },
        {
          // The saved row can arrive before the instant copy is dropped, so add it only once.
          optimistic: (show) =>
            show("tasks", args, (rows) =>
              rows.some((r) => r.id === id) ? rows : [...rows, { id, title, status, rank, ...stamp, at: Date.now() }],
            ),
        },
      ),
    );
  }
  function remove(t: Task) {
    void save(t.id, () =>
      client.mutate(
        "remove",
        { board: BOARD, id: t.id },
        { optimistic: (show) => show("tasks", args, (rows) => rows.filter((r) => r.id !== t.id)) },
      ),
    );
  }

  function hitTest(x: number, y: number): { status: Status; index: number } | null {
    const cols = [...(boardRef.current?.querySelectorAll<HTMLElement>("[data-col]") ?? [])];
    let best: HTMLElement | undefined;
    let bestDist = Infinity;
    for (const c of cols) {
      const r = c.getBoundingClientRect();
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      const d = dx * dx + dy * dy * 0.25;
      if (d < bestDist) [best, bestDist] = [c, d];
    }
    if (!best) return null;
    const list = best.querySelector<HTMLElement>("[data-list]")!;
    const top = list.getBoundingClientRect().top;
    let index = 0;
    for (const card of list.querySelectorAll<HTMLElement>("[data-card]"))
      if (y > top + card.offsetTop + card.offsetHeight / 2) index++;
    return { status: best.dataset.col as Status, index };
  }

  function drop(t: Task, to: { status: Status; index: number }) {
    const list = latest.current[to.status].filter((x) => x.id !== t.id);
    const before = list[to.index - 1];
    const after = list[to.index];
    if (to.status === t.status) {
      const orig = latest.current[t.status];
      const i = orig.findIndex((x) => x.id === t.id);
      if (orig[i - 1]?.id === before?.id && orig[i + 1]?.id === after?.id) return;
    }
    move(t, to.status, between(before?.rank, after?.rank));
  }

  function startDrag(e: PointerEv<HTMLElement>, t: Task) {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    const r = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX;
    const sy = e.clientY;
    let active = false;
    let target: { status: Status; index: number } | null = null;
    const place = (x: number, y: number) => {
      ghostAt.current = { x: x - (sx - r.left), y: y - (sy - r.top) };
      if (ghostRef.current)
        ghostRef.current.style.transform = `translate3d(${ghostAt.current.x}px,${ghostAt.current.y}px,0)`;
    };
    const onMove = (ev: PointerEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
        active = true;
        document.body.classList.add("dragging");
      }
      place(ev.clientX, ev.clientY);
      const hit = hitTest(ev.clientX, ev.clientY);
      if (hit && (hit.status !== target?.status || hit.index !== target.index)) {
        target = hit;
        setDrag({ task: t, w: r.width, h: r.height, ...hit });
      }
    };
    const end = (ev: PointerEvent) => {
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerup", end);
      removeEventListener("pointercancel", end);
      document.body.classList.remove("dragging");
      if (!active) return;
      flip.from(t.id, ghostAt.current.x, ghostAt.current.y);
      if (ev.type === "pointerup" && target) drop(t, target);
      setDrag(null);
    };
    addEventListener("pointermove", onMove);
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
  }

  function onKey(e: KeyEvent<HTMLElement>, t: Task) {
    const order = COLUMNS.map((c) => c.id);
    const list = latest.current[t.status];
    const i = list.findIndex((x) => x.id === t.id);
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const next = order[order.indexOf(t.status) + (e.key === "ArrowRight" ? 1 : -1)];
      if (!next) return;
      e.preventDefault();
      const dest = latest.current[next];
      focusId.current = t.id;
      move(t, next, dest.length ? dest[0].rank - 1024 : 1024);
    } else if (e.key === "ArrowUp" && i > 0) {
      e.preventDefault();
      focusId.current = t.id;
      move(t, t.status, between(list[i - 2]?.rank, list[i - 1].rank));
    } else if (e.key === "ArrowDown" && i < list.length - 1) {
      e.preventDefault();
      focusId.current = t.id;
      move(t, t.status, between(list[i + 1].rank, list[i + 2]?.rank));
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      remove(t);
    }
  }

  const statuses = [tasksView.status, activityView.status];
  const conn = statuses.some((s) => s === "error" || s === "denied")
    ? { cls: "bad", label: "Offline", color: "var(--bad)" }
    : statuses.includes("reconnecting")
      ? { cls: "warn", label: "Reconnecting", color: "var(--warn)" }
      : statuses.includes("loading")
        ? { cls: "wait", label: "Connecting", color: "var(--faint)" }
        : { cls: "live", label: "Live", color: "var(--ok)" };
  const other: Person = me === "ava" ? "ben" : "ava";

  const column = (c: (typeof COLUMNS)[number]) => {
    const rows = groups[c.id].filter((t) => t.id !== drag?.task.id);
    const items: ReactNode[] = rows.map((t) =>
      h(Card, {
        key: t.id,
        t,
        now,
        flash: flash[t.id],
        onPointerDown: (e: PointerEv<HTMLElement>) => startDrag(e, t),
        onKeyDown: (e: KeyEvent<HTMLElement>) => onKey(e, t),
        onRemove: () => remove(t),
      }),
    );
    if (drag?.status === c.id) items.splice(drag.index, 0, h("div", { key: "slot", className: "slot", style: { height: drag.h } }));
    if (!tasksView.data) for (let i = 0; i < 2 + (c.id === "backlog" ? 1 : 0); i++) items.push(h("div", { key: "s" + i, className: "skeleton" }));
    else if (!items.length) items.push(h("div", { key: "empty", className: "empty-col" }, "Drop cards here"));
    return h(
      "section",
      {
        key: c.id,
        className: "col" + (drag?.status === c.id && drag.task.status !== c.id ? " over" : ""),
        "data-col": c.id,
        "aria-label": c.name,
        style: { "--c": c.color } as CSSProperties,
      },
      h(
        "header",
        { className: "col-head" },
        h("span", { className: "dot" }),
        h("h2", null, c.name),
        h("span", { className: "count" }, rows.length + (drag?.task.status === c.id && drag.status !== c.id ? 0 : drag?.status === c.id && drag.task.status !== c.id ? 1 : 0)),
        h("button", { className: "icon-btn", type: "button", "aria-label": "Add a task to " + c.name, onClick: () => setAdding(c.id) }, Icons.plus()),
      ),
      adding === c.id &&
        h(Composer, {
          onAdd: (title: string) => add(c.id, title),
          onClose: () => setAdding(null),
        }),
      h("div", { className: "list", "data-list": "", role: "list" }, items),
    );
  };

  return h(
    "div",
    { className: "app" },
    h(
      "header",
      { className: "top" },
      h(
        "div",
        { className: "brand" },
        h(Logo, null),
        h("h1", null, "Your board"),
        h("span", { className: "crumb" }, "LiveRow demo"),
      ),
      h(
        "div",
        { className: "top-right" },
        h(
          "span",
          { className: "pill " + conn.cls, style: { "--c": conn.color } as CSSProperties, role: "status" },
          h("i"),
          h("span", null, conn.label),
        ),
        h(
          "button",
          {
            className: "ghost-btn reset",
            type: "button",
            "aria-label": "Reset",
            title: "Put the sample tasks back",
            onClick: () => void save(0, () => client.mutate("reset", args)),
          },
          Icons.reset(),
          h("span", null, "Reset"),
        ),
        !framed &&
          h(
            "a",
            { className: "ghost-btn hide-sm", href: demoUrl(other), target: "_blank", rel: "noopener" },
            "Open as " + PEOPLE[other].name,
            Icons.out(),
          ),
        h("span", { className: "me" }, h(Avatar, { id: me, size: 24 }), PEOPLE[me].name, h("small", null, "you")),
      ),
    ),
    h(
      "main",
      { className: "layout" },
      h("div", { className: "board", ref: boardRef }, COLUMNS.map(column)),
      h(Feed, { rows: activityView.data, now }),
      h(
        "p",
        { className: "hint" },
        h("span", null, Icons.drag(), "Drag cards between columns"),
        h("span", null, h("kbd", null, "←"), h("kbd", null, "→"), "move the focused card"),
        h("span", null, "Synced by LiveRow on Cloudflare D1"),
      ),
    ),
    drag &&
      h(
        "div",
        {
          className: "ghost",
          ref: ghostRef,
          style: { width: drag.w, transform: `translate3d(${ghostAt.current.x}px,${ghostAt.current.y}px,0)` },
        },
        h(CardBody, { t: drag.task, now, lifted: true }),
      ),
    h(
      "div",
      { className: "toasts", "aria-live": "polite" },
      toasts.map((t) =>
        h(
          "div",
          { key: t.id, className: "toast" + (t.error ? " error" : "") },
          h(Avatar, { id: t.who, size: 26 }),
          h("span", { className: "msg" }, t.text),
          t.ms !== undefined && h("span", { className: "ms", title: "From the other tab's click to this screen" }, Icons.bolt(), t.ms + " ms"),
        ),
      ),
    ),
  );
}

function describe(r: Activity): ReactNode {
  const name = h("b", null, personOf(r.actor).name);
  const title = h("b", null, r.title ?? "a task");
  if (r.verb === "added") return h("span", null, name, " added ", title, " to ", h(Chip, { status: r.detail ?? "backlog" }));
  if (r.verb === "moved") return h("span", null, name, " moved ", title, " to ", h(Chip, { status: r.detail ?? "backlog" }));
  if (r.verb === "removed") return h("span", null, name, " removed ", title);
  return h("span", null, name, " reset the board");
}

type CardProps = {
  t: Task;
  now: number;
  flash?: string;
  onPointerDown: (e: PointerEv<HTMLElement>) => void;
  onKeyDown: (e: KeyEvent<HTMLElement>) => void;
  onRemove: () => void;
};
function Card({ t, now, flash, onPointerDown, onKeyDown, onRemove }: CardProps) {
  return h(
    "article",
    {
      className: "card" + (t.status === "done" ? " done" : "") + (flash ? " flash" : ""),
      "data-card": t.id,
      "data-flip": t.id,
      tabIndex: 0,
      role: "listitem",
      "aria-label": `${t.title}. ${columnOf(t.status).name}. Arrow keys move it.`,
      style: flash ? ({ "--flash": flash } as CSSProperties) : undefined,
      onPointerDown,
      onKeyDown,
    },
    h(CardInner, { t, now }),
    h(
      "button",
      { className: "icon-btn card-x", type: "button", tabIndex: -1, "aria-label": "Remove " + t.title, onClick: onRemove },
      Icons.x(),
    ),
  );
}
function CardBody({ t, now }: { t: Task; now: number; lifted?: boolean }) {
  return h("div", { className: "card" + (t.status === "done" ? " done" : "") }, h(CardInner, { t, now }));
}
function CardInner({ t, now }: { t: Task; now: number }) {
  return [
    h("p", { key: "t", className: "card-title" }, t.status === "done" && Icons.check(), t.title),
    h(
      "div",
      { key: "m", className: "card-meta" },
      h(Avatar, { id: t.by }),
      h("span", null, personOf(t.by).name + " · " + ago(t.at, now)),
    ),
  ];
}

function Composer({ onAdd, onClose }: { onAdd: (title: string) => void; onClose: () => void }) {
  const [value, setValue] = useState("");
  return h(
    "form",
    {
      className: "composer",
      onSubmit: (e: { preventDefault(): void }) => {
        e.preventDefault();
        const title = value.trim();
        if (!title) return;
        onAdd(title);
        setValue("");
      },
    },
    h("input", {
      autoFocus: true,
      value,
      maxLength: 80,
      placeholder: "What needs doing?",
      "aria-label": "New task",
      onChange: (e: { target: { value: string } }) => setValue(e.target.value),
      onKeyDown: (e: { key: string }) => e.key === "Escape" && onClose(),
      onBlur: () => !value.trim() && onClose(),
    }),
    h("div", { className: "composer-hint" }, h("kbd", null, "Enter"), " to add · ", h("kbd", null, "Esc"), " to close"),
  );
}

function Feed({ rows, now }: { rows?: Activity[]; now: number }) {
  return h(
    "aside",
    { className: "feed", "aria-label": "Activity" },
    h("div", { className: "feed-head" }, h("h2", null, "Activity"), h("span", null, "Straight from the database")),
    !rows
      ? h("p", { className: "empty" }, "Loading…")
      : rows.length
        ? h(
            "ol",
            null,
            rows.slice(0, 8).map((r) =>
              h(
                "li",
                { key: r.id },
                h(Avatar, { id: r.actor }),
                h("div", { className: "feed-text" }, describe(r), h("time", null, ago(r.at, now))),
              ),
            ),
          )
        : h("p", { className: "empty" }, "Nothing yet. Move a card."),
  );
}

// ---------- Entry pages ----------

function Landing() {
  return h(
    "div",
    { className: "landing" },
    h(
      "div",
      { className: "hero" },
      h("div", { className: "brandmark" }, h(Logo, { size: 28 }), "LiveRow"),
      h("h1", null, "Every screen in sync with your database."),
      h(
        "p",
        { className: "lede" },
        "Open the board as two people. Move a card in one tab and watch the other one follow without a refresh.",
      ),
      h(
        "div",
        { className: "people" },
        (["ava", "ben"] as const).map((p, i) =>
          h(
            "a",
            {
              key: p,
              className: "person",
              href: demoUrl(p),
              target: "_blank",
              rel: "noopener",
              style: { "--c": PEOPLE[p].color } as CSSProperties,
            },
            h(Avatar, { id: p }),
            h("div", null, h("strong", null, "Open as " + PEOPLE[p].name), h("span", null, i ? "Second tab" : "First tab")),
            Icons.out(),
          ),
        ),
      ),
      h("div", { className: "alt" }, h("a", { className: "ghost-btn", href: demoUrl(null, BOARD, "&split") }, "Both side by side in one window")),
      h("p", { className: "tip" }, "This board is private to anyone with its link. ", h("a", { href: "/" }, "Back to LiveRow")),
    ),
  );
}

function Split() {
  return h(
    "div",
    { className: "split" },
    (["ava", "ben"] as const).map((p) =>
      h(
        "section",
        { key: p, className: "frame", style: { "--c": PEOPLE[p].color } as CSSProperties },
        h(
          "div",
          { className: "chrome" },
          h("span", { className: "dots" }, h("i"), h("i"), h("i")),
          h("span", { className: "url" }, location.host + demoUrl(p).replace(/b=[^&]+/, "b=…")),
          h(Avatar, { id: p }),
        ),
        h("iframe", { src: demoUrl(p, BOARD, "&framed"), title: PEOPLE[p].name + "'s tab" }),
      ),
    ),
  );
}

function setTabIdentity(p: Person) {
  const { name, color } = PEOPLE[p];
  document.documentElement.style.setProperty("--me", color);
  document.title = name + " · LiveRow demo";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="15" fill="${color}"/><text x="16" y="17" dy=".35em" text-anchor="middle" font-family="system-ui,sans-serif" font-size="17" font-weight="700" fill="#0b0c10">${name[0]}</text></svg>`;
  const link = document.createElement("link");
  link.rel = "icon";
  link.href = "data:image/svg+xml," + encodeURIComponent(svg);
  document.head.appendChild(link);
}

function Problem({ text }: { text: string }) {
  return h("div", { className: "landing" }, h("div", { className: "hero" }, h("h1", null, "The board did not open."), h("p", { className: "lede" }, text), h("div", { className: "alt" }, h("a", { className: "ghost-btn", href: location.href }, "Try again"))));
}

async function start() {
  const root = createRoot(document.getElementById("root")!);
  // The home page creates the board before it loads the framed views.
  if (!framed)
    try {
      await ensureBoard(BOARD);
    } catch (error) {
      root.render(h(Problem, { text: (error as Error).message }));
      return;
    }
  if (params.has("split")) {
    document.documentElement.style.setProperty("--me", "#22d3ee");
    root.render(h(Split));
  } else if (me) {
    setTabIdentity(me);
    root.render(h(Board, { me }));
  } else {
    document.documentElement.style.setProperty("--me", "#22d3ee");
    root.render(h(Landing));
  }
}
if (home) void import("./home").then((m) => m.startHome());
else void start();
