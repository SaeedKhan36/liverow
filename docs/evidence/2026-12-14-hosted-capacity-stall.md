# Diagnosis of the hosted 5,000-viewer stall

On 2026-12-14 the hosted capacity stall was traced to the load generator's
network, not to LiveRow or Cloudflare. Commit `69376e4` was deployed as a
disposable shop Worker with `ORDER_PARTS=8` and its own D1 database. Both were
deleted after the runs.

## Setup

- One generator: `tests/load.ts` on a single PC, on Wi-Fi behind a home router
  doing NAT. IPv4 only. The PC's own limits were not close: 524,288 open
  files, ephemeral ports 32768 to 60999, and local connection tracking at a few
  thousand entries out of 262,144.
- Every second, `ss` sampled the TCP state of each connection from the PC to the
  Worker's two Cloudflare addresses. `wrangler tail` logged the Worker.
- A 100-viewer smoke run passed: 300 of 300 deliveries and reconnects with no errors.

## Results

| Run | Viewers | Subscribed before the stall |
|---|---|---|
| 1 | 5,000 | 3,965 |
| 2 | 4,800 | 4,025 |
| 3 | 4,800 | 3,994 |

All three runs stalled in the same way. Up to about 3,000 sockets, every TCP
handshake completed at once. After that, new connections increasingly stayed in
`SYN-SENT`, meaning no reply arrived to the first packet. Established sockets
crept up to about 3,985 and stopped. A connection in `SYN-SENT` has not reached
TLS or the Worker, so the Worker can't have refused it. The sampled Worker log
showed no errors, exceptions or 429 admission responses.

During the stall in run 3, the two Worker addresses held 1,782 and 1,815
established sockets, an even split. Bursts of 20 fresh `curl` connections were
then opened to each destination. A connect time of one second or more means
the first SYN was lost and retried.

| Destination | During the stall | With no load |
|---|---|---|
| Worker, first address | 2 of 20 retried | 0 of 20 |
| Worker, second address | 3 of 20 retried | 0 of 20 |
| www.cloudflare.com | 0 of 20 | 0 of 20 |
| github.com, not on Cloudflare | 3 of 20 retried | 0 of 20 |

New connections to GitHub, which isn't on Cloudflare, were lost at the same
rate as connections to the Worker. So the loss happens between the PC and the
internet, for every destination, once about 4,000 connections are open. The
likely cause is the home router's NAT table. The PC's own tables were far from full.

This also explains the earlier hosted results. The 3,000-viewer reconnect with
graceful closes failed at 1,699 new sockets while the old connections were
still closing. The same load with abrupt drops, which clears connections at
once, passed. The local 5,000-viewer run, which never leaves the PC, passed.

## Conclusion

The stall doesn't show a LiveRow or Cloudflare limit at 5,000 viewers. It also
doesn't prove 5,000-viewer hosted capacity. That still needs generators on
datacenter networks, or several generators that each stay well below about
3,000 connections.
