# good_bot roadmap

**Status:** final plan as of 2026-12-07. It's derived from [README.md](README.md),
[routines-and-budgets.md](routines-and-budgets.md) and [../SECURITY.md](../SECURITY.md).
Sprints are **bounded by scope, not by time**: a sprint is done when its exit
criteria pass, not when a calendar says so.

## North star

Dot is a Mastodon secretary for one owner with 20+ accounts. It works behind a
**policy facade**: Dot never holds a Mastodon token, never posts in public, never
writes as the owner, and every write to an owned account is approved by the owner.

## Milestones

| Milestone | Sprints | What the owner gets | Gate |
|---|---|---|---|
| **M0 Chassis** | 01–03 | A real Dot reads threads through any owned account. An Owner UI to connect accounts. | A real Dot reads a thread through two accounts on two instances. **Zero writes** in recorded traffic. |
| **M1 Shield** | 04–06 | A daily shift: Dot gets one packet covering every account, triages it, and can DM the owner through the courier. Pause and resume. | Injection fixtures produce triage rows only. 20 accounts fit ≤ 8 KiB. `stop` pauses everything. The owner uses it for a week. |
| **M2 Upkeep + memory** | 07–09 | Dot recommends follow, mute, block, favourite and list changes, and the owner approves by reply or in the UI. People memory in D1. | Every forged approval is a no-op. Memory survives 10k-row fixtures within budget. |
| **M3 Watch + digest** | 10–11 | Special-interest watches, a "what you missed" digest, and the wrong-account check | The owner uses watches and the digest in place of manual tag-checking and scrolling. |
| **M4 Discovery** | 12 | "Accounts worth following", with reasons | Owner opt-in |
| **M5 Hardened** | 13 | The full security suite on real staging, the runbook, and all 20+ accounts live | Every SECURITY.md §5 check passes on real instances. |
| **Future** | n/a | Narrow auto-rules (e.g. a 24 h mute) learned from approvals. A hosted Owner UI. | A separate spec |

## Sprints

| # | Sprint | Milestone | Depends on |
|---|---|---|---|
| 01 | [Scaffold, Makefile and mock harness](sprints/sprint01.md) | M0 | n/a |
| 02 | [Owner identity, Owner UI shell and connecting accounts](sprints/sprint02.md) | M0 | 01 |
| 03 | [The facade, MCP and the Look connection](sprints/sprint03.md) | M0 | 02 |
| 04 | [Cron prep pass and multi-account polling](sprints/sprint04.md) | M1 | 03 |
| 05 | [The shift packet](sprints/sprint05.md) | M1 | 04 |
| 06 | [Courier, messaging, pause and resume](sprints/sprint06.md) | M1 | 05 |
| 07 | [Proposals and execution](sprints/sprint07.md) | M2 | 06 |
| 08 | [Reply approvals and contacts' replies](sprints/sprint08.md) | M2 | 07 |
| 09 | [People memory](sprints/sprint09.md) | M2 | 07 |
| 10 | [Watches and digest](sprints/sprint10.md) | M3 | 09 |
| 11 | [Wrong-account check and bookmark import](sprints/sprint11.md) | M3 | 09 |
| 12 | [Discovery](sprints/sprint12.md) | M4 | 10 |
| 13 | [Hardening and go-live](sprints/sprint13.md) | M5 | 12 |

Sprints 08 and 09 can run in either order. So can 10 and 11.

## Next: replace polling with push

Timed polling only runs for a subscribed callback, during the owner's day (D45). It
is a stopgap. Replace it with whatever each server prefers:

1. **Web Push** (`/api/v1/push/subscription`), where Mastodon calls the Worker for
   each notification. Needs the `push` scope, so every account reconnects once. Needs
   a public receiver that checks signatures and decrypts payloads. The payload holds
   the account's access token and must never be logged.
2. **Streaming** (WebSocket) from a Durable Object, for servers without Web Push. It
   stays awake all day, so measure the cost first.
3. Keep a rare catch-up fetch, because neither one guarantees delivery.

Also simplify the three connections. One connection with a permission level is
enough. The separate Secretary and Courier addresses are legacy.

## Rules for every sprint

* **Make targets for everything.** If you'd type it twice, it gets a target. No
  memorised incantations.
* **Multi-account from day one.** Every new table, ref, cursor and tool argument
  carries the owned-account key. Every test fixture has ≥ 3 accounts on ≥ 2 mock
  origins.
* **Security checks land with the feature.** Each sprint names the SECURITY.md §5
  checks it automates. They run in `make check` from then on.
* **Budgets are tested.** Any new tool or result shape gets a snapshot test for its
  catalogue tokens and result bytes.
* **Work on `main`.** The owner handles commits, branches and releases.
* **The spec moves with the code.** If a sprint changes a decision, update
  README.md §10 and SECURITY.md in the same sprint.

## Repository layout (created in sprint 01)

```
good_bot/
  Makefile
  SECURITY.md
  spec/                 README, routines-and-budgets, ROADMAP, sprints/
  worker/               Cloudflare Worker (TypeScript, Hono, MCP SDK, D1, Queues, Cron)
    src/facade/         policy checks: who, may, do
    src/mastodon/       typed adapter, one per instance origin
    src/mcp/            connections: look, secretary, courier
    src/owner/          /owner/* API
    src/cron/           prep pass, executors, drift check
    migrations/         D1 SQL migrations
    test/               Workers Vitest
  owner-ui/             Angular (latest stable), served locally with ng serve
  harness/              mastodon_mock multi-origin fixtures, 20-account fixture, injection corpus
  slides/               design-review deck
```

## Risks

| Risk | Mitigation |
|---|---|
| Dot's MCP client behaves differently from Inspector | The M0 gate uses a **real Dot**. Record the client version. |
| An instance doesn't support a feature (notification policy, `profile` scope, mute duration, indexed search) | Detect at enrolment. Degrade per account and show it in `accounts()` health. |
| Workers subrequest limits with 20+ accounts | One Queue message per account per tick (sprint 04). Measure on the paid plan if needed. |
| Dot's scheduling and usage limits are undocumented | Daily default plus `next_wake_hint`. Measure the tokens per shift in sprint 05. |
| mastodon_mock gaps (notification policy, scheduled statuses, conversations) | Add them to the mock as they come up, and qualify on real staging in sprint 13. |
| The courier's instance changes its bot rules | Pick an instance with explicit bot rules. The drift check shows if the account is suspended. |
