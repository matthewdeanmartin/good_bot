# Changelog
All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]
### Added
- Sprint 01 scaffold: a Cloudflare Worker (Hono, D1, `/health` with a schema-version check, production and staging environments).
- Owner UI shell on Angular 22.3, served on localhost only.
- Test harness: multi-origin `mastodon_mock` fixtures (base: 3 owned accounts on 2 origins; scale: 20 owned accounts on 3 origins) and an injection corpus covering every untrusted field in SECURITY.md §5.1.
- Makefile with a target for every command, and the `make check` quality gate.
- GitHub Actions: CI (check, audit, integration), workflow lint, `actions.lock`, Dependabot.
- Changelog validation with kaclm (make changelog-check), run in make check and CI.
- Owner sign-in: the Owner UI signs in with a Mastodon account (OAuth + PKCE); only handles in OWNER_ACTORS or enrolled approver accounts get an owner session.
- Connect, edit, re-verify, revoke and remove owned accounts from the Owner UI; each account's token holds exactly the scopes of the capabilities chosen for it.
- make dev writes local dev secrets (worker/.dev.vars) so the Owner UI works against the mock servers out of the box.
- Connect a read-only Mastodon MCP client with owner-approved OAuth, browse accounts and threads, and revoke its connection in the Owner UI.
- Prepare the inbox every 15 minutes across owned Mastodon accounts, with read-only polling, triage, backlog tracking and instance backoff.
- Add Secretary shift packets, resumable inbox detail, and recent activity in the owner Audit page.
- Send and reply to direct messages through a pinned, owner-controlled courier with emergency pause and local HTTPS administration.
- Read Cloudflare deployment help at /help without signing in, with separate staging and production commands.
- Add contributor and Mastodon reader skills and serve the reader through Look MCP discovery.
- Filter Mastodon boosts and replies, see post timestamps and parent links, and page through conversations or connected self-threads in Look.
- Report the running version and Cloudflare build in Look version, accounts and the health endpoint.
- Add server_info on all MCP connections, grouped discussions, morning digests, account discovery and review, batch research, time filters and opt-in secondary inbox triage in Good Bot 0.5.0.
- Explain all four account permissions with accessible info buttons on the Accounts page.
- Name missing and pending Courier account follows and let the owner authorize a single verified follow from the admin site.
- Filter Audit by agent activity, owners, background jobs or connection traffic and load older matching events.
- Manage Look, Secretary and Courier roles on one Dot connection and check effective permissions with server_info in Good Bot 0.6.0.
- Read newest follow notifications through Look, review potential follow-backs, and find saved posts with bookmarks in Good Bot 0.7.0.
- Enable opt-in courier-only search, mute and unmute for spam in Good Bot 0.8.0. Pages with a cursor now always report truncated.
- Review up to three people per day across opted-in accounts, with private verdicts, reasons and an editable rubric in Good Bot 0.9.0.
- Screen recent interactions before Dot reviews them, with owner filters, exceptions and a shared daily budget in People.
- Link public posts, page through saved posts with an explicit continuation flag and expand long previews on demand.
- Personal Cloudflare setup with multiple OAuth clients, a portable local console and a standalone product site with fictional demos and agent guides.
- Courier can check mutuals and, with separate approval, accept pending follow requests from confirmed linked accounts. Relationship tools now show both request directions.
- Find worthwhile posts with sweep, a ranked and varied shortlist from up to five feeds with reasons, tone hints and stable pages, in Good Bot 0.14.0.
- List the readable Mastodon lists on every account and read them by reference.
- Sweep reports coverage for each source, when a boost reached the feed and each post's visibility, in Good Bot 0.14.2.
- Read trending posts and links, who is discussing a link, quotes of a post, favourites and list members in Good Bot 0.15.0.
- Reconnect a Mastodon account in place, keeping its settings, inbox and reviews.
- Ask for counts, link previews, edit times and poll votes with verbose.
- Leave withheld posts out of a sweep with exclude_withheld, and preview 250 characters in any script, in Good Bot 0.15.1.
- Watch hashtags, searches and accounts hourly, with new posts in each shift and as a source for the morning paper, in Good Bot 0.16.0.
- Read, thread and search with compact for shorter rows in a single copy, keeping warnings, coverage and links, in Good Bot 0.17.0.
- Shorter sweep rows with compact, keeping the same posts, order and warnings, in Good Bot 0.17.1.
- Read new posts across your accounts and catch up with mutuals you exchange replies with. Good Bot remembers acknowledged pages for each MCP connection.
- Track new replies in watched threads, find previously surfaced posts, diagnose courier failures and DM verified public post links to owned accounts.
- Wake Dot or Hermes with the inbox.updated MCP event, and manage callbacks, time zone and hours on the new Polling page, in Good Bot 0.18.0.
- Wake an agent within seconds when someone answers its message, with the courier.reply event and Mastodon push. Only the courier has to be reconnected, in Good Bot 0.19.0.
- Let agents choose between courier.reply, dm.received and inbox.updated, and let the owner allow timed polling never, on request or always.
- Show spam signs and good signs for people in follow_review, review_people and new followers, such as a default avatar, links to one site or real conversation, in Good Bot 0.20.0.
- Change an account's label and purpose on the Accounts page without reconnecting it.
- Start a conversation with your agent from any of your own accounts. Strangers are still ignored.
- Choose a default account. It was whichever label came first in the alphabet.
- Support MCP 2026-07-28 next to the earlier versions. Current clients no longer fail once before every connection.

### Security
- Mastodon tokens and client secrets are encrypted at rest with per-secret keys; a database export alone reveals none of them.
- Connecting an account is refused when the instance cannot report the token's scopes (Mastodon 4.3+ is needed to connect accounts); good_bot never stores a token it cannot check.
- The Worker enforces its 256 KiB Mastodon response limit while receiving data and cancels oversized responses.

### Fixed
- The Worker no longer fails to start under wrangler dev (the entry module exported non-handler values).
- Retry oversized Mastodon poll pages and report stream-specific failures in account health and owner audit.
- Let Look page through every linked Mastodon account even when the list exceeds one response.
- Explain why Connect is disabled on the Accounts page and show the account label rules.
- Connect a dedicated Courier in suspended setup mode, review and repair missing Mastodon settings with temporary access, and keep all sends direct.
- Restore the verified Good Bot owner across restarts, upgrade live 30-day sessions and ask for the right Mastodon login.
- Apply each account's Mastodon filters. Good Bot previously showed posts the owner had chosen to hide.
- Keep a filter warning that matched only the boost when showing the original in sweeps, digests and discovery.
- Stop rejecting people for replying to others, and stop accepting link feeds that never talk to anyone, when suggesting people to follow.
- Send the agent's messages exactly as written. Words with a colon, slash or ampersand were silently deleted. Links and mentions are now refused with a reason.
- Show private messages in full instead of the first 300 bytes, and mark the ones already answered.
- Accept people with dots and hyphens in their username.
- Delete audit entries after 90 days and unread notification text after 30, and reset the daily review limit at midnight in the owner's time zone.

### Changed
- Remember HTTPS owner sessions across tabs and browser restarts for up to 30 days, with a seven-day idle timeout.
- Discover MCP tools before connecting, with OAuth challenges for every protected call and discovery activity in Audit.
- Keep integration tests local while GitHub Actions runs checks, audits and workflow verification.
- Rebuild the Angular owner console with USWDS, responsive permissions, separate Courier and Control pages, visible recovery messages, build identity and a local Storybook.
- Explain Courier account setup, show who can receive copies and hide the empty account selector.
- Keep new owner logins for 365 days without an inactivity timeout. Dot authorization stays separate.
- Remember polling batch sizes per account and stream, start at 10 items, and show successful smaller retries in Audit.
- Moved public Help into the owner console menu and aligned the setup guide with other tabs. Publish the standalone product site through GitHub Pages when its inputs change.
- Digest and discussions keep one saved order across pages, and a digest no longer merges every post that shares a hashtag.
- Feeds, searches and digests show a content warning without the text behind it. Open the post to read it.
- Social sweeps favour the people the owner replies to, in Good Bot 0.14.1.
- Sweeps learn from favourites on accounts connected or reconnected from this version, count quotes and fetch busy feeds faster.
- Save the references of a page together and overlap independent checks for faster reads and sweeps, with timings behind a DEBUG setting, in Good Bot 0.15.2.
- Show help, permissions, and examples inline. Allow verified opt-in alts to receive courier DMs and record why checks fail or approval changes.
- Stop polling Mastodon on a timer unless an agent has subscribed to be woken, and then only from 8 am to 11 pm in the owner's time zone. Inbox tools fetch new notifications when called.
- Explain shift packets to agents, and leave unhandled items older than 14 days out of them.
- Show the best example of a person's own writing first, label every example, and report link-only posts as link_only instead of links.
- Say that the optional write permissions offered when connecting an account are not used by any feature yet.
- Stop limiting conversations with the owner to 5 messages an hour and 20 a day.

### Removed
- Write permissions on owned accounts. No feature used them. Reconnect each account to drop them from existing tokens.
- The version tool and the build in accounts. Use server_info.
