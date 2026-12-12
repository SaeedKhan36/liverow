// Run with Bun against the shop example on a dedicated test database.
const base = new URL(process.argv[2] ?? "http://127.0.0.1:8891");
if (
  base.username || base.password ||
  (base.protocol !== "https:" &&
    !(base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)))
)
  throw Error("Use HTTPS for hosted rehearsals or HTTP on loopback");
async function request(path: string, init: RequestInit) {
  let response: Response;
  try {
    response = await fetch(new URL(path, base), {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(30000),
      redirect: "error",
    });
  } catch (error) {
    throw Error(`${path}: ${error instanceof Error ? error.name : "request failed"}`);
  }
  const ray = response.headers.get("cf-ray");
  if (!response.ok)
    throw Error(`${path}: HTTP ${response.status}${ray ? " cf-ray=" + ray : ""}`);
  return response;
}
// Optional second argument: viewersxtopics pairs, for example 3000x1,3000x50.
const sizes = (process.argv[3] ?? "100x1,500x1,1000x1,1000x50")
  .split(",")
  .map((pair) => {
    if (!/^\d+x\d+$/.test(pair)) throw Error("Expected a viewersxtopics pair");
    const [viewers, topics] = pair.split("x").map(Number);
    if (!Number.isSafeInteger(viewers) || topics < 1 || topics > 50 || viewers < topics)
      throw Error("Use at most 50 topics with at least one viewer per topic");
    return [viewers, topics];
  });
const reconnectBatch = Number(process.env.LIVEROW_RECONNECT_BATCH ?? 100);
if (!Number.isSafeInteger(reconnectBatch) || reconnectBatch < 1 || reconnectBatch > 100)
  throw Error("LIVEROW_RECONNECT_BATCH must be a whole number from 1 to 100");
const password = process.env.LIVEROW_EDITOR_PASSWORD;
if (!password) throw Error("Set LIVEROW_EDITOR_PASSWORD for the test shop");
const login = await request("/login", {
  method: "POST",
  headers: { Origin: base.origin },
  body: password,
});
const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
if (!cookie) throw Error("Editor login returned no session cookie");
async function post(path: string, body: unknown) {
  const res = await request("/sync/" + path, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(stage: string, check: () => boolean, detail = () => "") {
  const deadline = Date.now() + 30000;
  while (!check()) {
    if (Date.now() > deadline) throw Error(`Timed out: ${stage} ${detail()}`);
    await pause(10);
  }
}
function p95(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted.length ? Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1]) : null;
}
type LoadSocket = WebSocket & { terminate(): void };
const connectionTimings = () => ({
  ticket: [] as number[],
  upgrade: [] as number[],
  firstResult: [] as number[],
});
for (const [count, topics] of sizes) {
  const progress = (stage: string, connected?: number) =>
    console.error(JSON.stringify({ stage, viewers: count, topics, connected }));
  const connectionProgress = (stage: string, first: number, batch: number) => {
    const connected = Math.min(first + batch, count);
    if (connected === count || Math.floor(connected / 500) > Math.floor(first / 500))
      progress(stage, connected);
  };
  const sockets = new Set<LoadSocket>(),
    delays: number[] = [],
    errors: string[] = [];
  const clocks = new Array<number>(count).fill(-1),
    started = new Map<number, number>(),
    seen = new Set<number>(),
    codes = new Set<number>();
  const summary = (timings: ReturnType<typeof connectionTimings>) => ({
    subscribed: timings.firstResult.length,
    ticketP95ms: p95(timings.ticket),
    upgradeP95ms: p95(timings.upgrade),
    firstResultP95ms: p95(timings.firstResult),
  });
  let closed = 0;
  let phase = "connect";
  const initial = connectionTimings(), reconnect = connectionTimings();
  const disconnectAll = () => {
    for (const ws of sockets) {
      sockets.delete(ws);
      ws.terminate();
    }
  };
  const assertHealthy = () => {
    if (errors.length) throw Error(errors[0]);
  };
  const states = new Array<string | undefined>(count);
  const open = async (
    i: number,
    timings: ReturnType<typeof connectionTimings>,
  ) => {
    const id = 10000 + (i % topics);
    const ticketStart = performance.now();
    const { ticket } = await post("ticket", { name: "order", args: { id } }) as { ticket?: unknown };
    if (typeof ticket !== "string") throw Error(`viewer ${i}: missing subscription ticket`);
    const upgradeStart = performance.now();
    timings.ticket.push(upgradeStart - ticketStart);
    let subscribedAt = 0;
    let socketFailure: string | undefined;
    const url = new URL("/sync/socket", base);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url.href, {
      protocols: [ticket],
      headers: { Origin: base.origin },
    } as unknown as string[]) as LoadSocket;
    sockets.add(ws);
    ws.onopen = () => {
      if (!sockets.has(ws)) return;
      subscribedAt = performance.now();
      timings.upgrade.push(subscribedAt - upgradeStart);
      ws.send(
        JSON.stringify({
          v: 1,
          type: "subscribe",
          subId: "s",
          query: "order",
          args: { id },
        }),
      );
    };
    const fail = (reason: string) => {
      if (!sockets.has(ws) || socketFailure) return;
      socketFailure = `viewer ${i}: ${reason}`;
      errors.push(socketFailure);
    };
    ws.onmessage = (e) => {
      if (!sockets.has(ws)) return;
      let m;
      try {
        m = JSON.parse(String(e.data));
      } catch {
        fail("invalid socket message");
        return;
      }
      if (!m || typeof m !== "object") {
        fail("invalid socket message");
        return;
      }
      if (m.type !== "result") {
        if (m.type === "error" || m.type === "denied") fail(m.type);
        return;
      }
      if (!Number.isSafeInteger(m.version) || !Array.isArray(m.data)) {
        fail("invalid result");
        return;
      }
      if (clocks[i] < 0) timings.firstResult.push(performance.now() - subscribedAt);
      if (
        clocks[i] >= 0 &&
        m.version > clocks[i] &&
        started.has(id) &&
        !seen.has(i)
      ) {
        delays.push(performance.now() - started.get(id)!);
        seen.add(i);
      }
      states[i] = m.data[0]?.status;
      clocks[i] = m.version;
    };
    ws.onclose = (e) => {
      if (!sockets.has(ws)) return;
      closed++;
      codes.add(e.code);
      fail(`socket closed (code ${e.code})`);
    };
    ws.onerror = (event) => {
      const phase = subscribedAt ? "socket error after upgrade" : "socket upgrade failed";
      const message = (event as ErrorEvent).message;
      const detail = message
        ?.replaceAll(ticket, "[ticket]")
        .replace(/wss?:\/\/[^\s"'<>]+/g, "[worker]")
        .replace(/\s+/g, " ")
        .slice(0, 160);
      fail(detail ? `${phase}: ${detail}` : phase);
    };
    await until(
      "first result",
      () => clocks[i] >= 0 || !!socketFailure,
      () => `viewer ${i} of ${count}, waiting for ${subscribedAt ? "subscription result" : "WebSocket upgrade"}`,
    );
    if (socketFailure) throw Error(socketFailure);
  };
  async function openBatch(
    first: number,
    size: number,
    timings: ReturnType<typeof connectionTimings>,
  ) {
    const results = await Promise.allSettled(
      Array.from({ length: Math.min(size, count - first) }, (_, j) =>
        open(first + j, timings),
      ),
    );
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    assertHealthy();
  }
  try {
    progress("connecting", 0);
    for (let i = 0; i < count; i += 20) {
      await openBatch(i, 20, initial);
      connectionProgress("connecting", i, 20);
    }
    for (let wave = 0; wave < 3; wave++) {
      phase = "update " + wave;
      progress("update " + wave);
      seen.clear();
      await Promise.all(
        Array.from({ length: topics }, async (_, n) => {
          const id = 10000 + n;
          started.set(id, performance.now());
          await post("mutate", {
            name: "orderStatus",
            args: { id, status: wave % 2 ? "received" : "shipped" },
            mutationId: crypto.randomUUID(),
          });
        }),
      );
      await until(
        "update " + wave,
        () => seen.size === count || errors.length > 0,
        () =>
          `${seen.size} of ${count} seen, ${closed} closed, codes ${[...codes]}`,
      );
      assertHealthy();
      if (!states.every((s) => s === (wave % 2 ? "received" : "shipped")))
        throw Error("Wrong screen after push");
    }
    // Simulate a transport loss and wait for the old client sockets to leave.
    phase = "disconnect";
    const previous = [...sockets];
    const disconnectStart = performance.now();
    disconnectAll();
    const remaining = () => previous.filter((ws) => ws.readyState !== WebSocket.CLOSED).length;
    await until("previous sockets to close", () => remaining() === 0, () => `${remaining()} still open`);
    const disconnectMs = Math.round(performance.now() - disconnectStart);
    phase = "offline write";
    const before = clocks.slice();
    await Promise.all(
      Array.from({ length: topics }, (_, n) =>
        post("mutate", {
          name: "orderStatus",
          args: { id: 10000 + n, status: "received" },
          mutationId: crypto.randomUUID(),
        }),
      ),
    );
    clocks.fill(-1);
    const restart = performance.now();
    phase = "reconnect";
    progress("reconnecting", 0);
    for (let i = 0; i < count; i += reconnectBatch) {
      await openBatch(i, reconnectBatch, reconnect);
      connectionProgress("reconnecting", i, reconnectBatch);
    }
    if (
      !states.every((s) => s === "received") ||
      !clocks.every((v, i) => v > before[i])
    )
      throw Error("Stale after reconnect");
    const reconnectMs = Math.round(performance.now() - restart);
    console.log(
      JSON.stringify({
        viewers: count,
        topics,
        deliveries: delays.length,
        disconnectMs,
        reconnectBatch,
        reconnectMs,
        p95ms: p95(delays),
        initial: summary(initial),
        reconnect: summary(reconnect),
        errors: errors.length,
      }),
    );
  } catch (error) {
    console.error(JSON.stringify({
      phase,
      viewers: count,
      topics,
      initial: summary(initial),
      reconnect: summary(reconnect),
      reconnectBatch,
      deliveredThisWave: seen.size,
      closed,
      closeCodes: [...codes],
      error: error instanceof Error ? error.message : String(error),
    }));
    process.exitCode = 1;
    break;
  } finally {
    disconnectAll();
    await pause(1000);
  }
}
export {};
