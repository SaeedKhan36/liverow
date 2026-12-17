# Production validation record

## 2026-12-17 · 0.1.0 release checks

TypeScript passed, 99 tests passed with four skipped, and all 18 Chromium
tests passed. The Node.js 24.12.0 starter passed installation, type checking,
local D1 checks and a Wrangler deployment dry run. The quickstart worked in
two Chromium windows on an alternate local port, including a lost reply,
a direct SQL edit and a new notes table.

All seven public npm tarballs matched the tested archives byte for byte.
With an empty npm cache, `npx @liverow/cli init` created a project that
installed and passed `npm run typecheck`. Adding React and `@liverow/react`
resolved all seven LiveRow packages to `0.1.0`.

Upgrade tests passed from `75fb628`, `v0.1.0-alpha.1`, `6e64e9f` and
`1dd05f2`. The tests now account for the starter's existing task sort order.
Independent security review, hosted PostgreSQL failure tests and outside
production trials remain open.

## 2026-12-17 · Restores and 5,000 viewers

A real PostgreSQL restore drill found that resetting clocks after a restore left
viewers showing a row whose topic the backup predated, even with an empty
backlog. The same gap existed in `liverow restore` for D1.

- `tests/postgres-restore.test.ts` restores a real `pg_dump` into a local server with viewers connected and runs the SQL from the runbook itself. It failed before the fix and then passed with 20 viewers and with 1,000 viewers. Every view was correct within 209 ms of starting, a span that covers both runbook steps, `pg_restore` and one sweep, and no socket reconnected.
- A SQLite-backed CLI test restores 12,002 topics read in three pages and checks quoting, batches under 100 KB and the private recovery file after repeated failures.
- In Chromium on local D1, a viewer kept a removed product after a clock-only reset and cleared once the CLI's SQL queued the topic again.
- Two local 5,000-viewer runs on one topic delivered 15,000 updates with zero errors. Update p95 was 272 ms and 301 ms. All 5,000 viewers resubscribed after a mass disconnect, in about 21 seconds at 100 per batch.

After these changes, TypeScript passed, the suite passed 99 tests with 4 skipped
by environment, and all 14 Chromium tests passed.

These remain local results. A restore practised by a new operator and hosted
runs are still open.

## 2026-12-17 · Recovery and monitoring

The alpha.3 working tree based on `bc42a62` fixed a recovery run that reported
success when a room failed. See the [local failure report](evidence/2026-12-17-local-recovery.md)
for the interruption procedure, observed results and reproduction commands.

- A 100-second run per database completed 5,720 randomized actions across local D1 and PostgreSQL. A separate copy with notifications deliberately disabled failed in its first round.
- Client regressions cover late HTTP results and denials after a socket reconnects and closes, plus a stalled login refresh. Server tests cover concurrent signing-key requests.
- The CLI checks all pending topics in one read-only statement on either database. Tests cover missing log history, a stale topic beyond the first 20 and recovery after acknowledgement.

| Check | Result |
|---|---|
| TypeScript and test suite | Passed, 98 tests passed and 3 skipped by database selection or environment |
| Chromium | All 14 tests passed across four examples |
| PostgreSQL | 18 passed per version on 13.23, 15.20, 17.12 and 18.7. The separate rejection test passed on 12.22 |
| Upgrade rehearsals | Passed from `75fb628`, `v0.1.0-alpha.1` and `6e64e9f` |
| Starter and guide | Packaged CLI passed on Node.js 22.13.0 and 22.22.1, including a deploy dry run. Two-window guide passed |
| Dependencies and secrets | Bun audit found no advisories. Fresh npm starter passed the high-severity audit. Gitleaks found no leaks in the source snapshot or history through `bc42a62` |
| Packages | Built all seven alpha.3 tarballs and verified their SHA-256 checksums locally |

All infrastructure for these checks was local. The [production plan](roadmap.md)
still requires hosted validation and independent review.

## 2026-12-17 · Earlier 0.1.0-alpha.3 candidate

Local checks on Linux, based on `77d96c0`, with Bun 1.4.4, Node.js 22.22.1
and Wrangler 4.172.0. The packaged CLI was also tested on Node.js 22.13.0.

| Check | Result |
|---|---|
| Frozen install and TypeScript | Passed in a clean copy |
| Unit and integration tests | 92 passed, 3 skipped by environment or database selection |
| Chromium | 14 passed across the four examples, including the split board and direct SQL |
| New app from local npm tarballs | Install, type checking, migration, check, status and deploy dry run passed |
| Guide | Two windows, lost reply and retry, direct edit and new table passed |
| Upgrade rehearsals | Passed from `75fb628`, `v0.1.0-alpha.1` and the alpha.2 source at `6e64e9f` |
| Dependencies | Bun audit found no advisories. Fresh npm starter audit passed with Wrangler 4.172.0 |
| Secret scanning | Gitleaks 8.30.1 found no leaks in the source snapshot or 77 commits through `77d96c0` |

These checks used local databases. Hosted PostgreSQL failure tests, independent
review, a restore by a new operator and external pilots remain open. See the
[production plan](roadmap.md) for the remaining work.

For earlier results, see the December 13
[security review](evidence/2026-12-13-security-review.md),
[hosted D1 rehearsal](evidence/2026-12-13-hosted-d1-recovery.md), and
[local PostgreSQL tests](evidence/2026-12-13-local-postgres.md).

## 2026-12-04

Baseline commit: `7268959`. Results below are local unless explicitly stated.

| Check | Result |
|---|---|
| TypeScript, engine and CLI | Passed |
| Baseline unit and integration suite | 72 passed, 3 skipped |
| Unit and integration suite with patched WebSocket dependency | 72 passed, 3 skipped |
| Suite including diagnostics and backlog alert tests | 76 passed, 3 skipped |
| CLI backlog alert regression | Passed; detects a stuck topic beyond the 20 displayed rows |
| Generated application on plain Node.js | Passed on Node 24.12.0 |
| Upgrade compatibility harness | Passed |
| Upgrade harness after diagnostics changes | Passed from first release `75fb628` |
| Dependency audit | No vulnerabilities after overriding `ws` to a patched version |
| Four-hour D1 random-failure soak, seed 7 | Passed; 14,408.83 seconds wall time |
| Four-hour local PostgreSQL random-failure soak, seed 7 | Passed; 14,410.77 seconds wall time |
| Browser checks | 11 passed |
| Automated guide rehearsal | Passed; independent newcomer trial remains open |
| Static security analysis | CodeQL workflow added; execution pending |
| Diagnostics packaging | All seven packages compiled and packed |
| Auth0 and Clerk adapters | Type checked; live provider accounts not tested |

Both local soaks completed successfully with `SOAK_SECONDS=14400` and
`SOAK_SEED=7`. They started before the later diagnostics changes, from the
working tree based on `7268959`, with the patched WebSocket dependency. The
reported test execution times were 14,406.28 seconds for D1 and 14,407.92
seconds for PostgreSQL. Each run selected one dialect and skipped the other.
The captured reporter output contains no round or action counts, so none are
claimed. Retained output: [D1](evidence/2026-12-04-soak-d1.txt) and
[PostgreSQL](evidence/2026-12-04-soak-postgres.txt).

The latest generated-app Node compatibility check also passed on Node 24.12.0.
The diagnostics runtime check confirms that inspection counts a connected viewer
after Durable Object hibernation. Tests also check access denial before database
or room reads, HTML escaping, partition counts and rejection of writes.

## Local load repetition, 2026-12-04

Fresh shop test database, one load generator on the same machine as Miniflare,
four rooms per order, one topic, three update waves. The long D1 and PostgreSQL
soak processes were also running on this machine. These are development-runtime
measurements, not Cloudflare capacity claims or multi-region results.

| Viewers | Deliveries | Delivery p95 | Reconnect all | Reported errors |
|---|---|---|---|---|
| 1,000 | 3,000 | 204 ms | 13.535 s | 0 |
| 3,000 | 9,000 | 348 ms | 37.320 s | 0 |

The 3,000-viewer cloud timeout remains unexplained by these local results. Later hosted runs passed 3,000 viewers. The hosted stall at about 4,000 sockets was traced on 2026-12-14 to the generator's home network; see [the diagnosis](evidence/2026-12-14-hosted-capacity-stall.md).

A subsequent run on a fresh local database with **eight** rooms completed
5,000 viewers, 15,000 deliveries, 696 ms delivery p95, 64.237 seconds to reconnect
all viewers, and zero reported errors. It used the same machine and background
soak processes. All three update waves and the final restored screen assertions
passed. The updated load harness with bounded HTTP requests and stage progress
was used for this run. These results do not establish 5,000-viewer cloud capacity.

Cloudflare authentication was available, but the accessible account listed no
Hyperdrive configurations. Hosted PostgreSQL credentials were not available in
the inspected local configuration. Hosted checks have not run.

The soak workflow runs each database in a separate job and retains the commit,
runtime versions, seed, duration and test output as artifacts. It is manually
dispatched; its existence does not count as a passing soak. Local PostgreSQL
results do not establish deployed Hyperdrive behavior.

## Gates requiring external evidence

Supabase and RDS Worker validation through Hyperdrive, hosted load and failure
tests, multi-region reconnect measurements, independent security review, a
newcomer guide trial, an independent restore drill, delivery of real alert emails,
and two outside applications operating for two weeks remain open. Account and
brand ownership, support commitments, and publication also remain release gates.

Record actual configurations and results before closing a gate. Keep credentials
out of reports and committed artifacts. Use dedicated databases for destructive
failure and restore tests.

## Engineering work still open

Making the D1 debugging log optional requires redesigning commit change
discovery: `d1Store.commit` currently records the starting log position and uses
the new rows to determine which topics to notify. PostgreSQL commits likewise
read transaction-local log rows. Disabling the trigger inserts alone would lose
notifications. This optimization has not been implemented and the existing
per-save cost figures remain unchanged.

Measured cloud resource totals at each target scale, multi-region reconnect
repetitions and multi-generator cloud runs remain open. The current cost table
contains explicitly labeled monthly estimates, not newly measured bills.
