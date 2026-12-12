# PostgreSQL 17 validation on the development PC

A disposable PostgreSQL 17 server bound to loopback ran the tests for
revision `cb26b79`. The PostgreSQL CLI, upgrade, adapter and tracking suites
and the Worker rehearsal passed. There were 18 passing tests and 10 skips in
this configuration. The adapter suite selects a smaller set when it receives
an external database URL, even when that URL points to a local server.

The Worker rehearsal used a Miniflare Hyperdrive binding and checked live
delivery, replay, transactional rollback, recovery after direct SQL, access
revocation, and reconnection. A second run exercised 300 seconds of randomized
failures with seed 23. It completed 212 rounds and 8,480 actions, including
86 simulated restores, 452 socket drops, and 285 object evictions. Every
round checked that permitted viewers converged and revoked viewers received
no newer data.

The PostgreSQL server was removed after the tests. The Supabase and RDS
Hyperdrive gates require deployed runs against those providers.
