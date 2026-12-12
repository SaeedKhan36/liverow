# Hosted D1 recovery and capacity

The December 13 rehearsals used disposable Workers and APAC D1 databases with
shop fixture data. Each run used one generator. The resources were deleted
after the runs.

## Recovery

Revision `f954ad1` was deployed with the minute trigger enabled. The operator
recorded a D1 bookmark, saved a different value through the Worker and observed
that value over a WebSocket. The CLI restored the bookmark and reset the sync
epoch. The open WebSocket received the restored value and a new epoch
139.444 seconds after the CLI was started. A new read agreed with the live
result. The Worker and trigger were newly deployed for the rehearsal.

## Capacity observations

- On `f954ad1`, one topic in four rooms delivered all three update waves to
  3,000 viewers. With reconnect batches of 100, 1,699 subscriptions succeeded
  before a WebSocket upgrade failed. The initial upgrade p95 was 209 ms and the
  recorded reconnect upgrade p95 was 4,237 ms.
- On `cb26b79`, the same load again delivered all three update waves. With
  client-side close verification enabled, 1,688 of the 3,000 sockets were
  still closing when the 30-second disconnect deadline expired. This run
  stopped before issuing reconnects.
- On `d332cab`, an abrupt network-disconnect rehearsal with reconnect batches
  of 40 delivered 9,000 of 9,000 updates to 3,000 viewers across four rooms.
  All viewers reconnected and saw the offline write in 52.971 seconds. Update
  delivery p95 was 1.118 seconds and the run reported zero errors.
- On the same revision, the 5,000-viewer run used eight rooms and reached
  3,838 initial subscriptions. A WebSocket upgrade timed out before the update
  waves. The cause remains open. Repeat with generators in multiple regions.

## Local follow-up

On `902982a` with the eight-room fixture configuration, a single PC ran
5,000 viewers against a fresh Miniflare D1 database. It delivered all 15,000
updates with a delivery p95 of 279 ms and zero reported errors. All 5,000
viewers reconnected in 32.128 seconds and received the offline write.
