# Interaction review, 0.10

## Why use a queue?

A busy account can receive thousands of likes. The existing poller groups
reactions into counts. Before grouping, store one record for the outer actor
per owner, linked account and Mastodon-local ID. Store counts, timestamps,
a handle and the latest signal (strongest on timestamp ties). Use the existing cursor revision guard
so a duplicate page never doubles the signal. Keep DMs out of this queue.
Background checks make bounded read requests without involving Dot.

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
| status | Raw records, awaiting_screening, qualified, excluded, reasons, reviewed, issued_today, remaining daily allowance and next reset. With via, also returns the current rubric and today's unfinished tickets. |
| next | At most one ticket, via, current handle, profile, interaction summary, follows-you flag, account ref, previous decision, rubric and excerpts of up to three public posts. |
| save | Supply via, ticket, verdict (follow, wait or skip) and text. Saves one reason capped at 240 UTF-8 bytes. Consumes that ticket. |
| history | Supply via and optionally verdict and cursor. Up to five saved decisions, newest candidate IDs first, signed continuation bound to account, grant and filter. |
| rubric | Supply via and text to replace the private evaluation criteria, capped at 400 UTF-8 bytes. |

## Screening

Ignore undated and over-90-day notifications for discovery. Each selection
also checks the owner's interaction window (default 30 days). Exclude passes,
own identities, muted, blocked, followed or requested accounts, unavailable
profiles and opt-outs. A scheduled poll checks up to 24 relationships and
three profiles per active opted-in account using its poll budget. Cache the
result, reason and counters for one day or until settings or interactions
change. Check again live before issuing a ticket. Store no sampled text.
A bounded miss means stop for now.

Prefer qualified people. Within a group, rank by last interaction with
six hours per signal point (like 1 through reply 6) and up to three extra
touches. Subtract two points for empty bios, one without replies and four
or eight above 15 or 30 feed posts in 24 hours. Count public boosts and
top-level posts separately from replies. Read up to six ten-row pages
only while the last timestamp is within a day. Report observed lower bounds.

By default require a 30-day-old account, recent public writing within
30 days, five originals in ten public posts, at most 80% boosts, under
90% link-only writing, no declared bots and at most 50 feed posts per day.
Use People to change these rules, languages (three known originals before
filtering), bio and writing keywords, follower requirement, bridges or large
account ratio. Account filters inherit defaults until copied and customized.
Allow skips preference filters only. Hide removes a candidate from review.
Owner POST /owner/people accepts view, defaults, settings or preference.
Only the owner may set the shared ceiling from zero through ten. Zero
pauses issuance. Rubrics remain editable by both owner and Dot.

One conditional D1 update checks the shared limit, handle and candidate
before issuing a ticket. By default three people total per America/New_York calendar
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
