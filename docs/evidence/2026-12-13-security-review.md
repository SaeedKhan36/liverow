# Maintainer security review, 2026-12-13

Reviewed request and WebSocket admission, ticket and login verification, access
projection, guarded writes and replay, topic acknowledgement, error reporting,
operator commands, and the sample sign-in and playback routes.

## Changes made

- `237f3ee` updates the development WebSocket dependency affected by
  [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr).
- `cbfa7eb` displays the actual D1 binding targeted by deploy and restore.
- `26344da` respects JWK verification permissions and expires stale remote keys.
- `f954ad1` validates engine routing inputs and rechecks expiry and capacity
  before accepting a connection. The credentialed CORS header only uses an exact
  configured origin. The line-specific Semgrep annotation records that check.
- `2d31e8d` uses fixed messages in alerts and default logs. An operator can
  enable detailed diagnostics in Worker logs while investigating.
- `d332cab` bounds demo sign-in bodies, uses the configured limiter for login,
  and verifies sample credentials and signed playback links with Web Crypto.
- `9648925` caps client HTTP waits and ignores obsolete fallback denials.

## Verification

- Semgrep CE 1.187.0 ran the TypeScript, Node.js and secrets rulesets on
  `8cd5e75`. It reported zero findings and zero errors across 120 scanned files.
- Gitleaks 8.30.1 reported no findings in the 62 commits reachable from that
  revision. Bun reported zero known advisories across 223 dependencies.
- On `9648925`, type checking passed, 79 unit and integration tests passed
  with three skips, 11 browser tests passed, and the upgrade from `75fb628`
  passed. The packaged CLI and generated app passed on Node.js 22.13.0.
- The automated newcomer walkthrough passed on `17016b9`. A two-minute D1
  fault run on that revision passed 90 rounds and 3,600 actions.
- See the [local PostgreSQL 17 results](2026-12-13-local-postgres.md) and the
  [hosted D1 recovery and capacity results](2026-12-13-hosted-d1-recovery.md).

The [CI security workflow](../../.github/workflows/security.yml) runs the
static and history scans. CodeQL requires the repository's licensed setting.
Independent security sign-off, a restore by an operator new to the runbook,
delivery to a real alert inbox, and the outside-app trials remain open.
