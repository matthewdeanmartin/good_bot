# Epic · Independent hosted Good Bot installations

Status: future design. The public site describes self-hosting. This epic does
not authorize a service launch, production deployment or customer enrollment.

## Outcome

A person connects their accounts and agent without operating Cloudflare. No
other customer or agent can discover their handles, posts, preferences,
review history, billing, recipients or presence. Existing personal installations
remain supported without depending on a hosted control plane.

## Boundary and decision

Today OWNER_ID is a constant. Owners and approvers share one account inventory,
courier, pause switch and review allowance. Multiple clients are grants within
that trust boundary. Never onboard unrelated people through OWNER_ACTORS.

Start with one isolated Worker, D1 database, queue and encryption root per
tenant. A separate control plane stores deployment state, tenant membership
and metering, never Mastodon content or tokens. This preserves the personal
data model and narrows the impact of a routing mistake. Before beta, compare
resource quotas, rollout times and cost per inactive tenant against shared
Workers. Shared storage would require a new isolation review, tenant-scoped
foreign keys and tests covering every query, queue job and grant.

## Milestones and acceptance

1. **Identity and provisioning.** Verify account ownership at sign-up. Assign
   opaque tenant IDs and tenant-specific origins. Derive membership from an
   authenticated session. Reject browser-supplied tenant overrides. Idempotent
   provisioning can resume after each individual resource fails. Grant the
   deployment service least privilege and record administrative actions.
2. **Hosted console.** Replace loopback assumptions with tenant-bound HTTPS
   sessions, CSRF defenses, recovery codes, explicit membership invites and
   revocation. Separate billing, admin and recipient roles. Test redirects,
   cached tabs, origin confusion and simultaneous tenants on one browser.
3. **MCP isolation.** Bind issuer, resource, registration, PKCE, consent,
   session and role to one tenant. Replay codes, refresh tokens, refs, cursors,
   tickets and recipient IDs across two tenants with identical account labels.
   Require denial before any upstream request or cross-tenant state change.
4. **Background work and cost.** Authenticate queue destinations. Scope
   schedules, retry budgets, moderation, STOP, review caps and kill switches
   per tenant. A simulated noisy tenant must not starve the other. Exercise
   redelivery, instance outages and partial deploys. Meter calls and storage
   without message bodies. Specify spend limits before paid enrollment.
5. **Data lifecycle.** Document providers, retention, operator access and
   incident notification. Exercise isolated backup restore, key rotation,
   export without bearer credentials and deletion including scheduled jobs,
   dead letters and backups. Revoke upstream grants on closure. Provide a
   migration path using fresh authorizations and explicit import of preferences.
6. **Rollout.** Use synthetic tenants first. Canary upgrades with a schema
   compatibility check and tested rollback. Keep all writes paused through a
   cutover until exactly one courier owns delivery. Require security review,
   support and abuse procedures, privacy review, cost evidence and explicit
   human approval before production.

## Evidence required for launch

Run the negative isolation matrix against two disposable tenants on at least
two Mastodon origins. Include collisions, deleted memberships, simultaneous
refresh, malicious post instructions and a tenant deleted during polling.
Record failures and recovery times, retention verification, monthly per-tenant
cost estimates and an operator runbook. No real customer data in test fixtures.
