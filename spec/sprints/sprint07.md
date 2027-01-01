# good_bot — Sprint 07: Proposals and execution

**Milestone:** M2 Upkeep + memory · **Depends on:** 06

> **Not built.** Kept as an idea. See D6 in [the spec](../README.md).

## Why

Dot does the research and the owner decides. This sprint builds the proposal
store, the validation, and the only code path that writes to owned accounts. The
approval surface here is the Owner UI queue. Reply approvals come in sprint 08.

## Scope

* `propose(account, action, target, reason, duration?)` with actions `favourite`,
  `follow`, `unfollow`, `mute`, `unmute`, `block`, `unblock`, `accept_request`,
  `reject_request`, `list_add` and `list_remove`.
* **Validation at propose time:** the account has the capability, the target
  resolves on that account's instance, the action isn't already in effect, no
  duplicate is pending, and caps hold (≤ 30 new per day, ≤ 50 pending). A mute or
  block of a target who hasn't authored anything the account received gets the flag
  **"not seen in your inbox"**.
* **Cross-account lint:** "this target is only known to another of your accounts".
* `proposals(state?)`: pending, approved, rejected, executed, expired, failed.
* **Execution** in the cron consumer for the proposal's account: re-validate (the
  target hasn't moved or been suspended, the capability is still enabled, not
  paused), execute the **stored** action, record a receipt with the upstream result.
  Uncertain delivery is reconciled before any retry. Existing manual mutes and blocks
  are never touched. Mute duration defaults to 24 h.
* Expiry after 7 days.
* `shift` fills in **proposal results** since the last shift.
* Owner UI: an **Approvals** page (queue, detail with Dot's reason and flags,
  approve/reject, history) and receipts in **Audit**.
* `message(..., proposals=[…])`: allowed only when every recipient is the owner.
  Renders a numbered list. **Blocks and `accept_request` are always rendered alone
  in their own DM** (the Worker splits them into separate messages).

## Out of scope

Parsing reply approvals (sprint 08). Any automatic action (future).

## Exit criteria

* [ ] Each action type, approved in the UI, executes exactly once against the mock
      and shows in the next `shift`.
* [ ] Expired, paused-at-execution and target-moved proposals execute nothing and
      say why.
* [ ] Dot flooding proposals hits the caps and is refused, with no upstream writes.
* [ ] The Secretary connection still has **no** tool that writes to Mastodon
      directly (asserted on the catalogue).
* [ ] A `message` with proposals and a contact recipient is refused.

## Security checks introduced

SECURITY.md §5.4 extended to `propose` arguments. The proposal-flood case in §4.2.
