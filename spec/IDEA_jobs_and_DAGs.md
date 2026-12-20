# Good Bot jobs and directed acyclic graphs

**Status — parked.** This is a design note, not a sprint or a change to
[the product decisions](README.md#10-decisions). Build useful Mastodon
operations first. An agent should be able to investigate a question in chat
without registering a job, starting a run or saving a workflow.

## What a job would add

A job remembers a goal across wake-ups. A directed acyclic graph (DAG)
becomes useful when steps can run independently, a later step needs several
results, or a failed step should resume without repeating successful work.
Keep a single-step request simple. The graph describes dependencies, leaving
the agent free to choose tools and assess the evidence within each step.

| Part | What to record |
| --- | --- |
| Trigger | Chat request, interval, one-off date with time zone, or an event the host supports, such as a GitHub pull request |
| Goal | Owner's question, selected accounts and sources, exclusions, and what would count as a useful answer |
| Steps | Stable step IDs, prerequisites, required or optional inputs, and output references |
| Limits | Time window, maximum pages, calls and results, retry budget, and when to stop early |
| Deliverable | Where the result belongs, when silence is appropriate, and what counts as successful delivery |
| State | Per-account progress, prior recommendations, explicit feedback, failed steps and delivery receipts |

Under decision D8 the host wakes the agent. Cloudflare cron can prepare data.
An external event is only a possible trigger where an authorized host supplies
it. Event text, posts and profiles cannot create jobs or grant permissions.
Do not build a scheduler, job tables, graph editor or job MCP tools now.

## Worked example — morning paper

Mermaid arrows mean “needs this result.” The three reads can run independently.

```mermaid
flowchart LR
  A[Home originals and self-replies] --> D[Merge stories and threads]
  B[Selected lists] --> D
  C[Active discussions] --> D
  D --> E[Read selected threads]
  D --> F[Find interesting authors]
  E --> G[Compose a short paper]
  F --> G
  G --> H[Deliver privately]
  H --> I[Record coverage and recommendations]
```

On the first run use a bounded lookback, for example 24 hours. Later runs
start at the last delivered coverage for each source. Fold repeated boosts
into the original story. Give the owner a headline, why it matters and a
source for each selection. Keep discussion separate from original writing.
Offer a few people worth reviewing with examples. Never fill a quota with
weak results. A failed list read should leave that list pending and make
the paper's coverage explicit.

### Recovery if jobs become worthwhile

- Key each run by owner, job revision and trigger occurrence. Repeated delivery
  of the same event resumes the run. Reject cycles at definition time. A retry
  is another attempt at a step, and tomorrow's paper is a new run.
- Pin the upper time bound when a run starts. Store progress in D1 by owner,
  owned account, origin, source and filters. Keep partial-page cursors separate
  from durable coverage. Never advance past gaps or reuse another grant's cursor.
- Keep references and receipts within the existing retention policy. Recheck
  permissions on resume. Separate “fetched”, “shown to owner”, “owner read”
  and “owner passed on this person”. A crash after fetching proves none of
  the last three. If delivery is uncertain, reconcile before retrying.
- Reuse the existing grant boundaries and pause controls. A graph grants no
  authority to follow, post or contact anyone. Any future delivery through
  Courier remains direct-only and restricted to approved recipients.

## What the agent can use today

Good Bot 0.4.0 exposes these operations through Look.

| Question | Call or field |
| --- | --- |
| Home without boosts or replies | `read({"via":"me","source":"home","boosts":"exclude","replies":"none"})` |
| Keep an author's continuations too | Change `replies` to `"self"`. Use the account label from `accounts`. |
| What kind of post is this? | Check for a nested `boost` first. Otherwise use `reply_kind` (original, self, other, unknown), `parent_ref` and `parent_author_ref`. A quote is separate. Treat omitted rows as incomplete. |
| Read one discussion | `thread({ref})` returns linked context around a known post. Use `mode: "self"` for the connected same-author chain. Repeat the original arguments with the cursor for more. |
| Find recent discussions | No grouped listing yet. A timeline of recent posts can miss an old thread with new replies. Secretary's `shift` and `item` cover collected inbox activity under a separate grant. |

The following proposals are independently useful without jobs. They refine
[digest and watches](sprints/sprint10.md) and [discovery](sprints/sprint12.md).
Keep this list out of the live catalogue until implemented.

## Proposed MCP operations

### Look — choose what to read

| Operation | Useful answer in one call |
| --- | --- |
| Extend `read(source, via, since?, until?, boosts?, replies?, cursor?)` | A bounded feed with explicit `kind` (original, boost, reply, unknown), existing reply metadata and timestamps. Preserve each boosted post's own kind and author. Include a coverage summary even on an empty filtered page. |
| `discussions(via, source, since, until?, sort?, cursor?)` | One row per observed thread, ordered by latest activity or distinct participants. Include a representative status ref usable by `thread`, latest activity, starter when known, observed reply and participant counts, owner participation and brief excerpts. |
| Extend `thread(ref, via?, mode?, since?, cursor?)` | Add a changes view for new replies with enough parent context to interpret them. Preserve the current conversation and self modes. |
| Extend `search(q, via, kind?, author?, since?, until?, cursor?)` | Search accounts, posts or tags on the selected instance. Return matching refs, supported filters and coverage. Distinguish an unavailable index from no matches. |
| `research(refs, via, view?, cursor?)` | Expand a small batch of search hits into attributable excerpts, parent context, timestamps, content warnings and source refs. Deduplicate shared threads. Return per-ref errors. Dot chooses the question and writes the synthesis. |

Use `source=home`, a list, tag or account for discussions. Start from recent
activity, including replies, before grouping. Follow known parent links within
a bounded sample. If the root is unavailable, mark the group partial and use
a visible anchor. Never infer a thread from a leading mention or a shared topic.
Distinguish observed counts from server totals. Disclose the scanned window,
gaps and truncation. Do not promise a complete view of the fediverse.

### Secretary — use collected activity and owner preferences

| Operation | Useful answer in one call |
| --- | --- |
| `digest(via, sources, since, until?, cursor?)` | Up to ten story groups, each with a representative post, distinct sources, a short excerpt, recency and refs. Dot chooses the editorial angle. Reading a digest does not acknowledge it. |
| `discover(via, seed, since?, cursor?)` | A shortlist from authors boosted by trusted people, discussion participants or a tag. Give the evidence for each suggestion and exclude already followed, muted, blocked, passed and opted-out accounts. Respect owner opt-in. |
| `review_people(via, refs, cursor?)` | Side-by-side cards for a small batch. Include bio, relationship, recent original examples, share of boosts in the sample, last activity, and why each person surfaced. No automatic follows. |
| `attention(via, since, cursor?)` | Only eligible secondary-account conversations. Return item refs, read evidence, last inbound and owner response times, urgency signals and reasons. Keep full DM text behind `item(ref)`. |

Keep review decisions separate from reads. Reuse owner-controlled memory for
explicit passes and interests. A suggestion is not an endorsement. For a
one-off research request, start with search and expand the promising hits.
No standing topic, subscription or scheduled run is required.

### Attention policy

1. Default to off. Require explicit per-account opt-in for a secondary account.
   Exclude the primary account from escalation and thread monitoring. Manual
   reading remains available. No account role is inferred from its label.
2. Refresh read evidence before escalation. Mastodon exposes an
   [unread flag for a direct conversation](https://docs.joinmastodon.org/entities/Conversation/)
   and [saved positions for home and notifications](https://docs.joinmastodon.org/methods/markers/).
   The latter do not establish that a particular reply was read. Compare
   notification markers only with notification IDs for that account.
   A Good Bot acknowledgement records packet handling only.
3. Suppress conversations marked read, already answered, or already surfaced
   without a substantive update. Treat missing, stale or ambiguous evidence as
   unknown. Keep those items available for manual review without interrupting.
   Never update Mastodon's read state as a side effect of inspection.
4. Being unread is insufficient. Prefer unanswered questions, concrete requests,
   deadlines and material developments in a selected thread. Suppress fundraising
   solicitations, emoji-only reactions, reply-as-like messages and generic praise.
   Judge the whole message so a thank-you followed by a real question survives.
   Return reasons for review. Dot makes the final relevance judgment.

### Shared boundaries and acceptance examples

Use bounded pages, account-scoped refs, signed cursors bound to query and grant,
and explicit partial results. Keep private material out of public discovery,
external searches and other accounts. Fence upstream text. Follow the existing
[privacy and delivery rules](../SECURITY.md). Test with at least three owned
accounts on two origins.

- A late reply to yesterday's thread surfaces it once in today's discussions.
  A boosted reply retains both the sharer and the original speaker.
- A reviewer can compare several people without profile-by-profile calls.
  Passing on a candidate prevents repeat suggestions for that account.
- The same unanswered question on primary and opted-in secondary accounts
  produces at most one alert, on the secondary. A read DM and an unread
  thumbs-up produce none.
- If search is unavailable on one origin, report that gap. Do not claim
  that nobody discussed the topic.
