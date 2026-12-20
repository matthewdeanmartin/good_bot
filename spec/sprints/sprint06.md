# good_bot — Sprint 06: Courier, messaging, pause and resume

**Milestone:** M1 Shield (gate) · **Depends on:** 05

## Why

This sprint gives Dot a Mastodon voice that only reaches the owner and their
contacts, placed next to the Mastodon items it's about. It also adds the safety
brake.

## Scope

### Courier enrolment (Owner UI → Courier page)

* Connect the courier with PKCE and scopes `read:accounts read:statuses read:notifications
  read:follows write:statuses` by default. D28 allows an optional owner upgrade adding exactly `read:search write:mutes` on the existing courier.
* Save an eligible, dedicated identity in suspended setup mode. Reject owner
  identities, linked accounts, nonlocal or moved identities and incorrect scopes.
  Show all missing profile and notification settings together. Allow manual
  fixes or an owner-approved, browser-only PKCE repair with `read:accounts`
  and the required subset of `write:accounts` and `write:notifications`.
  Recheck the account and plan before patching, request token revocation in
  all outcomes and verify again before allowing recipient confirmation.
* **Drift check** (at enrolment, **weekly**, and at every Owner UI login): bot flag on,
  locked, not discoverable or indexable, collections hidden, default visibility
  `private` (followers only) or `direct` on supporting servers, a notification policy that drops non-followed senders, follows equal to
  (`courier_ok` owned accounts ∪ contacts). Any drift suspends the courier and
  shows a report. The owner sees failed profile checks without raw profile data.
  Messages and replies always use explicit `direct` visibility.

### Contacts

* Contacts = **the courier's follow list**, edited by the owner in a Mastodon client
  logged into the courier. The owner can also approve one missing follow of a
  linked, active, opted-in account in the owner UI. The Worker reports missing
  handles on the authenticated Courier page and checks up to five relationships
  per request. Unknown status never means approval. The browser uses temporary
  follow permission, verifies the pinned target and skips existing or pending
  follows. Recipient confirmation remains a separate step.
* **People grouping** in the Owner UI: group handles into a person, and mark a
  contact `self` (an unconnected account of the owner's). Actor URIs are pinned and
  re-resolved before each send. A moved or renamed contact is held until the owner
  re-confirms.

### Courier tools

* `message(to, text, about?)`: recipients only as keys. The Worker builds the
  mentions. **Auto-CC** the owner's primary account when any recipient is another
  person. Text has URLs, `@` mentions and control characters stripped. Only
  Worker-built links to `about` refs on enrolled instances. Refs from a
  `courier_ok=false` account are refused in messages to others. `direct`
  visibility only. Idempotent (request ID + digest). Rate caps per
  routines-and-budgets.md §1.
* `contacts()` and `courier_status()`.

### Pause and resume

* Courier replies: the cron reads replies **threaded to courier DMs** from pinned
  approver actors. Exactly `stop` → pause everything (all sends and, later,
  executions).
* **Resume only in the Owner UI** (Control page). Pause is also available there.

## Out of scope

Proposals in messages (sprint 07). Contacts' replies reaching Dot (sprint 08).

## Exit criteria (the M1 gate)

* [ ] A message to `owner:me` arrives as a `direct` status with exactly the expected
      mention. A message to a contact also mentions the owner's primary account. A
      message to a `self` contact doesn't.
* [ ] URLs, mentions and extra handles in Dot's text are stripped. An unlisted `to`
      is refused.
* [ ] With an account set `courier_ok=false`, the courier never follows, messages or
      links to it.
* [ ] Unlocking the courier, making it discoverable, or following a stranger with it
      suspends it at the next check (forced in the test).
* [ ] `stop` from an approver pauses within one tick. `stop` from anyone else, or
      unthreaded, does nothing. A `resume` sent by reply does nothing.
* [ ] **Owner runs the shield for a week** with a real Dot on a daily shift.

## Security checks introduced

SECURITY.md §5.5 (courier content), §5.6 (blacklist), §5.7 (drift).
