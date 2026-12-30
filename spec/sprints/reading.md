# Reading across owned accounts

Dot can request `my_posts` and `catch_up` through Look's `read`. Both are
on demand. By default every active account participates. An optional `via`
narrows the request. The first read starts with the last day. Neither source
includes boosts, DMs or replies to a different author. Only validated public
links are returned. Look filters, content warnings and account-bound refs apply.

## Two kinds of progress

The collector in D1 shares Mastodon positions across readers and tracks each
owned account separately. It saves status IDs and identity metadata for 30 days.
New rows can be served from the current request. On subsequent pages, live
batch reads check for edits, deletions and filters. Text is never saved here.

Reading progress is per owner, OAuth grant and source. A page receives a
signed receipt bound to that scope and the selected label. Use the cursor to
acknowledge and continue, or send the final receipt in `ack` to finish.
A retry before acknowledgement can show unread rows again. Replaying an
acknowledgement never moves progress backwards. Receipts last seven days.
A new grant has its own unread history. Dot should finish processing before
acknowledging. The Worker cannot atomically commit a response in an external chat.

For `my_posts` each acknowledged post URI is remembered separately, so a late
post or a page boundary inside a thread cannot skip other posts. For
`catch_up` the newest qualifying development represents that author through
its timestamp. The same federated account reached from multiple labels is
grouped by fully qualified identity. Different handles remain separate.

## Who qualifies

The notification poll verifies the author and actual parent account of a
reply. The owner's status stream supplies replies in the other direction.
Retain 90 days of status IDs, direction, peer and time. A status observed
twice counts once. Require both directions on the same owned account and
a recent mutual relationship. Skip muted and blocked accounts. Missing
relationship data stays unknown. This does not enable follow discovery.

On a cold start, page backwards through mentions and the owner's older
posts, at most one page of each per day on catch-up. Check up to 40 due
relationships in one request per account, refreshing after seven days.
Read the first available existing list in this order.

1. Good Bot: Conversations
2. Mawkingbird: Mutuals
3. Mawkingbird: Top friends

Otherwise use Home. Existing lists are hints. Membership alone cannot
qualify anyone. Look never changes a list or follows anyone. Rotate a
targeted timeline check through missing people, least recently checked first.

## Calls and coverage

Reuse collection for an hour. Each owner has a shared limit of 50 Mastodon
collection requests per UTC day, including retries and at most 10 individual
friend checks. An explicit page read can additionally fetch the saved IDs in
batches by account. Acknowledging alone costs no Mastodon calls. Full forward
pages continue with min_id, history uses max_id. Gaps indicate partial
coverage, including capped pages, rotation, incomplete history or an
unavailable account. Mastodon timeline retention and federation delays mean
absence is never evidence that somebody is ignoring the owner.
