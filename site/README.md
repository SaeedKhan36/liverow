# Website

One Worker serves the LiveRow home page and live demo at https://liverow.live
and https://www.liverow.live. The original
https://liverow-site.judiciary-gateway.workers.dev address stays enabled for existing links.

The page at `/` shows two real views of a board. Every visitor gets a private
board named by a random 128-bit ID in the link. The QR code opens the same board
as the other person on a phone. **Edit a row with SQL** changes D1 directly,
outside the app, so only the minute check can deliver it.

## Limits

These boards are public to anyone with the link and must never hold private data.

- 40 tasks per board and 20,000 boards in total. The minute job removes boards unused for a day, 200 at a time.
- 300 sync requests and 20 requests per `/api` route per minute from each address, using the Workers rate limiting binding.
- The `/api` routes accept same-origin requests only.

## Run and deploy

The custom domains in `wrangler.json` require an active `liverow.live` zone in
the Worker's Cloudflare account. Cloudflare manages the web DNS records and TLS
certificates when the Worker is deployed.

```sh
bun run site               # from the repository root, at http://localhost:8787
cd site && bun run deploy  # applies remote migrations, checks triggers, deploys
```

The Worker runs in AWS `us-east-1` (`placement` in `wrangler.json`), next to the
`liverow-site` D1 database in ENAM, so the Worker and its rooms query the database locally.
Set `SYNC_SECRET` with `wrangler secret put SYNC_SECRET` before the first deploy.
`bunx playwright test tests/browser/site.spec.ts` covers the page locally.
