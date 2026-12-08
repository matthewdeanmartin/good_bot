# good_bot — Sprint 05: The shift packet

**Milestone:** M1 Shield · **Depends on:** 04

## Why

This is the one call Dot makes when it wakes. It has to cover every account,
rank across them, fit the budget, survive a crashed Dot run, and tell Dot when to
come back.

## Scope

* **The Secretary connection goes live** with `shift(ack?)` and `item(ref)`.
* **Packet assembly** (lazy, on call):
  * One count line per account (`[me] 3 needs_you · 12 routine · 40 noise`). With
    more than 40 accounts, only accounts that had activity are listed.
  * Top items **ranked across accounts**, grouped by bucket, each labelled
    `[account]`, with a ≤ 140-char Worker snippet and a ref. DM bodies are never
    inlined.
  * The backlog flag, aggregated favourite/boost counts, and new followers (with
    the follower-review reasons from routines-and-budgets.md §6).
  * Placeholders for proposal results, watch hits and the memory brief, which later
    sprints fill.
  * `next_wake_hint` (routines-and-budgets.md §5).
  * A continuation when the packet exceeds the budget.
* **Acknowledgement:** `shift(ack=<packet_id>)`, or starting the next shift, marks
  the items. Unacknowledged items carry forward, so a crashed Dot run loses nothing.
* `item(ref)`: full detail, including the full DM text (D10) and a thread context
  summary.
* **Measure:** tokens per shift for quiet, normal and busy fixtures, recorded in the
  sprint notes. This is our only handle on Dot's usage costs.
* Owner UI: an **Audit** page, first cut: shifts served, items, facade refusals.

## Out of scope

Courier, proposals.

## Exit criteria

* [x] The 20-account busy fixture produces a packet ≤ 8 KiB, with a continuation.
* [x] Retained rows keep their CW and owned-account label when the packet is trimmed.
* [x] A fresh local MCP client resumes the saved packet and gets the same items.
* [ ] **A real Dot** runs a scheduled shift on staging and produces a sensible
      triage summary in its own channel.

## Local packet measurements

The Worker test uses 20 owned accounts on three origins. Each measurement covers
the full serialized MCP tool result, including its text and structured copies.
Tokens use `o200k_base` with a fixed, equal-length packet ID for reproducibility.
The last column includes opening the first one or three items. Measurements
exclude client prompts and Dot's generated summary. Together the three MCP
discovery results measured 861 tokens.

| Fixture | Pending events | Packet bytes | Packet tokens | Detail calls | Total result tokens |
|---|---:|---:|---:|---:|---:|
| Quiet | 0 | 1,004 | 346 | 0 | 346 |
| Normal | 5 | 3,478 | 1,034 | 1 | 1,228 |
| Busy | 160 | 4,194 | 1,322 | 3 | 1,904 |

The scheduled staging run is deferred to the owner's deployment milestone.

## Security checks introduced

SECURITY.md §5.8 (the packet budget). §5.1 extended to the `shift` and `item` paths.
