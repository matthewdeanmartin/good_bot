# 25 jobs for a personal Mastodon secretary

This is a capability review of Good Bot 0.15.2 against the tools exposed on
/mcp/look. It describes what a connected agent can do when asked. It does
not imply that a particular agent has run every example. Check server_info
for the live role and allowed_tools. Each role includes the previous one.
Optional account permissions still apply.

**Yes** means a chat can complete the task with existing tools and the agent's
judgment. **Partial** means it can do some of the work, with the missing step
identified below. **Gap** means an essential operation is missing.
The examples require no public engagement, unsolicited messages or writing
in the owner's voice.

## Reading and research

| # | What I would ask | Support | How it works or where it stops |
|---|---|---|---|
| 1 | What did I miss overnight? Give me five original posts, one per author. | Yes | Look · sweep ranks a varied shortlist and digest groups stories. Use read with boosts=exclude and replies=none for strict originals. Ask for a bounded time window. |
| 2 | Which discussions drew several people in, even if the first post is old? | Yes | Look · sweep with mode=discussion, or discussions sorted by participants, then thread on a representative post. Results cover the sampled feed. |
| 3 | Reassemble this person's long self-thread and mark any missing parts. | Yes | Look · thread with mode=self, parent refs and cursors. Gaps remain visible if a server lacks posts. |
| 4 | Give me three bookmarks worth reopening this weekend. | Yes | Look · read bookmarks until the agreed page limit or no more cursor. Expand only promising posts with rest:ref. |
| 5 | Compare what two instances say about the same topic. | Yes | Look · search and research separately under each label. Deduplicate public permalinks. Index coverage can differ. |
| 6 | Surface interesting posts from people I already trust. | Yes | Look · sweep with mode=social favours people the owner replies to, people who write to the owner, mutuals and posts several friends shared. |
| 7 | Which saved posts have I already read in previous chats? | Partial | Search opted-in reading history for keywords. Results carry the account and the time the post was surfaced. There is no reviewed-bookmark filter. |

## People and trust

| # | What I would ask | Support | How it works or where it stops |
|---|---|---|---|
| 8 | Who followed me most recently and do I already follow them? | Yes | Look · read follows, then who or review_people. This uses available notifications and verifies the current relationship. |
| 9 | Have I already followed or requested this person on a different alt? | Yes | Look · who returns relationships by label including requested and requested_by. Check for unknown or omitted accounts before concluding no. |
| 10 | Who in this discussion is worth reading regularly? | Yes | Look · discover with thread:ref and review_people on the chosen account. Discovery requires opt-in. |
| 11 | Spend today's three reviews on promising recent interactions. | Yes | Secretary · follow_review status then next within the shared budget. Automatic screening excludes stale interactions, follows and other disqualifiers. The owner decides whom to follow. |
| 12 | Remind me why I passed on that account last month. | Yes | Secretary · follow_review history pages contain saved verdicts and reasons, provided the decision was recorded. |
| 13 | Prefer original technical posts and discount accounts that flood my feed. | Yes | Secretary · follow_review rubric stores the owner's criteria. The agent applies them to samples. The owner adjusts mechanical limits in People. |
| 14 | Which of my approved alts still have a request pending with my courier? | Yes | Courier · courier_follow_requests returns pending and mutual per eligible label. No general list of strangers is fetched. |
| 15 | Accept the pending request from my work alt so my client shows a mutual. | Yes | Courier · enable approvals once. Use courier_approve_follow with the exact pending row's via and key. The courier must already follow that alt. No other account is changed. |

## Inbox and memory

| # | What I would ask | Support | How it works or where it stops |
|---|---|---|---|
| 16 | Triage my accounts and tell me where I need to look first. | Yes | Secretary · shift summarizes collected items and counts by account. Use item for details and acknowledge only delivered packets. |
| 17 | On my secondary account, surface unanswered questions and skip routine thanks and fundraisers. | Partial | Secretary · attention uses content heuristics, notification markers and a limited sample of unread conversations. A marker cannot prove a particular mention went unread. Check coverage.scanned. |
| 18 | Remember that I dealt with this alert without marking anything read in Mastodon. | Yes | Secretary · review_decision seen or restore changes Good Bot's own attention state. |
| 19 | Watch one discussion for a new answer and tell me only what changed. | Yes | Look · watch the thread once, then request updates. Good Bot remembers the replies already shown on this connection, across branches visible to the instance. Checks run on demand. |
| 20 | Remind me Friday if I still owe somebody an answer. | Gap | No due-date queue or scheduler in Good Bot. A host agent can schedule a separate check if it supports that feature. |
| 21 | Tell me if a normally busy linked account has quietly stopped syncing. | Partial | Look · accounts gives current health. No historical baseline, per-source freshness report or independent stall alert through MCP. |

## Private delivery and maintenance

| # | What I would ask | Support | How it works or where it stops |
|---|---|---|---|
| 22 | Send me a short private heads-up from the courier about an urgent item. | Yes | Courier · check courier_status and contacts, then message the approved owner with a stable request ID when explicitly asked. Only the courier sends. Server admins can read DMs. |
| 23 | Did I reply to the courier's last note? | Partial | Courier · inbox shows recent qualifying threaded replies to tracked deliveries. It is a bounded window, with no complete delivery history or read receipts. |
| 24 | Search as the courier, mute a confirmed spammer, then rerun the search. | Yes | Courier · courier_search, courier_mute, then the same query. Optional moderation permission is required. Undo with muted=false. Personal accounts stay untouched. |
| 25 | DM me a clickable link to the best public post in today's paper. | Yes | Courier · pass the public post ref in the message's `about` field. The Worker checks the post and its canonical link before sending to a verified owned recipient. |

## Implemented since this review

Thread baselines and updates, per-account opt-in surfaced-post search, courier
recovery diagnostics and public status-ref links in DMs to the owner are now
available. A thread check is on demand. Searchable history covers only posts
returned after opt-in. See the [reader guide](../.agents/skills/good-bot-reader/SKILL.md).

## Next investments

1. **Mutuals in context.** Batch relationship lookups by instance, label each original
   author and booster separately, and include existing alt relationships in review
   packets. Preserve unknown states and per-account privacy. Rank locally before
   spending the model's budget. A mutual is context, never authority to act.
2. **Snoozed posts and reminders.** Let the owner set a due date and find posts
   whose snooze has expired. See [jobs and DAGs](IDEA_jobs_and_DAGs.md).
3. **Coverage and freshness.** Distinguish no activity from incomplete polling.
   Show the last successful scan by source and the next retry time before adding
   escalation rules.

Public posting, autonomous following, liking, boosting and approving strangers
remain deliberately outside the product. A reply from someone else never
authorizes delivery or a change of permissions.
