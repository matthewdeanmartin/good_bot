# good_bot: Dot's Mastodon secretary, behind a policy facade

**Status:** day-0 spec, 2026-12-07. There's no repo yet and no history: this file is
the current truth. Routines, budgets and memory are in
[routines-and-budgets.md](routines-and-budgets.md). The threat model and release
checks are in [../SECURITY.md](../SECURITY.md). The design-review deck is in
[../slides/index.html](../slides/index.html).

## 1. The problem and the principle

Dot is the owner's OpenAI agent. It runs in the cloud, wakes on its own scheduler
and uses tools and connectors. Its only Mastodon capability today is an RSS bridge.

**Mastodon has no delegated-authority model.** Its security model assumes one person
who trusts themselves. Give Dot a token and Dot *is* the owner for every endpoint
that token covers. So:

> **Dot never logs into Mastodon and never holds a Mastodon token.** Every Mastodon
> operation goes through good_bot's **policy facade**: *Who are you? Oh, you're
> Dot. May Dot do this? No: that reply isn't allowlisted.* Anything not explicitly
> allowed is refused. A well-behaved Dot shouldn't trip these refusals. They exist
> for when it has been prompt-injected.

## 2. What it is

good_bot is a remote MCP server on Cloudflare that lets Dot work the owner's Mastodon
accounts as a **secretary**:

| Job | What it means |
|---|---|
| 🛡️ **Inbox shield** | Triage mentions, replies and DMs across all owned accounts into needs-you / routine / noise / hostile |
| 📰 **Feed digest** | "What you missed" from home timelines, lists and bookmarks |
| 🔭 **Watches and discovery** | Special-interest monitoring (tags, saved searches, key accounts) and finding new accounts worth following, **on Mastodon, through the owned accounts** |
| 🧠 **People memory** | Who's who, VIPs, time-wasters, open promises, bookmarks with notes. Stored in Cloudflare D1. |
| 🔀 **Wrong-account check** | "You posted something personal from the project account. Was that intended?" |
| 🗳️ **Social upkeep** | Dot researches and recommends follow, mute, block, favourite, list and follow-request changes. **The owner approves every one.** |
| 📮 **Courier** | Dot's own locked-down account, which sends private (`direct`) messages to the owner and to allowlisted contacts |

Plus a minimal **Owner UI** (§7) for the things Mastodon has no machinery for.

## 3. What it isn't

* **No public voice.** No public, unlisted or followers-only posts, replies or boosts
  from any account. Public-facing LLM engagement is the separate `activist` project.
* **It never writes as the owner.** The only text good_bot sends is the courier's
  `direct` messages, written by Dot *as Dot*.
* **No autolike.** A favourite means "a human saw this", so it's only ever an
  approved proposal.
* **Not a web researcher.** Searching and monitoring *Mastodon* is in scope. General
  research (web search, reading sites) uses Dot's own tools.
* **Not Dot's other channels.** Phone, email, chat and so on are outside the boundary.
* **It can't wake an agent that hasn't asked.** Dot and Hermes can subscribe to the
  MCP events with a webhook (routines §2). Without a subscription
  only the agent's own scheduler wakes it, and good_bot offers a `next_wake_hint`
  (routines §5).
* **Not a Mastodon client.** The owner uses ordinary clients. The Owner UI isn't
  elk.zone or Phanpy, and it doesn't show timelines.
* **No automatic writes in v1.** Narrow auto-rules (e.g. a 24 h mute) are a future
  feature.

## 4. Accounts

| Kind | How many | Role | Writes good_bot may make |
|---|---|---|---|
| **Owned accounts** | 1–20 supported and tested; more allowed | The owner's own accounts on any instances | **Only owner-approved proposals:** favourite, follow, unfollow, mute, unmute, block, unblock, follow-request decisions, list changes. **Never statuses.** |
| **Courier** (optional, 0 or 1) | n/a | Dot's own account on any instance | `direct` messages to `courier_ok` owned accounts and to allowlisted contacts only |
| **Contacts** | A small allowlist | Accounts Dot may message privately, *as Dot*, grouped into **people** | n/a: they're recipients |

* **Multi-account from day one.** Every table, ref, cursor, grant, budget and tool
  argument carries an owned-account key. One account is just N=1.
* **A merged, labelled view.** Results are tagged by account (`[me]`, `[proj]`). Each
  account has an owner-written **purpose blurb** that drives the wrong-account check
  and gives Dot context.
* **Per-account settings** (set in the Owner UI): label, purpose, whether it is
  the **default** for agents that name none, `approver`
  (whether this account's replies can approve), and `courier_ok`. **`courier_ok=false`
  is a blacklist:** the courier never follows, messages or links to that account,
  which keeps it unlinkable (SECURITY.md §4.4).
* **The owner logs into all owned accounts and the courier with ordinary Mastodon
  clients.** Dot never does.

## 5. The courier (locked down)

The courier is optional. Without it, Dot reaches the owner through its own native
channels, and approvals happen in the Owner UI.

| Setting | Value | Why |
|---|---|---|
| Credentials | The owner holds the password, 2FA and recovery codes. good_bot holds only an app token, encrypted. Dot holds nothing. | Neither the Worker nor Dot can take the account over. |
| Bot flag | on | Honesty |
| Locked | on | No unsolicited followers |
| Discoverable / indexable | off | It shouldn't be findable |
| Hide follows and followers | on | Its social graph would link the owner's accounts |
| Default visibility | Followers only (`private`) or `direct` where available | Stock Mastodon cannot default to direct. Every Courier send and reply explicitly requests and verifies `direct`. |
| Notification policy | Drop everything from accounts it doesn't follow | Strangers can't reach any reader |
| Follows | `courier_ok` owned accounts plus contacts | **Outside contacts are pinned from the follow list.** Verified active owned accounts with DM permission can also receive direct messages without a follow. The owner edits it in Mastodon or authorizes a single missing owned account through a separate browser grant. The stored Courier token cannot change it. |
| Profile text | "Private assistant account operated by an AI agent. Does not answer anyone outside its contacts." | Sets expectations |
| Stored Courier scopes | `read:accounts`, `read:statuses`, `read:notifications`, `read:follows`, `write:statuses`, optional pair `read:search` and `write:mutes`, optional `write:follows` | D34 limits follow approvals. No profile or admin writes. |
| Setup | Save a verified bot identity suspended, then show missing settings | Owner can authorize a temporary browser-only repair with account read and necessary profile or notification writes. Recheck before enabling. |

**Verification:** check the courier on each tick, owner login and before sending. A failed live read blocks the operation and records the stage and failure code. A verified change to the approved outside contacts, courier identity or copy account requires owner review. Adding an eligible verified alt leaves approval valid.

**What the courier reads:** replies to its own DMs. Approver replies are used for
approvals and `stop` (§6) and are never passed to Dot as instructions. **Contacts'
replies reach Dot** as untrusted items in `shift`, the same as anything else Dot
reads across the owned accounts. They can never approve, `stop` or add recipients.
Everything else is ignored.

**Contacts:** handles are pinned to actor URIs and re-resolved before each send. A
moved or renamed contact is held until the owner re-confirms in the Owner UI.
Recipients are always keys, and the Worker builds every mention.

**People, not accounts.** In Mastodon, 1 account ≠ 1 person: the owner alone is
20 accounts. Contacts are grouped into **people** in the Owner UI (one person, many
handles), and the owner's own person includes every owned account. A contact can also
be marked **`self`**: an account of the owner's that isn't connected to good_bot.

**Auto-CC:** if any recipient of a `message` belongs to a person other than the
owner, the Worker adds the owner's **primary** `courier_ok` account as a recipient
(unless one of the owner's accounts is already there). Messages to the owner's own
accounts (owned or `self`) are not copied.

## 6. Proposals and approvals

Every write to an owned account is a proposal:

1. Dot calls `propose(account, action, target, reason)`. The facade validates it
   (the capability is enabled, the target exists, it isn't already done, it's within
   caps) and stores it with a 7-day expiry. A mute or block of someone who hasn't
   authored anything the owner received gets the flag **"not seen in your inbox"**.
2. **Dot decides whether to tell the owner.** If it does, it sends a courier DM
   with `message(..., proposals=[…])`. The Worker renders that as a numbered list.
3. The owner **replies to that DM** from an `approver` account:

   | Reply | Effect |
   |---|---|
   | `approve` | Approves everything listed in *that* DM |
   | `approve 2` / `approve 1 3` | Approves only those items |
   | `reject` | Rejects everything in that DM |
   | `stop` | Pauses all of good_bot (§7) |

   * The reply must be **threaded to a courier DM that the Worker sent** (checked via
     `in_reply_to_id` against D1) and come from a **pinned approver actor**.
   * **A favourite approves nothing.**
   * **Blocks and follow-request accepts are always sent in their own DM, one item
     each**, so a plain `approve` can never sweep them in.
   * Any other reply text is ignored, and matching is case-insensitive.
4. **Or** the owner approves or rejects in the Owner UI queue, which is always available.
5. The cron pass re-validates the proposal (the target hasn't moved or been
   suspended, the action is still allowed and within caps), executes the **stored**
   action and records a receipt. The result shows up in the next `shift`.

## 7. Owner UI (minimal)

**Why it exists:** some owner actions have no Mastodon equivalent (connecting
accounts, capability sets, memory edits, the audit log, resume), and Dot must never
be able to do them.

**Shape:** at first, a small web app the owner runs **on localhost** (`make owner-ui`).
It talks to the Worker's `/owner/*` API on Cloudflare. A hosted version can come
later, once the security checks pass.

**Sign-in: "I'm me, because Mastodon says so"**

1. The UI registers itself on one of the owner's instances and runs **OAuth 2 +
   PKCE** with redirect `http://127.0.0.1:4280/callback` and scope `read:accounts`.
   After step 2 the UI revokes that token.
2. The UI sends that token to `/owner/session`. The Worker calls
   `verify_credentials` on that instance, checks that the actor URI is in
   **`OWNER_ACTORS`**, issues an owner session (365 days maximum, no idle timeout), and
   **discards the Mastodon token**.
   The HTTPS site keeps the session across browser restarts using a Worker-specific
   HttpOnly cookie. Check GET /owner/session before routing on startup.
   Use its verified owner and expiry for the header. On a valid session
   issued under the old 30-day policy, this check upgrades the deadline to
   365 days from issue and the HTTPS proxy synchronizes the cookie. Storage changes signal other tabs
   to check again. When login is needed, request a fresh Mastodon login so a
   courier browser session cannot silently select the wrong account.
   The development server keeps credentials in the current tab.
3. **Bootstrap:** `OWNER_ACTORS` is a Worker secret set with
   `wrangler secret put` (in the Makefile), so the first owner is proven by Cloudflare
   access. After that, more approver actors can be added in the UI.

**What it does**

| Area | Actions |
|---|---|
| Accounts | Connect an account (PKCE in the UI, read scopes only; the token and the app's client credentials go to the Worker, which verifies the app's scopes and stores both encrypted), edit label/purpose/`approver`/`courier_ok` (capabilities need a reconnect), re-verify health, revoke and purge |
| Courier | Connect, drift report, contacts (read-only view of the courier's follows, with pin status), suspend and resume |
| Approvals | The proposal queue: approve, reject, details, history |
| Control | Pause and **resume** (resume is only possible here) |
| Memory | Browse, search and edit People/posts memory. Edits are saved as `owner` provenance and the bot can never overwrite them. Delete and export. |
| Audit | Filter historical events by initiator before paging. Agent activity includes authenticated MCP tool calls, tool refusals and their receipts. Owner actions include approver STOP messages. Scheduled and system jobs are separate. Connection events, anonymous traffic and unclassified records remain visible in Other and All. |
| Quick owner actions | With the owner's *own* signed-in token, directly and unrestricted: unmute, unblock, unfollow, inspect a profile. This is for cleaning up after approvals, not a client. |

## 8. Architecture

```
Dot (OpenAI cloud) ──MCP/HTTPS, OAuth──▶ ┌── good_bot Worker (Hono) ─────────────┐
                                          │ facade: who? may you? do it.          │
Owner UI (localhost) ──/owner API, ──────▶│ cron + Queues: prep pass (no LLM)     │──▶ Mastodon ×N
   session from Mastodon PKCE             │ D1: accounts, cursors, packets,       │
                                          │     memory, watches, proposals, audit │
                                          └───────────────────────────────────────┘
```

* **Stack:** TypeScript, Hono, the MCP SDK (stateless Streamable HTTP at `/mcp`),
  D1, Workers Cron and Queues. Reuse mawkingbird_auth patterns (Wrangler envs,
  binding types, Workers Vitest) and the mawkingbird vault approach to encrypting
  tokens. The **Owner UI is Angular ≥ 22.2 (22.3 at scaffold)**, served locally with `ng serve`, and tested with `ng test` rather than
  bare vitest.
* **Tests:** two or more mastodon_mock origins and at least 3 owned accounts from P0,
  plus a 20-account fixture. `mastomini.local` is a stretch target via
  `wrangler dev` on the LAN.

### Connections

| Role | Tools added |
|---|---|
| **Look** (read only, via owned accounts) | `server_info`, `accounts`, `read`, `thread`, `who`, `search`, `discussions`, `digest`, `discover`, `review_people`, `research`, `sweep` |
| **Secretary** (no direct Mastodon writes) | `server_info`, `shift`, `item`, `attention`, `review_decision`, `follow_review`, `watch` |
| **Courier** | `server_info`, `message`, `contacts`, `courier_status`, `inbox`, `reply`, `courier_search`, `courier_mute`, `courier_follow_requests`, `courier_approve_follow` |

In 0.6 the managed endpoint is `/mcp/look`. Each role includes the previous
row. Discovery always lists every tool so a cached list survives role changes.
`server_info` returns the endpoint name in `connection`, the current `role`
and its `allowed_tools`. See [route cleanup](FIX_ROUTES.md) and the
[release plan](RELEASE_PLAN.md). Other tools in §9 are roadmap items.
See [reader operations](sprints/reader-0.5.md) for limits and examples.

## 9. Tools

Refs are opaque and scoped to (owner, account, instance, kind). Results are compact
text plus structured content, fit the budgets, and fence untrusted text. `sweep` and
`compact` results are text only.

| Tool | Args | Returns |
|---|---|---|
| `accounts(cursor?)` | Optional signed continuation | Owned accounts in label order. Enrollment has no fixed account count. Each response fits the tool budget. |
| `server_info()` | All connections | Environment, endpoint, Worker release, build ID and time, supported protocols, live tool names |
| `read(source, via?, cursor?, replies?, boosts?, since?, until?, verbose?, compact?)` | `home`, `lists`, `list:<name>`, `list:<ref>`, `members:<ref>`, `favourites`, `trending`, `trending_links`, `watches`, `watch:<ref>`, `link:<ref>`, `quotes:<ref>`, `tag:<tag>`, `local`, `account:<ref>`, `bookmarks`, `follows`, `post:<ref>`, `rest:<ref>`, `full:<ref>` | Up to 10 posts with reply and boost filters, up to four bookmarks per page or up to five follow events newest first |
| `thread(ref, via?, mode?, cursor?, since?, until?, verbose?, compact?)` | `conversation` (default) or `self` | Paged, parent-linked posts with focus and owned-account markers |
| `who(ref_or_handle, via?)` | n/a | Profile summary, relationship to each owned account, memory entry, `#nobot` flag |
| `search(q, kind?, via?, author?, since?, until?, cursor?, compact?)` | n/a | Accounts, tags and posts as that instance sees them. Full-text post search covers only what the instance indexes (opted-in posts). |
| `shift(ack?)` | n/a | **Call first.** Per-account counts, top items across accounts, watch hits, `next_wake_hint` |
| `item(ref)` | n/a | Full detail of one item, including full DM text |
| `digest(sources?, via?, since?, until?, cursor?)` | Up to three feeds | Sampled stories clustered by thread, preview URL or tag |
| `sweep(sources?, mode?, via?, since?, until?, exclude_withheld?, cursor?, compact?)` | Up to five feeds. `mix`, `social`, `discussion`, `gems`, `interests` or `top` | A ranked shortlist of up to 50 with reasons and tone. See [sweep](sprints/sweep.md). |
| `discussions(source?, via?, sort?, since?, until?, cursor?)` | recent or participants | Active conversations with status refs and observed counts |
| `review_people(refs, via?, cursor?)` | Account refs | Profiles, relationships and posting samples |
| `research(refs, via?, cursor?)` | Status refs | Excerpts and context grouped by discussion |
| `attention(via, since?, cursor?)` | Opted-in secondary account | Unread DM signals and review-only notification candidates |
| `follow_review(action, via?, ticket?, verdict?, text?, cursor?)` | status, next, save, history, rubric | [Interaction review](sprints/follow-review.md) with an owner-set daily cap across accounts |
| `review_decision(via, ref, action)` | pass, seen or restore | Local receipt |
| `review_my_posts(since?)` | n/a | Wrong-account and tone findings, by account |
| `watch(action, kind?, value?, via?, note?, ref?, cursor?)` | `list`, `add` or `remove`. kind ∈ `tag`, `query`, `account` | Creates, lists or removes watches. Hits arrive in `shift` and in the `watches` source. ≤ 50 watches. |
| `discover(seed, via?, since?, until?, cursor?)` | Feed or thread source | Opt-in candidate suggestions and evidence |
| `memory_find(q?, tier?, kind?, cursor?)` | n/a | Paged People/posts memory rows, with provenance |
| `memory_note(ref, fields)` | n/a | Upsert with `bot` provenance. It never overwrites `owner` values. |
| `propose(account, action, target, reason, duration?)` | see §6 | Proposal ID and whether it's allowed |
| `proposals(state?)` | n/a | Pending, approved, executed, expired, failed |
| `message(to, text, about?, proposals?)` | `to` = `owner:<label>` and/or `contact:<label>` keys | Receipt. A `direct` status with Worker-built mentions (plus the auto-CC), URL- and mention-stripped text, links to `about` refs, and numbered proposals (only when every recipient is the owner) |
| `contacts()` | n/a | Contacts grouped by person (with `self` marked) and `courier_ok` accounts |
| `courier_status()` | n/a | Readiness, pause, search and mute permission, follow approval permission |
| `courier_follow_requests(offset?)` | none | Eligible linked accounts, mutual and pending states, approval key on pending rows only |
| `courier_approve_follow(via,key)` | copied from one pending row | Revalidate and accept on the courier only. Verify the mutual. |

**Memory lives in Cloudflare, not in Dot.** It can grow to tens of thousands of rows,
so D1 is the store of record and every query is paged and bounded. Dot keeps at most
a short VIP list and whatever pointers it finds useful in its own native memory. The
`shift` memory brief means it rarely needs more.

## 10. Decisions

| # | Decision |
|---|---|
| D1 | Single owner. 20+ accounts, multi-account from day one. |
| D2 | **The policy facade:** Dot never holds a Mastodon token. Default-deny. |
| D3 | No public writes from any account. Public engagement belongs to `activist`. |
| D4 | Nothing is ever written as the owner. No autolike. |
| D5 | An optional locked-down courier sends `direct` messages to the owner and allowlisted contacts. Verified owned accounts inherit DM permission when enabled at connection. Outside contacts require confirmed follows. Strangers get nothing. |
| D6 | **Owned accounts are read only.** Proposals were planned (sprint 07) and never built, but their write scopes were requested. Since 0.21 Good Bot asks for none and refuses tokens that have any. Building proposals needs a new decision. |
| D7 | Approval is a reply threaded to the courier DM (`approve`, `approve 2`, `reject`) or the Owner UI. A favourite never approves. Severe actions get a DM of their own. |
| D8 | Superseded by D45. Without a subscribed callback, only the agent's scheduler wakes it, with `next_wake_hint` as advice. |
| D9 | Triage uses no LLM. It runs when a tool needs the inbox, or on the timer in D45. Dot makes the triage judgement. |
| D10 | Dot may read the full text of DMs sent to the owner. |
| D11 | Mastodon search and monitoring (watches, discovery) are in scope. Web research uses Dot's own tools. |
| D12 | Memory lives in D1. Dot keeps only a small VIP list natively. |
| D13 | A minimal Owner UI, run on localhost against the Cloudflare API, with sign-in by Mastodon PKCE checked against `OWNER_ACTORS`. It is not a client. |
| D14 | Threat-model baseline: admins are not malicious, compulsion is out of scope, there's no E2E encryption, and IP/app correlation is a known limit. |
| D15 | `courier_ok=false` is the per-account blacklist. |
| D16 | Instance-agnostic. P1 = inbox shield. |
| D17 | **Good Bot does not talk to strangers.** Only the owner's verified accounts can start a conversation with the agent. An approved contact's answer to a message they received reaches it as untrusted content. Everything else is ignored. |
| D47 | The agent's text is sent as written or refused with a reason. Never edit it. Links and mentions are refused. |
| D48 | Messages to the owner are not rationed, apart from a limit of 60 an hour that only a loop would reach. The caps of 5 an hour and 20 a day common in bot rules are about public posts, and the courier makes none. |
| D18 | Contacts are grouped into people. A contact can be `self`. The owner is auto-CC'd on any message that goes to someone who isn't the owner. |
| D19 | Check Courier at every tick, owner login and before sends. Recheck temporary failures automatically. Compare outside contacts and the primary identity against the saved approval. A confirmed change requires owner review. |
| D22 | The correspondence release uses the local HTTPS UI at https://goodbot.local. The dev server also supports the original loopback address. |
| D23 | Initial Courier supports one explicit target plus mandatory owner copies. Only enrolled accounts count as self. Use `inbox` and `reply(ref,text,request)` for direct replies, and `message(to,text,request)` for new messages. Rich links, person grouping and proposal attachments are future work. |
| D20 | The Owner UI uses Angular ≥ 22.2. |
| D21 | **Supported servers: Mastodon 4.x and 5.x.** Connecting an account needs 4.3+, because only 4.3+ reports an app's scopes, and a token whose scopes can't be checked is refused (`scopes_unverifiable`). |
| D25 | Read-only digest and discovery run on Look. Secondary inbox checks and explicit review decisions require Secretary. Neither enables autonomous delivery. |
| D26 | The owner sets a cumulative role per active /mcp/look grant. All start at Look. Refresh preserves the role. Check at dispatch, deny excess access with role_required, and audit changes. Legacy Secretary and Courier audiences keep their original fixed tools. |
| D27 | Look may read live follow notifications with read:notifications, restricted to follow events on the selected account. No pending requests, inbox content or marker updates. Check current relationships via review_people before advising on a follow-back. |
| D28 | On the managed endpoint only, an owner may authorize search and mutes for the same dedicated courier. Require Courier, approved pins and active controls. Only the courier may mute or unmute. Protect self, owners, linked accounts and approved contacts. Filter muted authors on courier searches. |
| D29 | A continuation cursor always implies truncated=true. A bounded sample may be truncated even without a continuation. |
| D30 | Capture interaction metadata before reaction rollup only for discovery-enabled owned accounts. Secretary and Courier may review, save decisions and refine private criteria. Default to three candidates a day. No follow, notification write or automatic model call. |
| D31 | Run bounded deterministic screening before issuing reviews. Only the owner may configure defaults, per-account filters, exceptions and the shared daily cap. See [screening](sprints/follow-review.md). |
| D32 | Include validated public permalinks. Preview 600 Unicode characters and allow explicit single-post expansion with read. Bookmark continuation uses the server's bookmark cursor and coverage.has_more. See [Look](sprints/sprint03.md). |
| D33 | [Personal installations](../SELF_HOSTING.md) use isolated Cloudflare resources, a local console and a private list of exact public OAuth client ID and HTTPS callback pairs. All clients on one installation share the same owner boundary. See [future hosting](epic_hosted_service.md). |
| D34 | [Courier trust](secretary_courier_use_cases.md) on /mcp/look requires the Courier role, a ready, unpaused courier and confirmed active linked accounts with courier_ok. Read only their incoming status. Accept one pending request after explicit owner instruction and separate write:follows opt-in. Reject outside recipients, stale pins, missing request evidence and identity drift. Never initiate follows or alter messaging eligibility. The legacy audience is unchanged. |
| D35 | [Sweep](sprints/sweep.md) ranks a bounded sample on Look with fixed rules and no model (D9). At most 30 Mastodon requests, usually far fewer. Never enumerate followers. Angry posts are labelled and moved after page one, not hidden. |
| D36 | Mastodon returns posts matching a `hide` filter and leaves hiding to the client. Good Bot applies each account's own filters, in the contexts the owner chose, wherever it shows posts. Feeds withhold text behind a `warn` filter or content warning. Opening one post by ref shows it. |
| D37 | `read:favourites` is requested with the other read scopes but optional, so accounts connected earlier keep working. Reconnect replaces a token in place for the same Mastodon account ID and keeps its history. Another identity is refused. |
| D38 | Trending is read separately and never feeds `sweep` or `digest`. Mastodon's follow suggestions and familiar followers are not used. Per-post extras require `verbose`, because tokens cost the owner money. |
| D39 | [Watches](sprints/sprint10.md) are one Secretary tool, because three would cost too many catalogue tokens. They run inside the inbox poll and its rate budgets. Hits keep a short excerpt for `shift`, but reading them back fetches the live post. Look may read hits as a source and cannot change watches. |
| D40 | [Compact](sprints/compact.md) is opt-in on `read`, `thread`, `search` and `sweep`. It sends one text copy and removes named repetition from rows. `sweep` always had one copy, so it saves less. Clients differ on which copies reach the model, and text alone reaches it in each one tested. Defaults are unchanged. |
| D41 | [Daily reading](sprints/reading.md) adds `my_posts` and `catch_up` to Look's `read`. Share collection across grants. Acknowledge only processed pages on the reading grant. Use 90 days of reciprocal reply metadata and batch mutual checks. |
| D42 | Thread watches store an on-demand baseline per connection. Updates compare reply IDs across visible branches and acknowledge only delivered rows. Watched threads can be listed or removed. |
| D43 | The owner opts each account into a 30-day history of up to 200 returned post references per connection. Searches rehydrate live posts, check filters, and show the account and last surfaced time. Disabling history clears it. |
| D44 | Courier status reports the current blocker, recovery action and last successful check. A DM to a verified owned recipient may attach one revalidated public Mastodon status ref. |
| D46 | **Web Push is a doorbell.** Mastodon's payload holds the account's access token, so Good Bot registers a public key and discards the private one. Nobody can read it. A ring signed by that server makes Good Bot fetch the account's news. `push` is requested with the read scopes but optional. Agents choose `courier.reply`, `dm.received` or `inbox.updated`, and turn polling on with `poll: true` if the owner allows it. See [routines §2](routines-and-budgets.md). |
| D45 | **No callback, no timed polling.** An agent subscribes to an event on /mcp/look with MCP Events webhooks, the contract Dot (ChatGPT) and Hermes share. Only then may cron poll Mastodon, if the owner and agent want it (D46), and only from 8 am to 11 pm in the owner's time zone (US Eastern by default, set in the Owner UI). Otherwise `shift`, `attention` and `follow_review` fetch when called. See [routines §2](routines-and-budgets.md). |
| D49 | Serve MCP 2026-07-28 and every earlier version from one address, with SDK v2 (`@modelcontextprotocol/server`). Answer in JSON only. No `listChanged` and no `subscriptions/listen`, because an open stream would keep the Worker running. |
| D24 | MCP initialization and static tool lists are public. Every tool requires an OAuth grant for its own endpoint. Audit distinguishes anonymous discovery from authenticated calls. |

## 11. Phasing

| Phase | Ships | Exit check |
|---|---|---|
| **P0 Chassis** | Worker, MCP OAuth, Owner UI sign-in and account connect, Look, formatter, refs, encrypted tokens, mocks (2+ origins, 3+ accounts) | A real Dot reads a thread through two accounts on two instances. Zero writes. |
| **P1 Shield** | Cron prep, `shift`, `item`, buckets, courier with drift check, `message` to owner, pause/resume | Injection produces triage rows only. 20 accounts fit the budget. `stop` pauses. |
| **P2 Upkeep + memory** | Proposals, reply approvals, the UI queue, execution, memory and memory brief, contacts | Every forged approval is a no-op. |
| **P3 Watch + digest** | `watch`, `digest`, `review_my_posts`, bookmark import | Watches replace manual tag-checking. |
| **P4 Discovery** | `discover` | Owner opt-in |
| **Future** | Narrow auto-rules, a hosted Owner UI | Learned from months of approvals |

## 12. Roadmap

See [ROADMAP.md](ROADMAP.md) and the sprint files in [sprints/](sprints/).
