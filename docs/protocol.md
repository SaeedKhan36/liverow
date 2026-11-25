# Protocol 1

For writing a client in another language. The TypeScript client in `packages/client` is the reference.

## HTTP

Every request is `POST` with a JSON body under 16 KB and `Content-Type: application/json`. A browser on another site needs that site in `origins`.

| Path | Body | Reply |
|---|---|---|
| `/sync/read` | `name`, `args` | `version`, `epoch`, `queryHash`, `expires`, `data` |
| `/sync/ticket` | `name`, `args` | `ticket`, `topic` |
| `/sync/mutate` | `name`, `args`, `mutationId`, optional `topics` | The mutation's result |

Errors are `{"error": "<code>"}`. 400: the request is wrong. 401 or 403: not permitted. 409: the mutation ID was used for something else. 413: too large. 429: too many requests. 500: try again. Only repeat a mutation with the same ID.

With `topics`, a successful `mutate` may return a `Sync-Versions` header: URI-encoded JSON from topic to the version that includes the save. A repeat of an earlier save has none.

## Socket

Open `/sync/socket` with the ticket as the WebSocket subprotocol, within 60 seconds, and with the same `Origin` the ticket was requested with. One socket serves one topic. Send the text `ping` about every 20 seconds and reconnect if `pong` does not arrive. At most 120 messages a minute, 8 KB each, and 20 subscriptions.

Every other message is JSON with `v: 1` and `subId`, your name for the subscription, up to 80 characters.

| You send | Fields |
|---|---|
| `subscribe` | `query`, `args`. Optional, from the last result you hold: `epoch`, `version`, `queryHash`. Optional: `unchanged: true`, `patch: true` |
| `unsubscribe` | none |

| You receive | Fields | Do |
|---|---|---|
| `result` | `version`, `epoch`, `queryHash`, `expires`, `data` | Show it |
| `current` | the same without `data`, sometimes `base` | Keep what you show. Subscribe again if it does not match what you hold |
| `patch` | the same, plus `base` | Rebuild the list, see below |
| `denied` | none | Remove the data |
| `error` | `code`, `retryable` | Reconnect if retryable, otherwise stop |

`current` without `base` matches only if you hold exactly that `epoch`, `version` and `queryHash`. With `base`, sent only after `unchanged: true`, you must hold version `base` of the same `epoch` and `queryHash`, and then you hold `version`.

A `patch`, sent only after `patch: true`, applies to version `base` of the same `epoch` and `queryHash`. Its `data` is a list. `[start, count]` copies that many items of the old list from `start`. `[{"item": x}]` adds `x`. If anything does not fit, forget the result and subscribe again without a version.

## Rules a client must keep

- Within one `epoch`, ignore a lower `version`. A new `epoch` replaces everything, even with lower versions.
- Remove the data at `expires`, in Unix milliseconds, even while disconnected.
- Ignore messages from a socket you have replaced.
- Reconnect after 0.5 seconds, doubling to 30, with random variation.
- Close codes: 4001 session expired, 4003 no access, 1008 limit reached.
