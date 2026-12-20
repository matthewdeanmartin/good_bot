# Good Bot use case journeys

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
requested depth. A status ref is internal. The current thread output lacks
a permalink. Mark the link unavailable and never fabricate a URL. Keep this
case open until a safe link can be followed back to the intended post.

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

Connect a dedicated locked bot on Courier. Review the instance defaults
and hidden follow list. Enable Approver and Courier may DM for the intended
primary owner. Follow only approved contacts and opted-in owner accounts
from the bot. Check every pinned identity and confirm the primary owner.
Use a separate Courier grant. Read-only scenarios do not require it.

Use disposable recipients in the local harness. Check that an unapproved
recipient, a changed follow list and an unrelated reply are denied. For a
permitted test DM verify direct visibility and the required primary copy.
Exercise a reply and STOP, inspect Control, then deliberately resume.
Never send a real test message without the owner’s explicit approval.

## 7. Recover without refreshing • owner console

Navigate Accounts → Courier → Control → Audit → Dot connections → Accounts.
Repeat on a narrow screen with keyboard navigation. Check the current link,
screen title and focus. Use an older open tab after rebuilding the local UI.
Deny a permission update and confirm the previous value remains. Disconnect
the simulated API, check for an alert instead of a false empty state, restore
it and retry. Expire the session and check the sign-in explanation. Open
Help signed out. Check that a failed sign-out distinguishes local and server
state. Keep the console available while agent access is paused.

## Trial log

Append a row after each trial. Record observed behavior separately from
the expected outcome. Revisit an open gap after the next relevant build.

| Date | UI / Worker | Journey and trigger | Evidence | Outcome and next step |
| --- | --- | --- | --- | --- |
| 2026-12-19 | Worker version unrecorded | Coding-agent quota thread in Dot | Owner reported a thread summary without a permalink | Open. Verify a safe post link in a future Look response. |
