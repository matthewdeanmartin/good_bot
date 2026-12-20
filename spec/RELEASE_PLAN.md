# Release plan

## Where we are

The owner authorizes routine staging deployments after local checks. Commit
the completed changes and documentation with a short message, push and verify
the remote revision before deploying the Worker with `make deploy ENV=staging`.
Rebuild the local console when it changes. Production requires explicit human
approval. The isolated testing workflow below is a future goal.

Dot still uses staging with real accounts. Keep it there for now. Treat staging
data as live. Never reset its database, run destructive fixture setup there or
send test messages through its courier account. The local integration suite
runs against local services. It does not prove that deployed D1, queues,
scheduled work, OAuth and a real Dot work together.

The following process is a goal. No automated cloud promotion or production
cutover is enabled. GitHub Actions runs quality checks without Cloudflare
secrets. Cloud integration belongs on a separately authorized runner.

## 1. Test locally

1. Run `make check` and `make test-integration`. Use disposable Mastodon
   accounts across at least two origins. Rehearse migrations from both an
   empty database and the previous schema, preserving existing grants.
2. Test the owner site and MCP together. Connect once, read a digest,
   change roles, inspect allowed_tools, revoke and verify refusal.
   Check missing permissions, expired sessions and error recovery.
3. As a stretch goal, try Astra, Claude or an OpenRouter-backed client with
   a local MCP host and synthetic data. Record which tool the model chose
   and whether it stopped as requested. Keep real feeds and credentials
   out of model trials. This experiment is optional.

Record the candidate revision, schema, test results and a rollback version.
Group changes into a release candidate to minimize deployments.

## 2. Deploy the candidate to staging for automated integration

The future staging environment has no Dot or other agent connected. While
Dot still lives there, use an isolated rehearsal Worker with its own D1,
queue, secrets and disposable accounts for any stateful cloud testing.
Limit checks on the shared live deployment to safe probes.

- Deploy the reviewed candidate with `make deploy ENV=staging` once staging
  is isolated. Verify /health against the expected schema and Worker build.
- Build a deterministic test client for the deployed server. Pin its target
  to a test origin and fail closed on unexpected environment, account labels
  or database identity. Exercise OAuth with a test callback, refresh,
  discovery, role inheritance, downgrade, revocation and wrong audiences.
- Verify scheduled polling reaches the queue, the consumer stores one copy,
  retries do not duplicate delivery, and Audit distinguishes owner, agent and
  background events. Use controlled, reachable Mastodon fixtures. Check
  blocked recipients, pause and direct-only delivery with test identities.
- Require repeatable clean runs and a rollback rehearsal. Stop promotion on
  a failed or missing check. Save sanitized evidence and clean up only test data.

## 3. Production and Dot acceptance

Do the [route cleanup](FIX_ROUTES.md) first. For the initial migration,
budget a separate session for account enrollment and consent. Subsequent
releases should keep the same production URL and grants.

1. Provision separate production D1, queue, secrets and owner configuration.
   Deploy the tested revision with explicit owner authorization. Verify the
   build and schema. Point goodbot.local at production and check its origin.
2. Reconnect owned accounts and review permissions, secondary alerts, courier
   identity, follow list, recipients and owner copies. Never copy staging
   OAuth tokens, sessions or database contents into production.
3. Pause staging delivery before enabling production. Register the production
   connector, configure its exact callback and authorize a fresh Look grant.
   Ask Dot for server_info. Confirm production, role, version and build.
4. Follow [the use cases](use_case_journey.md) with Dot. Check a real feed,
   self-thread and search, then Secretary review. Enable Courier only if
   desired. Obtain explicit approval for any real test DM and verify delivery,
   owner copies and Audit. Check downgrade and pause. Record owner acceptance.
5. After acceptance revoke the staging grant, disconnect live accounts there,
   stop duplicate polling and confirm no active Dot uses staging. Only then
   convert it to automated tests with disposable identities.

## If acceptance fails

Pause delivery, preserve audit evidence and restore the previous compatible
Worker and matching UI. Check database compatibility before rolling back
code. Use a forward fix when the older code cannot read the schema. During
initial cutover keep production paused before resuming staging. Verify only
one environment can send. Repeat failed checks before trying again.
