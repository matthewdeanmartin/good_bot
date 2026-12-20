# Contributing to Good Bot

Useful references include the architecture decisions in spec/README.md §10,
SECURITY.md, spec/ROADMAP.md and the sprint notes under spec/sprints/.
The contributor and reader skills in .agents/skills cover troubleshooting
and end-user workflows. See make help for development commands.

- **Project commands** use Make targets shared with CI. Add reusable workflows to `make help`.
- **Gates:** `make check` must pass. Don't lower coverage thresholds or add lint
  disables to make a build green. Fix the cause, or explain an exception inline.
- **Multi-account from day one:** new tables, refs, cursors and tool arguments carry
  the owned-account key. Test fixtures use ≥ 3 owned accounts on ≥ 2 origins
  (`harness/src/fixtures.ts`).
- **Worker entry module** (`worker/src/index.ts`) exports only `default`. workerd
  treats named exports as entrypoints; `test/entry.spec.ts` enforces this.
- **Compatibility date** is capped by the workerd that ships with
  `@cloudflare/vitest-pool-workers`. Raise both together.
- **TypeScript is pinned to 6.0.x** (Angular 22.3 and typescript-eslint require it).
- **npm 12 blocks install scripts.** Approve new ones explicitly with
  `npm install-scripts approve <pkg>` (recorded in `allowScripts`), and only when
  the package really needs them.
- **Actions:** exact version tags plus `.github/workflows/actions.lock`. After
  changing a `uses:`, run `make actions-relock`. Never hand-edit the lock. Respect
  the 14-day cooldown for fresh releases.
- **Mock servers:** `mastodon_mock` is pinned in `harness/src/mocks.ts` and run with
  `uvx`. Ports: base fixture 3101–3102, scale fixture 3111–3113.
- **Changelog:** add user-facing changes to `[Unreleased]` with
  `make changelog-add TYPE=added MSG="..."` (kaclm). `make changelog-check` runs in
  `make check`. No releases are cut here: nothing is published as an artifact.
