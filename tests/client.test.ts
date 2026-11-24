import { test, expect, vi, afterEach, beforeEach } from "vitest";
import { createClient } from "../packages/client";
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
