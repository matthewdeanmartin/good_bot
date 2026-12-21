# Install Good Bot for yourself

Good Bot connects a compatible MCP agent to your Mastodon accounts. One installation
belongs to one person or a group of equally trusted administrators. Use your own
Cloudflare account. Adding an owner or approver grants administration of that installation.

## Before you start

Use a Git clone, Bash (Git Bash on Windows), Node 26, npm 12, GNU Make, Git and
mkcert. On macOS use GNU Make (often installed as gmake). Use a Cloudflare
account with Workers, D1, Queues and workers.dev enabled. Check your plan for
the 50 ms CPU setting and queue usage before creating resources. Cloud usage
can incur charges. You do not need Go, uv or Mastodon mocks for this path.

```bash
git clone https://github.com/matthewdeanmartin/good_bot.git
cd good_bot
make personal-install
make cf-login
make cf-whoami
```

## Create a personal installation

Use the staging environment throughout. This means a Worker named
good-bot-staging in **your** account. Check that this Worker, good_bot_staging
and good-bot-prep-staging are unused. Stop if someone already operates them.

```bash
make provision ENV=staging
```

Review the account and type staging to create one D1 database and queue.
Accept https://goodbot.localhost:8843 to avoid editing hosts or binding a privileged
port. Press Enter at the client prompt if your agent has no callback yet.
An empty client list allows discovery but keeps authorization disabled.
The settings are in worker/.run/staging.json. Back up this ignored file.
The checked-in wrangler.toml stays generic.

**Existing deployment or interrupted setup** — skip provisioning. Run
`make configure ENV=staging`, enter the original D1 UUID, retain the same console
origin and re-enter the original client ID and exact callback. Enter keeps the
current database and origin. Existing client registrations stay unless changed.
If only the queue is missing, use `make setup-queue ENV=staging`.
Never point another installation at someone else's resources.

## Set secrets once

```bash
make master-key
make secrets ENV=staging
make secrets-list ENV=staging
make profile-check ENV=staging
make personal-deploy ENV=staging
```

Keep the generated key in a password manager. Supply your own handle such as
alice@example.social for OWNER_ACTORS and the generated value for TOKEN_MASTER_KEY.
Wrangler may offer to create the named Worker. Check the name and account first.
Skip secret creation on updates. Replacing the key breaks access to existing
encrypted credentials. The profile check is a dry run. Personal deploy runs
local checks, applies migrations and publishes. Open /health on the HTTPS
origin it prints and check for status ok and environment staging.

## Start the owner console

Install and trust mkcert's local CA on your own computer using `mkcert -install`.
Protect its private key. Replace the URL in the command below with the HTTPS
origin you just verified.

```bash
make site-cert
make site-build WORKER_ORIGIN=https://your-worker.example
make portable
```

Open https://goodbot.localhost:8843 in a browser that resolves .localhost
subdomains locally, such as Edge. Sign in with your owner handle. Choose Accounts
and connect a Mastodon account with optional permissions off. Signing in only
establishes who administers the installation. Connecting an account separately
allows the Worker to use its Mastodon token. A browser session lasts up to a year.
Keep the local site running during agent authorization. You can stop it after
consent. The Worker continues polling. Run `make portable` to reopen it.

Existing goodbot.local users can select https://goodbot.local in configure,
map goodbot.local to 127.0.0.2 using `make site-host` with hosts-file privileges
and use `make site` on port 443 instead. Use one console origin consistently.

## Connect an agent

Use your Worker URL with /mcp/look appended as both server and OAuth resource.
Choose a manually registered public OAuth client, S256 PKCE, no client secret
and token authentication method none. Use good_bot_dot for ChatGPT or choose a
distinct ID per client. Leave scopes blank. Copy the exact HTTPS callback the
client supplies. The callback is different from your Worker or console URL.

```bash
make configure ENV=staging
make personal-deploy ENV=staging
```

Supply the client ID and callback, then press Enter to finish the list. Connect
from the agent and verify the ID, resource and return address on the local
consent screen. New /mcp/look grants start read-only. Ask the agent for
server_info and accounts, then try a one-page digest. To verify revocation,
remove its connection in Dot connections and confirm a subsequent account
read is rejected. A public tool list alone does not prove access.

Use Dot connections to change a grant to Secretary for reviews, or Courier
for messaging. Only enable Courier after reviewing its separate bot account
and recipients. Never use a personal account as the courier. Server operators
can read direct messages. The agent provider receives content returned to it.

| Client | Evidence |
| --- | --- |
| ChatGPT Dot | Live owner trials with a custom OAuth connection |
| Local harness | Automated OAuth, MCP and revocation checks with disposable accounts |
| Claude, Codex and other MCP clients | Unverified. Requires the OAuth features above. Dynamic registration, arbitrary loopback callbacks and CIMD are unavailable. |

## Maintain or remove

Pull updates, repeat personal-install, profile-check, personal-deploy and the
site build. Reuse the original profile, D1 database and key. Revoke unwanted
grants in Dot connections. To remove a client registration, enter its ID and
a dash for its callback in configure and redeploy. Removing a registration
blocks existing grants while it remains absent. Revoke grants permanently
before reusing an ID and callback. To retire an installation, revoke grants,
revoke connected accounts and Mastodon applications, sign out, stop the site,
and remove only your installation's Worker, queue and database after deciding
what history to keep. Remove the local certificate trust if no longer needed.
