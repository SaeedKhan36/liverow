# Security review and reporting

The Worker owns login verification. Configure a separate cryptographically random ticket secret per deployment and use HTTPS. A ticket expires after 60 seconds or at session expiry, whichever comes first. Issuing one requires current access to the requested query, so callers without access cannot occupy a private room's connection slots. A socket whose last subscription is denied is closed. The Worker verifies its HMAC and origin before routing the upgrade. The room stores the authenticated identity in the server-side WebSocket attachment.

Permission decisions and result rows come from the same primary snapshot. SQL guards protect writes at transaction time. Keep private fields out of public projections. Include role, team and membership tables in topic invalidation rules or provide expiry deadlines. A session provider requiring immediate session revocation must include the corresponding revocation state in access and mutation SQL.

The transport bounds HTTP bodies, socket messages, stored subscription state, subscriptions per socket and sockets per room. Rooms enforce a per-socket message rate. Bind a Cloudflare rate limiter as `SYNC_RATE_LIMIT` for HTTP and upgrade admission. The sample video upload stores bytes in R2, confirms object existence before publication, and serves short-lived signed playback links. Keep R2 buckets private.

Local tests cover invalid tickets and origins, refused tickets, slot release after revocation, staff and guest projections, enrollment expiry, access removal, failed mutation guards, retries, stale sockets and database restores. Validate the actual application's origin, session revocation, grants, upload controls, and Cloudflare limits in its target account before exposing private data.

For a security report, privately contact the owner of the deployment or repository. Include the affected version, expected access, observed behavior and a minimal redacted test case. Omit live session cookies, playback URLs and signing keys. A public release needs a maintained private reporting contact and an independent onboarding run.
