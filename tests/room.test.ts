import { test, expect } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
test("runtime evicts a live room and restores the subscription from its attachment", async () => {
  const script = execFileSync(
    "bun",
    [
      "build",
      "examples/shop/worker.ts",
      "--target",
      "browser",
      "--external",
      "cloudflare:workers",
    ],
    { encoding: "utf8" },
  );
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      name: "shop",
      modules: true,
      script,
      compatibilityDate: "2025-01-01",
      durableObjects: { ROOMS: { className: "SyncRoom", useSQLite: true } },
      d1Databases: ["DB"],
      bindings: { SYNC_SECRET: crypto.randomUUID() },
    }),
  );
  try {
    const db = await mf.getD1Database("DB");
    for (const file of readdirSync("examples/shop/migrations").sort()) {
      const parts = readFileSync("examples/shop/migrations/" + file, "utf8")
        .trim()
        .split(/;\n(?=CREATE |INSERT OR IGNORE INTO _sync_meta|DROP TRIGGER)/);
      await db.batch(parts.map((sql) => db.prepare(sql)));
    }
    const base = "http://localhost";
    const ticket = (await (
      await mf.dispatchFetch(base + "/sync/ticket", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "inventory", args: {} }),
      })
    ).json()) as { ticket: string };
    const upgrade = (origin: string, token: string) =>
      mf.dispatchFetch(base + "/sync/socket", {
        headers: {
          Upgrade: "websocket",
          Origin: origin,
          "Sec-WebSocket-Protocol": token,
        },
      });
    expect((await upgrade("https://other.invalid", ticket.ticket)).status).toBe(
      403,
    );
    expect((await upgrade(base, "invalid.ticket")).status).toBe(403);
    const ws = (await upgrade(base, ticket.ticket)).webSocket!;
    ws.accept();
    const next = () =>
      new Promise<any>((resolve) =>
        ws.addEventListener(
          "message",
          (event) => resolve(JSON.parse(String(event.data))),
          { once: true },
        ),
      );
    let pending = next();
    ws.send(
      JSON.stringify({
        v: 1,
        type: "subscribe",
        subId: "stock",
        query: "inventory",
        args: {},
      }),
    );
    expect(await pending).toMatchObject({
      type: "result",
      version: 0,
      data: [],
    });
    await mf.unsafeEvictDurableObject("shop", "SyncRoom", {
      name: "inventory",
      webSockets: "hibernate",
    });
    await db.prepare("INSERT INTO products VALUES(55,8)").run();
    pending = next();
    const ns = await mf.getDurableObjectNamespace("ROOMS");
    expect((await mf.dispatchFetch(base + "/sync/inspect", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    })).status).toBe(404);
    const inspection = await ns.get(ns.idFromName("inventory")).fetch("http://room/inspect");
    expect(await inspection.json()).toEqual({ viewers: 1, parts: [] });
    await ns.get(ns.idFromName("inventory")).fetch("http://room/notify", {
      method: "POST",
      body: JSON.stringify({ topic: "inventory", version: 1 }),
    });
    expect(await pending).toMatchObject({
      type: "result",
      version: 1,
      data: [{ id: 55, stock: 8 }],
    });
    ws.close();
  } finally {
    await mf.dispose();
  }
}, 30000);
