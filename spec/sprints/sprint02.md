# good_bot — Sprint 02: Owner identity, Owner UI shell and connecting accounts

**Milestone:** M0 Chassis · **Depends on:** 01

## Why

Before Dot can read anything, the owner has to prove who they are and connect
accounts, each with exactly the scopes its capabilities need. This is also where
tokens first touch storage, so encryption at rest ships now, not later.

## Scope

### Worker `/owner/*`

* `POST /owner/session`: accepts a Mastodon access token and an instance host. The
  instance host must be a pinned owned-account instance, or come from the
  `OWNER_ACTORS` bootstrap list. The Worker calls `verify_credentials`, checks the
  actor URI against `OWNER_ACTORS` (a Worker secret) plus enrolled approver actors,
  issues an owner session (365 days maximum, no idle timeout, `/owner` audience) and **discards
  the token**.
* Only the configured localhost origin passes CORS, `Origin` is checked on every
  request, and the session is a bearer token (no cookies).
* Accounts API: create (receives an access token that the UI obtained by PKCE, plus
  the chosen capability set), list, update (label, purpose, capabilities, `approver`,
  `courier_ok`), health, revoke (best effort, upstream), purge.
* **Token vault:** AES-GCM, with a per-account data key wrapped by a Worker-secret
  master key (the mawkingbird vault approach). Plaintext tokens never reach D1 or
  logs.
* Per-instance app registration cache (`client_id`/`secret` per host). The app name
  is per account and generic by default.
* D1: `owners`, `owned_accounts` (pinned actor URI, account ID, instance, label,
  purpose, capabilities, flags, health), `instance_apps`, `audit_log`.

### Owner UI (Angular)

* Sign-in: pick an instance, run PKCE (redirect `http://127.0.0.1:<port>/callback`),
  exchange the code, call `/owner/session`.
* An Accounts page: connect an account (PKCE against *that* instance, with scopes =
  read plus the chosen capabilities), edit settings, view health, revoke, purge.
* A shell with nav placeholders for Approvals, Courier, Memory, Audit and Control.

## Capability → scope map (in code, with a test)

| Capability | Scopes |
|---|---|
| read (always) | `read:accounts read:statuses read:notifications read:lists read:follows read:bookmarks read:search read:mutes read:blocks`, plus optional `read:favourites` (D37) |
| mutes/blocks | `write:mutes write:blocks` |
| favourites | `write:favourites` |
| follows | `write:follows` |
| lists | `write:lists` |

`write:statuses`, `write:accounts`, legacy `follow`, `push` and `admin:*` are never
requested for owned accounts.

## Out of scope

MCP, the courier, the cron pass.

## Exit criteria

* [x] The owner signs in against mock A. A non-owner actor is refused. An owner
      handle on a fake instance is refused, and that instance is never contacted.
* [x] Connect 3 accounts across mock A and B, with scopes matching capabilities
      exactly. A real PKCE token's app scopes are verified, and a token whose app
      holds `write:statuses` is refused.
* [x] A D1 dump contains no plaintext tokens, client secrets or session tokens
      (unit test over every table, plus the real local D1 read with `node:sqlite`).
* [x] Revoke forgets the credentials and revokes upstream when client credentials
      are known. Purge removes the row.

## Notes from the sprint (2026-12-07)

* **Identity is a handle, not an ActivityPub URI.** `OWNER_ACTORS` lists handles
  (`user@host`). The Worker pins (instance, account ID, handle) and stores the actor URI
  when the instance reports one. Sign-in only ever contacts hosts that appear in
  `OWNER_ACTORS` or among enrolled approver accounts.
* **App registration lives in the Owner UI, not the Worker.** The browser registers one
  app per (instance, scope set), does PKCE, and sends the Worker the access token plus
  the client ID and secret (sealed, used only to revoke). There is no `instance_apps`
  table.
* **Sign-in scope is `read:accounts`.** It works on every Mastodon version. The UI
  revokes the sign-in token right after the Worker issues a session.
* **Scope check:** `apps/verify_credentials` must report exactly the capability's scopes.
  Umbrella `read`/`write`, `follow`, `push`, `admin:*` and any write scope not asked for
  are refused. **If an instance can't report scopes, the connect is refused** with
  `scopes_unverifiable` (D21: Mastodon 4.x/5.x only, and scope reporting arrived in
  4.3.0). mastodon_mock's seeded tokens have no app, so they hit this. That's filed in
  `mastodon_mock/bugs/mastodon_mock/bugs.md`, and the integration suite connects
  accounts through the mock's PKCE flow instead.
* **`courier_ok` defaults to off** (fail closed). Changing capabilities needs a reconnect
  (`reconnect_to_change_capabilities`), because the scopes are baked into the token.
* **Bugs caught by tests:** the sign-in form used `(ngSubmit)` without `[formGroup]`, so
  the real button did nothing. A DOM-level test found it.
* **Coverage:** Worker 74 tests (98.6% statements, 94.6% branches). Owner UI 52 tests
  (99% statements, 100% functions). Integration 46 tests (the real Worker via
  `wrangler dev` plus 5 mock origins).
* **Local dev:** `make mocks`, then `make dev` (writes `worker/.dev.vars` for owner
  `me@127.0.0.1:3101`), then `make owner-ui`. Sign in at http://127.0.0.1:4280.

## Security checks introduced

SECURITY.md §5.9 (Owner UI sign-in, partly: the cross-token checks come in sprint 03)
and §5.10 (token store).
