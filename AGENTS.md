# Good Bot

[CONTRIBUTING.md](CONTRIBUTING.md) has setup, checks and project conventions.
[spec/README.md](spec/README.md) records decisions. Update changed decisions
with the code. Contributor and reader skills are available under `.agents/skills/`.
Use these references as needed. Shared workspace guidance lives in `C:\github\AGENTS.md`.

## Delivery

- The owner explicitly authorized short, plain commits and pushes for completed
  Good Bot work, including before staging deployment. Never add co-signatures.
  Respect any newer instructions to leave a change local. Keep unrelated work out.
- Staging has standing owner approval. After `make check` passes, push the change
  and its docs, confirm the remote branch matches the revision, then run
  `make deploy ENV=staging` for Worker changes. Verify staging health.
  Rebuild the local site for UI changes. No separate staging prompt needed.
- Production requires explicit human approval. Omitting ENV targets production.
  Live accounts and data still require care. Use synthetic fixtures for tests.
