# good_bot — Sprint 09: People memory

**Milestone:** M2 Upkeep + memory (gate) · **Depends on:** 07

> **Not built.** Kept as an idea. See D6 in [the spec](../README.md).

## Why

A secretary that doesn't remember people is just a filter. Memory can grow to tens
of thousands of rows, so it lives in Cloudflare. Dot keeps only a few VIPs in its own
memory and relies on the shift's memory brief.

## Scope

* D1 tables, keyed by (owner, owned account where relevant):
  * `memory_people`: actor URI, account-origin IDs, handle snapshot (untrusted),
    **tier** (`vip`, `peer`, `follow_candidate`, `passed_candidate`, `time_waster`,
    `do_not_engage`), context, notes, which owned account(s) the relationship
    belongs to, provenance per field (`owner` / `bot`), last reviewed.
  * `memory_posts`: status ref, why_saved, tags, project, action_state
    (`reference`, `reply_later`, `cite_later`, `watch_thread`, `archived`),
    `remind_at`, an untrusted excerpt (≤ 280 chars), provenance.
  * `memory_commitments`: thread watch or promise, due_at, status.
* An FTS5 index over owner notes, context and summaries, but **not** over untrusted
  excerpts.
* Tools: `memory_find(q?, tier?, kind?, cursor?)` (paged, ≤ 10 rows) and
  `memory_note(ref, fields)` (`bot` provenance, **never overwrites `owner`**).
* **The memory brief** in `shift` (≤ 1 KiB): VIPs active since the last shift, due
  reminders, commitments touched by new activity.
* Memory feeds pre-bucketing: VIP/peer → `needs_you`, time_waster/do_not_engage →
  `hostile_candidate`. **A tier never acts by itself.**
* `who()` shows the memory entry.
* Owner UI **Memory** page: browse, search, edit (saved as `owner` provenance),
  delete, export (JSON).

## Exit criteria (the M2 gate)

* [ ] A 10k-person, 20k-post fixture: `memory_find` and the brief stay within budget
      and latency.
* [ ] `bot` writes can't overwrite `owner` fields (tested per field).
* [ ] An injection payload stored in an excerpt comes back fenced as untrusted on
      every read path.
* [ ] Abuse reasons are stored as factual summaries. A test asserts no message body
      is copied into `notes`.
* [ ] **Owner runs upkeep for a week:** Dot proposes, the owner approves by reply,
      and the actions execute.

## Security checks introduced

SECURITY.md §4.7 (memory poisoning) automated.
