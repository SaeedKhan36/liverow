# Security review and reporting

The Worker owns login verification. Configure a separate cryptographically random ticket secret per deployment and use HTTPS. A ticket expires after 60 seconds or at session expiry, whichever comes first. Issuing one requires current access to the requested query, so callers without access cannot occupy a private room's connection slots. A socket whose last subscription is denied is closed. The Worker verifies its HMAC and origin before routing the upgrade. The room stores the authenticated identity in the server-side WebSocket attachment.

Permission decisions and result rows come from the same primary snapshot. SQL guards protect writes at transaction time. Keep private fields out of public projections. Include role, team and membership tables in topic invalidation rules or provide expiry deadlines. A session provider requiring immediate session revocation must include the corresponding revocation state in access and mutation SQL.

The transport bounds HTTP bodies, socket messages, stored subscription state, subscriptions per socket and sockets per room. Rooms enforce a per-socket message rate. Set `socketsPerUser` to cap how many connections one user ID may hold in a room, so one account cannot fill it. Leave it unset when guests share an ID. Bind a Cloudflare rate limiter as `SYNC_RATE_LIMIT` for HTTP and upgrade admission. The sample video upload stores bytes in R2, confirms object existence before publication, and serves short-lived signed playback links. Keep R2 buckets private.

`tests/security.test.ts` attacks the HTTP and socket surface: forged, altered, expired and foreign tickets, other teams' data, internal routes, special names, malformed and oversized input, floods, connection hoarding, error text and mutation ID reuse. Other local tests cover refused tickets, slot release after revocation, staff and guest projections, enrollment expiry, access removal, failed mutation guards, retries, stale sockets and database restores. To rotate the signing secret, deploy with the old value in `SYNC_SECRET_PREVIOUS` and the new one in `SYNC_SECRET`, wait two minutes, then remove the previous value.

Validate the actual application's origin, session revocation, grants, upload controls, and Cloudflare limits in its target account before exposing private data.

To report a vulnerability, follow [the security policy](../SECURITY.md).
