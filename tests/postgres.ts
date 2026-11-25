import EmbeddedPostgres from "embedded-postgres";
import { Client } from "pg";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function temporaryDatabase(server: string) {
  const admin = async (sql: string) => {
    const c = new Client({ connectionString: server });
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end();
    }
  };
  const name = "liverow_test_" + Date.now();
  await admin(`CREATE DATABASE ${name}`);
  const url = new URL(server);
  url.pathname = "/" + name;
  return {
    url: url.href,
    close: () => admin(`DROP DATABASE ${name} WITH (FORCE)`),
  };
}
export async function localDatabase() {
  const dir = mkdtempSync(join(tmpdir(), "liverow-postgres-"));
  const sock = createServer();
  await new Promise<void>((r) => sock.listen(0, "127.0.0.1", r));
  const port = (sock.address() as { port: number }).port;
  await new Promise<void>((r) => sock.close(() => r()));
  const embedded = new EmbeddedPostgres({
    databaseDir: dir,
    user: "postgres",
    password: "local-test",
    port,
    persistent: false,
    autoRehydrateSymlinks: true,
    onLog: () => {},
    onError: () => {},
  });
  await embedded.initialise();
  await embedded.start();
  return {
    url: `postgresql://postgres:local-test@127.0.0.1:${port}/postgres`,
    close: async () => {
      await embedded.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
