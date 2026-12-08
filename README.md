# good_bot

Dot's Mastodon secretary, behind a policy facade. Dot (the owner's OpenAI agent)
never holds a Mastodon token: every call goes through good_bot, which asks *who
are you, may you, and then I'll do it for you*.

- **Spec:** [spec/README.md](spec/README.md) · [routines and budgets](spec/routines-and-budgets.md)
- **Security:** [SECURITY.md](SECURITY.md)
- **Plan:** [spec/ROADMAP.md](spec/ROADMAP.md) and [spec/sprints/](spec/sprints/)
- **Design-review deck:** [slides/index.html](slides/index.html)

## Layout

| Path | What |
|---|---|
| `worker/` | Cloudflare Worker with Hono, D1, the owner API and three OAuth-protected MCP connections |
| `owner-ui/` | Owner UI: Angular 22, served on localhost only |
| `harness/` | Multi-origin `mastodon_mock` fixtures (base: 3 owned accounts on 2 origins; scale: 20 on 3) and the injection corpus |
| `.github/` | CI (`ci.yml`), workflow lint (`workflow-lint.yml`) and `actions.lock` |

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
queues one inbox poll per active account. Each consumer reads notifications and
conversations and saves triage results in local D1. The Accounts page and the
Look `accounts` tool show polling health. `make test-integration` exercises this
path with disposable accounts on two local instances.

## Try the Look connection locally

`make test-integration` runs the Worker, mock instances and an MCP client with
disposable credentials. It exercises OAuth and reads a thread on each instance.

For interactive use, configure the exact MCP client callback as
`MCP_REDIRECT_URI` in `worker/.dev.vars` (created by `make dev-vars`).
Run `make mocks`, `make dev` and `make owner-ui` in separate terminals.
Connect the client to `http://127.0.0.1:8787/mcp/look` with public client ID
`good_bot_dot`, S256 PKCE, and the endpoint URL as the OAuth resource.
Sign in and authorize in the localhost Owner UI. Its **Dot connections** page
lists grants, request counts and revocation controls.

Authorize `/mcp/secretary` the same way. Call `shift({})` to read the current
packet. After processing it, call `shift({ack: packet_id})` to get the next one.
A restarted client can resume with `shift({})`. Use `item({ref})` for private
text and thread context. If a shift returns `account_continuation`, pass that field
back to `shift` to read more account counts before acknowledging. When `item` returns `next_offset`, pass that value as
`offset` with the same ref. The owner can review accesses on the Audit page.

For an existing remote Worker, set its exact callback in its environment and
start the localhost UI with `make owner-ui WORKER_ORIGIN=https://your-worker.example`.
The Worker origin is supplied by the owner at startup.

## Quality gates (`make check`)

| Gate | Tool |
|---|---|
| Formatting | prettier (`make fmt` to fix) |
| Changelog | kaclm validates `CHANGELOG.md` (Keep a Changelog) |
| Workflows | actionlint, zizmor (reads `actions.lock`; needs a git work tree) |
| Worker | `wrangler types --check`, `tsc` strict, ESLint `strictTypeChecked` with zero warnings, Vitest in the Workers runtime with ≥95% coverage, production and staging deploy dry-runs |
| Owner UI | ESLint (angular-eslint, strict type-checked, OnPush required), `tsc` strict with strict templates, Vitest with ≥90% coverage, a production build within bundle budgets |
| Harness | `tsc` strict, ESLint, unit tests with ≥95% coverage, corpus coverage of every untrusted field |

CI also runs `make audit` (npm audit, high and above) and `make test-integration`.
