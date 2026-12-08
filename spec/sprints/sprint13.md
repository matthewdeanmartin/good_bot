# good_bot — Sprint 13: Hardening and go-live

**Milestone:** M5 Hardened · **Depends on:** 12

## Why

The mock harness proves the logic but can't prove delivery, visibility or privacy
on real servers. This sprint runs the whole security suite on real instances, writes
the runbook, and brings all 20+ accounts online.

## Scope

* **The full SECURITY.md §5 suite against real staging**: at least two real instances
  (owned staging accounts), a staging courier, two staging contacts and a third,
  excluded observer account. Record the instance versions.
* Verify on real servers:
  * Courier DMs are visible only to the mentioned accounts. The observer sees nothing.
  * The notification policy really drops strangers' messages to the courier.
  * Mute durations, block, follow-request authorise/reject and list endpoints behave
    as the adapter expects.
  * Full-text search coverage per instance, as reported.
* **Stretch:** `mastomini.local` via `wrangler dev` on the home LAN as a third
  instance.
* **Dot integration instruction** (SECURITY.md §2) finalised, versioned, and
  installed in the owner's Dot. The tool trace of a real scheduled shift is
  reviewed.
* **Runbook** (`spec/RUNBOOK.md`): connect an account, connect the courier, rotate
  the master key, respond to an incident (SECURITY.md §6), restore after a pause,
  remove an account.
* **Load:** 20+ real or staging accounts for a week, measuring cron cost, upstream
  request rate and tokens per shift.
* Close out spec drift: README §10 decisions match the code.

## Exit criteria (the M5 gate)

* [ ] Every SECURITY.md §5 check passes on real instances, with evidence (recorded
      traffic and tool traces) linked in the sprint notes.
* [ ] Incident drill: simulate a compromised MCP token, then pause, revoke,
      reconcile and resume using only the runbook.
* [ ] All the owner's accounts are connected, and a week of daily shifts runs with no
      unexplained facade refusals.
* [ ] Future items (auto-rules, hosted Owner UI) are captured as a separate spec,
      not as scope creep.
