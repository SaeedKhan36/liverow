import {
  stable,
  Failure,
  type Store,
  type Sql,
  type Row,
  type Rows,
} from "@liverow/core";
import { d1Store } from "@liverow/d1";
export { Failure, topicKey, type Sql } from "@liverow/core";
export type Env = {
  DB?: D1Database;
  ROOMS: DurableObjectNamespace;
  SYNC_SECRET: string;
  // Still accepted while a rotation rolls out. Remove it after two minutes.
  SYNC_SECRET_PREVIOUS?: string;
  SYNC_METRICS?: string;
  SYNC_DEBUG_ERRORS?: string;
  SYNC_RATE_LIMIT?: {
    limit(input: { key: string }): Promise<{ success: boolean }>;
  };
};
export type User = { id: string; expires: number };
type Schema<T> = { parse(v: unknown): T };
type Query<T, R = unknown> = {
  // Only for types: row: {} as { id: number }. Never read at runtime.
  row?: R;
  args: Schema<T>;
  revision: string;
  topic: (a: T) => string;
  template: string;
  reads: string[];
  // Return user, audience, and optionally expires (Unix milliseconds) for each permitted viewer.
  access: (args: T, users: string[]) => Sql;
  audiences: Record<string, (args: T) => Sql | Sql[]>;
  limit?: number;
};
type Mutation<T, R = unknown> = {
  args: Schema<T>;
  build: (args: T, user: User) => { guards: Sql[]; writes: Sql[]; result: R };
};
export type FailureEvent = {
  event:
    | "sync.notify_failed"
    | "sync.sweep_failed"
    | "sync.read_failed"
    | "sync.request_failed";
  topic?: string;
  path?: string;
  error: string;
  // Alerts of this kind left out since the last one.
  suppressed: number;
};
export const liveQuery = <T, R = unknown>(q: Query<T, R>) => q;
export const mutation = <T, R = unknown>(m: Mutation<T, R>) => m;
export type App<E extends Env = Env> = {
  store?: (env: E) => Store;
  // "always" queries the database every minute. "after-writes" skips the minute check while no
  // engine write has happened, so an idle database can sleep. Direct SQL edits then wait.
  // Called for failures, to alert someone. At most once a minute per event in each running copy.
  onFailure?: (failure: FailureEvent, env: E) => unknown;
  // Pending topics one minute check takes on. Defaults to 512, which suits the free plan's limits.
  sweepTopics?: number;
  // How many rooms share a topic's viewers, up to 64. One room holds 1,200. Each change reads the
  // topic's queries once per room. Raising or lowering it later is safe.
  parts?: (topic: string, env: E) => number;
  // Most connections one user ID may hold in a room. Leave unset if guests share an ID.
  socketsPerUser?: number;
  // Other sites allowed to call this Worker from a browser, for example "https://app.example.com".
  origins?: string[];
  sweep?: "always" | "after-writes";
  rules: Record<string, { topics: readonly string[] }>;
  queries: Record<string, Query<any, any>>;
  mutations: Record<string, Mutation<any, any>>;
  authenticate: (r: Request, e: E) => Promise<User>;
};
// Keeps the query and mutation names for Api.
export const defineApp = <
  E extends Env,
  Q extends App<E>["queries"],
  M extends App<E>["mutations"],
>(
  app: Omit<App<E>, "queries" | "mutations"> & { queries: Q; mutations: M },
) => app;
// In browser code: import type { Api } from this package and pass Api<typeof app> to createClient.
export type Api<
  A extends {
    queries: Record<string, Query<any, any>>;
    mutations: Record<string, Mutation<any, any>>;
  },
> = {
  queries: {
    [N in keyof A["queries"]]: A["queries"][N] extends Query<infer T, infer R>
      ? { args: T; row: R }
      : never;
  };
  mutations: {
    [N in keyof A["mutations"]]: A["mutations"][N] extends Mutation<
      infer T,
      infer R
    >
      ? { args: T; result: R }
      : never;
  };
};
export function storeFor<E extends Env>(app: App<E>, env: E): Store {
  if (app.store) return app.store(env);
  if (!env.DB) throw Error("Configure a database binding or store adapter");
  return d1Store(env.DB);
}
const own = <T>(map: Record<string, T>, name: unknown) =>
  typeof name === "string" && Object.hasOwn(map, name) ? map[name] : undefined;
function parse<T>(schema: Schema<T>, value: unknown) {
  try {
    return schema.parse(value);
  } catch {
    throw new Failure(400, "invalid_args");
  }
}
export function queryInfo(app: App<any>, name: string, raw: unknown) {
  const q = own(app.queries, name);
  if (!q) throw new Failure(400, "unknown_query");
  const args = parse(q.args, raw);
  const topic = q.topic(args);
  if (typeof topic !== "string" || !topic || topic.includes("\0"))
    throw new Failure(400, "invalid_topic");
  return { q, args, topic };
}
const deadline = (user: User, row?: Row) =>
  Math.min(user.expires, Number(row?.expires ?? user.expires));
async function permitted(
  env: Env,
  app: App<any>,
  name: string,
  raw: unknown,
  user: User,
) {
  const { q, args, topic } = queryInfo(app, name, raw);
  const { sets } = await storeFor(app, env).snapshot([
    q.access(args, [user.id]),
  ]);
  const row = sets[0].results.find((r) => r.user === user.id);
  if (
    !row ||
    !Object.hasOwn(q.audiences, String(row.audience)) ||
    !(deadline(user, row) > Date.now())
  )
    throw new Failure(403, "denied");
  return topic;
}
export type SubscriptionGroup = { name: string; raw: unknown; users: User[] };
function prepareGroup(
  db: Store,
  app: App<any>,
  { name, raw, users }: SubscriptionGroup,
) {
  const { q, args, topic } = queryInfo(app, name, raw);
  const groups = Object.entries(q.audiences);
  const limit = q.limit ?? 200;
  const projections = groups.map(([, build]) => {
    const query = build(args);
    const batch =
      typeof query[0] === "string" ? [query as Sql] : (query as Sql[]);
    return batch.map((sql) => db.limited(sql, limit + 1));
  });
  const statements = [
    db.clockStatement(topic),
    q.access(args, [...new Set(users.map((u) => u.id))]),
    ...projections.flat(),
  ];
  async function project([clock, access, ...sets]: Rows[]) {
    const byUser = new Map(access.results.map((row) => [row.user, row]));
    if (byUser.size !== access.results.length)
      throw Error("Access query returned duplicate principals");
    const audienceHashes = await Promise.all(
      groups.map(async ([audience]) => {
        const bytes = await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(stable([name, args, q.revision, audience])),
        );
        return Array.from(new Uint8Array(bytes), (n) =>
          n.toString(16).padStart(2, "0"),
        ).join("");
      }),
    );
    let offset = 0;
    const payloads = projections.map((projection) => {
      const rows = sets
        .slice(offset, offset + projection.length)
        .map((set) => set.results);
      offset += projection.length;
      const data = rows.length === 1 ? rows[0] : rows;
      return {
        data,
        count: rows.reduce((n, part) => n + part.length, 0),
        bytes: new TextEncoder().encode(JSON.stringify(data)).length,
      };
    });
    return users.map((user) => {
      const rule = byUser.get(user.id),
        i = groups.findIndex(([key]) => key === rule?.audience);
      const expires = deadline(user, rule);
      if (!Number.isFinite(expires) || expires <= Date.now() || i < 0)
        return null;
      const { data, bytes, count } = payloads[i];
      if (count > limit || bytes > 262144)
        return new Failure(413, "result_limit");
      return {
        version: Number(clock.results[0].version),
        epoch: String(clock.results[0].epoch),
        expires,
        data,
        queryHash: audienceHashes[i],
      };
    });
  }
  return { statements, project };
}
export async function readGroups(
  env: Env,
  app: App<any>,
  groups: SubscriptionGroup[],
) {
  if (!groups.length) return [];
  const db = storeFor(app, env);
  const plans = groups.map((g) => prepareGroup(db, app, g));
  const { sets: rows, rowsRead } = await db.snapshot(
    plans.flatMap((p) => p.statements),
  );
  if (env.SYNC_METRICS === "1")
    console.log(
      JSON.stringify({
        event: "sync.read",
        groups: plans.length,
        viewers: groups.reduce((n, g) => n + g.users.length, 0),
        rowsRead,
      }),
    );
  let offset = 0;
  return Promise.all(
    plans.map((plan) => {
      const start = offset;
      offset += plan.statements.length;
      return plan.project(rows.slice(start, offset));
    }),
  );
}
async function write<E extends Env>(
  env: E,
  app: App<E>,
  body: any,
  user: User,
  ctx: ExecutionContext,
) {
  const m = own(app.mutations, body.name);
  if (
    !m ||
    typeof body.mutationId !== "string" ||
    !body.mutationId.length ||
    body.mutationId.length > 128
  )
    throw new Failure(400, "invalid_mutation");
  const args = parse(m.args, body.args),
    id = body.mutationId;
  const { guards, writes, result } = m.build(args, user);
  // Recorded before the commit, so a lost notification is still found.
  if (app.sweep === "after-writes")
    await sweeper(env, "POST", { at: Date.now() });
  const saved = await storeFor(app, env).commit({
    user: user.id,
    id,
    expires: user.expires,
    guards,
    writes,
    result,
    fingerprint: stable([body.name, args]),
  });
  ctx.waitUntil(
    Promise.all(
      saved.changes.map((row) =>
        notify(env, row.topic, row.version).catch((error) =>
          report(
            app,
            env,
            (work) => ctx.waitUntil(work),
            "sync.notify_failed",
            error,
            { topic: row.topic },
          ),
        ),
      ),
    ),
  );
  // Which version of the caller's own topics includes this save. Topics it did not name stay private.
  const named = Array.isArray(body.topics) ? body.topics.slice(0, 20) : [];
  const versions = Object.fromEntries(
    saved.changes
      .filter((c) => named.includes(c.topic))
      .map((c) => [c.topic, c.version]),
  );
  return { result: saved.result, versions };
}
// One reserved room remembers that a write may need checking. Topic names never contain NUL.
async function sweeper(
  env: Env,
  method: "GET" | "POST" | "DELETE",
  body?: object,
) {
  const res = await env.ROOMS.get(env.ROOMS.idFromName("\0sweep")).fetch(
    "https://room/sweep",
    { method, body: body && JSON.stringify(body) },
  );
  if (!res.ok) throw Error("Sweep state unavailable");
  return (await res.json()) as { at: number | null };
}
// One JSON line per failure, so log alerts can match on the event name.
const failureMessages: Record<FailureEvent["event"], string> = {
  "sync.notify_failed": "Could not notify viewers after a save",
  "sync.sweep_failed": "Could not complete a recovery sweep",
  "sync.read_failed": "Could not refresh a live query",
  "sync.request_failed": "Could not complete a sync request",
};
export function report<E extends Env>(
  app: App<E>,
  env: E,
  wait: (work: Promise<unknown>) => void,
  event: FailureEvent["event"],
  error: unknown,
  detail: { topic?: string; path?: string } = {},
) {
  const message = failureMessages[event];
  console.error(
    JSON.stringify({
      event,
      ...detail,
      error: message,
      ...(env.SYNC_DEBUG_ERRORS === "1" && {
        diagnostic:
          error instanceof Error ? (error.stack ?? error.message) : String(error),
      }),
    }),
  );
  if (!app.onFailure) return;
  const seen = alerts.get(app) ?? new Map();
  alerts.set(app, seen);
  const last = seen.get(event);
  if (last && Date.now() - last.at < 60000) {
    last.suppressed++;
    return;
  }
  seen.set(event, { at: Date.now(), suppressed: 0 });
  const failure: FailureEvent = {
    event,
    ...detail,
    error: message,
    suppressed: last?.suppressed ?? 0,
  };
  // A broken alert must not break the app.
  wait(
    (async () => app.onFailure!(failure, env))().catch(() =>
      console.error(JSON.stringify({ event: "sync.alert_failed", source: event })),
    ),
  );
}
const alerts = new WeakMap<
  object,
  Map<string, { at: number; suppressed: number }>
>();
// Part 0 is the topic's main room. It forwards changes to the others. Topics never contain NUL.
export const partName = (topic: string, part: number) =>
  part ? topic + "\0" + part : topic;
async function connect<E extends Env>(
  env: E,
  app: App<E>,
  ticket: { topic: string; user: User },
  token: string,
) {
  const parts = app.parts?.(ticket.topic, env) ?? 1;
  if (!Number.isInteger(parts) || parts < 1 || parts > 64)
    throw Error("parts must be a whole number from 1 to 64");
  let first = Math.floor(Math.random() * parts);
  if (app.socketsPerUser) {
    // One user always lands in the same room, so the cap counts all their connections.
    const bytes = await crypto.subtle.digest(
      "SHA-256",
      enc.encode(ticket.user.id),
    );
    first = new DataView(bytes).getUint32(0) % parts;
  }
  for (let i = 0; ; i++) {
    const part = (first + i) % parts;
    const res = await env.ROOMS.get(
      env.ROOMS.idFromName(partName(ticket.topic, part)),
    ).fetch("https://room/connect", {
      headers: {
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": token,
        "X-Session": JSON.stringify({ ...ticket, part }),
      },
    });
    if (res.status !== 429 || app.socketsPerUser || i + 1 >= parts) return res;
  }
}
// What one page of pending topics holds in every store.
const pageSize = 32;
// Where the last minute check stopped. Read or written only when there is a long backlog.
async function backlog(env: Env, set?: string | null) {
  const res = await env.ROOMS.get(env.ROOMS.idFromName("\0sweep")).fetch(
    "https://room/backlog",
    set === undefined
      ? undefined
      : { method: "POST", body: JSON.stringify({ topic: set }) },
  );
  if (!res.ok) throw Error("Sweep state unavailable");
  return ((await res.json()) as { topic: string | null }).topic;
}
async function notify(env: Env, topic: string, version: number) {
  const room = env.ROOMS.get(env.ROOMS.idFromName(topic));
  // Leave time to report failures in waitUntil, even if the room never answers.
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(Error("Room notification timed out"));
    }, 25000);
  });
  try {
    const res = await Promise.race([
      room.fetch("https://room/notify", {
        method: "POST",
        body: JSON.stringify({ topic, version }),
        signal: controller.signal,
      }),
      timeout,
    ]);
    if (!res.ok) throw Error("Room notification failed");
  } finally {
    clearTimeout(timer!);
  }
}
const enc = new TextEncoder();
const base = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const unbase = (s: string) =>
  Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );
async function key(secret: string) {
  if (!secret || secret.length < 32) throw Error("Configure SYNC_SECRET");
  return crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}
async function verified(env: Env, payload: string, sig: string) {
  for (const secret of [env.SYNC_SECRET, env.SYNC_SECRET_PREVIOUS])
    if (
      secret &&
      (await crypto.subtle.verify(
        "HMAC",
        await key(secret),
        unbase(sig),
        enc.encode(payload),
      ))
    )
      return true;
  return false;
}
export function engine<E extends Env>(app: App<E>) {
  const sweepLimit = app.sweepTopics ?? 512;
  if (!Number.isSafeInteger(sweepLimit) || sweepLimit < 1)
    throw Error("sweepTopics must be a positive integer");
  for (const origin of app.origins ?? [])
    if (!URL.canParse(origin) || new URL(origin).origin !== origin)
      throw Error("Invalid origin " + origin);
  const shape = (template: string) =>
    template
      .split(":")
      .map((segment) => (/^\{[^{}]+\}$/.test(segment) ? "{}" : segment))
      .join(":");
  for (const [name, q] of Object.entries(app.queries)) {
    if (
      !q.reads.length ||
      !Object.keys(q.audiences).length ||
      !q.revision ||
      !Number.isSafeInteger(q.limit ?? 200) ||
      (q.limit ?? 200) < 1
    )
      throw Error("Invalid live query " + name);
    for (const table of q.reads)
      if (!app.rules[table]?.topics.some((t) => shape(t) === shape(q.template)))
        throw Error("Missing topic rule for " + name + " on " + table);
  }
  async function sweep(
    env: E,
    failed: (error: unknown, topic: string) => void,
  ) {
    const idle = app.sweep === "after-writes";
    const started = Date.now();
    const armed = idle ? (await sweeper(env, "GET")).at : null;
    if (idle && armed === null) return;
    const db = storeFor(app, env);
    // Bounded, to stay inside a Worker's limits. A long backlog continues next time where this run
    // stopped, so topics that keep failing cannot hold back the ones behind them.
    let page = await db.pending(null);
    const found = page.length > 0;
    let resume: string | null = null;
    if (page.length === pageSize || page.length > sweepLimit) {
      resume = await backlog(env);
      if (resume !== null) {
        const remaining = await db.pending(resume);
        // If the tail has already drained, start over without losing a minute.
        if (remaining.length) page = remaining;
      }
    }
    let handled = 0,
      last: string | null = null;
    while (page.length) {
      page = page.slice(0, sweepLimit - handled);
      const items = await Promise.allSettled(
        page.map((r) => notify(env, r.topic, r.version)),
      );
      items.forEach((item, n) => {
        if (item.status === "rejected") failed(item.reason, page[n].topic);
      });
      last = page.at(-1)!.topic;
      handled += page.length;
      if (handled >= sweepLimit) break;
      page = await db.pending(last);
    }
    const next = handled >= sweepLimit ? last : null;
    if (next !== resume) await backlog(env, next);
    await db.cleanup();
    // Wait out slow transactions before sleeping. A newer write keeps the state armed.
    if (armed !== null && !found && armed < started - 120000)
      await sweeper(env, "DELETE", { at: armed });
  }
  return {
    async fetch(r: Request, env: E, ctx: ExecutionContext) {
      const url = new URL(r.url),
        path = url.pathname,
        origin = r.headers.get("Origin");
      const other = !!origin && !!app.origins?.includes(origin);
      const headers = new Headers({ "Cache-Control": "no-store" });
      if (app.origins?.length) headers.set("Vary", "Origin");
      if (other) {
        // Only exact matches against the app's configured origins reach this branch.
        // nosemgrep: javascript.express.security.cors-misconfiguration.cors-misconfiguration
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Access-Control-Allow-Credentials", "true");
      }
      try {
        if (
          env.SYNC_RATE_LIMIT &&
          !(
            await env.SYNC_RATE_LIMIT.limit({
              key: r.headers.get("CF-Connecting-IP") ?? "local",
            })
          ).success
        )
          throw new Failure(429, "rate_limit");
        if (origin && origin !== url.origin && !other)
          throw new Failure(403, "wrong_origin");
        if (other && r.method === "OPTIONS") {
          headers.set("Access-Control-Allow-Methods", "POST");
          headers.set(
            "Access-Control-Allow-Headers",
            "content-type, authorization",
          );
          headers.set("Access-Control-Max-Age", "600");
          return new Response(null, { status: 204, headers });
        }
        if (path === "/sync/socket") {
          if (
            !origin ||
            r.headers.get("Upgrade")?.toLowerCase() !== "websocket"
          )
            throw new Failure(403, "invalid_upgrade");
          const token = r.headers.get("Sec-WebSocket-Protocol") ?? "",
            [payload, sig, ...rest] = token.split(".");
          let accepted: { topic: string; user: User };
          try {
            if (rest.length || !(await verified(env, payload, sig)))
              throw Error();
            const ticket = JSON.parse(
              new TextDecoder().decode(unbase(payload)),
            );
            if (ticket.until <= Date.now() || ticket.origin !== origin)
              throw Error();
            accepted = ticket;
          } catch {
            throw new Failure(403, "invalid_ticket");
          }
          return await connect(env, app, accepted, token);
        }
        if (
          r.method !== "POST" ||
          !r.headers.get("content-type")?.startsWith("application/json")
        )
          throw new Failure(400, "expected_json_post");
        const reader = r.body?.getReader();
        let bytes = 0,
          raw = "";
        const decoder = new TextDecoder();
        if (reader)
          while (true) {
            const part = await reader.read();
            if (part.done) break;
            bytes += part.value.length;
            if (bytes > 16384) {
              await reader.cancel();
              throw new Failure(413, "body_limit");
            }
            raw += decoder.decode(part.value, { stream: true });
          }
        let body;
        try {
          body = JSON.parse(raw + decoder.decode());
          if (!body || typeof body !== "object") throw Error();
        } catch {
          throw new Failure(400, "invalid_json");
        }
        const user = await app.authenticate(r, env);
        if (
          typeof user.id !== "string" ||
          !user.id ||
          !Number.isFinite(user.expires) ||
          user.expires <= Date.now()
        )
          throw new Failure(403, "expired");
        let result: unknown;
        if (path === "/sync/mutate") {
          const saved = await write(env, app, body, user, ctx);
          result = saved.result;
          const value = encodeURIComponent(JSON.stringify(saved.versions));
          if (Object.keys(saved.versions).length && value.length < 4096) {
            headers.set("Sync-Versions", value);
            headers.set("Access-Control-Expose-Headers", "Sync-Versions");
          }
        } else if (path === "/sync/read") {
          const [[snap]] = await readGroups(env, app, [
            { name: body.name, raw: body.args, users: [user] },
          ]);
          if (!snap) throw new Failure(403, "denied");
          if (snap instanceof Failure) throw snap;
          result = snap;
        } else if (path === "/sync/ticket") {
          // Strangers must not be able to occupy a private room's connection slots.
          const topic = await permitted(env, app, body.name, body.args, user);
          const payload = base(
            enc.encode(
              JSON.stringify({
                user,
                topic,
                origin: origin ?? url.origin,
                until: Math.min(user.expires, Date.now() + 60000),
              }),
            ),
          );
          result = {
            topic,
            ticket:
              payload +
              "." +
              base(
                new Uint8Array(
                  await crypto.subtle.sign(
                    "HMAC",
                    await key(env.SYNC_SECRET),
                    enc.encode(payload),
                  ),
                ),
              ),
          };
        } else throw new Failure(404, "unknown_route");
        return Response.json(result, { headers });
      } catch (e) {
        if (!(e instanceof Failure))
          report(
            app,
            env,
            (work) => ctx.waitUntil(work),
            "sync.request_failed",
            e,
            { path },
          );
        return Response.json(
          { error: e instanceof Failure ? e.message : "internal_error" },
          {
            status: e instanceof Failure ? e.status : 500,
            headers,
          },
        );
      }
    },
    async scheduled(
      _: ScheduledController,
      env: E,
      ctx?: Pick<ExecutionContext, "waitUntil">,
    ) {
      const failed = (error: unknown, topic?: string) =>
        report(
          app,
          env,
          (work) => ctx?.waitUntil(work),
          "sync.sweep_failed",
          error,
          topic === undefined ? {} : { topic },
        );
      let failures = 0;
      try {
        await sweep(env, (error, topic) => {
          failures++;
          failed(error, topic);
        });
      } catch (error) {
        // The whole check failed, for example because the database is down.
        failed(error);
        throw error;
      }
      // Finish the page, persist progress and clean up before failing the heartbeat.
      if (failures) throw Error("Room notifications failed: " + failures);
    },
  };
}
export { makeRoom } from "./room";
export { jwtClaims, jwtLogin, type JwtOptions } from "./jwt";
export { debugPage } from "./debug";
