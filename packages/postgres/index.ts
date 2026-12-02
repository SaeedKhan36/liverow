import { Client, type ClientConfig, type QueryResult } from "pg";
import { createHash } from "node:crypto";
import { Failure, type Store, type Sql, type Change } from "@liverow/core";
import { ident, segments, type Rules } from "@liverow/d1";

const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";
// Where the generated SQL keeps a table's tracking function.
export const trackingName = (table: string) =>
  "_sync_track_" +
  createHash("sha256").update(table).digest("hex").slice(0, 32);
export function trackingBody(rule: Rules[string]) {
  const expressions = (prefix: string) =>
    rule.topics
      .map((template) =>
        segments(template)
          .map((part) =>
            part.column === undefined
              ? literal(part.value!)
              : `upper(encode(convert_to(${prefix}.${ident(part.column)}::text,'UTF8'),'hex'))`,
          )
          .join(" || ':' || "),
      )
      .join(",");
  const key = (row: string) =>
    "jsonb_build_array(" +
    [rule.key]
      .flat()
      .map((k) => row + "." + ident(k))
      .join(",") +
    ")";
  return `DECLARE affected text[] := '{}'; item text; current_version bigint; row_key jsonb;
  BEGIN
   IF TG_OP <> 'INSERT' THEN affected:=affected || ARRAY[${expressions("OLD")}]; row_key:=${key("OLD")}; END IF;
   IF TG_OP <> 'DELETE' THEN affected:=affected || ARRAY[${expressions("NEW")}]; row_key:=${key("NEW")}; END IF;
   FOR item IN SELECT DISTINCT value FROM unnest(affected) AS value WHERE value IS NOT NULL ORDER BY value LOOP
    INSERT INTO _sync_topic(topic,version) VALUES(item,1) ON CONFLICT(topic) DO UPDATE SET version=_sync_topic.version+1 RETURNING version INTO current_version;
    INSERT INTO _sync_log(topic,version,table_name,row_id,op) VALUES(item,current_version,TG_TABLE_NAME,row_key,TG_OP);
   END LOOP;
   RETURN NULL;
  END`;
}
export function postgresMigration(rules: Rules) {
  const statements = [
    `
 CREATE TABLE IF NOT EXISTS _sync_topic(topic text PRIMARY KEY,version bigint NOT NULL,acked bigint NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS _sync_meta(singleton integer PRIMARY KEY CHECK(singleton=1), epoch text NOT NULL,schema_version integer NOT NULL);
 INSERT INTO _sync_meta VALUES (1,gen_random_uuid()::text,1) ON CONFLICT DO NOTHING;
 CREATE TABLE IF NOT EXISTS _sync_mutation(user_id text NOT NULL,mutation_id text NOT NULL,result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,mutation_id));
 CREATE TABLE IF NOT EXISTS _sync_log(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,xact xid8 NOT NULL DEFAULT pg_current_xact_id(),topic text NOT NULL,version bigint NOT NULL,table_name text NOT NULL,row_id jsonb NOT NULL,op text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS _sync_log_xact ON _sync_log(xact);
 CREATE INDEX IF NOT EXISTS _sync_topic_pending ON _sync_topic(topic) WHERE version>acked;
 CREATE INDEX IF NOT EXISTS _sync_log_created ON _sync_log(created_at);
 CREATE INDEX IF NOT EXISTS _sync_mutation_created ON _sync_mutation(created_at);`,
  ];
  for (const [table, rule] of Object.entries(rules)) {
    const name = trackingName(table),
      // A quoted SQL literal, so configured names cannot end a dollar quote.
      body = trackingBody(rule);
    statements.push(`CREATE OR REPLACE FUNCTION ${ident(name)}() RETURNS trigger LANGUAGE plpgsql AS ${literal(body)};
 DROP TRIGGER IF EXISTS "_sync_track" ON ${ident(table)};
 CREATE TRIGGER "_sync_track" AFTER INSERT OR UPDATE OR DELETE ON ${ident(table)} FOR EACH ROW EXECUTE FUNCTION ${ident(name)}();`);
  }
  return statements.join("\n");
}

const refused = "liverow_guard_refused";
type Outcome = PromiseSettledResult<QueryResult>;
function rows(outcome: Outcome) {
  if (outcome.status === "rejected") throw outcome.reason;
  return outcome.value.rows as Record<string, unknown>[];
}
export function postgresStore(binding: { connectionString: string }): Store {
  async function connected<T>(run: (c: Client) => Promise<T>) {
    const c = new Client({
      connectionString: binding.connectionString,
      // Fail a stuck connection or query, so the caller can retry. Saves are safe to repeat.
      connectionTimeoutMillis: 10000,
      query_timeout: 30000,
      // Statements that do not depend on each other's results share one round trip.
      pipeline: true,
    } as ClientConfig);
    // A connection lost between queries is reported here. The next query then fails normally.
    c.on("error", () => {});
    try {
      await c.connect();
      return await run(c);
    } catch (error) {
      if (error instanceof Error && (error as { code?: string }).code === "42883" &&
          error.message.includes("pg_current_xact_id()"))
        throw Error("LiveRow requires PostgreSQL 13 or newer with pg_current_xact_id()", { cause: error });
      throw error;
    } finally {
      // The work is already settled. A lost close reply must not hold up its result.
      void c.end().catch(() => {});
    }
  }
  // Runs the statements together in one transaction, then lets settle() decide on the outcome.
  // Nothing is committed until it returns.
  async function transaction<T>(
    mode: string,
    statements: Sql[],
    settle: (c: Client, results: Outcome[]) => Promise<T> | T,
  ) {
    return connected(async (c) => {
      for (let attempt = 0; ; attempt++) {
        try {
          // Writers that already collided take turns, or a burst on one topic would keep colliding.
          // LOCK TABLE runs before the snapshot is taken, so the turn starts from fresh data.
          // Readers are not blocked, and the engine never writes this table.
          const turn: Sql[] =
            attempt && !mode.includes("READ ONLY")
              ? [["LOCK TABLE _sync_meta IN EXCLUSIVE MODE"]]
              : [];
          const opening: Sql[] = [["BEGIN " + mode], ...turn];
          const outcomes = await Promise.allSettled(
            [...opening, ...statements].map(([sql, ...params]) =>
              c.query(sql, params),
            ),
          );
          // After one failure PostgreSQL refuses the rest, so the earliest error is the real one.
          outcomes.slice(0, opening.length).forEach(rows);
          const value = await settle(c, outcomes.slice(opening.length));
          await c.query("COMMIT");
          return value;
        } catch (e) {
          // A failed rollback means the connection is gone. Report the first error.
          await c.query("ROLLBACK").catch(() => {});
          if (
            attempt >= 14 ||
            !["40P01", "40001"].includes((e as { code: string }).code)
          )
            throw e;
          await new Promise((r) => setTimeout(r, Math.random() * 20));
        }
      }
    });
  }
  return {
    clockStatement: (topic) => [
      "SELECT epoch,COALESCE((SELECT version FROM _sync_topic WHERE topic=$1),0) AS version FROM _sync_meta",
      topic,
    ],
    limited: ([sql, ...params], limit) => [
      `SELECT * FROM (${sql}) AS result LIMIT $${params.length + 1}`,
      ...params,
      limit,
    ],
    snapshot: (statements) =>
      transaction(
        "ISOLATION LEVEL REPEATABLE READ READ ONLY",
        statements,
        (_, results) => ({ sets: results.map((r) => ({ results: rows(r) })) }),
      ),
    commit: (input) => {
      const key = [input.user, input.id];
      const record = JSON.stringify({
        fingerprint: input.fingerprint,
        result: input.result,
      });
      return transaction(
        "ISOLATION LEVEL SERIALIZABLE",
        [
          [
            "INSERT INTO _sync_mutation(user_id,mutation_id,result) VALUES($1,$2,$3)",
            ...key,
            record,
          ],
          // A refused guard is an error, so PostgreSQL never runs the writes sent after it.
          ...input.guards.map(([sql, ...params]): Sql => [
            `SELECT CAST(CASE WHEN (${sql}) IS TRUE THEN '1' ELSE '${refused}' END AS integer)`,
            ...params,
          ]),
          ...input.writes,
          [
            "SELECT topic,max(version) AS version FROM _sync_log WHERE xact=pg_current_xact_id() GROUP BY topic",
          ],
        ],
        async (c, [inserted, ...results]) => {
          if (
            inserted.status === "rejected" &&
            inserted.reason.code === "23505"
          ) {
            await c.query("ROLLBACK");
            const saved = await c.query(
              "SELECT result FROM _sync_mutation WHERE user_id=$1 AND mutation_id=$2",
              key,
            );
            const previous = saved.rows[0].result;
            if (previous.fingerprint !== input.fingerprint)
              throw new Failure(409, "mutation_id_reused");
            return { result: previous.result, changes: [] };
          }
          rows(inserted);
          for (const guard of results.slice(0, input.guards.length))
            if (
              guard.status === "rejected" &&
              String(guard.reason.message).includes(refused)
            )
              throw new Failure(403, "denied");
          const changes = results.map(rows).at(-1)!;
          if (input.expires <= Date.now()) throw new Failure(403, "expired");
          return {
            result: input.result,
            changes: changes.map((r) => ({
              topic: String(r.topic),
              version: Number(r.version),
            })),
          };
        },
      );
    },
    clock: (topic) =>
      connected(async (c) => {
        const { rows } = await c.query(
          "SELECT version,acked,epoch FROM _sync_topic CROSS JOIN _sync_meta WHERE topic=$1",
          [topic],
        );
        return rows.length
          ? {
              epoch: rows[0].epoch,
              version: Number(rows[0].version),
              acked: Number(rows[0].acked),
            }
          : null;
      }),
    acknowledge: (topic, epoch, version) =>
      connected(async (c) => {
        // The row is locked before the epoch is read by a new statement. Reading it earlier could
        // miss a restore that happened while waiting, and mark the restored topic as handled.
        const outcomes = await Promise.allSettled([
          c.query("BEGIN ISOLATION LEVEL READ COMMITTED"),
          c.query("SELECT 1 FROM _sync_topic WHERE topic=$1 FOR UPDATE", [
            topic,
          ]),
          c.query(
            "UPDATE _sync_topic SET acked=least(version,greatest(acked,$1)) WHERE topic=$2 AND (SELECT epoch FROM _sync_meta)=$3",
            [version, topic, epoch],
          ),
          c.query("COMMIT"),
        ]);
        for (const outcome of outcomes)
          if (outcome.status === "rejected") throw outcome.reason;
      }),
    pending: (after) =>
      connected(async (c) => {
        const cursor = after === null ? "" : " AND topic>$1";
        const { rows } = await c.query(
          `SELECT topic,version FROM _sync_topic WHERE version>acked${cursor} ORDER BY topic LIMIT 32`,
          after === null ? [] : [after],
        );
        return rows.map(
          (r) => ({ topic: r.topic, version: Number(r.version) }) as Change,
        );
      }),
    cleanup: () =>
      connected(async (c) => {
        for (const table of ["_sync_log", "_sync_mutation"])
          await c.query(
            `DELETE FROM ${table} WHERE ctid IN (SELECT ctid FROM ${table} WHERE created_at<now()-interval '7 days' LIMIT 500)`,
          );
      }),
  };
}
