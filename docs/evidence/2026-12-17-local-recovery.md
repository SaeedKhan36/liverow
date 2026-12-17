# Local recovery tests, 2026-12-17

The alpha.3 working tree based on `bc42a62` ran on Linux with Bun 1.4.4,
Node.js 22.22.1, Wrangler 4.172.0 and Miniflare. All database servers were
local and disposable. The Worker ran locally. No deployed scheduler, remote
Hyperdrive pool or hosted database was involved.

## Interrupted PostgreSQL recovery

The [Worker test](../../tests/postgres-rehearsal.test.ts) connects an authorized
writer and a reader. It checks a refused save, a successful save and retry,
and rollback after the second statement of a mutation fails. It waits for
acknowledgement, then changes the value and revokes the reader in one direct
SQL statement.

The fixture uses a lock to identify the blocked PostgreSQL session in the
test database and terminates that session. It interrupts the first sweep
during the backlog read and the second during the acknowledgement update.
Before the fix, the second run logged `sync.sweep_failed` but returned
`outcome: "ok"`. A monitoring wrapper could have sent a success ping.

After the fix, both interrupted runs reported failure, and the database still
showed the pending topic. The next sweep succeeded. The writer saw the
committed value and reconnected with that value. The reader received a denial,
never received the new value and could not get a fresh ticket. A separate
test checks that a failed notification allows the other rooms, recovery cursor
and cleanup to progress. Another checks the 25-second notification timeout.

## PostgreSQL version checks

The same five test files ran against separate loopback Docker containers
with PostgreSQL 13.23, 15.20, 17.12 and 18.7. Each version passed 18 tests.
Ten cases per run were skipped by the adapter suite based on the selected
database and connection mode. The interrupted Worker rehearsal ran on every
version. PostgreSQL 12.22 passed the separate unsupported-version rejection
test. The containers were removed after the runs.

The CI matrix runs the Worker rehearsal alongside the store, trigger, CLI and
upgrade checks on PostgreSQL 13, 15, 17 and 18. The results recorded here
come from local runs.

## Random failures

Run from the repository root with `LIVEROW_POSTGRES_URL_FILE` unset.

```sh
bun run test tests/postgres-rehearsal.test.ts
SOAK_SECONDS=100 SOAK_SEED=17 bun run test tests/soak.test.ts --reporter=verbose
```

| Local store | Rounds | Actions | Socket drops | Revocations | Simulated restores | Object evictions |
|---|---:|---:|---:|---:|---:|---:|
| D1 | 75 | 3,000 | 174 | 337 | 39 | 105 |
| PostgreSQL 19.0 | 68 | 2,720 | 172 | 300 | 30 | 95 |

Each round consists of 40 actions. The test checked permitted views against
SQL, looked for data delivered after revocation and required the backlog to
drain. Every round passed. The action counts can vary with machine speed.
The 100-second runs preceded the final notification timeout change. The full
suite also exercises both stores with that change.

As a negative control, a separate copy disabled room refresh and acknowledgement
in the notification handler. The PostgreSQL test failed in round zero with
three pending topics. The modified copy was discarded.

## Limits

These runs do not establish hosted reliability, multi-region capacity or
independent review. A simulated restore resets versions and changes the epoch.
A new operator still needs to practice a real restore using the runbook.
