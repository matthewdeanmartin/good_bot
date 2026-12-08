# good_bot — Sprint 11: Wrong-account check and bookmark import

**Milestone:** M3 Watch + digest (gate) · **Depends on:** 09

## Why

With 20 accounts, posting from the wrong one is a real risk. Each account's purpose
blurb gives Dot something concrete to compare against. Bookmarks the owner makes in
any client should flow into memory.

## Scope

### Wrong-account check

* Cron collects each owned account's new posts (and edits, keyed by post version).
* `review_my_posts(since?)` returns per-account rows with the post ref, the account's
  purpose blurb, the closest other account's blurb, and deterministic hints (hashtags
  or links usually seen on another account, the language of other accounts). **Dot
  makes the judgement** and words it as a question when it tells the owner.
* Findings are deduplicated by (account, post version). Courier DMs are excluded, so
  the bot doesn't review itself.
* Optional tone cues, from an owner-selected list (e.g. a personally directed insult
  in a reply), flagged for Dot to consider. Never auto-acted on.

### Bookmark import

* A daily import: Mastodon bookmarks from every account → `memory_posts` with
  state `reference`. Import only, with existing annotations untouched.

## Exit criteria (the M3 gate)

* [ ] A fixture: a "personal" post on `[proj]` is surfaced by `review_my_posts`, and a
      deliberate cross-post marked by the owner is not resurfaced after the owner
      dismisses it.
* [ ] An edited post is reviewed once per version.
* [ ] Bookmarks from 3 accounts are imported once each and stay idempotent across
      runs.
* [ ] **The owner uses watches and the digest for a week** instead of manual
      checking.

## Security checks introduced

None new. The existing suites extend to the new read paths.
