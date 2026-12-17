import { readFile } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";
import { Client } from "pg";
import { topicKey } from "../packages/core";
import { postgresMigration } from "../packages/postgres";
import { createTable, rules } from "./rehearsal/postgres-schema";

export async function prepareRehearsal(db: Client) {
  await db.query("BEGIN");
  try {
    const { rowCount } = await db.query(
      "SELECT 1 FROM pg_tables WHERE schemaname=current_schema() LIMIT 1",
    );
    if (rowCount) throw Error("Prepare requires an empty schema in the dedicated test database");
    await db.query(createTable);
    await db.query(postgresMigration(rules));
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

type Message = { type: string; data?: { value: number }[] };
async function until<T>(label: string, deadlineMs: number, read: () => T | undefined) {
  const deadline = performance.now() + deadlineMs;
  for (;;) {
    const result = read();
    if (result !== undefined) return result;
    if (performance.now() >= deadline) throw Error(label + " timed out");
    await pause(25);
  }
}

export async function rehearsePostgres(
  db: Client,
  base: URL,
  token: string,
  afterDirectWrite?: () => Promise<unknown>,
) {
  if (token.length < 32) throw Error("Set LIVEROW_REHEARSAL_TOKEN to the Worker secret");
  if (
    base.username || base.password ||
    (base.protocol !== "https:" &&
      !(base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)))
  )
    throw Error("Use HTTPS for a deployed Worker or HTTP on loopback");

  const id = crypto.randomUUID();
  const topic = "rehearsal:" + topicKey(id);
  const sockets: WebSocket[] = [];
  async function post(
    route: string,
    body: object,
    role: "writer" | "reader",
    expectedStatus = 200,
  ) {
    const response = await fetch(new URL("/sync/" + route, base), {
      method: "POST",
      headers: {
        Origin: base.origin,
        Authorization: `Bearer ${token}.${role}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (response.status !== expectedStatus)
      throw Error(`${role} ${route}: expected HTTP ${expectedStatus}, received ${response.status}`);
    return response.json();
  }
  const query = { name: "entry", args: { id } };
  async function connect(role: "writer" | "reader") {
    const { ticket } = await post("ticket", query, role) as { ticket?: unknown };
    if (typeof ticket !== "string") throw Error("Worker returned no subscription ticket");
    const url = new URL("/sync/socket", base);
    url.protocol = base.protocol === "https:" ? "wss:" : "ws:";
    // Bun and Node's WebSocket accept connection headers in this options argument.
    const ws = new WebSocket(url, {
      protocols: [ticket],
      headers: { Origin: base.origin },
    } as unknown as string[]);
    sockets.push(ws);
    const received: Message[] = [];
    let failure: string | undefined;
    ws.onopen = () =>
      ws.send(JSON.stringify({
        v: 1, type: "subscribe", subId: "entry", query: query.name, args: query.args,
      }));
    ws.onmessage = ({ data }) => {
      try {
        if (data === "pong") return;
        const message = JSON.parse(String(data)) as Message;
        if (!message || typeof message.type !== "string" || message.type === "error")
          failure = "unexpected subscription message";
        else received.push(message);
      } catch {
        failure = "invalid subscription message";
      }
    };
    ws.onerror = () => { failure ??= "WebSocket error"; };
    ws.onclose = ({ code }) => { failure ??= "WebSocket closed with code " + code; };
    return {
      ws,
      received,
      wait(label: string, matches: (message: Message) => boolean, deadlineMs = 10000) {
        return until(`${role} ${label}`, deadlineMs, () => {
          const message = received.find(matches);
          if (!message && failure) throw Error(`${role} ${label}: ${failure}`);
          return message;
        });
      },
    };
  }

  const valueIs = (value: number) => (message: Message) =>
    message.type === "result" && message.data?.length === 1 && message.data[0].value === value;
  const mutationId = crypto.randomUUID();
  const save = (role: "writer" | "reader", status: number, key = mutationId, rollback = false) =>
    post("mutate", { name: "advance", args: { id, rollback }, mutationId: key }, role, status);
  const readValue = async () => {
    const { rows } = await db.query<{ value: number }>(
      "SELECT value FROM liverow_rehearsal WHERE id=$1", [id],
    );
    return rows[0]?.value;
  };

  async function waitForAck() {
    const ackDeadline = performance.now() + 10000;
    for (;;) {
      const { rows } = await db.query<{ pending: boolean }>(
        "SELECT version>acked AS pending FROM _sync_topic WHERE topic=$1", [topic],
      );
      if (rows[0]?.pending === false) break;
      if (performance.now() >= ackDeadline) throw Error("Topic remained pending after recovery");
      await pause(250);
    }
  }

  await db.query("INSERT INTO liverow_rehearsal(id) VALUES ($1)", [id]);
  try {
    const writer = await connect("writer");
    const reader = await connect("reader");
    await Promise.all([
      writer.wait("initial result", valueIs(0)),
      reader.wait("initial result", valueIs(0)),
    ]);
    await save("reader", 403, crypto.randomUUID());
    await save("writer", 200);
    await Promise.all([
      writer.wait("live save", valueIs(1)),
      reader.wait("live save", valueIs(1)),
    ]);
    await save("writer", 200); // Retrying the same successful request applies it once.
    await save("writer", 500, crypto.randomUUID(), true);
    if (await readValue() !== 1) throw Error("A refused, retried, or failed save changed the database");

    // A notification still draining from the save could mask a broken sweep.
    await waitForAck();
    const start = performance.now();
    await db.query("UPDATE liverow_rehearsal SET value=2, reader=false WHERE id=$1", [id]);
    await afterDirectWrite?.();
    await Promise.all([
      writer.wait("direct SQL recovery", valueIs(2), 120000),
      reader.wait("access revocation", (message) => message.type === "denied", 120000),
    ]);
    if (reader.received.some((message) => message.type === "result" && message.data?.some(({ value }) => value > 1)))
      throw Error("The revoked reader received the new value");
    await post("ticket", query, "reader", 403);
    const recoveryMs = Math.round(performance.now() - start);
    writer.ws.close(1000);
    const reconnected = await connect("writer");
    await reconnected.wait("reconnected result", valueIs(2));
    await waitForAck();
    return { liveSave: true, singleApply: true, rollback: true, revoked: true, recoveryMs, reconnected: true };
  } finally {
    for (const ws of sockets) ws.close(1000);
    await db.query("DELETE FROM liverow_rehearsal WHERE id=$1", [id]);
  }
}

if (import.meta.main) {
  const [command, worker] = process.argv.slice(2);
  if ((command !== "prepare" && command !== "run") || (command === "run" && !worker))
    throw Error("Use prepare or run <worker-url>");
  const urlFile = process.env.LIVEROW_REHEARSAL_DATABASE_URL_FILE;
  if (!urlFile) throw Error("Set LIVEROW_REHEARSAL_DATABASE_URL_FILE to a private URL file");
  const db = new Client({
    connectionString: (await readFile(urlFile, "utf8")).trim(),
    connectionTimeoutMillis: 10000,
    query_timeout: 10000,
  });
  db.on("error", () => {});
  try {
    await db.connect();
    if (command === "prepare") {
      await prepareRehearsal(db);
      console.log("Prepared rehearsal schema");
    } else {
      console.log(JSON.stringify(await rehearsePostgres(
        db, new URL(worker!), process.env.LIVEROW_REHEARSAL_TOKEN ?? "",
      )));
    }
  } finally {
    await db.end();
  }
}
