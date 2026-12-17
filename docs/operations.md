# Runbook

## Deploy

Provision a test Worker, D1 database, Durable Object namespace and any application buckets in the intended Cloudflare account after account and spend approval. Replace the samples’ placeholder D1 IDs. Set Worker secrets through Wrangler. Supply application authentication and database-backed access rules. The sample password login is for local demonstrations.

1. Run type checking, both test suites and a local `liverow check`. Keep immutable SQL files in source control.
2. Run `liverow deploy --plan` in the app directory. This reads remote migration history and trigger definitions, checks the applied prefix and builds the Worker locally. It prints the pending migrations.
3. For upgrades, test the deployed Worker against a copy with each pending migration applied. Record verified files in `sync.compatibility.json` as a map from migration filename to its SHA-256 digest. An additive release can introduce a replacement column before a later release finishes moving readers and writers.
4. Run `liverow deploy` and confirm the displayed target. CI requires `--yes`. A failed migration stops deployment. A failed Worker deployment leaves compatible migrations in place for the previously deployed Worker. Run a read, guarded write and two-viewer recovery smoke test on the approved deployment.
5. For a Worker regression, restore the previous compatible Worker version using the account’s deployment history. Use a forward corrective migration for database changes. Review schema compatibility before rolling back.

## Recovery and observability

The minute handler takes on up to 512 pending topics a run, continues a longer backlog where it stopped, isolates notification failures and removes up to 500 expired log and mutation records per table each run. Seven days is the retry retention window. The course Worker also claims and cleans unfinished uploads older than one day.

Set `SYNC_METRICS=1` for structured snapshot logs with viewer counts, query groups and D1 rows read. Use Worker and Durable Object invocation errors, duration, active connections and resource usage from the target account. To check the backlog, run `npx liverow status` in the app directory.

- For D1, add `--remote` to check the deployed database. The default checks local D1.
- For PostgreSQL, set `LIVEROW_DATABASE_URL` to the direct database URL as for `liverow check`. The command uses a read-only transaction and rejects `--remote`.

The command lists up to 20 pending topics and checks the whole backlog. Exit code 1 means a topic has waited over five minutes, its oldest pending log entry is missing, or the check itself failed. A missing entry appears as `waiting unknown  STUCK`. This can happen after log cleanup or a restore. Verify the minute handler and check whether the acknowledgement advances. A newer change on the same topic cannot establish the age of the missing one.

The Worker logs one JSON line per failure.

| `event` | Meaning | Alert when |
|---|---|---|
| `sync.notify_failed` | A save committed but its room was not told. The minute check repairs it | Rate rises |
| `sync.sweep_failed` | The minute check could not update a topic | The same `topic` repeats for five minutes |
| `sync.read_failed` | A query or the database failed while updating viewers | Any repeat |
| `sync.request_failed` | A request returned 500 | Any |

To be told about them, send them somewhere from the app:

```ts
onFailure: (failure, env) =>
  fetch(env.ALERT_URL, {
    method: "POST",
    body: JSON.stringify({ text: `${failure.event}: ${failure.error}` }),
  }),
```

Each event is sent at most once a minute from each running copy, with the number left out. An alert that fails changes nothing else. In your own `scheduled` handler, call `await api.scheduled(event, env, ctx)` before sending a success ping. A room notification times out after 25 seconds. If any notification fails, the sweep still attempts the other topics, saves its cursor and runs cleanup, then rejects. Let the rejection propagate so the scheduler records the failed run.

For email with no mail server, use a free [healthchecks.io](https://healthchecks.io) check (period 1 minute, grace 5 minutes). Ping its `/fail` address from `onFailure`, and its plain address after each successful `api.scheduled`. You are then emailed on a failure, and when the schedule stops. `liverow-realtest/app/alerts.ts` does this, waits ten quiet minutes before reporting healthy again, and also reports topics waiting over five minutes.

A newly created Cron Trigger took about 8 minutes to run for the first time (measured 2026-11-26). Until then nothing repairs a lost notification, so wait 15 minutes after a first deploy before relying on the minute check. An unchanged redeploy kept the existing schedule.

Also alert when the schedule has not run for five minutes. Failure logs and alerts use fixed messages. Set `SYNC_DEBUG_ERRORS=1` temporarily if an operator needs exception details in Worker logs. Diagnostics can contain SQL or application data, and topic names can contain encoded IDs. Restrict access to the logs and remove the setting after investigating. Investigate a stale view using the following queries.

```sql
SELECT topic, version, acked FROM _sync_topic WHERE version > acked ORDER BY topic LIMIT 100;
SELECT topic, version, table_name, op, created_at FROM _sync_log ORDER BY id DESC LIMIT 100;
```

### Restore a D1 database

```sh
npx liverow restore --timestamp 2026-11-25T10:00:00Z
```

It shows the database and the command to undo, asks, saves the names of every topic, restores, then resets the sync state and queues each saved topic again, retrying if that fails. A restore point can predate topics that viewers still have open. Their tracking rows disappear with the restore, so without the saved names those viewers would keep the removed data even after the backlog reaches zero. If the final step still fails, the command writes the remaining SQL to a private temporary file and prints the `wrangler d1 execute DB --remote --file` command to finish. Delete the file afterwards, because topic names can contain encoded keys. Afterwards run `npx liverow check --remote`, because a restore also returns triggers and tables to that time.

Prefer the command to a manual restore. By hand, export `SELECT topic FROM _sync_topic` before restoring, and afterwards insert each name with `INSERT OR IGNORE INTO _sync_topic(topic,version,acked) VALUES(<topic>,1,0)` alongside the reset below. Prepare every command before starting and run them immediately after the restore. Until they run, connected viewers keep showing the data from before the restore, including after new saves. New saves during that gap are stored but not shown, and a retried save from before the restore is written again.

```sh
npx wrangler d1 time-travel info DB --timestamp <time before the mistake> --json
npx wrangler d1 time-travel restore DB --bookmark <bookmark>
npx wrangler d1 execute DB --remote --command "UPDATE _sync_meta SET epoch=lower(hex(randomblob(16))) WHERE singleton=1; UPDATE _sync_topic SET acked=0;"
```

Connections can stay open. The next minute check sends every viewer the restored result. A restore makes every topic pending, and a check takes on 512 (`sweepTopics`), so 10,000 topics take about 20 minutes. Viewers who reload are right at once. On a paid plan, raise it and watch for `sync.sweep_failed`. With `sweep: "after-writes"`, also make one save through the app, because the check is otherwise asleep. Then confirm that `SELECT count(*) FROM _sync_topic WHERE version>acked` reaches 0 and that a save appears live. Recover R2 objects separately and check published records against the bucket.

Rehearsed on 2026-11-25 with 20 viewers connected: the restore took 4 seconds, the second command 3 seconds, and every viewer was correct within 39 seconds of starting it. No connection dropped.

## Load rehearsal

For a fresh local database with four rooms per order, run
`LIVEROW_LOAD_PARTS=4 bun tests/serve.ts shop 8895` through an environment with
the repository's `node_modules/.bin` on `PATH`. In another terminal run
`LIVEROW_EDITOR_PASSWORD=integration-only bun tests/load.ts http://127.0.0.1:8895 1000x1,3000x1`.
This uses temporary local state and the integration-only password. Stop the
server after the rehearsal. Progress messages identify connection, update and
reconnection stages; HTTP requests time out after 30 seconds. Results go to
stdout and progress goes to stderr, so retain both when investigating a failure.
Multiple scenarios run sequentially; independent machines writing the same test
orders concurrently can invalidate the expected-screen assertions.

Use a dedicated shop database. The harness mutates order IDs 10000–10049, opens up to 1,000 sockets in its default scenarios, runs three update waves per scenario, and reports observed delivery p95. Set `LIVEROW_EDITOR_PASSWORD` in the test process environment. Run `bun tests/load.ts http://127.0.0.1:8891` from the repository root against the local shop. Before a cloud run, approve the target account, resources and cost ceiling. Record geographic placement, load-generator location, p95, failures, D1 row counts and Durable Object active time. Exercise mass reconnection before making a production capacity claim.

Measured on the Workers Free plan, D1 region APAC, one load generator, one run per date, 0 errors:

| Viewers | Topics | Update p95, 2026-11-24 | 2026-11-25 | All reconnected, 2026-11-24 | 2026-11-25 |
|---|---|---|---|---|---|
| 100 | 1 | 197 ms | 221 ms | 1.8 s | 2.0 s |
| 500 | 1 | 264 ms | 264 ms | 9.3 s | 4.0 s |
| 1,000 | 1 | 533 ms | 298 ms | 16.7 s | 10.5 s |
| 1,000 | 50 | 525 ms | 392 ms | 15.2 s | 13.0 s |

The second run used about 10,700 Worker requests, 15,800 Durable Object requests, 22,400 D1 rows read and 2,200 rows written, including a short smoke test. Network conditions differ between runs, so treat the comparison as a direction, not a guarantee.

A new minute schedule took about 10 minutes to start after the first deployment. Cloudflare allows up to 15.

## Operator debugging page

`debugPage` from `@liverow/server` returns a request handler. Mount it explicitly
on a route in your Worker and supply your own administrator check:

```ts
import { debugPage } from "@liverow/server";

const diagnostics = debugPage(app, async (request, env) => {
  const user = await app.authenticate(request, env);
  return user.expires > Date.now() && user.id === env.OPERATOR_ID;
});

// In your Worker fetch handler, before forwarding to the engine:
if (new URL(request.url).pathname === "/admin/liverow")
  return diagnostics(request, env);
```

Add `OPERATOR_ID` to your application's environment type and configure it for an
administrator account. Authentication alone is insufficient: ordinary users
must fail the administrator check. Do not put a shared credential in the URL.
The handler authorizes every request, permits only GET and disables caching.
Its display is limited to topic names, versions and aggregate connection counts.

The page lists up to 32 pending topics with pagination. Inspect a topic by its
exact encoded name to see its version, acknowledgement and open connection count
across all remembered room partitions. Connection counts include expired sessions
awaiting cleanup. They are observations made at different instants, rather than a
transactional total. Inspection wakes the topic's rooms; the page refreshes only
when requested. A topic with no recorded changes can still have viewers.

## PostgreSQL adapter

Use PostgreSQL 13+ with a direct or session-mode connection reachable by Hyperdrive. Apply migrations as the table owner. Run the check with the role specified in the database URL. It verifies trigger privileges on tracked tables and access to the installed LiveRow metadata tables.

With a `hyperdrive` binding and no `d1_databases` in your Wrangler configuration, `npx liverow generate` writes PostgreSQL tracking as a new file in `migrations/`, including removing tables you stopped tracking. Apply it in a transaction with your own migration tool, after the application tables exist. `npx liverow check` compares the live database, read-only, using the URL in `LIVEROW_DATABASE_URL`. `npx liverow deploy` runs that check first and never changes the database. `npx liverow dev` runs locally against the database in `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE`. `postgresMigration(rules)` from `@liverow/postgres` returns the same SQL. Configure a Hyperdrive binding to PostgreSQL with query caching disabled and enable Worker Node.js compatibility. Supply `store: env => postgresStore(env.HYPERDRIVE)` in your app. Use PostgreSQL positional parameters and PostgreSQL access queries. Workers, rooms, snapshots and clients use the same engine protocol.

The adapter locks topic rows through commit, retries serialization failures and deadlocks, and reads access, data and clocks inside a repeatable-read transaction. The local contract suite exercises a real ephemeral PostgreSQL process. To run the store tests on another server, put its URL in a private file and set `LIVEROW_POSTGRES_URL_FILE`. They use a temporary database that is dropped afterwards. The adapter, trigger, CLI and upgrade suites passed locally against PostgreSQL 13, 15, 17 and 18. PostgreSQL 12 reported the expected version error. The hosted store tests have passed on Neon PostgreSQL 18, pooled and direct. On Supabase PostgreSQL 17.12 via the session pooler, retry, revocation, rollback and direct-write recovery passed. The 20-writer test reached the session connection limit. On 2026-12-01 all three direct store tests passed over verified TLS on Amazon RDS PostgreSQL 18.3 (db.t4g.micro), including 20 concurrent writers. Worker tests through Hyperdrive are pending for Supabase and RDS.

Run the [PostgreSQL provider rehearsal](../scripts/rehearsal/README.md) to verify a deployed Worker against a dedicated provider database through Hyperdrive.

Writers that collide take turns using a short lock on `_sync_meta`, so the database user needs update rights on that table. Connecting fails after 10 seconds and a query after 30. Saves are safe to retry with the same mutation ID.

Put the Worker near the database. Each save needs several round trips, so distance costs more than anything else. In `wrangler.json`, set `"placement": {"region": "aws:us-east-2"}` with your database's region. Rooms are created near the Worker that first uses them, so set this before the first deployment. Use the direct Neon host in Hyperdrive, not the pooled one, because Hyperdrive pools connections itself.

Measured on 2026-11-25 with Neon in us-east-2, Hyperdrive without caching, and viewers in Asia. Medians of 15 to 18 saves, from one run, or two for the last row:

| Worker | Save | On another screen | 20 simultaneous writers on one topic |
|---|---|---|---|
| Near the viewers, previous release | not measured | 3.2 s | 31 s |
| Near the viewers | 0.95 s | 1.9 s | 7.4 s |
| Near Neon | 0.42 s | 0.55 s | 1.8 s |

Permissions, revocation, retries, direct edits and recovery also passed through Hyperdrive. Over 12 idle minutes with two viewers connected, the database slept with `"after-writes"` and stayed awake with `"always"`. The first save after sleeping took 2.8 seconds.

### Restore a PostgreSQL database

Pause writers, scheduled jobs and incoming requests. Wait for in-flight writes
to finish. A backup can predate a topic that a viewer still has open. Resetting
only the clocks in the backup leaves that viewer showing stale data even when
the backlog reaches zero.

For an in-place restore that preserves the operator's SQL connection, keep
one **direct** PostgreSQL session open. Before restoring, save just the topic
names in a temporary table in that session. Commit this step before restoring.

```sql before-restore
CREATE TEMP TABLE liverow_before_restore AS SELECT topic FROM _sync_topic;
```

Restore the backup using a separate connection. Check that tracking tables
and triggers match the restored app. In the original session, run the
following transaction. It changes the epoch, resets the clocks and queues a
fresh access check for each topic missing from the backup. Only topic names
return to the tracking table. Application rows, grants and mutation history
come from the backup.

```sql after-restore
BEGIN;
UPDATE _sync_meta SET epoch=gen_random_uuid()::text;
UPDATE _sync_topic SET acked=0;
INSERT INTO _sync_topic(topic,version,acked)
  SELECT topic,1,0 FROM pg_temp.liverow_before_restore
  ON CONFLICT (topic) DO NOTHING;
COMMIT;
```

If the transaction fails, roll it back and retry before resuming traffic.
For a replacement database or a restore that disconnects sessions, securely
export the names before the cutover, then import them into a temporary table
with the same name and a single `topic text` column on the restored database.
These identifiers can contain encoded keys. If they cannot be retained or
the old database is unavailable, reset the epoch and acknowledgements and
force all existing clients to discard cached views and reconnect. A zero
backlog alone cannot verify this case.

Resume the scheduler. With `sweep: "after-writes"`, make a save to wake it.
Check that removed views clear, restored rows appear, and `liverow status`
reports zero pending topics. Check a fresh live save before reopening traffic.
Reconcile saves made after the backup before replaying them, since their
deduplication records may also have disappeared.

Choose how the minute check behaves with the app's `sweep` option.

| `sweep` | Neon can sleep | Lost notification after an engine save | Direct SQL edit |
|---|---|---|---|
| `"always"` (default) | No, it is queried every minute | Repaired within about a minute | Repaired within about a minute |
| `"after-writes"` | Yes, once saves stop | Repaired within about a minute | Waits for the next engine save |

In `"after-writes"` mode each save first records itself in a Durable Object, so the check does not miss one, even if the schedule is down for a while. The check goes quiet after a run that finds nothing pending at least two minutes after the last save. A topic that keeps failing keeps the database awake. Expired log rows wait for the next active check. Viewers on the HTTP fallback, and reconnecting viewers, still query the database.
