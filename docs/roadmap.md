# Production plan

LiveRow is a public MIT-licensed alpha. The open items below describe what remains before a stable production release.

## What LiveRow must promise

A permitted viewer ends up with the right screen, no private data reaches anyone else, and an app can be upgraded, restored and monitored by people who did not write the engine. Everything else is secondary.

## Where it stands

On 2026-12-17, [local PostgreSQL failure testing](evidence/2026-12-17-local-recovery.md) exposed a false success after an interrupted acknowledgement. The fix passed the same test and the following sweep cleared the backlog. Hosted PostgreSQL testing through a deployed Worker and Hyperdrive remains open.

On 2026-12-13, the [maintainer security review](evidence/2026-12-13-security-review.md) closed the findings it identified. A [hosted D1 rehearsal](evidence/2026-12-13-hosted-d1-recovery.md) restored a connected viewer and passed 3,000 viewers from one generator. The 5,000-viewer hosted run stalled at about 4,000 connections. On 2026-12-14 this was [traced to the generator's home network](evidence/2026-12-14-hosted-capacity-stall.md): new connections to every site, including GitHub, were being lost. Runs from datacenter generators in multiple regions and independent release evidence remain open.

| Area | Evidence | Still missing |
|---|---|---|
| Correctness | Unit, browser, upgrade, live Cloudflare checks and local four-hour D1 and PostgreSQL soaks passed | Hosted PostgreSQL failure testing |
| Load | 3,000 hosted viewers on one topic recovered after a transport drop | 5,000 hosted viewers from datacenter generators in multiple regions; the home-network stall is diagnosed |
| Security | Tickets, origins, access checks and limits are tested | Independent review |
| Databases | D1 and Neon through Hyperdrive; direct store tests on Supabase and RDS | Load and random-failure tests on PostgreSQL |
| Adoption | Guide, compiled packages, cross-site and token login | A newcomer who finishes the guide alone |
| Operations | Runbook, restore steps, optional metrics | A connected alert, and a restore practised by someone new |

## Phase A: trust the engine

1. **Soak test.** The test exists (`tests/soak.test.ts`), runs briefly in CI, and catches deliberately broken builds. Two 90-minute D1 runs (7,474 rounds, about 299,000 actions) and two 45-minute PostgreSQL runs (3,017 rounds, about 121,000 actions) also passed. A later 50-minute PostgreSQL run failed, which led to a real bug: an acknowledgement that overlapped a restore. It is fixed, and 1,790 restores in three runs then passed. Random schemas test the triggers on both databases. Three local 20-minute runs (2,271 rounds, about 91,000 actions) passed on 2026-11-25. On 2026-12-04, uninterrupted four-hour local runs passed on both D1 and PostgreSQL with seed 7; see [validation evidence](validation.md). Still to do: hosted PostgreSQL random-failure validation through deployed infrastructure. Pass: no stale viewer, no leak, no topic stuck pending.
2. **PostgreSQL.** Done on 2026-11-25: store tests directly, and permission, recovery and both `sweep` modes through Hyperdrive, including that it really sleeps. The random-failure test passes on local PostgreSQL. 300 viewers on Neon reached 1.06 s p95. On 2026-11-30 the adapter, trigger, CLI and upgrade suites passed on PostgreSQL 13, 15, 17 and 18 locally. On Supabase PostgreSQL 17.12 via the session pooler, retry, revocation, rollback and direct-write recovery passed. The 20-writer test reached the session connection limit. On 2026-12-01 all three direct store tests passed over verified TLS on Amazon RDS PostgreSQL 18.3 (db.t4g.micro), including 20 concurrent writers. Worker tests through Hyperdrive are pending for Supabase and RDS. A larger Neon load test is also pending.
3. **Restore drill.** Done on 2026-11-25 with 20 viewers. It showed that viewers stay out of date until the epoch changes, so the runbook now says so. Still to do: one by a person who did not write it.
4. **Failure alerts.** Events exist for failed notifications, sweeps, reads and requests. `onFailure` sends them anywhere, and a test breaks the database to check it. On 2026-11-27 the test app `liverow-realtest` was given email alerts through healthchecks.io, tested against a stand-in service: one email for a broken table, no false "healthy" while broken, and an email when the schedule stops. The December 17 tests also verify that a failed room prevents a success ping when the operator awaits the scheduled handler. A real healthchecks.io check and confirmation of email delivery remain open.
5. **Independent security review** of tickets, origins, access queries, limits and the CLI. The [maintainer review and static scans](evidence/2026-12-13-security-review.md) are complete. Use the [threat model](threat-model.md) and [reviewer brief](review-brief.md) to commission the independent review, address confirmed findings with tests and have the reviewer check the fixes.
6. **Real-life test.** Done on 2026-11-27 in `liverow-realtest`: a notice board built from the packed packages, with 10 browser tests and a load test with the real client, passing locally and on Cloudflare (245 to 321 ms per post, 50 and 200 students with connections cut, no wrong screens).

## Phase B: cost and scale

Measure before changing anything. Current limits to work on, largest first:

1. **One room holds 1,200 viewers.** Done: `parts` splits a busy topic. 3,000 local viewers in 4 rooms reached 0.33 s p95 with no errors, and the random-failure test changes the number of rooms while running. On Cloudflare on 2026-11-25, with 4 rooms and one load computer, 1,500 viewers reached 0.47 s p95 and 2,000 reached 0.90 s, with no errors. A 3,000-viewer run timed out once and its cause is unknown. The load test now reports where it stops. Hosted 3,000 later passed. Hosted 5,000 from one home connection stalls at about 4,000 sockets because that network drops new connections ([diagnosis](evidence/2026-12-14-hosted-capacity-stall.md)). Still to do: 5,000 from datacenter generators.
2. **Every change sends the full result to every viewer.** Done: unchanged results are confirmed without resending, and a result is encoded once for all its viewers. On the next load test, p95 at 1,000 viewers fell from 533 to 298 ms. Also done: only changed rows are sent when that is smaller. Still to do: repeat runs.
3. **D1 rows written per save.** Cut from 15 to 10 for an edit of one row with one guard and one topic, including the acknowledgement. Next: make the debugging log optional once saves no longer depend on it.
4. **Reconnecting 1,000 viewers took 10 to 17 seconds** from one computer. Repeat from several regions to separate network time from engine time.
5. **Cost table.** Publish measured rows, requests and active time for 100, 1,000 and 10,000 viewers.

## Phase C: developer experience

Done: the CLI runs on plain Node.js and npm.

1. Newcomer trial of the guide, then fix every place they stopped. Do this early, because it can change the API.
2. Done: typed query and mutation names shared between server and client.
3. Done: optimistic updates and live pages.
4. Implemented: an opt-in operator debugging page showing pending topics, topic versions and connected viewers across room partitions. Each request requires application-supplied administrator authorization. See [operations](operations.md#operator-debugging-page).
5. Implemented: [Auth0 and Clerk login adapters](../examples/auth/README.md), with server verification and client token refresh. Live provider-account validation remains open.

## Phase D: release

1. Confirm the name is usable: domain and trademark search. Done for npm: the `liverow` organisation was created on 2026-12-13 and all seven packages were published there as `0.1.0-alpha.1` under the `alpha` tag. As of 2026-12-17, npm points `latest` at alpha.1 and `alpha` at alpha.2.
2. Two outside apps run it for two weeks without a correctness bug.
3. Done on 2026-12-13: the repository is public with its history redacted, private vulnerability reporting and Dependabot alerts are on, and `main` cannot be force-pushed or deleted. Still to do: publish with provenance from CI and require two-factor login on npm. The alpha was published from a maintainer machine with a short-lived token, without provenance.
4. State a support window and freeze protocol 1 for 1.0.

## Business choices

These need the owner's decision. The recommendation is listed first.

| Choice | Recommendation | Alternative | Decide by |
|---|---|---|---|
| Product | Open SDK in the customer's own Cloudflare account | Hosted service: needs customer isolation, billing, on-call and data agreements | Before phase D |
| First customers | Small teams already on Cloudflare D1 | Neon users | After phase A |
| Income | Paid support and a paid dashboard, engine stays MIT | Usage-based hosting | After two outside apps |
| Brand account | Separate GitHub and npm organisation, and a separate Cloudflare account | Personal accounts | Before phase D |

Testing currently shares a Cloudflare account, and its free quota, with another project. A separate account removes that risk.

## Not planned yet

Offline editing, live text search, native SDKs, and copying data between D1 and PostgreSQL.
