# Reader operations in Good Bot 0.5

These five increments implement the on-demand tools in the [jobs idea](../IDEA_jobs_and_DAGs.md).
There is no job scheduler. Each request requires a grant for its own MCP
connection. No operation here posts to Mastodon or changes its read markers.
Every connection offers `server_info({})` with its environment, release, build
identity, endpoint, protocol versions and tool names. Look retains `version`
and `accounts.build` for clients with cached catalogues.

## 1. Discussions and post classification

Look's `read`, `thread`, `discussions`, `digest`, `discover` and `search` accept
optional ISO timestamps with a zone. Include `since`, exclude `until`. Filtering
uses the observed status time. A filter does not turn an instance timeline into
an archive. Keep arguments unchanged across signed cursor requests. Results
are live and may move between requests.

A status has `kind` (original, reply or boost) and `reply_kind` (original,
self, other or unknown). When the outer status is a boost, read its nested
post for the original voice. `discussions` samples up to five pages of ten
from one source, follows known parent IDs and orders groups by recent activity
or distinct participants. It skips boosts. Use the returned status ref with
`thread`. A missing starter sets `partial_root`. Counts and owner participation
describe the sample only. Set `since` on `thread` to read changes.

## 2. People review

Enable discovery in the local owner UI per account. `discover` accepts a feed
seed or `thread:<status ref>`. Use an account feed to find authors a trusted
person shares. Recommendations include evidence and a reason. Skip owned
accounts on that instance, known follows and requests, muted and blocked
accounts, explicit passes and profiles with #nobot or #noai. Only public and
unlisted examples qualify. Relationship checks use batches of up to twelve.

`review_people` accepts one to five same-account refs. It compares profiles,
relationships and a recent sample of up to ten visible public or unlisted
statuses, with up to three examples. The original fraction counts non-boost
posts including replies. Missing evidence is not proof of inactivity. For an
explicit pass, use Secretary's `review_decision` with that account ref, via and
`action=pass`. Suggestions alone do not record a permanent pass.

## 3. Morning paper

`digest` defaults to home. Supply up to three sources for the same owned
account. The page budget per feed is 13 divided by the source count, rounded
up. Start with 40 posts per page and reduce on oversized responses. Use
Mastodon's pagination ID for bookmarks. Deduplicate by status, group by
shared preview URL, first hashtag or observed thread, and fold boosts into
the shared story. Return up to ten groups per page within the byte budget.
Check coverage gaps before describing the result. A cursor pages the sampled
groups. It does not guarantee older feed history. Dot chooses the headlines
and relevance. No read updates a checkpoint.

## 4. Search and evidence

`search` supports an account ref in `author`, date filters and a signed
continuation. Date and author filters imply statuses. Scope the search to
one instance and disable remote account resolution. `research` accepts up
to five same-account status refs. Check all refs before fetching. Group hits
seen in a shared context, attribute excerpts and return visible parent context.
Keep upstream failures per hit. Direct message bodies stay out of Look.

## 5. Secondary inbox attention

Use Secretary's `attention` only on accounts explicitly opted in through
the owner UI. Bootstrap owner handles are ineligible. Start with the last day
unless `since` is provided. Examine up to 100 local items per page. Suppress
items already surfaced through `review_decision(action=seen)`. Ignore generic
reactions and common solicitations. English question, request and deadline
signals are heuristics. Dot decides whether an interruption is justified.

Check the ten most recent direct conversations for a matching latest status
and an explicit unread flag. Return a ref and reason without the DM body.
Compare other notifications with a saved notification marker and check up
to five reply contexts per page for owner answers. A marker is not a per-post
read receipt. Such results are review-only. Missing evidence never qualifies
as unread. Distinguish Secretary packet acknowledgement from these signals.
An explicit `restore` reverses a local seen or pass decision. Decisions are
scoped to the owner and account and removed when the account is purged.

## Verification

Run `make check`, `make audit`, `make actions-lock-verify` and local
`make test-integration`. The Worker suite checks cross-account access,
cursor scope, read evidence, relation exclusions, explicit passes, partial
coverage, a 500-post digest and response budgets. Local integration exercises
the real MCP SDK with fixtures on two origins. CI runs no integration suite.
