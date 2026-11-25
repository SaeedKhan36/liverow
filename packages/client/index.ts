import { protocol, stable, type Shape, type Snapshot } from "@liverow/core";
type Status = "loading" | "live" | "reconnecting" | "denied" | "error";
export type View<R = unknown> = { status: Status; data?: R[] };
export type Client<A extends Shape = Shape> = {
  mutate<N extends keyof A["mutations"] & string>(
    name: N,
    args: A["mutations"][N]["args"],
    mutationId?: string,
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
  pollId?: number;
  timer?: ReturnType<typeof setTimeout>;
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
export function createClient<A extends Shape = Shape>(
  options: string | ClientOptions = {},
): Client<A> {
  const { base = location.origin, headers } =
    typeof options === "string" ? { base: options } : options;
  const entries = new Map<string, Entry>(),
    rooms = new Map<string, Channel>();
  async function post<T>(path: string, body: unknown) {
    const res = await fetch(new URL("/sync/" + path, base), {
      method: "POST",
      credentials: "include",
      headers: { ...(await headers?.()), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok)
      throw Object.assign(Error("HTTP " + res.status), { status: res.status });
    return res.json() as Promise<T>;
  }
  function update(e: Entry, status: Status, snap?: Snapshot) {
    if (status === "denied" || status === "error") {
      clearTimeout(e.expiry);
      delete e.snap;
    }
    if (snap) {
      if (e.snap?.epoch === snap.epoch && e.snap.version > snap.version) return;
      e.snap = snap;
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
    e.view = { status, data: e.snap?.data };
    for (const fn of e.listeners) fn();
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
        }),
      );
  }
  async function poll(e: Entry, c: Channel) {
    const socket = c.socket;
    const request = (e.pollId = (e.pollId ?? 0) + 1);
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
        e.room === c &&
        c.socket?.readyState !== 1 &&
        [401, 403].includes((err as any).status)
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
        if (![401, 403].includes((err as any).status)) throw err;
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
      const status = (err as any).status;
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
    mutate: (name, args, mutationId = crypto.randomUUID()) =>
      post("mutate", { name, args, mutationId }),
    watch(name, args, listener) {
      const key = stable([name, args]);
      let e = entries.get(key);
      if (!e) {
        e = {
          name,
          args,
          key,
          id: crypto.randomUUID(),
          listeners: new Set(),
          view: { status: "loading" },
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
