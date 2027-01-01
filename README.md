# good_bot

Good bot is a MCP server for your Mastodon accounts. Good bot does not have the machinery to write public messages, talk to stranger or reply to strangers. It can only send you private DMs. It can do many other useful tasks.

Good bot does not contribute to the dead internet. Good bot doesn't need to know if you are pro AI or anti AI because good bot is incapable of talking to you. Unless you install good bot on your OpenAI Dot account or other similar MCP capable agent.

## Links

[Self-host Good Bot](SELF_HOSTING.md) · [Product site](https://matthewdeanmartin.github.io/good_bot/) · [Edit the site](web/README.md) · [MIT license](LICENSE) · [Example workflows](spec/use_case_journey.md) · [25 secretary and courier jobs](spec/secretary_courier_use_cases.md)

Dot's Mastodon secretary, behind a policy facade. Dot (the owner's OpenAI agent)
never holds a Mastodon token: every call goes through good_bot, which asks *who
are you, may you, and then I'll do it for you*.

- **Spec:** [spec/README.md](spec/README.md) · [routines and budgets](spec/routines-and-budgets.md)
- **Security:** [SECURITY.md](SECURITY.md)
- **Plan:** [spec/ROADMAP.md](spec/ROADMAP.md) and [spec/sprints/](spec/sprints/)
- **Design-review deck:** [slides/index.html](slides/index.html)

## Local owner sign-in

On [goodbot.local](https://goodbot.local), select your owner account when
Mastodon asks you to sign in. The courier account has a separate job.
The site checks the existing cookie first, even on a bookmarked sign-in page.
That cookie lasts up to 365 days without an idle timeout. Use the same browser
profile, hostname and Worker. Clearing cookies or using a private window
can require a new login. If verification fails, retry the check before signing in.


## Local HTTPS admin

Open [Cloudflare deployment help](https://goodbot.local/help) before or after
sign-in. The guide shows the current API origin and commands for each environment.

The Owner UI runs at https://goodbot.local on 127.0.0.2 so another loopback
site can keep 127.0.0.1:443. The Worker also runs locally until you choose
a remote origin.

1. In an administrator Git Bash on Windows, run `make site-host` once.
   This appends the loopback mapping only if the name is unused. Without
   this mapping, https://127.0.0.2 works for local administration. The MCP
   authorization redirect still needs the named origin.
2. With the local mkcert CA trusted, run `make site-cert` and `make site-build`.
   Run `make site` to serve the build. Rebuild after UI changes.
3. Run `make dev-vars` and set `OWNER_ACTORS` in the ignored
   `worker/.dev.vars` to your own handle (user@instance). The generated
   default is a mock identity. Never use the mock identity with real credentials.
   Keep the generated key private. Set `MCP_REDIRECT_URI` to the exact
   callback of the intended MCP client.
4. In another terminal run `make site-api`. Sign in, connect your accounts
   with optional permissions off, then set **Allow messages from Dot** and **Approver**
   for the primary owner. Local data stays in the local Worker database.
   Cloudflare has a separate database and requires separate enrollment.

The HTTPS site remembers your owner login across tabs and restarts for up to
365 days, even after inactivity. Sign out on shared browsers. The
development server (`make owner-ui`) still uses per-tab sessions. A change to
Worker session lifetimes applies to new logins after Worker deployment.
The HTTPS build lives in `.run/owner-ui`, separate from test builds.

### Angular design system

Run `make storybook` and visit http://127.0.0.1:6006 for isolated components
with synthetic accounts. `make storybook-build` generates the static catalogue
in `owner-ui/storybook-static`. Both commands and the console share the
USWDS modules selected in `owner-ui/src/theme.scss`. Rerun `make theme`
after Sass edits during development. The footer shows the UI's Git revision
at build time and whether the UI working tree had local changes.

See [the four design sprints](spec/sprints/owner-design.md) and
[ongoing Mastodon journeys](spec/use_case_journey.md).

## Private correspondence

The **Courier account** is Dot’s own Mastodon account. To start with just yourself:

1. On **Courier account**, connect Dot’s account and review any settings Good Bot
   asks you to change. You can change them in Mastodon or authorize a one-time
   repair. Connecting alone does not enable sending.
2. On **Accounts**, enable **Approver** and **Allow messages from Dot** on your
   own trusted account. Approver also gives that account admin access.
3. On **Courier account**, select **Authorize Dot to follow** next to your
   account and sign in as Dot. You can also follow your account manually on
   Mastodon. If a follow request is pending, sign in as the receiving account
   and accept Dot’s request. You do not need to follow Dot back.
   Return to **Courier account** and select **Check again**.
4. Review everyone listed before allowing Dot to send messages. Dot can only
   message your verified accounts with **Allow messages from Dot** enabled, plus approved outside contacts it follows. New accounts have a checkbox at connection time. You can turn it off then or later. Your other alts need no follow or repeat approval. When Dot messages someone outside
   your accounts, your chosen inbox is included in the same conversation and
   the recipient can see that address. Outside contact or copy account changes require another review. A failed Mastodon check blocks that attempt and appears in Audit with its cause.

Under **Dot connections**, save **Courier** on your existing `/mcp/look` connection. Use `contacts`
for recipient keys and `inbox` for recent reply refs. Call
`message({to, text, request})` or `reply({ref, text, request})` with a new
12–80 character request ID (letters, digits, underscores and hyphens).
Reuse the ID on retries. An uncertain result stays reserved. Check the
courier's sent posts before considering a new request.

To send a public post to your own phone, ask Dot to DM the post to one of
your accounts. Dot passes its status ref as `about` with the recipient and request
ID. Good Bot verifies the link at send time. For delivery problems, ask Dot why
the courier cannot send and when its last successful check happened.

Ask Dot to watch a thread, then ask what changed. It remembers which replies
you have seen on that connection. To find posts Dot showed you across chats,
enable **Remember surfaced posts** for the accounts you want under Accounts.
Ask for a few keywords and an optional account or date range.

Each direct message targets one approved account. Messages to contacts also
copy the primary owner. Mentions and links in supplied text are filtered.
A threaded `stop` from an approver pauses activity. Resume in Control.
Disconnect removes the stored bot token. Also revoke its app in Mastodon.

### Make your accounts mutuals with the courier

From your personal account or an alt, request to follow the locked courier.
Use an active linked account with **Allow messages from Dot** enabled that
the courier already follows. Confirm the recipient list in the console.
For unrelated accounts, manage requests directly in Mastodon.

1. Ask Dot to check `courier_follow_requests`. This works with the original
   courier token. It returns only eligible linked accounts. Null pending means
   Mastodon did not confirm the request state.
2. To allow acceptance, open **Courier account → Enable follow approvals**.
   Sign in as the same courier. Mastodon calls this permission `write:follows`.
   The button changes the stored permission and preserves optional moderation.
   It makes no decisions. No personal account needs new permissions.
3. Ask Dot to accept one named pending request. It copies that row's `via`
   label and `key` into `courier_approve_follow` and checks for a mutual.
   If the result is uncertain, check again before retrying. The Worker never
   initiates follows, rejects requests or accepts outside contacts.
4. To stop this access, revoke the courier grant in Dot connections or disconnect
   the courier and revoke its authorized app in Mastodon. For a stale tool list,
   refresh the MCP connector and check `server_info`.

Courier currently supports up to 30 follows, and reads the latest 40 mention
notifications. Use the UI pause for immediate shutdown. A stop outside that
window may be missed. Direct messages are visible to server administrators.
Real-instance behavior and agent interoperability still need qualification.

## Layout

| Path | What |
|---|---|
| `worker/` | Cloudflare Worker with Hono, D1, the owner API and one role-managed MCP connection plus legacy endpoints |
| `owner-ui/` | Owner UI: Angular 22, served on localhost only |
| `harness/` | Multi-origin `mastodon_mock` fixtures (base: 3 owned accounts on 2 origins; scale: 20 on 3) and the injection corpus |
| `.github/` | CI (`ci.yml`), workflow lint (`workflow-lint.yml`), product site (`pages.yml`) and `actions.lock` |

## Quick start

Needs Node 26, npm 12, [uv](https://docs.astral.sh/uv/) (for the mock servers and zizmor), Go (for actionlint), and GNU make under Git Bash.

```bash
make install           # npm ci in every package
make check             # every gate CI runs
make test-integration  # harness against real mastodon_mock servers
make help              # everything else
```

## Local inbox polling

With the mock servers, local Worker and enrolled accounts running, `make poll-local`
runs the scheduled handler. It queues one inbox poll per active account, but only
with a subscribed callback and within polling hours. Calling `shift` always fetches. Each consumer reads notifications and
conversations and saves triage results in local D1. The Accounts page and the
Look `accounts` tool show polling health. `make test-integration` exercises this
path with disposable accounts on two local instances.

## Waking your agent

An agent can ask to be woken when something happens. Nothing runs in the background
until one does. Dot (in ChatGPT) and Hermes can both subscribe, using MCP Events
webhooks, and stop again when they no longer need it.

| Event | Wakes the agent when | Role |
| --- | --- | --- |
| `courier.reply` | someone answers a message it sent, usually you | Courier |
| `dm.received` | a private message reaches one of your accounts | Secretary |
| `inbox.updated` | that, a question, a follow request or a watch hit | Secretary |

To have a conversation with Dot over Mastodon:

1. In the owner console, open **Courier account** and choose **Enable instant replies**.
   Sign in as the courier. Your own accounts don’t need this.
2. Refresh the plugin’s tools in ChatGPT. Then ask Dot: “Subscribe to Good Bot’s
   courier.reply event. When it arrives, call inbox and answer.”
3. Open **Alerts** to check the state and send a test.

Mastodon then tells Good Bot the moment something arrives, so nothing is polled. To
get this for your own accounts as well, choose **Reconnect** on each one.

For Hermes, set `events: true` on the MCP server and
`platforms.webhook.extra.public_url` to its public HTTPS address.

Timed polling is the fallback for accounts without instant alerts. Under **Alerts**
you choose never, when the agent asks for it (the default), or always, plus the hours
and time zone. See [the details](spec/routines-and-budgets.md).

## Agent skills

Ask “Call server_info and report the environment, connection, server version
and build ID.” All three connections report their live tool names and supported
MCP protocol versions. Compare with `/health` on
the same Worker to confirm which deployment answered.

When an agent names no account, it reads through your default account. That is the one
you choose with **Make default** on the Accounts page. Until then it is the first
account in `OWNER_ACTORS`.

### Try the reader

| Ask Dot | MCP calls |
| --- | --- |
| What is worth reading today? | `read` with `source:"lists"`, then `sweep` over home and a few lists |
| Give me a short morning paper from home, with sources. | `sweep` with `exclude_withheld:true` or `digest`, then `thread` for context |
| Keep an eye on #sqlite and on this author for me. | `watch` with `action:"add"` (Secretary) |
| What did my watches find? Put it in the paper. | `read` with `source:"watches"`, or `watches` as a `sweep` or `digest` source |
| What is trending, and what are people saying about it? | `read` with `source:"trending_links"`, then `read` the `source` of a row |
| What kind of posts do I like? | `read` with `source:"favourites"` |
| Which conversations were active yesterday? | `discussions` with a date window |
| Who followed me most recently? Should I follow back? | `read` with `source:"follows"`, then `review_people` with the first account ref |
| Show my saved posts or summarize them. | `read` with `source:"bookmarks"` or `digest` with `sources:["bookmarks"]` |
| Show me three interesting authors and examples of their writing. | `discover`, then `review_people` |
| What are people saying about SQLite? | `search`, then `research` on selected refs |

`sweep` ranks a sample of up to five feeds with fixed rules and says why each
post was picked. Angry posts come last. It makes at most 30 Mastodon requests.
See [how sweep works](spec/sprints/sweep.md). Your Mastodon filters apply
wherever Good Bot shows posts, each on the account that owns them.

A watch checks a hashtag, search or account when Dot calls `shift`, or about once an
hour while timed polling is on. New posts arrive in the next `shift` and stay readable for 30 days.
Adding and removing watches needs the Secretary role. It changes nothing on
Mastodon. See [how watches work](spec/sprints/sprint10.md).

Accounts connected before 0.15 need **Reconnect** on the Accounts page before
Dot can read favourites. Reconnecting keeps settings and history. Set
`DEBUG = "true"` in `worker/wrangler.toml` to add timings to sweep results. It is
on for staging and off for production.

In **Accounts** on goodbot.local, enable **Discover people** per account to
allow suggestions. **Secondary account alerts** is a separate opt-in. It
lets an authorized Secretary client call `attention` when asked. It never
sends a notification by itself. Bootstrap owner accounts
are excluded. Both settings default to off.

Secretary can use `review_decision` to remember an explicit `pass` on a person,
mark a surfaced inbox item `seen`, or `restore` either. These choices live in
Good Bot. Mastodon's read state and follow list stay unchanged.

- [Good Bot reader](.agents/skills/good-bot-reader/SKILL.md) guides a Look
  session. Try “Catch me up on my Mastodon home feed, one item per author.
  Stop after one page and tell me if there's more.”
- [Good Bot contributor](.agents/skills/good-bot-contributor/SKILL.md) helps
  coding agents trace the Worker, owner UI and test harness. It stays in the repo.

Look bundles the reader verbatim. A client can use `skills/list` and
`skills/get` to inspect the manifest, or `resources/list` and `resources/read`
to fetch `skill://good-bot/good-bot-reader/SKILL.md` as Markdown. Only the
static guide is public. Reading Mastodon still requires an authorized connection.

The [MCP Skills extension](https://skills.extensions.modelcontextprotocol.io/)
leaves skill activation to the client. The Worker uses the protocol versions
supported by its pinned SDK. Clients that only consume server instructions get
the short digest guidance. To bundle the workflow in an
[OpenAI plugin](https://developers.openai.com/plugins/concepts/skills), include
the reader directory under the plugin's skills path. Connecting a server URL
alone doesn't put files in a plugin archive.

## Review people who interact with you

Enable **Discover people** on the accounts you want included. With Secretary
or Courier, ask Dot to review people you don't follow who have interacted
with you. Use `follow_review` with action `status` or `next` across accounts.
Dot can save a short follow, wait or skip decision and revise a private
rubric for each label. In [People](https://goodbot.local/people), see why people were
excluded, tune default or account filters and set the daily allowance.
The default is three new reviews shared across all accounts. The budget resets at midnight Eastern. This is on demand. The
Worker never follows anyone. See the [review guide](spec/sprints/follow-review.md).

## Clean up spam in Dot’s search

Use the Courier role on the managed connection. With an approved courier,
open [Courier account](https://goodbot.local/courier), choose **Enable search
and muting** and sign in as the same Mastodon bot. The upgrade keeps the
recipient list. Refresh the plugin tools if they are missing.

Use `courier_search` to sample public posts. Use `courier_mute` with a
fully qualified author handle and `muted: true` to silence spam and
notifications on the bot, then repeat the query. Set `muted: false` to undo.
Owned-account searches remain independent. A cursor always indicates another
page to request, including when reading bookmarks. Bookmark pages also
report `coverage.has_more`. Repeat the same filters with the returned cursor.

Public posts can include a validated `permalink`. Use that link first in a
digest. Long posts show 600 characters with `more_text:true`. Use `read`
with `source:"rest:<ref>"` for the remaining text or `source:"full:<ref>"`
for the entire post. For a short digest excerpt start with `post:<ref>`.
Use the returned status ref in place of <ref>.

## Try the Look connection locally

`make test-integration` runs the Worker, mock instances and an MCP client with
disposable credentials. It exercises OAuth and reads a thread on each instance.

For interactive use, configure the exact MCP client callback as
`MCP_REDIRECT_URI` in `worker/.dev.vars` (created by `make dev-vars`).
Run `make mocks`, `make dev` and `make owner-ui` in separate terminals.
Connect the client to `http://127.0.0.1:8787/mcp/look` with public client ID
`good_bot_dot`, S256 PKCE, and the endpoint URL as the OAuth resource.
Sign in and authorize in the localhost Owner UI. Its **Dot connections** page
lists grants, authenticated request counts and revocation controls.
Every new grant here starts with Look. Choose **Secretary** to add inbox review
or **Courier** to include both previous roles and approved private messaging.
Select **Save role**. Everyone using that same grant shares its permissions.
Ask Dot for `server_info.role` and `allowed_tools`. The `connection` field
still reports the URL suffix. Keep this URL when changing roles.

The public tool list contains static schemas only. After a metadata change,
refresh the plugin in ChatGPT. In Audit, look for `mcp.initialize` and
`mcp.tools.list`. Anonymous discovery leaves the grant counter unchanged.
An authenticated `mcp.tools.call` with target `accounts` and outcome `ok`
confirms the read-only connection works.

Save **Secretary** on that connection. Call `shift({})` to fetch new notifications
and read the current packet, which is one page of your inbox. After processing it, call `shift({ack: packet_id})` to get the next one.
A restarted client can resume with `shift({})`. Use `item({ref})` for private
text and thread context. If a shift returns `account_continuation`, pass that field
back to `shift` to read more account counts before acknowledging. When `item` returns `next_offset`, pass that value as
`offset` with the same ref. The owner can review accesses on the Audit page.

## First read-only staging deployment

Follow the [personal installation guide](SELF_HOSTING.md). Existing installations
should run `make configure ENV=staging` once with their own database ID, local
origin, client ID and callback. Keep the same key. Profiles are ignored by Git.

## Public site

Run `make web-preview` and open http://127.0.0.1:4173/good_bot/.
See [editing the site](web/README.md) for the content files and publishing steps.

## Quality gates (`make check`)

| Gate | Tool |
|---|---|
| Formatting | prettier (`make fmt` to fix) |
| Changelog | kaclm validates `CHANGELOG.md` (Keep a Changelog) |
| Workflows | actionlint, zizmor (reads `actions.lock`; needs a git work tree) |
| Worker | `wrangler types --check`, `tsc` strict, ESLint `strictTypeChecked` with zero warnings, Vitest in the Workers runtime with ≥95% coverage, production and staging deploy dry-runs |
| Owner UI | ESLint (angular-eslint, strict type-checked, OnPush required), `tsc` strict with strict templates, Vitest with ≥90% coverage, a production build within bundle budgets |
| Harness | `tsc` strict, ESLint, unit tests with ≥95% coverage, corpus coverage of every untrusted field |

CI also runs `make audit` (npm audit, high and above). Run `make test-integration` locally only.
