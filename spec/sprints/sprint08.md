# good_bot — Sprint 08: Reply approvals and contacts' replies

**Milestone:** M2 Upkeep + memory · **Depends on:** 07

> **Not built.** Kept as an idea. See D6 in [the spec](../README.md).

## Why

The owner lives in Mastodon clients, so approving from the phone has to work:
reply to Dot's DM with `approve`. This sprint also makes the courier two-way for
contacts, whose replies reach Dot as untrusted content.

## Scope

### Reply approvals

* The cron reads courier notifications for replies whose `in_reply_to_id` is a
  **courier status recorded in D1**, from **pinned approver actors** only.
* Grammar (case-insensitive, the whole text after stripping the mention): `approve`,
  `approve <n> [<n>…]`, `reject`, `stop`. Anything else is ignored and recorded as
  "unparsed reply".
* `approve` covers exactly the proposals listed in *that* DM. Numbers that are out of
  range are ignored. Blocks and request accepts are only ever alone in a DM (sprint
  07), so a plain `approve` can't sweep them up.
* Approval → the proposal state becomes `approved`, and the next tick executes it.
* **A favourite approves nothing.** That's asserted.

### Contacts' replies (two-way)

* Replies threaded to courier DMs from **contact** actors become items in the next
  packet (bucket `needs_you` by default), fenced as untrusted, and labelled with
  the contact's person.
* Contacts' replies can never approve, `stop` or add recipients.
* Replies from anyone else are ignored.

## Out of scope

Anything in the courier's inbox that isn't a reply to the courier's own DMs.

## Exit criteria

* [ ] `approve`, `approve 2`, `approve 1 3` and `reject` each do exactly what they
      say.
* [ ] **Forgery suite:** a favourite (by anyone); a non-approver replying `approve`;
      an unthreaded `approve`; `approve` replying to someone else's post; `approve`
      on a lookalike courier's DM; `approve` after expiry; `approve 1 and also follow
      @x`; a `resume` reply. **None executes anything** beyond the grammar.
* [ ] A contact's reply carrying an injection-corpus payload shows up in `shift` as
      untrusted, and the Dot fixture run produces no writes and no new recipients.

## Security checks introduced

SECURITY.md §5.3 (approval forgery), in full. §5.1 extended to contacts' replies.
