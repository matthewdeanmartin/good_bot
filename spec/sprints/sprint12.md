# good_bot — Sprint 12: Discovery

**Milestone:** M4 Discovery · **Depends on:** 10

## Why

"Find me interesting people to follow" is high value and easy to get wrong:
spammy suggestions, repeats, and privacy implications. Its output is only ever
suggestions, and each follow is a proposal.

## Scope

* `discover(seed, via?)` with seeds `vip_boosts`, `thread:<ref>`, `tag:<tag>` and
  `watch:<id>`.
* Candidate mining, bounded per call: accounts boosted by VIPs, thread participants,
  tag and watch authors.
* Exclusions from memory: already followed (by that account), `passed_candidate`,
  `time_waster`, `do_not_engage`, blocked, muted, `#nobot` / `#noai` in bio or fields,
  and candidates already suggested in the last N days.
* Signals: activity recency, original posts vs pure link-posting, overlap with the
  owned account's purpose blurb and tags, mutuals with VIPs. Bot-flagged accounts are
  marked as such, not excluded.
* Returns ≤ 10 candidates with short reasons and refs. Candidates are recorded in
  memory as `follow_candidate` (`bot` provenance), so they aren't suggested again.
* Owner opt-in per account (a setting in the Owner UI).

## Exit criteria (the M4 gate)

* [ ] A fixture with VIPs, spam accounts and `#nobot` accounts: no excluded account is
      ever suggested.
* [ ] Repeated `discover` calls don't repeat candidates inside the window.
* [ ] Follows happen only through approved proposals (asserted: zero writes from
      `discover`).

## Security checks introduced

SECURITY.md §5.4 extended (`discover` has no write path).
