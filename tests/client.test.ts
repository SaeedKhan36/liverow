import { test, expect, vi, afterEach, beforeEach } from "vitest";
import { createClient, randomId } from "../packages/client";
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
class Socket {
  static all: Socket[] = [];
  readyState = 1;
  onopen?: () => void;
  onclose?: (e: any) => void;
  onmessage?: (e: any) => void;
  sent: any[] = [];
  pings = 0;
  constructor() {
    Socket.all.push(this);
  }
  send(s: string) {
    if (s === "ping") this.pings++;
    else this.sent.push(JSON.parse(s));
  }
  close() {
    this.onclose?.({ code: 1000 });
  }
  push(m: any) {
    this.onmessage?.({
      data: JSON.stringify({
        v: 1,
        subId: this.sent[0].subId,
        type: "result",
        queryHash: "hash",
        ...m,
      }),
    });
  }
}
beforeEach(() => {
  Socket.all = [];
});
test("replaces a silent connection and keeps an answered one", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ topic: "x", ticket: "t" })),
  );
  const client = createClient("http://localhost"),
    stop = client.watch("q", {}, () => {});
  await vi.advanceTimersByTimeAsync(0);
  const [first] = Socket.all;
  // A half-open socket accepts close() without ever reporting it.
  first.close = () => {};
  first.onopen?.();
  first.push({ version: 1, epoch: "a", data: [1] });
  for (let i = 0; i < 3; i++) {
    await vi.advanceTimersByTimeAsync(20000);
    first.onmessage?.({ data: "pong" });
  }
  expect(first.pings).toBe(3);
  expect(client.get("q", {}).status).toBe("live");
  await vi.advanceTimersByTimeAsync(40000);
  expect(client.get("q", {})).toEqual({ status: "reconnecting", data: [1] });
  await vi.advanceTimersByTimeAsync(1000);
  const second = Socket.all[1];
  second.onopen?.();
  expect(second.sent[0]).toMatchObject({ version: 1, epoch: "a" });
  second.push({ version: 2, epoch: "a", data: [2] });
  expect(client.get("q", {})).toEqual({ status: "live", data: [2] });
  stop();
  await vi.advanceTimersByTimeAsync(500);
});
test("stays denied while access is missing and recovers when it returns", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  let allowed = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      allowed
        ? Response.json({ topic: "x", ticket: "t" })
        : Response.json({ error: "denied" }, { status: 403 }),
    ),
  );
  const client = createClient("http://localhost");
  const seen: string[] = [];
  const stop = client.watch("q", {}, () =>
    seen.push(client.get("q", {}).status),
  );
  await vi.advanceTimersByTimeAsync(0);
  const [first] = Socket.all;
  first.onopen?.();
  first.push({ version: 1, epoch: "a", data: [1] });
  allowed = false;
  first.push({ type: "denied" });
  first.onclose?.({ code: 4003 });
  await vi.advanceTimersByTimeAsync(60000);
  expect(Socket.all).toHaveLength(1);
  expect(client.get("q", {})).toEqual({ status: "denied", data: undefined });
  expect(seen).not.toContain("reconnecting");
  allowed = true;
  await vi.advanceTimersByTimeAsync(40000);
  const second = Socket.all[1];
  second.onopen?.();
  second.push({ version: 2, epoch: "a", data: [2] });
  expect(client.get("q", {})).toEqual({ status: "live", data: [2] });
  stop();
  await vi.advanceTimersByTimeAsync(500);
});
test("shares a subscription and rejects older versions and obsolete socket messages", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ topic: "x", ticket: "t" })),
  );
  const client = createClient("http://localhost"),
    stop = client.watch("q", {}, () => {}),
    stop2 = client.watch("q", {}, () => {});
  await vi.advanceTimersByTimeAsync(0);
  const [old] = Socket.all;
  old.onopen?.();
  expect(old.sent).toHaveLength(1);
  old.push({ version: 7, epoch: "a", data: [7] });
  old.push({ version: 6, epoch: "a", data: [6] });
  expect(client.get("q", {}).data).toEqual([7]);
  old.close();
  expect(client.get("q", {}).status).toBe("reconnecting");
  await vi.advanceTimersByTimeAsync(1000);
  const current = Socket.all[1];
  current.onopen?.();
  current.push({ version: 1, epoch: "b", data: [1] });
  old.push({ version: 9, epoch: "a", data: [9] });
  expect(client.get("q", {}).data).toEqual([1]);
  current.push({ type: "denied" });
  expect(client.get("q", {})).toEqual({ status: "denied", data: undefined });
  stop();
  stop2();
  await vi.advanceTimersByTimeAsync(500);
});

test("an earlier HTTP denial does not erase a newer fallback result", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const reads: ((response: Response) => void)[] = [];
  let issuedTicket = false;
  vi.stubGlobal("fetch", vi.fn(async (url: URL) => {
    if (url.pathname.endsWith("/read"))
      return new Promise<Response>((resolve) => reads.push(resolve));
    if (issuedTicket) return new Response(null, { status: 503 });
    issuedTicket = true;
    return Response.json({ topic: "x", ticket: "t" });
  }));
  const client = createClient("http://localhost");
  const stop = client.watch("q", {}, () => {});
  await vi.advanceTimersByTimeAsync(0);
  Socket.all[0].close();
  await vi.advanceTimersByTimeAsync(6500);
  expect(reads).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(15000);
  expect(reads).toHaveLength(2);
  reads[1](Response.json({ epoch: "a", version: 1, data: [1] }));
  await vi.advanceTimersByTimeAsync(0);
  reads[0](new Response(null, { status: 403 }));
  await vi.advanceTimersByTimeAsync(0);
  expect(client.get("q", {}).data).toEqual([1]);
  stop();
  await vi.advanceTimersByTimeAsync(500);
});

// A live view of one query plus control over how the next saves answer.
async function optimistic() {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const saves: { body: any; answer: (r: Response | Error) => void }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: URL, init: RequestInit) =>
      String(url).endsWith("mutate")
        ? new Promise((resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
            saves.push({
              body: JSON.parse(String(init.body)),
              answer: (r) => (r instanceof Error ? reject(r) : resolve(r)),
            });
          })
        : Promise.resolve(Response.json({ topic: "x", ticket: "t" })),
    ),
  );
  const client = createClient("http://localhost");
  const history: unknown[] = [];
  const stop = client.watch("q", {}, () =>
    history.push(client.get("q", {}).data),
  );
  await vi.advanceTimersByTimeAsync(0);
  const [socket] = Socket.all;
  socket.onopen?.();
  socket.push({ version: 1, epoch: "a", data: [1] });
  history.length = 0;
  const add = (n: number) => {
    const work = client.mutate(
      "add",
      { n },
      { optimistic: (show) => show("q", {}, (rows) => [...rows, n]) },
    );
    work.catch(() => {});
    return work;
  };
  const saved = (version?: number) =>
    Response.json(
      { ok: true },
      version
        ? {
            headers: {
              "Sync-Versions": encodeURIComponent(
                JSON.stringify({ x: version }),
              ),
            },
          }
        : {},
    );
  const data = () => client.get("q", {}).data;
  const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  return { socket, saves, history, add, saved, data, tick, stop, client };
}
test("shows a save at once and hands over to the server's result without flicker", async () => {
  const t = await optimistic();
  const work = t.add(2);
  expect(t.data()).toEqual([1, 2]);
  await t.tick();
  expect(t.saves[0].body.topics).toEqual(["x"]);
  t.saves[0].answer(t.saved(3));
  expect(await work).toEqual({ ok: true });
  // A result from before the save keeps the change on screen.
  t.socket.push({ version: 2, epoch: "a", data: [0, 1] });
  expect(t.data()).toEqual([0, 1, 2]);
  t.socket.push({ version: 3, epoch: "a", data: [0, 1, 2] });
  expect(t.data()).toEqual([0, 1, 2]);
  expect(t.history.every((rows) => (rows as number[]).includes(2))).toBe(true);
  // The result can also arrive before the reply.
  const second = t.add(4);
  t.socket.push({ version: 4, epoch: "a", data: [0, 1, 2, 4] });
  await t.tick();
  t.saves[1].answer(t.saved(4));
  await second;
  expect(t.data()).toEqual([0, 1, 2, 4]);
  t.stop();
});
test("undoes a refused save and keeps the others", async () => {
  const t = await optimistic();
  const refused = t.add(2),
    kept = t.add(3);
  expect(t.data()).toEqual([1, 2, 3]);
  await t.tick();
  t.saves[0].answer(Response.json({ error: "denied" }, { status: 403 }));
  await expect(refused).rejects.toMatchObject({ status: 403 });
  expect(t.data()).toEqual([1, 3]);
  t.saves[1].answer(t.saved(2));
  await kept;
  t.socket.push({ version: 2, epoch: "a", data: [1, 3] });
  expect(t.data()).toEqual([1, 3]);
  t.stop();
});
test("repeats an unclear save with the same ID, then gives up and undoes it", async () => {
  const t = await optimistic();
  const work = t.add(2);
  await t.tick();
  t.saves[0].answer(Error("offline"));
  await t.tick(1000);
  t.saves[1].answer(Response.json({}, { status: 500 }));
  await t.tick(2000);
  expect(t.saves[2].body.mutationId).toBe(t.saves[0].body.mutationId);
  expect(t.data()).toEqual([1, 2]);
  // A repeat carries no version, so the client asks again and settles on that result.
  const before = t.socket.sent.length;
  t.saves[2].answer(t.saved());
  await work;
  expect(t.socket.sent.length).toBe(before + 1);
  t.socket.push({ version: 2, epoch: "a", data: [1, 2] });
  expect(t.data()).toEqual([1, 2]);
  const lost = t.add(9);
  for (let i = 3; i < 40; i++) {
    await t.tick(1);
    t.saves[i]?.answer(Error("offline"));
    t.socket.onmessage?.({ data: "pong" });
    await t.tick(6500);
  }
  await expect(lost).rejects.toThrow("offline");
  expect(t.data()).toEqual([1, 2]);
  t.stop();
});
test("a save with no HTTP response stops waiting and removes its optimistic change", async () => {
  const t = await optimistic();
  const work = t.add(2);
  await t.tick();
  expect(t.data()).toEqual([1, 2]);
  await t.tick(30000);
  await expect(work).rejects.toMatchObject({ name: "AbortError" });
  expect(t.data()).toEqual([1]);
  t.stop();
});
test("never shows a guess without access, after a restore, or for good", async () => {
  const t = await optimistic();
  let work = t.add(2);
  t.socket.push({ type: "denied" });
  expect(t.data()).toBeUndefined();
  t.socket.push({ version: 2, epoch: "a", data: [1] });
  expect(t.data()).toEqual([1, 2]);
  await t.tick();
  t.saves[0].answer(t.saved(9));
  await work;
  // A restored database starts a new epoch with lower versions.
  t.socket.push({ version: 1, epoch: "b", data: [5] });
  expect(t.data()).toEqual([5]);
  work = t.add(6);
  await t.tick();
  t.saves[1].answer(t.saved(99));
  await work;
  expect(t.data()).toEqual([5, 6]);
  await t.tick(10001);
  expect(t.data()).toEqual([5]);
  t.stop();
});

test("applies a patch that fits and asks for the whole result otherwise", async () => {
  const t = await optimistic();
  t.socket.push({
    type: "patch",
    base: 1,
    version: 2,
    epoch: "a",
    data: [[0, 1], [{ item: 2 }]],
  });
  expect(t.data()).toEqual([1, 2]);
  for (const bad of [
    { base: 1, version: 3, epoch: "a", data: [[0, 1]] },
    { base: 2, version: 3, epoch: "b", data: [[0, 1]] },
    { base: 2, version: 3, epoch: "a", queryHash: "other", data: [[0, 1]] },
    { base: 2, version: 3, epoch: "a", data: [[5, 9]] },
  ]) {
    t.socket.push({ version: 2, epoch: "a", data: [1, 2] });
    const sent = t.socket.sent.length;
    t.socket.push({ type: "patch", ...bad });
    expect(t.socket.sent.length).toBe(sent + 1);
    expect(t.socket.sent.at(-1).version).toBeUndefined();
    expect(t.data()).toEqual([1, 2]);
  }
  t.stop();
});

test("makes IDs on plain-HTTP pages, where randomUUID is missing", () => {
  const real = crypto;
  vi.stubGlobal("crypto", { getRandomValues: real.getRandomValues.bind(real) });
  const ids = new Set(Array.from({ length: 100 }, () => randomId()));
  expect(ids.size).toBe(100);
  for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  vi.unstubAllGlobals();
  expect(randomId()).toMatch(/^[0-9a-f-]{36}$/);
});

test("a delayed fallback read cannot restore data after a ticket denial", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  let finish!: (response: Response) => void;
  let tickets = 0;
  vi.stubGlobal("fetch", async (url: URL) => {
    if (url.pathname.endsWith("/read"))
      return new Promise<Response>((resolve) => { finish = resolve; });
    if (++tickets === 1) return Response.json({ topic: "x", ticket: "t" });
    return new Response(null, { status: tickets < 4 ? 503 : 403 });
  });
  const client = createClient("http://localhost");
  const stop = client.watch("q", {}, () => {});
  await vi.advanceTimersByTimeAsync(0);
  Socket.all[0].close();
  await vi.advanceTimersByTimeAsync(6500);
  expect(client.get("q", {}).status).toBe("denied");
  finish(Response.json({ epoch: "a", version: 1, data: ["old"] }));
  await vi.advanceTimersByTimeAsync(0);
  expect(client.get("q", {})).toEqual({ status: "denied", data: undefined });
  stop();
});

test.each([200, 403])("an old HTTP %i cannot supersede a reconnected socket after it closes", async (code) => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  let resolveRead!: (r: Response) => void;
  let tickets = 0;
  vi.stubGlobal("fetch", async (url: URL) => {
    if (url.pathname.endsWith("/read"))
      return new Promise<Response>((resolve) => { resolveRead = resolve; });
    if (++tickets === 2 || tickets === 3) return new Response(null, { status: 503 });
    return Response.json({ topic: "x", ticket: "t" });
  });
  const client = createClient("http://localhost");
  const stop = client.watch("q", {}, () => {});
  await vi.advanceTimersByTimeAsync(0);
  Socket.all[0].close();
  await vi.advanceTimersByTimeAsync(5000);
  const next = Socket.all[1];
  next.onopen?.();
  next.push({ epoch: "restored", version: 1, data: [1] });
  next.close();
  resolveRead(Response.json({ epoch: "before", version: 9, data: [9] }, { status: code }));
  await vi.advanceTimersByTimeAsync(0);
  expect(client.get("q", {})).toEqual({ status: "reconnecting", data: [1] });
  stop();
});

test("a stalled login times out without sending a late save", async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", send);
  let finish!: (headers: Record<string, string>) => void;
  const client = createClient({
    base: "http://localhost",
    headers: () => new Promise((resolve) => { finish = resolve; }),
  });
  const failed = vi.fn();
  void client.mutate("add", {}).catch(failed);
  await vi.advanceTimersByTimeAsync(30001);
  expect(failed).toHaveBeenCalledOnce();
  finish({ Authorization: "Bearer late" });
  await vi.advanceTimersByTimeAsync(0);
  expect(send).not.toHaveBeenCalled();
});

test("a login provider rejecting with null still lets the client retry", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  const headers = vi.fn().mockRejectedValueOnce(null).mockResolvedValue({});
  vi.stubGlobal("fetch", async () => Response.json({ topic: "x", ticket: "t" }));
  const client = createClient({ base: "http://localhost", headers });
  const stop = client.watch("q", {}, () => {});
  await vi.advanceTimersByTimeAsync(0);
  expect(client.get("q", {}).status).toBe("reconnecting");
  await vi.advanceTimersByTimeAsync(3000);
  expect(Socket.all).toHaveLength(1);
  stop();
});
