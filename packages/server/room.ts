import { DurableObject } from "cloudflare:workers";
import { diff, protocol, stable } from "@liverow/core";
import {
  Failure,
  storeFor,
  queryInfo,
  readGroups,
  partName,
  report,
  type App,
  type Env,
  type SubscriptionGroup,
  type User,
} from "./index";
type Sub = {
  subId: string;
  query: string;
  args: unknown;
  epoch?: string;
  version?: number;
  queryHash?: string;
  // This client accepts "current" with a base version. Set only for clients that ask for it.
  unchanged?: boolean;
  // Likewise for "patch", which sends only changed rows.
  patch?: boolean;
  dataHash?: string;
};
type Attachment = {
  topic: string;
  user: User;
  subs: Sub[];
  window: number;
  count: number;
};
type Target = { ws: WebSocket; subId: string };
async function digest(text: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return btoa(String.fromCharCode(...new Uint8Array(bytes).slice(0, 16)));
}
const size = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
const maxRoomSockets = 1200;
export function makeRoom<E extends Env>(
  app: App<E>,
): new (ctx: DurableObjectState, env: E) => DurableObject<E> {
  return class Room extends DurableObject<E> {
    private dirty = false;
    private joining: Target[] = [];
    private joined?: Promise<void>;
    private draining?: Promise<void>;
    private refreshing?: Promise<void>;
    private known?: number[];
    private registered = false;
    // Rows last sent per result, for patches. Lost on hibernation, which costs one full result.
    private sent = new Map<string, { hash: string; rows: string[] }>();
    private tail: Promise<unknown> = Promise.resolve();
    constructor(ctx: DurableObjectState, env: E) {
      super(ctx, env);
      // Answered by the runtime, so client heartbeats do not wake a hibernating room.
      ctx.setWebSocketAutoResponse(
        new WebSocketRequestResponsePair("ping", "pong"),
      );
    }
    private failed(error: unknown, topic?: string) {
      report(
        app,
        this.env,
        (work) => this.ctx.waitUntil(work),
        "sync.read_failed",
        error,
        topic === undefined ? {} : { topic },
      );
    }
    private serial<T>(fn: () => Promise<T>) {
      const next = this.tail.then(fn);
      this.tail = next.catch(() => {});
      return next;
    }
    async fetch(r: Request) {
      if (new URL(r.url).pathname === "/inspect")
        return Response.json({
          viewers: this.ctx.getWebSockets().length,
          parts: await this.parts(),
        });
      if (new URL(r.url).pathname === "/notify") {
        const { topic } = await r.json<{ topic: string }>();
        this.dirty = true;
        // Only the read takes a place in the queue, so a slow part never delays viewers joining here.
        this.draining ??= (async () => {
          try {
            // Start after the assignment above, so a failure always clears it.
            await null;
            const db = storeFor(app, this.env);
            while (this.dirty) {
              this.dirty = false;
              const clock = await db.clock(topic);
              if (clock && clock.version > clock.acked) {
                // Handled means every part finished. A failure leaves the topic for the minute check.
                await Promise.all([
                  this.serial(() => this.refresh()),
                  this.forward(topic),
                ]);
                await db.acknowledge(topic, clock.epoch, clock.version);
              }
            }
          } finally {
            this.draining = undefined;
          }
        })();
        await this.draining;
        return new Response(null, { status: 204 });
      }
      if (new URL(r.url).pathname === "/refresh") {
        // From the main room. Calls arriving during a run share one more run.
        await (this.refreshing ??= this.serial(async () => {
          this.refreshing = undefined;
          await this.refresh();
        }));
        return new Response(null, { status: 204 });
      }
      if (new URL(r.url).pathname === "/register") {
        const { part } = await r.json<{ part: number }>();
        const parts = await this.parts();
        if (!parts.includes(part)) {
          this.known = [...parts, part];
          await this.ctx.storage.put("parts", this.known);
        }
        return new Response(null, { status: 204 });
      }
      if (new URL(r.url).pathname === "/sweep") {
        let at = (await this.ctx.storage.get<number>("armed")) ?? null;
        if (r.method !== "GET") {
          const change = (await r.json<{ at: number }>()).at;
          if (r.method === "POST") {
            at = Math.max(at ?? 0, change);
            await this.ctx.storage.put("armed", at);
          } else if (at === change) {
            at = null;
            await this.ctx.storage.delete("armed");
          }
        }
        return Response.json({ at });
      }
      if (new URL(r.url).pathname === "/backlog") {
        if (r.method === "POST")
          await this.ctx.storage.put(
            "backlog",
            (await r.json<{ topic: string | null }>()).topic,
          );
        return Response.json({
          topic: (await this.ctx.storage.get<string | null>("backlog")) ?? null,
        });
      }
      if (this.ctx.getWebSockets().length >= maxRoomSockets)
        return new Response("busy", { status: 429 });
      const { user, topic, part } = JSON.parse(r.headers.get("X-Session")!);
      // Before accepting, so no change can be missed between the two.
      if (part && !this.registered) {
        await this.call(topic, "register", { part });
        this.registered = true;
      }
      const tag = await digest(user.id);
      if (user.expires <= Date.now())
        return new Response("session expired", { status: 403 });
      // Registration and hashing can overlap with other connections.
      if (
        this.ctx.getWebSockets().length >= maxRoomSockets ||
        (app.socketsPerUser &&
          this.ctx.getWebSockets(tag).length >= app.socketsPerUser)
      )
        return new Response("busy", { status: 429 });
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server, [tag]);
      server.serializeAttachment({
        user,
        topic,
        subs: [],
        window: Date.now(),
        count: 0,
      });
      await this.arm(user.expires);
      return new Response(null, {
        status: 101,
        webSocket: client,
        headers: {
          "Sec-WebSocket-Protocol": r.headers.get("Sec-WebSocket-Protocol")!,
        },
      });
    }
    private async parts() {
      return (this.known ??=
        (await this.ctx.storage.get<number[]>("parts")) ?? []);
    }
    private async call(room: string, path: string, body: object) {
      const stub = this.env.ROOMS.get(this.env.ROOMS.idFromName(room));
      // Cleared on reply. A timer left running would keep this room from hibernating.
      let timer: ReturnType<typeof setTimeout>;
      const late = new Promise<never>((_, fail) => {
        timer = setTimeout(
          () => fail(Error("Room " + path + " timed out")),
          20000,
        );
      });
      const res = await Promise.race([
        stub.fetch("https://room/" + path, {
          method: "POST",
          body: JSON.stringify(body),
        }),
        late,
      ]).finally(() => clearTimeout(timer));
      if (!res.ok) throw Error("Room " + path + " failed");
    }
    // Parts are remembered, so viewers stay served after the number is lowered.
    private async forward(topic: string) {
      const parts = await this.parts();
      await Promise.all(
        parts.map((part) => this.call(partName(topic, part), "refresh", {})),
      );
    }
    private async arm(until: number) {
      const alarm = await this.ctx.storage.getAlarm();
      if (!alarm || alarm > until) await this.ctx.storage.setAlarm(until);
    }
    async alarm() {
      await this.serial(() => this.refresh());
    }
    async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
      const a = ws.deserializeAttachment() as Attachment;
      if (
        typeof message !== "string" ||
        size(message) > 8192 ||
        Date.now() >= a.user.expires
      ) {
        ws.close(1008, "invalid or expired");
        return;
      }
      if (Date.now() - a.window >= 60000) {
        a.window = Date.now();
        a.count = 0;
      }
      if (++a.count > 120) {
        ws.close(1008, "rate limit");
        return;
      }
      ws.serializeAttachment(a);
      let subId = "";
      try {
        let m;
        try {
          m = JSON.parse(message);
        } catch {
          throw new Failure(400, "invalid_message");
        }
        if (
          !m ||
          m.v !== protocol ||
          typeof m.subId !== "string" ||
          !m.subId ||
          m.subId.length > 80
        )
          throw new Failure(400, "invalid_message");
        subId = m.subId;
        if (!["subscribe", "unsubscribe"].includes(m.type))
          throw new Failure(400, "unknown_message");
        const subs = a.subs.filter((s) => s.subId !== subId);
        if (m.type === "subscribe") {
          const info = queryInfo(app, m.query, m.args);
          if (info.topic !== a.topic || subs.length >= 20)
            throw new Failure(400, "invalid_subscription");
          subs.push({
            subId,
            query: m.query,
            args: info.args,
            epoch: m.epoch,
            version: m.version,
            queryHash: m.queryHash,
            unchanged: m.unchanged === true || undefined,
            patch: m.patch === true || undefined,
          });
        }
        if (size({ ...a, subs }) + subs.length * 240 > 16000)
          throw new Failure(413, "attachment_limit");
        a.subs = subs;
        ws.serializeAttachment(a);
        if (m.type !== "subscribe") return;
        // Subscriptions arriving during a read share the next one, so a reconnect storm costs few batches.
        this.joining.push({ ws, subId });
        await (this.joined ??= this.serial(async () => {
          this.joined = undefined;
          const targets = this.joining.splice(0);
          try {
            await this.refresh(targets);
          } catch (e) {
            this.failed(e);
            for (const t of targets)
              this.post(t.ws, t.subId, {
                type: "error",
                code: "read_failed",
                retryable: true,
              });
          }
        }));
      } catch (e) {
        this.post(ws, subId, {
          type: "error",
          code: e instanceof Failure ? e.message : "read_failed",
          retryable: !(e instanceof Failure),
        });
      }
    }
    // Data is encoded once and shared by every viewer of the same result.
    private post(ws: WebSocket, subId: string, message: object, data?: string) {
      try {
        const head = JSON.stringify({ v: protocol, subId, ...message });
        ws.send(
          data === undefined
            ? head
            : head.slice(0, -1) + ',"data":' + data + "}",
        );
      } catch {
        ws.close(1011, "reconnect");
      }
    }
    // Read in bounded batches. One failing query must not hold back the rest of the room.
    private async read(topic: string, groups: SubscriptionGroup[]) {
      const results: (
        Awaited<ReturnType<typeof readGroups>>[number] | Error
      )[] = [];
      for (let i = 0; i < groups.length; i += 20) {
        const chunk = groups.slice(i, i + 20);
        try {
          results.push(...(await readGroups(this.env, app, chunk)));
        } catch (failure) {
          // Rejects when the database itself is unavailable. The minute check then retries.
          await storeFor(app, this.env).clock(topic);
          this.failed(failure, topic);
          for (const group of chunk)
            results.push(
              await readGroups(this.env, app, [group]).then(
                ([r]) => r,
                (e) => (e instanceof Error ? e : Error(String(e))),
              ),
            );
        }
      }
      return results;
    }
    private async refresh(only?: Target[]) {
      const groups = new Map<
        string,
        { targets: (Target & { user: User })[]; sub: Sub }
      >();
      let until = Infinity,
        topic = "";
      const visit = (ws: WebSocket, id?: string) => {
        const a = ws.deserializeAttachment() as Attachment;
        if (a.user.expires <= Date.now()) {
          ws.close(4001, "session expired");
          return;
        }
        topic = a.topic;
        until = Math.min(until, a.user.expires);
        for (const s of a.subs) {
          if (id && id !== s.subId) continue;
          const key = stable([s.query, s.args]);
          if (!groups.has(key)) groups.set(key, { targets: [], sub: s });
          groups.get(key)!.targets.push({ ws, subId: s.subId, user: a.user });
        }
      };
      if (only) for (const t of only) visit(t.ws, t.subId);
      else for (const ws of this.ctx.getWebSockets()) visit(ws);
      const batches = [...groups];
      const results = await this.read(
        topic,
        batches.map(([, { targets, sub }]) => ({
          name: sub.query,
          raw: sub.args,
          users: targets.map((t) => t.user),
        })),
      );
      const encoded = new Map<
        unknown,
        { json: string; hash: string; patch?: { from: string; ops: string } }
      >();
      for (const result of results)
        for (const snap of Array.isArray(result) ? result : []) {
          if (!snap || snap instanceof Error || encoded.has(snap.data))
            continue;
          const rows = snap.data.map((row) => JSON.stringify(row));
          const json = "[" + rows.join(",") + "]";
          const hash = await digest(json);
          const last = this.sent.get(snap.queryHash);
          const ops =
            last && last.hash !== hash ? diff(last.rows, rows) : undefined;
          encoded.set(snap.data, {
            json,
            hash,
            patch: ops && last ? { from: last.hash, ops } : undefined,
          });
          this.sent.delete(snap.queryHash);
          this.sent.set(snap.queryHash, { hash, rows });
          if (this.sent.size > 40)
            this.sent.delete(this.sent.keys().next().value!);
        }
      for (const [index, [key, { targets }]] of batches.entries()) {
        const snaps = results[index];
        targets.forEach(({ ws, subId }, i) => {
          // Messages can change subscriptions during the read.
          const a = ws.deserializeAttachment() as Attachment;
          const s = a.subs.find(
            (x) => x.subId === subId && stable([x.query, x.args]) === key,
          );
          if (!s) return;
          const snap = Array.isArray(snaps) ? snaps[i] : snaps;
          let msg: { type: string; [field: string]: unknown },
            body: string | undefined;
          if (snap instanceof Error) {
            const known = snap instanceof Failure;
            msg = {
              type: "error",
              code: known ? snap.message : "read_failed",
              retryable: !known,
            };
            a.subs = a.subs.filter((x) => x !== s);
          } else if (!snap || snap.expires <= Date.now()) {
            msg = { type: "denied" };
            a.subs = a.subs.filter((x) => x !== s);
          } else {
            until = Math.min(until, snap.expires);
            const { version, epoch, queryHash, expires, data } = snap;
            const { json, hash, patch } = encoded.get(data)!;
            const current =
              s.epoch === epoch &&
              s.version === version &&
              s.queryHash === queryHash;
            const follows =
              s.epoch === epoch &&
              s.queryHash === queryHash &&
              s.version! < version;
            const same = s.unchanged && follows && s.dataHash === hash;
            msg = { expires, version, epoch, queryHash, type: "current" };
            if (same) msg.base = s.version;
            else if (
              !current &&
              follows &&
              s.patch &&
              patch &&
              s.dataHash === patch.from
            ) {
              msg.type = "patch";
              msg.base = s.version;
              body = patch.ops;
            } else if (!current) {
              msg.type = "result";
              body = json;
            }
            Object.assign(s, { version, epoch, queryHash });
            // Known only after this room sent it, never from what a client claims.
            if ((s.unchanged || s.patch) && body !== undefined)
              s.dataHash = hash;
          }
          ws.serializeAttachment(a);
          this.post(ws, subId, msg, body);
          // A viewer without access gives its slot back. Its client retries through a checked ticket.
          if (msg.type === "denied" && !a.subs.length)
            ws.close(4003, "no access");
        });
      }
      if (Number.isFinite(until)) await this.arm(until);
    }
    webSocketClose(ws: WebSocket, code: number) {
      ws.close(code >= 3000 && code <= 4999 ? code : 1000);
    }
  };
}
