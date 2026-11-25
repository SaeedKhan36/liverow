// Run with Bun against the shop example on a dedicated test database.
const base = new URL(process.argv[2] ?? "http://127.0.0.1:8891");
const password = process.env.LIVEROW_EDITOR_PASSWORD;
if (!password) throw Error("Set LIVEROW_EDITOR_PASSWORD for the test shop");
const login = await fetch(new URL("/login", base), {
  method: "POST",
  headers: { Origin: base.origin },
  body: password,
});
if (!login.ok) throw Error("Editor login failed");
const cookie = login.headers.get("set-cookie")!.split(";")[0];
async function post(path: string, body: unknown) {
  const res = await fetch(new URL("/sync/" + path, base), {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Error("HTTP " + res.status + " on " + path);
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
// Optional second argument: viewersxtopics pairs, for example 3000x1,3000x50.
const sizes = process.argv[3]
  ? process.argv[3].split(",").map((pair) => pair.split("x").map(Number))
  : [
      [100, 1],
      [500, 1],
      [1000, 1],
      [1000, 50],
    ];
for (const [count, topics] of sizes) {
  const sockets: WebSocket[] = [],
    delays: number[] = [],
    errors: string[] = [];
  const clocks = new Array<number>(count).fill(-1),
    started = new Map<number, number>(),
    seen = new Set<number>(),
    codes = new Set<number>();
  let closed = 0,
    leaving = false;
  const states = new Array<string | undefined>(count);
  const open = async (i: number) => {
    const id = 10000 + (i % topics),
      { ticket } = await post("ticket", { name: "order", args: { id } });
    const url = new URL("/sync/socket", base);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url.href, {
      protocols: [ticket],
      headers: { Origin: base.origin },
    });
    sockets.push(ws);
    ws.onopen = () =>
      ws.send(
        JSON.stringify({
          v: 1,
          type: "subscribe",
          subId: "s",
          query: "order",
          args: { id },
        }),
      );
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type !== "result") {
        if (m.type === "error" || m.type === "denied") errors.push(m.type);
        return;
      }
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
      if (leaving) return;
      closed++;
      codes.add(e.code);
    };
    ws.onerror = () => errors.push("socket error");
    await until(
      "first result",
      () => clocks[i] >= 0 || errors.length > 0,
      () => `viewer ${i} of ${count}, socket state ${ws.readyState}`,
    );
  };
  try {
    for (let i = 0; i < count; i += 20) {
      await Promise.all(
        Array.from({ length: Math.min(20, count - i) }, (_, j) => open(i + j)),
      );
      if (errors.length) throw Error(errors[0]);
    }
    for (let wave = 0; wave < 3; wave++) {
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
        () => seen.size === count,
        () =>
          `${seen.size} of ${count} seen, ${closed} closed, codes ${[...codes]}`,
      );
      if (!states.every((s) => s === (wave % 2 ? "received" : "shipped")))
        throw Error("Wrong screen after push");
    }
    // Drop all connections, write while offline, and reconnect in concurrent bursts.
    leaving = true;
    for (const ws of sockets.splice(0)) ws.close(1000);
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
    for (let i = 0; i < count; i += 100) {
      await Promise.all(
        Array.from({ length: Math.min(100, count - i) }, (_, j) => open(i + j)),
      );
    }
    if (
      !states.every((s) => s === "received") ||
      !clocks.every((v, i) => v > before[i])
    )
      throw Error("Stale after reconnect");
    const reconnectMs = Math.round(performance.now() - restart);
    delays.sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        viewers: count,
        topics,
        deliveries: delays.length,
        reconnectMs,
        p95ms: Math.round(delays[Math.ceil(delays.length * 0.95) - 1]),
        errors: errors.length,
      }),
    );
  } finally {
    leaving = true;
    for (const ws of sockets) ws.close();
    await pause(1000);
  }
}
export {};
