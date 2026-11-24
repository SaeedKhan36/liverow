import { Failure, type Store, type Sql } from "@liverow/core";
const statement = (db: D1DatabaseSession, [sql, ...params]: Sql) =>
  params.length ? db.prepare(sql).bind(...params) : db.prepare(sql);
export function d1Store(binding: D1Database): Store {
  const db = binding.withSession("first-primary");
  return {
    clockStatement: (topic) => [
      "SELECT epoch,COALESCE((SELECT version FROM _sync_topic WHERE topic=?),0) version FROM _sync_meta",
      topic,
    ],
    limited: ([sql, ...params], limit) => [
      `SELECT * FROM (${sql}) LIMIT ?`,
      ...params,
      limit,
    ],
    async snapshot(statements) {
      const sets = await db.batch<Record<string, unknown>>(
        statements.map((s) => statement(db, s)),
      );
      return { sets, rowsRead: sets.reduce((n, r) => n + r.meta.rows_read, 0) };
    },
    async commit(input) {
      const { id, result, guards, writes, fingerprint } = input;
      const saved = JSON.stringify({ fingerprint, result });
      let batch;
      try {
        batch = await db.batch<Record<string, string | number>>([
          db
            .prepare(
              "INSERT INTO _sync_mutation(user_id,mutation_id,result) SELECT ?,?,COALESCE(MAX(id),0) FROM _sync_log",
            )
            .bind(input.user, id),
          db
            .prepare(
              "INSERT INTO _sync_guard SELECT CASE WHEN ?>unixepoch('subsec')*1000 THEN 1 ELSE 0 END",
            )
            .bind(input.expires),
          ...guards.map(([sql, ...params]) =>
            statement(db, [
              `INSERT INTO _sync_guard SELECT CASE WHEN (${sql}) THEN 1 ELSE 0 END`,
              ...params,
            ]),
          ),
          db.prepare("DELETE FROM _sync_guard"),
          ...writes.map((s) => statement(db, s)),
          db
            .prepare(
              "SELECT topic,MAX(version) version FROM _sync_log WHERE id>CAST((SELECT result FROM _sync_mutation WHERE user_id=? AND mutation_id=?) AS INTEGER) GROUP BY topic",
            )
            .bind(input.user, id),
          db
            .prepare(
              "UPDATE _sync_mutation SET result=? WHERE user_id=? AND mutation_id=?",
            )
            .bind(saved, input.user, id),
        ]);
      } catch (e) {
        const existing = await db
          .prepare(
            "SELECT result FROM _sync_mutation WHERE user_id=? AND mutation_id=?",
          )
          .bind(input.user, id)
          .first<string>("result");
        if (existing) {
          const cached = JSON.parse(existing);
          if (cached.fingerprint !== fingerprint)
            throw new Failure(409, "mutation_id_reused");
          return { result: cached.result, changes: [] };
        }
        if (/CHECK constraint failed: ok ?= ?1/.test(String(e)))
          throw new Failure(403, "denied");
        throw e;
      }
      return {
        result,
        changes: batch.at(-2)!.results.map((row) => ({
          topic: String(row.topic),
          version: Number(row.version),
        })),
      };
    },
    clock: (topic) =>
      db
        .prepare(
          "SELECT version,acked,epoch FROM _sync_topic CROSS JOIN _sync_meta WHERE topic=?",
        )
        .bind(topic)
        .first(),
    async acknowledge(topic, epoch, version) {
      await db
        .prepare(
          "UPDATE _sync_topic SET acked=max(acked,?) WHERE topic=? AND (SELECT epoch FROM _sync_meta)=?",
        )
        .bind(version, topic, epoch)
        .run();
    },
    async pending(after) {
      return (
        await db
          .prepare(
            "SELECT topic,version FROM _sync_topic WHERE version>acked AND (? IS NULL OR topic>?) ORDER BY topic LIMIT 32",
          )
          .bind(after, after)
          .all<{ topic: string; version: number }>()
      ).results;
    },
    async cleanup() {
      // Row IDs follow insertion order. Looking at the oldest row first keeps an idle sweep from scanning history.
      for (const table of ["_sync_log", "_sync_mutation"]) {
        const expired = "created_at<unixepoch()-604800";
        const { results } = await db
          .prepare(
            `SELECT 1 FROM (SELECT created_at FROM ${table} ORDER BY rowid LIMIT 1) WHERE ${expired}`,
          )
          .all();
        if (results.length)
          await db
            .prepare(
              `DELETE FROM ${table} WHERE rowid IN (SELECT item FROM (SELECT rowid item,created_at FROM ${table} ORDER BY rowid LIMIT 500) WHERE ${expired})`,
            )
            .run();
      }
    },
  };
}
