# Agent notes: good_bot

Read `C:\github\AGENTS.md` first. Repo specifics:

- **The spec is the contract.** `spec/README.md` (decisions in §10), `SECURITY.md`,
  `spec/ROADMAP.md`, and one file per sprint in `spec/sprints/`. If a change alters a
  decision, update the spec in the same change.
- **Every command is a Make target.** If it isn't in `make help`, add it. CI runs
  the same targets.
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
- The owner explicitly authorized short, plain commits and pushes for completed
  Good Bot work, including before staging deployment. Never add co-signatures.
  Respect any newer instructions to leave a change local. Keep unrelated work out.
- Staging has standing owner approval. After checks pass, push the change
  and its docs, confirm the remote branch matches the revision, then run
  `make deploy ENV=staging` for Worker changes. Verify staging health.
  Rebuild the local site for UI changes. No separate staging prompt needed.
- Production requires explicit human approval. Omitting ENV targets production.
  Live accounts and data still require care. Use synthetic fixtures for tests.
