# Threat model

Written 2026-11-27 for the independent security review. It lists who might attack a LiveRow app, what they would try, what stops them, and which test checks it. The reviewer should try to prove any row wrong.

## What must never happen

1. A person sees rows their access query does not allow, even for one update.
2. A person changes data that a mutation's guards should refuse.
3. One user, or a stranger, stops other people's screens from updating.
4. A secret, SQL text or another user's identity leaks through an error, a log or a socket.

## Who attacks

| Attacker | Has | Example |
|---|---|---|
| Stranger | The public address only | Anyone on the internet |
| Signed-in user | A valid session for their own account | A student trying to read the admin's drafts |
| Removed user | A session that was valid, and an open socket | A student whose enrolment was just deleted |
| Other site | A page the victim visits while signed in | A phishing page that calls the API with the victim's cookie |
| Operator with logs | Read access to Worker logs | A contractor reading Cloudflare logs |

Out of scope: someone with the Cloudflare account, the signing secret or direct database access. They already own the app.

## How data reaches a screen

```
browser ──POST /sync/ticket (cookie or bearer token)──▶ Worker
   Worker runs the app's authenticate(), then the query's access SQL.
   Refused ─▶ 403. Allowed ─▶ a ticket: HMAC-signed {user, topic, origin, until ≤ 60 s}.
browser ──WebSocket /sync/socket, ticket as subprotocol──▶ Worker
   Worker checks the HMAC (current or previous secret), expiry, and that Origin equals the ticket's.
   ─▶ the topic's Durable Object (room). The identity lives in the socket's server-side attachment.
every change ─▶ room re-runs access SQL and the data SQL in one database read, per viewer group.
   Not allowed any more ─▶ "denied", subscription dropped, slot released.
```

## Threats, defences and tests

| # | Threat | Defence | Checked by |
|---|---|---|---|
| T1 | Forge, alter, replay or reuse a ticket from another site | HMAC with `SYNC_SECRET`, 60-second life, bound to the Origin it was issued to | `tests/security.test.ts` "forged, altered, expired and foreign tickets never connect" |
| T2 | Read another team's or class's rows | Access SQL runs on every ticket and every update, from the same snapshot as the rows | security "another team's data…", realtest test 6 |
| T3 | Keep receiving after access is removed | Every change re-checks access; denied subscriptions are dropped; rights can carry an expiry | realtest test 3 records every socket frame after removal and finds none of the new notice |
| T4 | Lose access to drafts or private fields through a shared result | Separate audiences per viewer; private columns only in the staff audience | samples "guests never receive restricted fields", realtest test 6 |
| T5 | Write without permission | SQL guards run inside the save's transaction; any false guard writes nothing | security tests, realtest test 6 (five refused mutations, nothing written) |
| T6 | Replay a save, or reuse another user's mutation ID | Mutation IDs are stored per user with a fingerprint of name and arguments | security "a repeated mutation ID cannot be reused…" |
| T7 | Cross-site request with the victim's cookie | Requests carrying another site's Origin are refused unless listed in `origins`; the sample cookies are `SameSite=Strict` | security "internal routes…", app review needed |
| T8 | Flood or hoard: fill a room, open many sockets, send many messages | 1,200 sockets per room, `socketsPerUser`, per-socket message rate, 8 KB messages, 16 KB bodies, optional `SYNC_RATE_LIMIT` per IP | security "a socket cannot flood, hoard or confuse a room", "one user cannot fill a room"; realtest saw the cap refuse a sixth tab |
| T9 | Crash or confuse the server with malformed input | Size limits; malformed socket messages close the socket for good | security "malformed and oversized requests…" |
| T10 | Learn the schema or SQL from errors | Clients get short codes; full errors only in logs | security "errors reveal nothing about the database" |
| T11 | Reach internal room routes (`/notify`, `/sweep`, `/refresh`) from outside | Rooms are reachable only through the Worker, which never forwards those paths | security "internal routes and names are unreachable" |
| T12 | Bad login tokens (JWT) | Signature, issuer, audience, expiry and not-before are checked; keys are cached and refetched slowly on rotation | `tests/jwt.test.ts` |
| T13 | Stale or wrong screens after failures | Minute check repairs lost notifications; restore changes the epoch | soak and browser tests; realtest tests 4, 5, 7 |
| T14 | Secrets or private data in logs or alerts | Sync failure logs and alert payloads use fixed messages by default. Raw diagnostics require an operator setting, and topic names can contain encoded IDs. | Security alert test verifies the fixed message. Restrict log access as described in the [runbook](operations.md#recovery-and-observability). |

## Known weak spots to look at first

1. **Requests without an Origin header are accepted** for HTTP calls, so servers and scripts can call the API. Browsers always send Origin on cross-site POSTs, so cookie attacks still fail. Confirm this reasoning, including old browsers and redirects.
2. **Access SQL is the app's own code.** The engine runs it faithfully, but a wrong query leaks. The review should include at least one real app's access queries, not only the engine.
3. **Role changes cannot always name the topics they affect.** If a role table is not in a query's rules, the app must give access an expiry. Without one, a demoted admin keeps seeing a room's data until something else changes it. The test app uses five-minute expiries.
4. **Topics are hex-encoded IDs, not secret.** Knowing a topic name must never be enough; check that every path requires the access query.
5. **The minute check needs the Cron Trigger.** If it stops, a lost notification stays lost. The test app emails when it stops.
6. **CLI `restore` and `deploy`** run Wrangler with the operator's credentials. Check argument handling and that `restore` cannot target the wrong database.
7. **Login is the app's job.** The sample login compares passwords in constant time but has no attempt limit beyond `SYNC_RATE_LIMIT`.

## Results so far

- 71 engine tests, 11 browser tests, 10 test-app browser tests and two load tests pass (2026-11-26 and 27).
- Dependency audit: no known vulnerabilities in 223 engine packages and the test app.
- The [December 13 security review](evidence/2026-12-13-security-review.md)
  records the static scans, dependency audit, and maintainer fixes. The
  independent review remains open.
