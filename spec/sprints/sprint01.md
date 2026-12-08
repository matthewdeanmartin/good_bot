# good_bot — Sprint 01: Scaffold, Makefile and mock harness

**Milestone:** M0 Chassis · **Depends on:** n/a

## Why

Everything after this needs the same three things: a Worker that deploys, an
Owner UI that builds, and a harness of several Mastodon servers with several
accounts. Building multi-account in from the first fixture is cheaper than
retrofitting it.

## Scope

* Repository layout per [ROADMAP.md](../ROADMAP.md).
* `worker/`: Hono app, Wrangler config with `dev`, `staging` and `prod` envs,
  generated binding types, Workers Vitest, a D1 migration runner, a `/health` route.
  Follow the mawkingbird_auth patterns.
* `owner-ui/`: an Angular app (latest stable, version pinned in `package.json`), with
  `ng serve` on `127.0.0.1` and `ng test`. An empty shell is enough.
* `harness/`: start **two mastodon_mock origins** (`mock-a`, `mock-b`) and seed
  **3 owned accounts** (2 on A, 1 on B), a courier account on A, 2 contact accounts and
  5 stranger accounts. A seeding script produces deterministic IDs.
* **The 20-account fixture generator** (20 accounts on 3 origins). It's only used for
  scale tests from sprint 04 onward.
* An injection corpus file: instruction-like strings for every field type in
  SECURITY.md §5.1 (post, profile field, CW, quote, DM, poll option, alt text,
  server error).
* CI: a GitHub Actions workflow that runs `make check`. Lock its actions.

## Makefile targets

`make install`, `make check` (format, workflows, worker, owner-ui, harness), `make lint`,
`make typecheck`, `make test`, `make coverage`, `make test-integration`, `make audit`,
`make lint-actions`, `make actions-lock` / `actions-relock` / `actions-lock-verify`,
`make fmt` / `fmt-check`, `make dev`, `make owner-ui`, `make mocks` / `mocks-scale` /
`mocks-render`, `make types`, `make d1-migrate-local`, `make deploy-check`,
`make setup-db ENV=…`, `make d1-migrate ENV=…`, `make secrets ENV=…`,
`make secrets-list ENV=…`, `make deploy ENV=…` (runs `make check` first), `make tail ENV=…`
and `make clean`.

The mock servers run in the foreground (`make mocks`, until Ctrl-C) rather than as
`mocks-up`/`mocks-down` daemons. The integration suite starts and stops its own servers.

## Out of scope

Any MCP tool, any Mastodon call except the harness seeding.

## Exit criteria

* [x] `make install && make check` passes on a clean checkout under Git Bash.
* [x] `make test-integration` serves both fixtures (5 origins, 38 accounts) and reads
      `verify_credentials` for every account, plus cross-origin lookups (41 tests).
* [x] `make dev` serves `/health` (status ok, schema 1), and `make owner-ui` builds
      the shell.
* [x] Production and staging deploy dry-runs succeed (`make deploy-check`).
* [x] The 20-account fixture is valid and serves on 3 origins.

## Notes from the sprint (2026-12-07)

* **Versions:** Angular 22.3, TypeScript 6.0 (Angular and typescript-eslint cap it below
  7), Vitest 4 in the Worker (the pool requires it) and 5 elsewhere, wrangler 4.171,
  `mastodon_mock` 0.8.0.
* **Compatibility date** is 2026-08-22, the newest the test pool's workerd supports.
* **Bug caught by running it:** workerd treats every named export of the entry module
  as an entrypoint, so `export const SERVICE` crashed `wrangler dev` while the unit
  tests passed. Fixed by splitting `app.ts`. `test/entry.spec.ts` guards it.
* **npm 12** blocks install scripts. Approved: esbuild and workerd. Denied (optional
  native accelerators): @parcel/watcher, lmdb, msgpackr-extract.
* **zizmor** reads `actions.lock` only inside a git work tree. `make lint-actions` skips
  zizmor (with a message) until the repo is initialised. CI always runs it.
* **Action versions:** setup-node v7.2.0 and setup-uv v10.4.2 were newer than the
  14-day cooldown, so v7.1.0 and v10.4.0 are locked instead.

## Security checks introduced

None yet. The injection corpus is created here and used from sprint 03 onward.
