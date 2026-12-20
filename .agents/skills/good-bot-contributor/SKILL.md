---
name: good-bot-contributor
description: Change, test or troubleshoot the good_bot repository, including its Cloudflare Worker, MCP connections, Mastodon polling, Angular owner UI and local harness.
---

# Contribute to good_bot

Read the applicable AGENTS.md files, then check the decision in
`spec/README.md` §10, the relevant sprint under `spec/sprints/` and
`SECURITY.md`. Keep changed decisions and their tests together. Inspect
`git status` before editing so unrelated work stays separate.

## Trace the boundary first

- For missing tools, compare the endpoint's anonymous and authenticated
  `tools/list` results in `worker/test/mcp.spec.ts`. Follow discovery and
  dispatch in `worker/src/mcp/routes.ts`, then OAuth audience checks in
  `worker/src/mcp/oauth.ts`. Token refresh alone proves no tool ran. Check
  the audit action, target and outcome. Keep discovery free of account data.
- Look reads live via `worker/src/mcp/look.ts`. Secretary works on locally
  collected items. Courier handles direct delivery to approved contacts.
  Keep roles per grant. /mcp/look advertises all tools. Check allowed_tools
  and enforce roles at dispatch even after token refresh or demotion.
  Preserve fixed legacy audiences. Test wrong audiences, cross-account refs and denied
  requests before adding a capability. Never use a real recipient for tests.
- For stale health, compare the per-account notification and conversation
  cursors with the poll audit. Trace `worker/src/cron/prep.ts` through the
  request budget and page commit. Reproduce with synthetic responses.
  Keep tokens, bodies and upstream error text out of diagnostics.
- For local sign-in, distinguish the Angular build's Worker origin from
  the browser's owner origin and the MCP callback. Check the local proxy,
  session and owner configuration separately. Never ask for a secret value.

## Verify the change

Use `make help` and the repository Make targets from the root. Keep fixtures
multi-account and multi-origin. For MCP changes, check the actual wire
response, including public discovery, authorization failures and output size.
Review intentional catalogue changes before using `make worker-snapshots`.
When changing Look's workflow, update the reader SKILL.md and check that
the MCP resource still matches it.

Add user-facing changes with `make changelog-add`. Run `make check` and use
`make test-integration` for cross-service behavior. Report which checks ran
and separate local results from live verification. Follow the owner's standing release instructions in AGENTS.md.
Push code and docs together before staging so Dot can read the matching guide.
Staging is authorized. Production requires explicit human approval.
An omitted ENV targets production.
