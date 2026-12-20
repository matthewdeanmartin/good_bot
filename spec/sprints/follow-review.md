# Interaction review, 0.9

## Why use a queue?

A busy account can receive thousands of likes. The existing poller groups
reactions into counts. Before grouping, store one record for the outer actor
per owner, linked account and Mastodon-local ID. Store counts, timestamps,
a handle and the strongest signal. Use the existing cursor revision guard
so a duplicate page never doubles the signal. Keep DMs out of this queue.
No additional language model or profile requests run during polling.

Only active accounts with Discover people enabled participate. A migration
seeds the last 90 days of retained mentions, replies, follows and requests
where a sender ID remains. Old grouped likes and boosts cannot be attributed.
Delete unreviewed records after 90 quiet days. Keep the latest private verdict,
short reason and date until superseded or the account is purged. Disabling
discovery stops collection and access without deleting decisions.

## MCP contract

Secretary and Courier use `follow_review`. An omitted via on status or next
means all eligible accounts. An explicit via narrows to a linked label.

| Action | Result |
| --- | --- |
| status | Counts before live screening, remaining daily allowance and next reset. With via, also returns the current rubric and today's unfinished tickets. |
| next | At most one ticket, via, current handle, profile, interaction summary, follows-you flag, account ref, previous decision, rubric and excerpts of up to three public posts. |
| save | Supply via, ticket, verdict (follow, wait or skip) and text. Saves one reason capped at 240 UTF-8 bytes. Consumes that ticket. |
| history | Supply via and optionally verdict and cursor. Up to five saved decisions, newest candidate IDs first, signed continuation bound to account, grant and filter. |
| rubric | Supply via and text to replace the private evaluation criteria, capped at 400 UTF-8 bytes. |

When selecting, prefer replies, mentions, follows, requests, boosts and finally
likes. Use newest interaction to break ties. Inspect relationships in one
batch of up to 24 from one account. Exclude followed or pending accounts,
mute and block relationships, explicit passes and linked identities. Check
up to three profiles, excluding bots, moved accounts and opt-outs. Sample up
to ten recent posts from the selected instance. Only public posts by this
actor contribute examples. Do not archive sampled posts in the review store.
A bounded miss means stop for now. It does not establish an empty network.

One conditional D1 update checks the shared limit, handle and candidate
before issuing a ticket. Three people total per America/New_York calendar
day, including unfinished work. Saving cannot refund a slot. This is a cap
on queue issues, not a general token meter for unrelated MCP tools. After
a wait or skip require a new follow, mention or reply and respectively
seven or thirty days since the decision. A follow verdict remains closed.
The owner alone decides whether to follow.

## Verification

Test 5,000 synthetic candidates, two origins and simultaneous requests for
the final slot. Verify opt-in, deduplication, relationship exclusions, history
paging, stale tickets, the midnight reset, private post exclusion and a later
meaningful interaction. Use the live endpoint for discovery checks only.
