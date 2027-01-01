# Routines and budgets

See [README.md](README.md) for the product and [../SECURITY.md](../SECURITY.md) for the
threat model.

## 1. Budgets

Bytes and tokens are measured separately: emoji, URLs and non-English text tokenize
unevenly. Every budget is checked in CI against a snapshot of the real MCP discovery
response and real results.

| Surface | Budget |
|---|---|
| Tool catalogue per connection (names, descriptions, schemas, annotations) | ≤ 2,000 tokens, or ≤ 3,600 on the managed endpoint, which lists every role's tools. Measure the combination too when the owner enables more than one connection. |
| Default result | ≤ 10 rows, ≤ 4 KiB serialized, including the structured copy and the text copy |
| `sweep` page | ≤ 20 rows, ≤ 8 KiB. One text copy with no structured copy, which would halve the shortlist. |
| `compact` page of `read`, `thread` or `search` | ≤ 10 rows, ≤ 4 KiB, or 8 KiB for one large row. One text copy. Wire bytes and model tokens are in a snapshot. See [compact](sprints/compact.md). |
| Mastodon requests per `sweep` | ≤ 30. ≤ 10 feed pages of 40, 3 relationship batches, 1 page of the owner's own posts, 3 interest lookups and 10 threads. Stop early on a 429 or a nearly spent rate limit. Later pages cost 1. |
| Hard maximum result | 8 KiB. Drop whole rows, never a content warning, source label or truncation notice. |
| `shift` packet | ≤ 8 KiB with 20 accounts. Measured with a 20-account fixture. |
| Calls per normal shift | `shift` + a handful of `item`s. Dot should never page through raw notifications. |
| Courier sends | To owner accounts: ≤ 60/hour, which only a loop reaches. To contacts: ≤ 3/day per contact, ≤ 5/hour and ≤ 10/day in total. ≤ 1 status per `message` call, with ≤ 5 recipients. |
| Proposals | ≤ 50 pending. ≤ 30 new per day. ≤ 10 per courier DM. Blocks and follow-request accepts: 1 per DM. |
| Watches | ≤ 50 active. Each runs at most hourly, ≤ 3 pages of 40. ≤ 20 requests per account per tick, finishing the page run in progress. ≤ 5 hits per watch per packet (the rest are counted). ≤ 500 stored hits per watch. |
| Memory queries | Paged, ≤ 10 rows per page. A `shift` memory brief of ≤ 1 KiB. |
| Executions | ≤ 20 approved actions per account per tick, spread out to respect instance rate limits |

## 2. Cron prep pass (no LLM)

**Nothing runs in the background until an agent asks to be woken.** It subscribes to
an MCP event with a webhook and unsubscribes when it is done:

| Event | New since the last one | Counts |
|---|---|---|
| `courier.reply` | Answers to messages the courier sent | `replies` |
| `dm.received` | Private messages to owned accounts | `messages`, `accounts` |
| `inbox.updated` | `needs_you` items and watch hits | `needs_you`, `watch_hits`, `accounts` |

Events hold counts and the owner's account labels, never text from Mastodon. The
agent then calls `inbox` or `shift`. What arrived before it subscribed is not
announced.

**Instant alerts.** Mastodon's Web Push is the trigger, at any hour. An account needs
the `push` scope, which older connections get by reconnecting. Good Bot only
registers the accounts an event needs, and removes the registration when nobody is
subscribed. The push is only a doorbell. It makes Good Bot fetch that one account's
notifications. Rings within two seconds share a fetch. A failed fetch is retried
after 1, 2, 4, 8 and 16 minutes. Registrations are renewed daily, with one fetch to
catch up on anything missed.

**Timed polling** is the fallback, every 15 minutes, when all of these hold:

* The owner allows it. Under **Alerts** they choose never, when the agent asks for it
  with `poll: true` (the default), or whenever an agent is subscribed.
* It is between 8 am and 11 pm in the owner's time zone. The default is
  `America/New_York`, which follows daylight saving. A start later than the stop
  means overnight.
* Agent activity is not paused.

A `stop` DM to the courier works at once with `courier.reply`. Otherwise it is noticed
at the next poll or Courier call. Every send checks for it first. Use **Control** to
stop at once.

**On demand.** `shift`, `attention` and `follow_review` fetch new notifications
before they answer, unless that happened in the last 5 minutes. They use the same
cursors, budgets and backoff. `accounts_not_refreshed` counts accounts that failed.
Watches run with `shift`. Follow suggestions are screened when asked for.

**Delivery.** Failed deliveries keep their event ID and are retried after about 15,
30, 60, 120 and 240 minutes. `410` ends the subscription. Subscriptions last a day by
default and at most 7 days, and the client renews them.

With polling on, one job per owned account goes through Queues, so one slow
instance can't stall the others.

Per account:

1. **Poll** notifications (mentions, replies, follows, follow requests, favourites
   and boosts of own posts) and conversations, from the stored cursor. At most 3
   pages of 40 per tick. Leftovers carry over to the next tick and are flagged as a
   backlog in the packet.
2. **Commit** page by page: deduplicated rows and the cursor are written in one D1
   transaction. The cursor moves only after the page is stored. IDs are treated as
   strings.
3. **Pre-bucket** with deterministic rules (§3).
4. **Execute approved proposals** for this account: re-validate, execute the stored
   action, record a receipt (README §5).
5. If a courier exists: **poll the courier's notifications** for replies threaded to
   its own sent DMs. `approve` / `approve N…` / `reject` / `stop` are accepted only
   from pinned approver actors (README §6). Replies from contacts become untrusted
   items for the next packet (README §5).
6. **Run watches** that are due (§8). New hits go into the next packet.
7. **Daily:** check token health. **Weekly** (and at every Owner UI login): check
   courier settings drift.

**Packet assembly** happens lazily on `shift()`. A packet is one saved page of the
inbox. It reads every account's unacknowledged rows from the last 14 days, ranks them across accounts and sizes the result to
budget. A shift is acknowledged when Dot calls `shift(ack=<packet_id>)` or starts the
next shift with `shift(start=<previous_packet_id>)`. A bare `shift()` resumes the open packet.
Only delivered items are acknowledged. Retrying an acknowledgement returns the current packet.

Fan-out arithmetic: 20 accounts × (≤3 notification pages + 1 conversations page + ≤2
executions) is about 120 upstream requests per tick. Each Queue consumer handles one
account, so the per-invocation subrequest limits are about one account, not the
whole fleet.

## 3. Triage buckets (pre-bucketing)

| Bucket | Deterministic signals (examples) |
|---|---|
| `needs_you` | Author is a VIP or peer in People memory. A direct question to the owner in a thread the owner started. A DM from a followed account. A reply to an open commitment. |
| `routine` | Favourites and boosts (aggregated as counts, never one row each). New followers. Replies from known accounts that aren't questions. |
| `noise` | Bot-flagged authors. Repeated identical text across senders. Mentions in big threads where the owner was only CC'd. |
| `hostile_candidate` | The author is a time-waster or do-not-engage in memory. Several messages from one sender within an hour. Owner-configured keyword lists. |

These buckets are only **suggestions** for Dot. Dot reads `item`s and makes the
judgement (D11). A bucket never triggers a write. The most it leads to is Dot
calling `propose`.

## 4. Recommendations: mute, block, follow (all proposals)

Dot handles all of these the same way: it researches, recommends, and the owner
approves (D20).

* **Research inputs:** `who` (profile, relationship to each owned account, history
  in memory), the thread in question, and the pre-bucket signals.
* **The proposal carries the reasoning**, e.g. "block @x on [me]: 4 hostile replies
  in 2 threads since Tuesday; not followed by any of your accounts; already muted
  on [proj]." The reason is Dot's own words. Quoted abuse is never included.
* The actor is derived from the authored event, never from text: if Alice quotes
  Bob, that's evidence about Alice, not Bob. The Worker checks `propose` for mute
  and block: if the target hasn't authored anything the owned account received,
  the proposal is still allowed but carries a visible flag, **"not seen in your
  inbox"**, so the owner knows it rests on someone else's word.
* **Mutes** default to 24 h unless Dot proposes otherwise. **Blocks** are
  indefinite and number-only to approve (README §5).
* Existing manual mutes and blocks are never altered by an execution.

**Future (not v1):** narrow, owner-enabled automatic rules, e.g. "same sender, ≥3
directly addressed messages in 1 h matching a pattern → 24 h mute". Candidates come
from rules the owner has consistently approved as proposals.

## 5. `next_wake_hint`

`shift` ends with a hint for a Dot that wakes itself:

| State | Hint |
|---|---|
| Nothing pending, quiet trend | "next: 24h" (the default daily cadence) |
| `needs_you` items arrived since the packet was built, or are arriving fast | "next: 2–6h", scaled by count |
| A backlog is carrying over | "next: 1h" |
| Proposals approved but not yet executed | "next: after the next cron tick" |

It's only a hint, for agents without a callback.

## 6. Other routines

| Routine | Tool | Notes |
|---|---|---|
| New-follower review | inside `shift` (`routine` bucket) | Rule-based [signs](sprints/follow-review.md) to look closer, for followers and follow requests (default avatar, link host mismatch). One weak sign, a new account or a low follower count is *not* evidence of abuse. |
| Feed digest | `digest` | Home, lists and bookmarks since the last digest. Clustered by topic and thread, with refs to cite. |
| Wrong-account check | `review_my_posts` | Compares each new own post with that account's purpose blurb and the other accounts' blurbs. Phrased as a question, deduplicated per post version. Excludes the courier's own DMs. |
| Bookmark import | cron, daily | Mastodon bookmarks → `memory_posts` with state `reference`. Import only. |

## 7. Retention

| Data | Kept |
|---|---|
| Notification rows (including others' DM text) | Until the shift is acknowledged + 7 days, then only metadata (ids, bucket, sender ref) is kept, for 30 days |
| Notification rows nobody acknowledged | Text for 30 days, the row for 90 |
| Packets | 7 days |
| Proposals and receipts | 90 days |
| People and post memory | Until the owner deletes them (Owner UI). Stored excerpts are capped at 280 chars and always untrusted. |
| Watch hits | 30 days, at most 500 per watch, then deleted |
| Owner UI sessions and audit log | 90 days |
| Courier message text | Not stored in D1, only the status ID, the recipients and a digest. The text lives on the courier's instance. |
| Removed account | All rows purged on removal |

## 8. Watches and discovery

* **A watch** is `tag`, `query` or `account`, read through a chosen owned account
  (`via`). Each run reads back to two hours before the last one, since posts from
  other servers arrive late. Results are deduped by post URI across all watches and
  accounts, and against the inbox. `shift` puts readable original posts by people
  first. Scoring by memory, follows and language waits for People memory.
* **Search coverage depends on the instance.** Hashtags and accounts are reliable.
  Full-text post search covers only posts the instance has indexed (usually ones
  whose authors opted in). `watch` reports which `via` it used and when coverage
  is partial.
* **Discovery** mines seeds (boosts by VIP accounts, thread participants, tag and
  watch authors) and returns ≤ 10 candidates with reasons. Candidates that were
  passed, followed or blocked are excluded, using memory. Suggestions only: each
  follow is a proposal.

## 9. Memory at scale

* D1 is the store of record: people, posts, watches, commitments. It's expected to
  reach tens of thousands of rows.
* **Dot's native memory is deliberately small:** a short VIP list and whatever
  pointers Dot decides are useful. Everything else is looked up with `memory_find`.
* **The memory brief** in each `shift`: VIPs who were active since the last shift, due
  `remind_at` items, open commitments touched by new activity. ≤ 1 KiB.
* Indexes cover (owner, account, actor URI), tier, tags, and `remind_at`. Text search
  uses D1 FTS5 over owner notes and summaries, never over untrusted excerpts used as
  instructions.
