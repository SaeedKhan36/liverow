// Attacks on the HTTP and WebSocket surface. Every one of these must stay refused.
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { metadata, triggers } from "../packages/d1";
import { login, type DemoEnv } from "../examples/shared/session";
import rules from "./fixtures/soak.rules";

const secret = crypto.randomUUID(),
  base = "http://localhost";
let mf: Miniflare;
const b64 = (v: string | Uint8Array) => Buffer.from(v).toString("base64url");
async function forge(ticket: object, key = secret) {
  const payload = b64(JSON.stringify(ticket));
  const imported = await crypto.subtle.importKey(
    "raw",
    Buffer.from(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", imported, Buffer.from(payload));
  return payload + "." + b64(new Uint8Array(sig));
}
const valid = (over: object = {}) => ({
  user: { id: "alice", expires: Date.now() + 60000 },
  topic: "team:41",
  origin: base,
  until: Date.now() + 60000,
  ...over,
});
test("demo login checks the configured limiter and bounds password bodies", async () => {
  const origin = "https://app.example";
  const request = (body: string) =>
    new Request(origin + "/login", { method: "POST", headers: { Origin: origin }, body });
  const limit = vi.fn(async () => ({ success: false }));
  const env = { SYNC_RATE_LIMIT: { limit } } as unknown as DemoEnv;
  expect((await login(request("demo"), env)).status).toBe(429);
  expect(limit).toHaveBeenCalledWith({ key: "local" });
  limit.mockResolvedValue({ success: true });
  expect((await login(request("x".repeat(4097)), env)).status).toBe(413);
});
const post = (path: string, body: unknown, user = "", headers = {}) =>
  mf.dispatchFetch(base + "/sync/" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(user && { Authorization: "Bearer " + user }),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const upgrade = (ticket: string, origin = base) =>
  mf.dispatchFetch(base + "/sync/socket", {
    headers: {
      Origin: origin,
      Upgrade: "websocket",
      "Sec-WebSocket-Protocol": ticket,
    },
  });
async function socket(user = "alice") {
  const res = await upgrade(
    await forge(valid({ user: { id: user, expires: Date.now() + 60000 } })),
  );
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  ws.accept();
  const seen: any[] = [];
  let code = 0;
  ws.addEventListener("message", (e) => seen.push(JSON.parse(String(e.data))));
  ws.addEventListener("close", (e) => (code = e.code));
  return {
    ws,
    seen,
    send: (m: object) => ws.send(JSON.stringify({ v: 1, ...m })),
    closed: () => code,
    subscribe: (subId: string, team = "A") =>
      ws.send(
        JSON.stringify({
          v: 1,
          type: "subscribe",
          subId,
          query: "team",
          args: { team },
        }),
      ),
  };
}
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "liverow-security-"));
  execFileSync(
    "wrangler",
    [
      "deploy",
      "tests/fixtures/soak.ts",
      "--dry-run",
      "--config",
      "tests/fixtures/wrangler.json",
      "--outdir",
      dir,
      "--define",
      "USE_PG:false",
      "--define",
      "CAP:8",
    ],
    { stdio: "pipe" },
  );
  mf = new Miniflare(
    convertV4MiniflareOptions({
      name: "security",
      modules: true,
      script: readFileSync(join(dir, "soak.js"), "utf8"),
      compatibilityDate: "2026-01-01",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: ["DB"],
      durableObjects: { ROOMS: { className: "SyncRoom", useSQLite: true } },
      bindings: { SYNC_SECRET: secret },
    }),
  );
  rmSync(dir, { recursive: true });
  const db = await mf.getD1Database("DB");
  for (const sql of [
    "CREATE TABLE tasks(id INTEGER PRIMARY KEY,team TEXT NOT NULL,seq INTEGER NOT NULL)",
    "CREATE TABLE members(team TEXT NOT NULL,principal TEXT NOT NULL,PRIMARY KEY(team,principal))",
    ...metadata.split(";").filter((s) => s.trim()),
    ...triggers(rules).values(),
    "INSERT INTO members VALUES('A','alice'),('B','bob')",
    "INSERT INTO tasks VALUES(1,'A',1),(2,'B',2)",
  ])
    await db.prepare(sql).run();
}, 45000);
afterAll(() => mf?.dispose());

test("forged, altered, expired and foreign tickets never connect", async () => {
  const good = await forge(valid());
  const [payload, sig] = good.split(".");
  const other = b64(JSON.stringify(valid({ topic: "team:42" })));
  for (const ticket of [
    ".",
    "a.b",
    payload,
    payload + ".",
    "." + sig,
    good + ".x",
    other + "." + sig,
    payload + "." + sig.slice(0, -4),
    payload + "." + sig.split("").reverse().join(""),
    await forge(valid(), crypto.randomUUID()),
    await forge(valid({ until: Date.now() - 1 })),
    await forge(valid({ origin: "https://evil.example" })),
  ]) {
    const res = await upgrade(ticket);
    expect(res.status, ticket.slice(-30)).toBe(403);
  }
  for (const origin of ["https://evil.example", "null", base + ".evil.example"])
    expect((await upgrade(good, origin)).status).toBe(403);
  // No Origin at all, and no upgrade.
  for (const headers of [{ Upgrade: "websocket" }, { Origin: base }] as any[])
    expect(
      (
        await mf.dispatchFetch(base + "/sync/socket", {
          headers: { ...headers, "Sec-WebSocket-Protocol": good },
        })
      ).status,
    ).toBe(403);
});
test("another team's data, tickets and rooms stay closed", async () => {
  for (const path of ["read", "ticket"])
    for (const user of ["", "bob", "ALICE", "alice'--", "%61lice"]) {
      const res = await post(path, { name: "team", args: { team: "A" } }, user);
      expect(res.status, path + " " + user).toBe(403);
    }
  const own = await socket();
  // A valid socket for one topic cannot be used to reach another.
  own.subscribe("s", "B");
  await vi.waitFor(() => expect(own.seen).toHaveLength(1));
  expect(own.seen[0]).toMatchObject({ type: "error", retryable: false });
  // A signed-in user without access gets a denial, no rows, and loses the slot.
  const mallory = await socket("mallory");
  mallory.subscribe("s", "A");
  await vi.waitFor(() => expect(mallory.closed()).toBe(4003));
  expect(mallory.seen).toEqual([{ v: 1, subId: "s", type: "denied" }]);
  own.ws.close();
});
test("internal routes and names are unreachable from outside", async () => {
  for (const path of ["notify", "sweep", "connect", "", "../notify", "socket/"])
    expect((await post(path, { topic: "team:41" })).status).toBeGreaterThan(
      399,
    );
  for (const name of ["__proto__", "constructor", "toString", "", null, {}, []])
    for (const path of ["read", "ticket", "mutate"])
      expect(
        (await post(path, { name, args: {}, mutationId: "x" }, "alice")).status,
        path + String(name),
      ).toBe(400);
  // A caller cannot supply the session header that the Worker sets for rooms.
  const res = await post("read", { name: "team", args: { team: "A" } }, "bob", {
    "X-Session": JSON.stringify(valid()),
  });
  expect(res.status).toBe(403);
});
test("malformed and oversized requests are refused without a server error", async () => {
  const deep = "[".repeat(8000) + "]".repeat(8000);
  for (const body of [
    "",
    "{",
    "null",
    "1",
    '"x"',
    "[]",
    "x".repeat(20000),
    JSON.stringify({ name: "team", args: { team: "x".repeat(17000) } }),
    `{"name":"team","args":${deep.slice(0, 15000)}}`,
    `{"name":"team","args":{"team":null}}`,
    `{"name":"team","args":{"team":{"$gt":""}}}`,
    `{"name":"team"}`,
    `{"name":"team","args":null}`,
  ])
    for (const path of ["read", "ticket"]) {
      const res = await post(path, body, "alice");
      expect(res.status, path + body.slice(0, 40)).toBeGreaterThan(399);
      expect(res.status, path + body.slice(0, 40)).toBeLessThan(500);
    }
  for (const headers of [
    { "Content-Type": "text/plain" },
    { "Content-Type": "application/x-www-form-urlencoded" },
  ])
    expect(
      (
        await post(
          "read",
          { name: "team", args: { team: "A" } },
          "alice",
          headers,
        )
      ).status,
    ).toBe(400);
  expect((await mf.dispatchFetch(base + "/sync/read")).status).toBe(400);
  const injected = await post(
    "read",
    { name: "team", args: { team: "A' OR '1'='1" } },
    "alice",
  );
  expect(injected.status).toBe(403);
  for (const mutationId of [undefined, "", 1, {}, "x".repeat(129)])
    expect(
      (
        await post(
          "mutate",
          { name: "sql", args: { statement: "SELECT 1" }, mutationId },
          "alice",
        )
      ).status,
    ).toBe(400);
});
test("a socket cannot flood, hoard or confuse a room", async () => {
  const big = await socket();
  big.ws.send("x".repeat(9000));
  await vi.waitFor(() => expect(big.closed()).toBe(1008));
  const binary = await socket();
  binary.ws.send(new Uint8Array([1, 2, 3]));
  await vi.waitFor(() => expect(binary.closed()).toBe(1008));
  const bad = await socket();
  const messages = [
    "{",
    "null",
    "[]",
    "1",
    JSON.stringify({ v: 2, type: "subscribe", subId: "s" }),
    JSON.stringify({ v: 1, type: "admin", subId: "s" }),
    JSON.stringify({ v: 1, type: "subscribe", subId: "" }),
    JSON.stringify({ v: 1, type: "subscribe", subId: "x".repeat(81) }),
    JSON.stringify({ v: 1, type: "subscribe", subId: {} }),
    JSON.stringify({ v: 1, type: "subscribe", subId: "s", query: "__proto__" }),
  ];
  for (const m of messages) bad.ws.send(m);
  await vi.waitFor(() => expect(bad.seen).toHaveLength(messages.length));
  // Repeating these cannot succeed, so a client must not retry them.
  expect(bad.seen.every((m) => m.type === "error" && !m.retryable)).toBe(true);
  bad.subscribe("works");
  await vi.waitFor(() =>
    expect(bad.seen.at(-1)).toMatchObject({ type: "result" }),
  );
  const many = await socket();
  for (let i = 0; i < 21; i++) many.subscribe("s" + i);
  await vi.waitFor(() =>
    expect(many.seen.find((m) => m.type === "error")).toMatchObject({
      subId: "s20",
      code: "invalid_subscription",
    }),
  );
  const flood = await socket();
  for (let i = 0; i < 130; i++) flood.send({ type: "unsubscribe", subId: "s" });
  await vi.waitFor(() => expect(flood.closed()).toBe(1008));
  for (const s of [bad, many]) s.ws.close();
});
test("errors reveal nothing about the database", async () => {
  const res = await post(
    "mutate",
    {
      name: "sql",
      args: { statement: "INSERT INTO secret_table VALUES(1)" },
      mutationId: "leak",
    },
    "alice",
  );
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: "internal_error" });
  expect(res.headers.get("Cache-Control")).toBe("no-store");
});
test("a repeated mutation ID cannot be reused by another user or for other work", async () => {
  const run = (user: string, statement: string) =>
    post("mutate", { name: "sql", args: { statement }, mutationId: "m" }, user);
  expect(
    (await run("alice", "INSERT INTO tasks VALUES(10,'A',10)")).status,
  ).toBe(200);
  expect(
    (await run("alice", "INSERT INTO tasks VALUES(11,'A',11)")).status,
  ).toBe(409);
  expect((await run("bob", "INSERT INTO tasks VALUES(12,'B',12)")).status).toBe(
    200,
  );
});

test("one user cannot fill a room", async () => {
  const held = [];
  const open = async (user: string) =>
    upgrade(
      await forge(valid({ user: { id: user, expires: Date.now() + 60000 } })),
    );
  for (let i = 0; i < 8; i++) {
    const res = await open("greedy");
    expect(res.status).toBe(101);
    res.webSocket!.accept();
    held.push(res.webSocket!);
  }
  expect((await open("greedy")).status).toBe(429);
  const other = await open("patient");
  expect(other.status).toBe(101);
  other.webSocket!.accept();
  held[0].close();
  await vi.waitFor(async () => {
    const res = await open("greedy");
    expect(res.status).toBe(101);
    res.webSocket!.accept();
    held.push(res.webSocket!);
  });
  for (const ws of [...held.slice(1), other.webSocket!]) ws.close();
});

test("a long backlog is finished over several checks, even when its front keeps failing", async () => {
  const db = await mf.getD1Database("DB");
  const sweep = async () =>
    (await mf.getWorker()).scheduled({ cron: "* * * * *" });
  await sweep();
  // More than one run takes on. Names sort, so the first ones are the front.
  await db
    .prepare(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1300) INSERT INTO _sync_topic(topic,version,acked) SELECT printf('zz:%05d',i),1,0 FROM n",
    )
    .run();
  const left = async () =>
    (await db
      .prepare("SELECT COUNT(*) n FROM _sync_topic WHERE version>acked")
      .first<number>("n"))!;
  // Stands for topics that fail every time.
  const stuck = () =>
    db
      .prepare(
        "UPDATE _sync_topic SET acked=0 WHERE topic<='zz:00600' AND topic>='zz:'",
      )
      .run();
  await sweep();
  expect(await left()).toBe(1300 - 512);
  for (let i = 0; i < 3; i++) {
    await stuck();
    await sweep();
  }
  // Everything behind the failing front was still reached.
  expect(
    await db
      .prepare(
        "SELECT COUNT(*) n FROM _sync_topic WHERE version>acked AND topic>'zz:00600'",
      )
      .first<number>("n"),
  ).toBe(0);
  for (let i = 0; i < 4; i++) await sweep();
  expect(await left()).toBe(0);
  await db.prepare("DELETE FROM _sync_topic WHERE topic>='zz:'").run();
}, 60000);
test("failures raise one alert a minute, and a broken alert breaks nothing", async () => {
  const alerts = async () =>
    (await (await mf.dispatchFetch(base + "/alerts")).json()) as any[];
  const fail = () =>
    post(
      "mutate",
      {
        name: "sql",
        args: { statement: "INSERT INTO nowhere VALUES(1)" },
        mutationId: crypto.randomUUID(),
      },
      "alice",
    );
  for (let i = 0; i < 5; i++) expect((await fail()).status).toBe(500);
  const requests = (await alerts()).filter(
    (a) => a.event === "sync.request_failed",
  );
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    path: "/sync/mutate",
    error: "Could not complete a sync request",
    suppressed: 0,
  });
  // Refusals are normal and raise nothing.
  const before = (await alerts()).length;
  await post("read", { name: "team", args: { team: "A" } }, "bob");
  expect((await alerts()).length).toBe(before);
  // The database disappears under a room and under the minute check.
  const db = await mf.getD1Database("DB");
  const viewer = await socket();
  viewer.subscribe("s");
  await vi.waitFor(() => expect(viewer.seen).toHaveLength(1));
  await db.prepare("ALTER TABLE _sync_topic RENAME TO hidden").run();
  viewer.subscribe("again");
  await vi.waitFor(async () =>
    expect((await alerts()).map((a) => a.event)).toContain("sync.read_failed"),
  );
  await (await mf.getWorker()).scheduled({ cron: "* * * * *" }).catch(() => {});
  await vi.waitFor(async () =>
    expect((await alerts()).map((a) => a.event)).toContain("sync.sweep_failed"),
  );
  await db.prepare("ALTER TABLE hidden RENAME TO _sync_topic").run();
  viewer.ws.close();
});
