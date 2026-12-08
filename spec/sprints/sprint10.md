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

## Exit criteria

* [ ] Tag, query and account watches produce deduplicated hits across two `via`
      accounts on different origins.
* [ ] Unsupported full-text search shows `index_unavailable` coverage instead of
      looking like "no results".
* [ ] A digest of a 500-post home fixture fits the budget, and every cluster has
      refs.
* [ ] Injection-corpus posts in watched tags behave like any other content.

## Security checks introduced

SECURITY.md §5.1 extended to watch and digest paths.
