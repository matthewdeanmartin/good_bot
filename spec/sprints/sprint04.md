# good_bot — Sprint 04: Cron prep pass and multi-account polling

**Milestone:** M1 Shield · **Depends on:** 03

## Why

Dot wakes once a day, and good_bot can't wake it. So the grinding (polling 20+
accounts, deduplicating, pre-bucketing) has to happen in the Worker beforehand,
with no LLM, so that Dot's wake costs one call instead of hundreds.

## Scope

* **Cron trigger** every 15 min (configurable). It enqueues **one Queue message per
  owned account**. A consumer processes one account per message.
* **Per-account job** (routines-and-budgets.md §2):
  1. Poll notifications (mention, reply, follow, follow_request, favourite, reblog,
     poll, update) and conversations from stored cursors. Up to three notification pages and one conversation page per run.
     Leftovers are flagged as a backlog.
  2. A transactional page commit: deduplicated rows plus a conditional cursor
     update. IDs are strings.
  3. **Pre-bucketing** with deterministic rules: `needs_you`, `routine`, `noise`,
     `hostile_candidate`. Favourites and boosts are aggregated into counts. The rules
     live in a versioned module with fixtures.
* **Politeness:** a rate budget per token (honour `X-RateLimit-*` and 429
  `retry_at`), and a shared budget per instance host. A down instance is backed off
  without stalling the others.
* **Health:** account health (token OK, rate-limited, unauthorised, instance down) is
  stored and shown in `accounts()` and the Owner UI.
* **Retention job** (routines-and-budgets.md §7): message bodies are reduced to
  metadata after acknowledgement + 7 days.
* D1: `items` (owner, account, bucket, kind, refs, snippet, body, received_at,
  acked_shift), `cursors`, `account_health`.

## Out of scope

The packet itself (sprint 05) and executing anything.

## Exit criteria

* [x] The 20-account fixture on 3 origins: one origin returns 429s and one is down.
      The others make progress within one tick.
* [x] A crash between pages (simulated) followed by a re-run loses and duplicates
      nothing.
* [x] Bucket rules hit their fixture expectations, including **"Alice quotes Bob"**:
      the bucket is attributed to Alice, the author.
* [x] Injection-corpus notifications get bucketed as ordinary content and never
      cause a write. A write attempt fails the test.

## Local verification

`make check` runs the production polling code against Workers D1 with a recorded
Mastodon fetch function. In the 20-account fault test, all seven accounts on the
healthy origin collect items in one tick. A database failure on page two of 131
reactions rolls back both the counts and the cursor. Redelivery resumes at 40,
reaches the per-tick cap at 120 and finishes the remaining 11 on the next tick.

`make test-integration` exercises the Wrangler cron and queue bindings with
three enrolled accounts on two mastodon_mock servers. It seeds incoming DMs on
both origins and checks local D1 for their bodies and conversation cursors.
During local development, `make poll-local` triggers one tick on a running
`make dev` Worker.

The default schedule is every 15 minutes in each Wrangler environment. Each job
allows three notification pages and one conversation page of up to 40 rows.
Start at 10 items per account and stream. Halve oversized pages down to
one at the same cursor within the request budgets. Store the successful
size with the cursor. Wait 24 hours after shrinking before trying to grow.
When the last permitted page is full and at most a third of 256 KiB, double
the next limit up to 40 if eligible. Report a successful retry only after
the page commits, including old and new limits and the number received. Only committed pages count toward the page cap.
Poll failures and size retries record the stage and a fixed reason in the
owner audit. Account health identifies the failed stage for response errors.
Only network failures, HTTP 5xx and rate limits trigger shared host backoff.
A full final page flags a possible backlog until the next poll. The shared
host budget is 120 polling requests per five minutes, with server backoff and
per-token rate windows enforced before further reads.

Version 1 prioritizes incoming human DMs and questions replying to the owned
account. Repeated messages from the same sender can raise a hostile-candidate
suggestion. People-memory signals arrive with sprint 09. Acknowledgement starts
the retention clock when the shift packet arrives in sprint 05.

## Security checks introduced

SECURITY.md §5.8 (scale, partly: the packet size comes in sprint 05).
