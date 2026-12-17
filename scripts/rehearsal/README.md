# Validate a PostgreSQL provider through Hyperdrive

Use a dedicated, empty test database and an isolated Worker. The rehearsal
prepares LiveRow's PostgreSQL tables and writes a single fixture row per run.
Use the same database for the cache-disabled Hyperdrive binding and the direct
connection. The direct connection makes a write without calling the Worker so
the rehearsal can verify that a scheduled sweep delivers it.

1. Copy `wrangler.example.json` to an untracked config in this directory. Give
   the Worker a distinct name and set the dedicated Hyperdrive configuration ID.
2. Save the database URL to a private file and export
   `LIVEROW_REHEARSAL_DATABASE_URL_FILE` with its path. Run
   `bun scripts/rehearse-postgres.ts prepare` from the repository root. Run this
   once per database. It refuses a schema that already contains tables.
3. Deploy the Worker using the copied config. Supply independent, randomly
   generated secrets of at least 32 characters as `REHEARSAL_TOKEN` and
   `SYNC_SECRET` using Wrangler secrets. Deploying with `--secrets-file` lets you
   supply both in the initial deployment. Wait for the newly configured minute
   trigger to become active.
4. Supply the same rehearsal token in the `LIVEROW_REHEARSAL_TOKEN` environment
   variable, then run:

   ```sh
   bun scripts/rehearse-postgres.ts run https://<test-worker-host>
   ```

The command verifies the same result on two live WebSockets, a refused write, a
retry that applies once, rollback of a partially attempted write, a direct SQL
update delivered by the minute sweep, revocation before projection, a fresh
subscription after reconnect, and acknowledgement of the topic. A fresh run row
is removed when the command finishes. Keep the JSON result with the commit,
provider, server version and region, and remove the temporary resources when
the rehearsal is finished.

## Local failure test

With `LIVEROW_POSTGRES_URL_FILE` unset, run
`bun run test tests/postgres-rehearsal.test.ts`. This starts disposable
PostgreSQL and Miniflare instances without a cloud account. The test waits for
the initial save to be acknowledged before making the direct edit. It then
locks the test topic table and terminates the Worker database session blocked
on the backlog read. It repeats the interruption during acknowledgement. Both
runs must report failure and leave the topic pending. A third sweep must
succeed, with the writer up to date and the reader denied.

Only the local test injects these failures. The hosted runner does not lock
tables or terminate sessions.
