# good_bot — Sprint 10: Watches and digest

**Milestone:** M3 Watch + digest · **Depends on:** 09

## Why

Special-interest monitoring on Mastodon is a core job: tags, saved searches and
key accounts, read through the owner's accounts. The digest replaces doomscrolling.

## Scope

### Watches

* `watch(kind, value, via?, note?)`, where kind is `tag`, `query` or `account`, plus
  `watches()` and `unwatch(id)`. At most 50 active.
* Cron runs each watch at most hourly, with its own cursor, deduplicated against
  everything already shown. Pre-scored: author in memory? already followed by some
  owned account? bot-flagged? language?
* **Coverage reporting:** which `via` account ran it, whether full-text search is
  available on that instance, and when coverage is partial.
* Hits go into `shift`: ≤ 5 per watch, with the rest counted.

### Digest

* `digest(source?, since?)`: home, lists and bookmarks across chosen accounts since
  the last digest. Clustered by thread and topic (deterministic clustering on
  hashtags, links and the conversation), with refs for drill-down. ≤ 10 clusters.
* Optional digest section in `shift`, set per account.

## As built (0.16.0)

* One `watch` tool with `list`, `add` and `remove` instead of three tools, to save
  catalogue tokens. The managed catalogue budget rose from 3,400 to 3,600.
* Watches run in the inbox poll after notifications and conversations. A watch is
  claimed for the hour before it runs, so a failing one cannot block the others.
  Only a rate limit affects account health.
* No stored feed position. Each run reads back to two hours before the previous
  one, and the post URI removes repeats across watches, accounts and servers.
* `shift` gives every watch its best hit before any watch gets a second.
  Acknowledging covers the counted hits as well as the shown ones, but never a hit
  found after the packet was built. A watch that did not fit waits for the next packet.
* `watches` and `watch:<ref>` are sources for `read`, `sweep`, `digest`,
  `discussions` and `discover`. They fetch live posts, so edits, deletions and new
  filters apply, and they never change what `shift` delivers.
* Stock Mastodon answers a post search with an empty list when it has no index.
  That cannot be told apart from no results, so every query watch reports
  `indexed_posts_only`. `index_unavailable` appears only when a server says so.
* Not built: scoring by memory, follows or language, the digest section in
  `shift`, and a watch list in the Owner UI. Audit records adds and removals.

## Exit criteria

* [x] Tag, query and account watches produce deduplicated hits across two `via`
      accounts on different origins.
* [x] Unsupported full-text search shows `index_unavailable` coverage instead of
      looking like "no results", where the server reports it.
* [ ] A digest of a 500-post home fixture fits the budget, and every cluster has
      refs.
* [x] Injection-corpus posts in watched tags behave like any other content.

## Security checks introduced

SECURITY.md §5.1 extended to watch and digest paths.
