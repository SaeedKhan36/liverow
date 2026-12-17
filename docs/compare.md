# Is LiveRow the right choice?

| You need | Choose |
|---|---|
| Screens that update when the database changes, on Cloudflare, with your own SQL and login | **LiveRow** |
| A number that may be a minute old | Ask the server every minute. It is simpler |
| Editing offline for hours, then merging | A local-first database. LiveRow only catches up after reconnecting |
| Several people typing in one document | A collaborative text editor library |
| Game positions many times a second | Your own room. LiveRow saves every change to a database first |
| Live full-text search or lists without a limit | Not LiveRow. A result holds 200 rows by default |
| A hosted service with support today | Choose a managed service. You run LiveRow in your own Cloudflare account. |

## Compared with doing it yourself

| | Asking every few seconds | Your own WebSockets | LiveRow |
|---|---|---|---|
| Delay | Your interval | Instant when the message arrives | 0.2 to 0.5 s p95 on Cloudflare, up to 1,000 viewers |
| A lost message | Corrected next time | Stays wrong until you handle it | Corrected by the minute check |
| A direct database edit | Seen next time | Missed | Seen within about a minute |
| Access removed | Seen next time | You must remember to close it | Checked before every update |
| A retry saves twice | Yours to prevent | Yours to prevent | Prevented by a mutation ID |
| Requests while nothing changes | Every viewer, every interval | None | None, beyond one check a minute |

## Known limits

- Independent security review and outside production trials are still pending.
- One region's database serves everyone, so distant users wait for distance.
- A query belongs to one topic. A viewer of many topics opens many connections.
- D1 is limited to one database's write speed.
- The command-line tool is tested on Linux, and its setup commands on Windows. It has not been tried on macOS.
