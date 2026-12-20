# Fix the MCP routes before production

**Production prerequisite.** Today Dot uses the staging Worker at
`https://good-bot-staging.matthewdeanmartin.workers.dev/mcp/look`.
Keep this URL working while Dot is connected. Look is the starting role.
An owner can grant Secretary or Courier on that same connection.

## Checklist

- [ ] Choose one permanent production address, proposed `https://<production-host>/mcp`.
  Decide it before creating the production connector so the owner only has
  to authorize once. Keep the client callback separate from the MCP URL.
- [ ] Update Worker routing, protected-resource discovery, challenge metadata,
  authorization, code exchange, refresh, grant management and server_info
  together. Bind tokens to the exact origin and path. Reject cross-environment
  and cross-path tokens. Avoid redirecting authenticated POST requests.
- [ ] Replace the Angular URL suffix check with an explicit server indication
  of which grants support role changes. Update consent, help, examples, skills,
  fixtures and the admin proxy tests. Show role and endpoint separately in Audit.
- [ ] Exercise discovery, PKCE, denied anonymous calls, all role changes,
  revocation and an old cached catalogue through the local and staging suites.
  Verify the legacy Secretary and Courier grants never gain inherited access.
- [ ] After [production acceptance](RELEASE_PLAN.md), retire obsolete grants,
  metadata and routes once clients stop using them. Keep a tested rollback
  path until the owner signs off.

Exit when a new owner can connect one Dot, change roles twice and verify
access without choosing another URL or creating a second plugin.
