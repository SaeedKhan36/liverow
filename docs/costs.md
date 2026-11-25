# Costs

LiveRow runs in your own Cloudflare account, so you pay Cloudflare directly. Nothing is paid to LiveRow.

## What one action uses

Measured on Cloudflare on 2026-11-25 with the shop sample. 5,200 connections and 212 saves.

| Action | Worker requests | Durable Object requests | D1 rows written |
|---|---|---|---|
| A viewer connects or reconnects | 2 | 3 | 0 |
| A save to one topic | 1 | 1, plus 1 per extra room | 7 for an `UPDATE`, 8 for a new row, 10 for an upsert over an existing row |
| A minute check with nothing to do | 1 | 0 | 0 |

Pushing a change to viewers uses no request per viewer: Cloudflare does not charge for outgoing WebSocket messages. A change reads the query's rows once per query and room, not once per viewer. An idle room hibernates. Heartbeats do not wake it.

Changing one row of a 200-row list for 1,000 viewers sent 260 KB in all, against 4,481 KB when the whole list is sent. Measured locally on 2026-11-25. Cloudflare does not charge for this traffic, but your users' phones carry it.

## Estimated month

Calculated from the table, not billed. Each viewer connects four times a day, each save is an upsert that touches one topic in one room, and a query returns 50 rows.

| | 100 viewers, 500 saves a day | 1,000 viewers, 5,000 saves a day | 10,000 viewers, 100,000 saves a day |
|---|---|---|---|
| Worker requests | 82,000 | 433,000 | 5.4 million |
| Durable Object requests | 51,000 | 510,000 | 6.6 million |
| D1 rows written | 150,000 | 1.5 million | 30 million |
| Estimated Cloudflare bill | Free plan | Free plan | About $6, with the $5 paid plan |

Counted locally, a plain `UPDATE` writes 7 rows, so use it when the row exists. The free plan stops at about 10,000 upserts or 14,000 updates a day, because of its 100,000 D1 rows written. At a free limit, requests fail until 00:00 UTC. They are not billed. Other projects in the same account share the limits.

Not included: your own queries and tables, file storage, retries, several topics per save, and Neon. Rooms that update without a pause add duration charges.

Prices were read on 2026-11-25 from Cloudflare's [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) and [D1](https://developers.cloudflare.com/d1/platform/pricing/) pages. Check them before deciding.
