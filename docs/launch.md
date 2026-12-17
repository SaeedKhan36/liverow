# Public alpha and production checklist

The repository is public. For a local walkthrough, use the [two-person board](../examples/board/README.md). Describe the project as an open-source alpha and link to the [validation record](validation.md) when sharing measurements. The following work informs a stable release.

## 1. Newcomer trial (do this first)

Find three developers who know TypeScript and have not seen LiveRow. Give each the repository and say only: "Add live data to a small app of your choice by following the guide. Think aloud. I will not help."

Record:

| Measure | Target |
|---|---|
| Time to the first live update on two screens | Under 15 minutes |
| Time to their own table and query | Under 45 minutes |
| Times they were stuck for over 5 minutes | 0 |
| Questions they had to ask | 0 |

Afterwards ask: What did you expect that did not happen? What would stop you using this at work? Which part would you not trust? What would you use instead? Change the guide, or the API, before showing it to anyone else.

## 2. Ten conversations with potential users

Talk to small teams that already use D1, Durable Objects, or polling. Do not pitch first. Ask about the last time it happened:

1. Show me a screen that goes stale today. What do you do about it?
2. What did you build, and what broke?
3. How do you stop a user seeing live data after access is removed?
4. What happens after a lost message, or a direct database edit?
5. What would it cost you to leave it as it is?

Worth building further if at least four of ten describe the problem without being led, and two agree to try it on a real internal tool.

## 3. Two outside apps

Start with internal tools, not customer data. Agree on what counts as a correctness bug: a wrong screen a minute after a change, data shown without access, or a save applied twice. Two weeks with none is the gate.

## 4. Before a stable release

- [ ] Newcomer trial passed
- [ ] Two outside apps passed
- [ ] Security review by someone independent
- [ ] Restore practised by someone who did not write it
- [ ] Name checked: npm organisation, domain, trademark search
- [ ] Separate Cloudflare and GitHub accounts for the product
- [ ] Two-factor login on npm and GitHub, `main` protected, publishing only from CI
- [x] Repository public and private vulnerability reporting enabled on the same day (2026-12-13)
- [ ] Support window and response time written down, and realistic for one person

## 5. Numbers to watch

| Number | Why |
|---|---|
| Newcomers reaching a live screen on their own | Says whether the guide works |
| Apps still running after four weeks | Better than stars or downloads |
| Correctness bugs reported | The promise of the product |
| Hours of support per app per month | Says whether paid support can work |
