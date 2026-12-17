import {
  applyPatch,
  protocol,
  stable,
  type Shape,
  type Snapshot,
} from "@liverow/core";
type Status = "loading" | "live" | "reconnecting" | "denied" | "error";
export type View<R = unknown> = { status: Status; data?: R[] };
export type MutateOptions<A extends Shape = Shape> = {
  // Reuse an ID to repeat the same save safely. Generated when left out.
  id?: string;
  // Shows the change now. It is undone if the save fails, and replaced by the server's result when
  // that arrives. The function receives the latest rows and must not change them in place.
  optimistic?: (
    show: <N extends keyof A["queries"] & string>(
      name: N,
      args: A["queries"][N]["args"],
      change: (rows: A["queries"][N]["row"][]) => A["queries"][N]["row"][],
    ) => void,
  ) => void;
  // How long to repeat a save whose outcome is unknown. Defaults to 30 seconds with optimistic, else 0.
  retryFor?: number;
};
export type Client<A extends Shape = Shape> = {
  mutate<N extends keyof A["mutations"] & string>(
    name: N,
    args: A["mutations"][N]["args"],
    options?: string | MutateOptions<A>,
  ): Promise<A["mutations"][N]["result"]>;
  watch<N extends keyof A["queries"] & string>(
    name: N,
    args: A["queries"][N]["args"],
    listener: () => void,
  ): () => void;
  get<N extends keyof A["queries"] & string>(
    name: N,
    args: A["queries"][N]["args"],
  ): View<A["queries"][N]["row"]>;
};
type Entry = {
  key: string;
  name: string;
  args: unknown;
  id: string;
  listeners: Set<() => void>;
  view: View;
  snap?: Snapshot;
  room?: Channel;
  expiry?: ReturnType<typeof setTimeout>;
  pollId?: symbol;
  timer?: ReturnType<typeof setTimeout>;
  overlays: Overlay[];
};
type Overlay = {
  change: (rows: any[]) => any[];
  // Set once saved. Removed by the first result that includes the save.
  until?: { epoch?: string; version: number };
};
type Channel = {
  topic: string;
  entries: Set<Entry>;
  socket?: WebSocket;
  attempts: number;
  connecting?: boolean;
  retry?: ReturnType<typeof setTimeout>;
  close?: ReturnType<typeof setTimeout>;
  poll?: ReturnType<typeof setInterval>;
};
export type ClientOptions = {
  // The Worker's address. Defaults to the page's own.
  base?: string;
  // Sent with every request, for example a bearer token. Called each time so it can be refreshed.
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
};
// crypto.randomUUID exists only on secure pages (HTTPS or localhost). A page opened as
// http://192.168.x.x has getRandomValues but not randomUUID, so build a version 4 UUID from it.
export function randomId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export function createClient<A extends Shape = Shape>(
  options: string | ClientOptions = {},
): Client<A> {
  const { base = location.origin, headers } =
    typeof options === "string" ? { base: options } : options;
  const entries = new Map<string, Entry>(),
    rooms = new Map<string, Channel>();
  async function request<T>(path: string, body: unknown) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      // Login refresh shares the request deadline. A late token must never send a timed-out save.
      const credentials = headers
        ? await Promise.race([
            headers(),
            new Promise<never>((_, reject) => {
              controller.signal.addEventListener(
                "abort", () => reject(controller.signal.reason), { once: true },
              );
            }),
          ])
        : undefined;
      const response = await fetch(new URL("/sync/" + path, base), {
        method: "POST",
        credentials: "include",
        headers: { ...credentials, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok)
        throw Object.assign(Error("HTTP " + response.status), { status: response.status });
      return { response, value: (await response.json()) as T };
    } finally {
      clearTimeout(timer);
    }
  }
  const post = async <T>(path: string, body: unknown) =>
    (await request<T>(path, body)).value;
  function render(e: Entry, status: Status) {
    let data = e.snap?.data;
    if (data)
      for (const { change } of e.overlays)
        try {
          data = change(data);
        } catch (error) {
          console.error(error);
        }
    e.view = { status, data };
    for (const fn of e.listeners) fn();
  }
  function remove(e: Entry, overlay: Overlay) {
    const rest = e.overlays.filter((o) => o !== overlay);
    if (rest.length === e.overlays.length) return;
    e.overlays = rest;
    render(e, e.view.status);
  }
  async function mutate(
    name: string,
    args: unknown,
    options: string | MutateOptions<any> = {},
  ) {
    const {
      id = randomId(),
      optimistic,
      retryFor = optimistic ? 30000 : 0,
    } = typeof options === "string" ? { id: options } : options;
    const shown: [Entry, Overlay][] = [];
    optimistic?.((query: string, queryArgs: unknown, change) => {
      const e = entries.get(stable([query, queryArgs]));
      if (!e) return;
      const overlay: Overlay = { change };
      e.overlays = [...e.overlays, overlay];
      shown.push([e, overlay]);
      render(e, e.view.status);
    });
    const topics = [...new Set(shown.flatMap(([e]) => e.room?.topic ?? []))];
    const body = {
      name,
      args,
      mutationId: id,
      ...(topics.length && { topics }),
    };
    const deadline = Date.now() + retryFor;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      let result: any;
      try {
        ({ response: res, value: result } = await request("mutate", body));
      } catch (error) {
        const status = (error as { status?: number } | null)?.status ?? 0;
        // Refused for good, or out of time. Otherwise the save may have happened, so ask again.
        const wait = Math.min(5000, 500 * 2 ** attempt) * spread();
        if (
          (status >= 400 && status < 500 && status !== 429) ||
          Date.now() + wait >= deadline
        ) {
          for (const [e, overlay] of shown) remove(e, overlay);
          throw error;
        }
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      let versions: Record<string, number> = {};
      try {
        versions = JSON.parse(
          decodeURIComponent(res.headers.get("Sync-Versions") ?? "{}"),
        );
      } catch {}
      for (const [e, overlay] of shown) {
        const version = e.room && versions[e.room.topic];
        if (version === undefined) {
          // An older server or a repeated save. Ask for a fresh result and settle on it.
          overlay.until = {
            epoch: e.snap?.epoch,
            version: e.snap?.version ?? 0,
          };
          if (e.room) send(e.room, e);
        } else if (e.snap && e.snap.version >= version) remove(e, overlay);
        else overlay.until = { epoch: e.snap?.epoch, version };
        // Never keep showing a guess that no result confirms.
        setTimeout(() => remove(e, overlay), 10000);
      }
      return result;
    }
  }
  function update(e: Entry, status: Status, snap?: Snapshot) {
    if (status === "denied" || status === "error") {
      // An HTTP read started before this decision may still be in flight.
      delete e.pollId;
      clearTimeout(e.expiry);
      delete e.snap;
    }
    if (snap) {
      if (e.snap?.epoch === snap.epoch && e.snap.version > snap.version) return;
      e.snap = snap;
      e.overlays = e.overlays.filter(
        ({ until }) =>
          !until ||
          (until.epoch === snap.epoch && snap.version < until.version),
      );
      clearTimeout(e.expiry);
      if (snap.expires !== undefined) {
        if (snap.expires <= Date.now()) {
          update(e, "denied");
          return;
        }
        e.expiry = setTimeout(
          () => {
            update(e, "denied");
            if (e.room) send(e.room, e);
          },
          Math.min(2147483647, snap.expires - Date.now()),
        );
      }
    }
    render(e, status);
  }
  function send(c: Channel, e: Entry) {
    if (c.socket?.readyState === 1)
      c.socket.send(
        JSON.stringify({
          v: protocol,
          type: "subscribe",
          subId: e.id,
          query: e.name,
          args: e.args,
          epoch: e.snap?.epoch,
          version: e.snap?.version,
          queryHash: e.snap?.queryHash,
          unchanged: true,
          patch: true,
        }),
      );
  }
  async function poll(e: Entry, c: Channel) {
    const socket = c.socket;
    const request = (e.pollId = Symbol());
    try {
      const snap = await post<Snapshot>("read", { name: e.name, args: e.args });
      if (
        e.pollId === request &&
        e.room === c &&
        socket === c.socket &&
        c.socket?.readyState !== 1
      )
        update(e, "live", snap);
    } catch (err) {
      if (
        e.pollId === request &&
        e.room === c &&
        socket === c.socket &&
        c.socket?.readyState !== 1 &&
        [401, 403].includes((err as any)?.status)
      )
        update(e, "denied");
    }
  }
  function retry(c: Channel) {
    if (!c.entries.size || c.retry) return;
    for (const e of c.entries)
      if (!["denied", "error"].includes(e.view.status))
        update(e, "reconnecting");
    if (++c.attempts >= 3 && !c.poll) {
      const run = () =>
        c.entries.forEach((e) => {
          if (e.view.status !== "denied") void poll(e, c);
        });
      run();
      c.poll = setInterval(run, 15000);
    }
    c.retry = setTimeout(
      () => {
        c.retry = undefined;
        void connect(c);
      },
      Math.min(
        30000,
        500 * 2 ** Math.min(c.attempts - 1, 7) * (0.75 + Math.random() * 0.5),
      ),
    );
  }
  // Each query has its own access rule, so any permitted query on the topic can open the socket.
  async function ticketFor(c: Channel) {
    for (const e of c.entries) {
      try {
        const { ticket } = await post<{ ticket: string }>("ticket", {
          name: e.name,
          args: e.args,
        });
        if (e.view.status === "denied") update(e, "reconnecting");
        return ticket;
      } catch (err) {
        if (![401, 403].includes((err as any)?.status)) throw err;
        update(e, "denied");
      }
    }
  }
  async function connect(c: Channel, initial?: string) {
    if (!c.entries.size) return;
    c.connecting = true;
    try {
      const ticket = initial ?? (await ticketFor(c));
      if (rooms.get(c.topic) !== c || !c.entries.size) return;
      if (!ticket) {
        retry(c);
        return;
      }
      const url = new URL("/sync/socket", base);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const ws = (c.socket = new WebSocket(url, ticket));
      // A half-open connection never reports a close. Replace it after an unanswered heartbeat.
      let alive = true;
      const beat = setInterval(() => {
        if (c.socket === ws && alive) {
          alive = false;
          if (ws.readyState === 1) ws.send("ping");
          return;
        }
        clearInterval(beat);
        ws.close();
        if (c.socket !== ws) return;
        c.socket = undefined;
        retry(c);
      }, 20000);
      ws.onopen = () => {
        if (c.socket !== ws) return;
        for (const sub of c.entries) send(c, sub);
      };
      ws.onmessage = (ev) => {
        if (c.socket !== ws) return;
        alive = true;
        if (ev.data === "pong") return;
        const m = JSON.parse(ev.data);
        const sub = [...c.entries].find((s) => s.id === m.subId);
        if (m.v !== protocol) {
          ws.close();
          return;
        }
        if (!sub) return;
        if (m.type === "patch") {
          try {
            const snap = sub.snap;
            if (
              snap?.epoch !== m.epoch ||
              snap?.version !== m.base ||
              snap?.queryHash !== m.queryHash
            )
              throw Error("Patch does not fit");
            m.data = applyPatch(snap!.data, m.data);
            m.type = "result";
            delete m.base;
          } catch {
            // Ask for the whole result.
            delete sub.snap;
            send(c, sub);
            return;
          }
        }
        // The topic moved on but this result did not.
        if (
          m.type === "current" &&
          m.base !== undefined &&
          sub.snap?.epoch === m.epoch &&
          sub.snap?.version === m.base &&
          sub.snap?.queryHash === m.queryHash
        )
          sub.snap = { ...sub.snap!, version: m.version };
        if (
          m.type === "current" &&
          (!sub.snap ||
            sub.snap.epoch !== m.epoch ||
            sub.snap.version !== m.version ||
            sub.snap.queryHash !== m.queryHash)
        ) {
          send(c, sub);
          return;
        }
        if (m.type === "result" || m.type === "current") {
          // An older fallback may finish after this socket has already disconnected again.
          delete sub.pollId;
          c.attempts = 0;
          clearInterval(c.poll);
          c.poll = undefined;
          update(
            sub,
            "live",
            m.type === "result"
              ? m
              : ({ ...sub.snap, expires: m.expires } as Snapshot),
          );
        } else if (m.type === "denied") {
          update(sub, "denied");
          // Ask again occasionally in case access is granted while the page stays open.
          clearTimeout(sub.timer);
          sub.timer = setTimeout(() => {
            if (sub.room === c && sub.view.status === "denied") send(c, sub);
          }, 30000);
        } else if (m.type === "error") {
          if (m.retryable) ws.close();
          else update(sub, "error");
        }
      };
      ws.onclose = (ev) => {
        clearInterval(beat);
        if (c.socket !== ws) return;
        c.socket = undefined;
        if (ev.code === 4001) for (const s of c.entries) update(s, "denied");
        retry(c);
      };
    } catch {
      retry(c);
    } finally {
      c.connecting = false;
    }
  }
  async function attach(e: Entry) {
    try {
      const { ticket, topic } = await post<{ ticket: string; topic: string }>(
        "ticket",
        { name: e.name, args: e.args },
      );
      if (entries.get(e.key) !== e) return;
      let c = rooms.get(topic);
      const fresh = !c;
      if (!c) {
        c = { topic, entries: new Set(), attempts: 0 };
        rooms.set(topic, c);
      }
      clearTimeout(c.close);
      e.room = c;
      c.entries.add(e);
      if (fresh || (!c.socket && !c.retry && !c.connecting))
        void connect(c, ticket);
      else send(c, e);
    } catch (err) {
      if (entries.get(e.key) !== e) return;
      const status = (err as any)?.status;
      if (status === 403 || status === 401) {
        update(e, "denied");
        e.timer = setTimeout(() => attach(e), 30000 * spread());
      } else if (status === 400) update(e, "error");
      else {
        update(e, "reconnecting");
        e.timer = setTimeout(() => attach(e), 1500 * spread());
      }
    }
  }
  return {
    mutate,
    watch(name, args, listener) {
      const key = stable([name, args]);
      let e = entries.get(key);
      if (!e) {
        e = {
          name,
          args,
          key,
          id: randomId(),
          listeners: new Set(),
          view: { status: "loading" },
          overlays: [],
        };
        entries.set(key, e);
        void attach(e);
      }
      const subscription = () => listener();
      e.listeners.add(subscription);
      return () => {
        if (!e.listeners.delete(subscription)) return;
        if (e.listeners.size) return;
        entries.delete(key);
        clearTimeout(e.timer);
        clearTimeout(e.expiry);
        const c = e.room;
        if (!c) return;
        if (c.socket?.readyState === 1)
          c.socket.send(
            JSON.stringify({ v: protocol, type: "unsubscribe", subId: e.id }),
          );
        c.entries.delete(e);
        delete e.room;
        if (!c.entries.size)
          c.close = setTimeout(() => {
            clearInterval(c.poll);
            clearTimeout(c.retry);
            const ws = c.socket;
            c.socket = undefined;
            ws?.close();
            rooms.delete(c.topic);
          }, 250);
      };
    },
    get: (name, args) =>
      (entries.get(stable([name, args]))?.view ?? loading) as View<any>,
  };
}
// Keep viewers from asking again at the same moment.
const spread = () => 0.75 + Math.random() * 0.5;
const loading: View = { status: "loading" };
export { livePages, type Pages, type PageOptions } from "./pages";
