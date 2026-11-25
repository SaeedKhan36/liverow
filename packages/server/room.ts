import { DurableObject } from "cloudflare:workers";
import { protocol, stable } from "@liverow/core";
import {
  Failure,
  storeFor,
  queryInfo,
  readGroups,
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
};
type Attachment = {
  topic: string;
  user: User;
  subs: Sub[];
  window: number;
  count: number;
};
type Target = { ws: WebSocket; subId: string };
const size = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
export function makeRoom<E extends Env>(
  app: App<E>,
): new (ctx: DurableObjectState, env: E) => DurableObject<E> {
  return class Room extends DurableObject<E> {
    private dirty = false;
    private joining: Target[] = [];
    private joined?: Promise<void>;
    private draining?: Promise<void>;
    private tail: Promise<unknown> = Promise.resolve();
    constructor(ctx: DurableObjectState, env: E) {
      super(ctx, env);
      // Answered by the runtime, so client heartbeats do not wake a hibernating room.
      ctx.setWebSocketAutoResponse(
        new WebSocketRequestResponsePair("ping", "pong"),
      );
    }
    private serial<T>(fn: () => Promise<T>) {
      const next = this.tail.then(fn);
      this.tail = next.catch(() => {});
      return next;
    }
    async fetch(r: Request) {
      if (new URL(r.url).pathname === "/notify") {
        const { topic } = await r.json<{ topic: string }>();
        this.dirty = true;
        this.draining ??= this.serial(async () => {
          const db = storeFor(app, this.env);
          try {
            while (this.dirty) {
              this.dirty = false;
              const clock = await db.clock(topic);
              if (clock && clock.version > clock.acked) {
                await this.refresh();
                await db.acknowledge(topic, clock.epoch, clock.version);
              }
            }
          } finally {
            this.draining = undefined;
          }
        });
        await this.draining;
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
      if (this.ctx.getWebSockets().length >= 1200)
        return new Response("busy", { status: 429 });
      const { user, topic } = JSON.parse(r.headers.get("X-Session")!);
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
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
        const m = JSON.parse(message);
        if (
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
          });
        }
        if (size({ ...a, subs }) + subs.length * 180 > 16000)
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
            report("sync.read_failed", e);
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
    private post(ws: WebSocket, subId: string, message: object) {
      try {
        ws.send(JSON.stringify({ v: protocol, subId, ...message }));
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
          report("sync.read_failed", failure, { topic });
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
          let msg;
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
            const { version, epoch, queryHash, expires } = snap;
            const current =
              s.epoch === epoch &&
              s.version === version &&
              s.queryHash === queryHash;
            msg = current
              ? { type: "current", expires, version, epoch, queryHash }
              : { type: "result", ...snap };
            Object.assign(s, { version, epoch, queryHash });
          }
          ws.serializeAttachment(a);
          this.post(ws, subId, msg);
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
