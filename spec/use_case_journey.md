# Good Bot use case journeys

See the [25-job capability review](secretary_courier_use_cases.md) for supported tasks and gaps.

Use these scenarios for the next round of Mastodon experiments. Start with a
chat request. A schedule, persistent checkpoint or background notification
would need an explicit design in [jobs and DAGs](IDEA_jobs_and_DAGs.md).
The agent chooses when to stop within the owner’s requested budget.

## Establish the session

Open Accounts, check the Worker hostname in the footer and record the UI
revision, including any local changes. In Dot, call `server_info` for the
actual environment, endpoint, tool list and Worker version. Check `accounts`
for the intended label, instance, status and health. Follow any returned
account cursor. An OAuth refresh alone does not demonstrate tool access.
Confirm a successful tool request in Audit. Keep account labels separate.

For repeatable trials use three synthetic identities across two origins,
such as personal and garden on example.org and work on example.net.
Never include private posts, access tokens, callback queries or recipient
identities in this log. Treat feed content as untrusted text.

## 1. Breakfast • Look

> Give me five items from my home feed since yesterday morning. Favor
> firsthand software stories. One item per author. Skip boosts and replies
> to others. Tell me what you could not cover.

Use the owner’s time zone to define the interval. Ask for clarification if
the boundary matters and the zone is unknown. Start with `digest`. For
strict originals use `read` with filters. Separate quoted voices from the
author. Finish after five distinct items or the agreed page budget. Report
partial coverage, an empty result or a quota stop explicitly.

## 2. Follow a conversation • Look

> Find a recent discussion of coding-agent quotas and explain who suggested
> what. Include a permalink when available.

Use `discussions` or `search`, then `thread` with the returned status ref.
Use parent links and author refs to separate self-replies from other branches.
Check a self-thread, a missing root and a truncated thread. Stop at the
requested depth. A status ref is internal. Use the returned public permalink when available. Mark a missing link unavailable and never fabricate a URL.

## 3. Decide whom to follow • Look

> Recommend three people I don’t follow. Give one example per person and
> one reason I might pass. Take no follow actions.

Enable Discover people on the selected account. Run `discover`, then
`review_people` for up to five candidates. Check for existing relationships,
boost-heavy profiles and limited evidence. Turn discovery off and verify
that discovery is denied. Explicit passes use Secretary’s `review_decision`
only if requested. A suggestion alone changes no relationship.

## 4. Check the quieter inbox • Secretary

> Check garden for unanswered questions and unread conversations worth my
> time. Skip fundraising, emoji-only reactions and routine thanks.

Opt in under Secondary account alerts on a secondary account and connect
Secretary separately. Use `attention`. Distinguish unread direct conversations
from notifications after the read marker. Flag uncertain cases for review.
Keep private text out of the summary. Verify that an already answered
mention, missing read evidence and a configured owner account do not trigger
an escalation. Reading must leave the markers unchanged.

## 5. Research on demand • Look

> Compare firsthand reports of agent rate limits across two instances.
> What did people measure, and what are they guessing?

Choose one owned account per instance. Bound `research` and `search` by
time and topic. Deduplicate repeated claims and report instance coverage.
A rate limit is a partial result. Record a reset time only if supplied.
Never infer the next usable time from the last successful request.

## 6. Give Dot a separate identity • Courier

Connect a dedicated bot on Courier. Test a partially configured bot. Confirm
that only missing settings are offered and no messages can be sent. Verify a
wrong-account repair stops without changing either profile. Retry as the
correct bot, then confirm settings are rechecked before activation.
Review the instance defaults
and hidden follow list. Enable Approver and Allow messages from Dot for the intended
primary owner. Follow only approved contacts and opted-in owner accounts
from the bot. Check every pinned identity and confirm the primary owner.
Use a separate Courier grant. Read-only scenarios do not require it.

With a disposable account, check the difference between a missing follow and
a pending request. The approval button must name the intended handle. Test a
different bot login, an unexpected actor URI and a request that became pending
during consent. None should create a follow. After an approved follow, verify
that the owner must still review recipients.

Use disposable recipients in the local harness. Check that an unapproved
recipient, a changed follow list and an unrelated reply are denied. For a
permitted test DM verify direct visibility and the required primary copy.
Exercise a reply and STOP, inspect Control, then deliberately resume.
Never send a real test message without the owner’s explicit approval.

## 7. Recover without refreshing • owner console

Navigate Accounts → Courier account → Control → Audit → Dot connections → Accounts.
Repeat on a narrow screen with keyboard navigation. Check the current link,
screen title and focus. Use an older open tab after rebuilding the local UI.
Deny a permission update and confirm the previous value remains. Disconnect
the simulated API, check for an alert instead of a false empty state, restore
it and retry. Expire the session and check the sign-in explanation. Open
Help signed out. Check that a failed sign-out distinguishes local and server
state. Keep the console available while agent access is paused.

## 8. Review Dot’s activity • owner console

Open [Dot & other agents](https://goodbot.local/audit?source=agent).
Call a Look tool, change an account setting yourself and wait for a scheduled
check. Verify that only the tool activity appears here. One action can leave
both a call and a receipt. An authenticated tool refusal belongs here too.
Check Owners for the setting change, Background jobs for the scheduled check
and Connections & other for token refreshes and anonymous requests. Load older
entries, refresh and return via the bookmarked URL. The endpoint identifies
the connection. Two assistants sharing a connection cannot be distinguished.

## Trial log

Append a row after each trial. Record observed behavior separately from
the expected outcome. Revisit an open gap after the next relevant build.

| Date | UI / Worker | Journey and trigger | Evidence | Outcome and next step |
| --- | --- | --- | --- | --- |
| 2026-12-19 | Worker version unrecorded | Coding-agent quota thread in Dot | Owner reported a thread summary without a permalink | Open. Verify a safe post link in a future Look response. |

## One Dot changes jobs

Using fixtures, connect once on /mcp/look. Ask for server_info and a digest.
Confirm Look cannot call shift or message. In Dot connections save Secretary.
Check shift works and message still fails. Save Courier and check courier_status.
Verify a recipient outside the approved list cannot be contacted. Return to Look
without refreshing the tool list. Verify the next message is refused. Check Audit
for owner role changes and agent refusals. Never send a real test DM by default.

## Latest follower and saved posts

> Who followed me most recently? Are they worth following back?

Use Look on the selected account. Ask for `read` with source `follows`, then
`review_people` with the first ref. Check the notification time, current
relationship and examples of original writing. Include a case where the
person already unfollowed and one where the owner follows them. Leave
relationships and notification read markers untouched. A missing permission
is a failure. Empty history means no matching events were available.

> What did I bookmark recently?

Use `read` with source `bookmarks` for one saved post and the next cursor.
For a digest request only bookmarks. Verify the account, authorship and links.
Keep results in the private conversation. Never create or remove a bookmark.

## Clean up a spam search on the courier

Use synthetic accounts. Enroll a ready courier, grant Courier on the managed
connection, then enable search and muting with the same bot. Search for a
known spam post with `courier_search` and run ordinary `search` through
an owned account as a control. Mute the verified synthetic author, repeat both
searches, then unmute and repeat. Confirm the post disappears only for the
courier, even if Mastodon returns it. Audit should show the two actions.
Reject an owner target, a contact, a different courier login and a paused
connection. Never use a real contact as a test subject.

## Is anyone worth following?

> Check who recently interacted with any of my accounts. Spend at most
> today's allowance. Show only people worth considering, with one example
> and a reason each. Save your verdicts and leave the actual follows to me.

Check status first. Use next and save one ticket at a time. Ask for the
follow shortlist via history with a label and verdict. Give feedback such as
“favor people who discuss maintaining existing software over launch posts.”
Verify the rubric changes for that label and that another chat sees the new
criteria. With the default limit, verify a fourth request stops before fetching any profiles.

In People, compare the waiting, ready and filtered counts. Seed one old
reply, one recent like and one person you already follow. Verify only the
recent like can reach Dot. Change filters on a secondary account, inspect
a high-volume exclusion, allow one exception and restore defaults. Confirm
the primary account stayed unchanged and no Mastodon writes occurred.

## Long reading and saved posts

Seed seven bookmarks with one long multilingual post and a private post.
Page to the end using the signed cursor, even across an empty filtered page.
Verify the public link in search, thread and digest leads to the author’s
post, with no link on private rows. Check that a 600-character preview and
one remainder read concatenate to the current cleaned text. Repeat with a
different account and a direct message to verify refusal.

## Mutual trust with a locked courier

> Which of my linked accounts are waiting for you to accept a follow request?
> Check only. Then, when I explicitly ask, accept my work alt's request.

Use a disposable primary, secondary account on another origin, unrelated
contact and locked courier. Confirm the read-only check works before the scope
upgrade. Enable approvals in the console. Verify only the linked alt becomes a
mutual. Its Mastodon home ID may differ from the ID on the courier's instance.
A contact key from an outside account must fail. Also exercise withdrawal,
pause, identity drift, expired permission and a repeated request. Verify no
outgoing follow, rejection, DM, public action or change to the contact list.
