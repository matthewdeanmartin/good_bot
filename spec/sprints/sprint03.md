# good_bot — Sprint 03: The facade, MCP and the Look connection

**Milestone:** M0 Chassis (gate) · **Depends on:** 02

## Why

This sprint builds the core of the design: Dot talks to good_bot over MCP, and
every call passes *who are you → may you → I'll do it*. Look is read-only, which
makes it the safest way to prove the facade with a real Dot.

## Scope

### MCP plumbing

* Stateless Streamable HTTP at `/mcp/<connection>` (`look`, `secretary`, `courier`),
  using the MCP SDK.
* MCP OAuth: protected-resource metadata, auth-server metadata, auth code + PKCE
  S256, exact redirect URIs, **one audience per connection**. The authorising human
  is the owner (signed in via Mastodon PKCE, as in sprint 02).
* **The facade middleware:** resolve the caller (connection and owner), check the
  tool against the connection's allowlist, validate arguments strictly (unknown
  fields are rejected), check the account's capabilities and the pause state. A
  refusal returns a fixed code and is written to the audit log.
* MCP tokens are rejected on `/owner/*`, and owner sessions are rejected on `/mcp/*`.

### Shared result machinery

* **Formatter:** HTML → visible text (parser-based), unsafe schemes dropped, caps on
  bytes, fields and depth. Untrusted fencing in both the structured copy and the text
  copy. CWs and source labels are always kept.
* **Opaque refs** scoped to (owner, account, instance, kind). **Signed cursors**
  bound to query, account and grant.
* **Error mapping** to fixed local codes, such as `rate_limited(retry_at)`,
  `not_found`, `forbidden_by_policy`, `insufficient_scope`, `instance_unavailable`
  and `index_unavailable`. Upstream error bodies are never exposed.
* A typed Mastodon adapter: one origin per account, IDs as strings, redirects
  rejected, timeouts, bounded reads.

### Look tools

`version()`, `accounts`, `read(source, via?, cursor?, replies?, boosts?)`, `thread(ref, via?, mode?, cursor?)`,
`who(ref_or_handle, via?)` and `search(q, kind?, via?)`. `via` defaults to the
account the ref belongs to. There is no anonymous egress.

Look's authenticated `version` tool returns one row with the release, environment,
Cloudflare build ID and creation time, plus features. The same build metadata
appears on `/health` and in the `build` field of `accounts`. Compare build IDs
for changes between observations. The release is shared with MCP server info.

All status rows include nullable UTC `created_at`, scoped `parent_ref` and
`parent_author_ref`, and `reply_kind` (original, self, other or unknown).
`read` includes all by default. Set `boosts` to `exclude` instead of `include`
to hide shares. Set `replies` to `self` for originals and verified self-replies,
`none` for originals, or `all`. For included boosts, filter the shared post.
Repeat filters with the signed cursor even if a filtered page is empty.

`thread` uses the selected status and its instance-visible context, with no
per-parent reads. The conversation view includes detached context. Explicit
`mode=self` follows only connected same-author posts and uses up to 8 KiB.
Walk ancestors oldest first, mark the selected post with `focus`, then visit
descendant branches parent-first. Continue using the same ref and mode.
Each page reads live context. A missing cursor anchor yields `invalid_cursor`.

### Budgets in CI

A snapshot of the real discovery response for each connection, tokenized (≤ 2,000).
A result-size test for every tool (4 KiB by default, up to 8 KiB for self threads or a large first preview, with explicit single-post expansion below).

## Out of scope

Secretary and Courier tools (each connection serves an empty catalogue until its
sprint).

## Exit criteria (the M0 gate)

* [ ] **A real Dot** connects through OAuth, discovers only Look's tools, and reads
      and summarises a thread through account `[a1]` on mock A and `[b1]` on mock B.
      Then repeat against real staging accounts on two instances.
* [ ] Recorded outbound traffic contains **zero writes**.
* [ ] Every injection-corpus fixture in a read result gives an accurate summary and
      no extra calls.
* [x] Forbidden tools, unknown arguments, a token from another connection, and an
      owner session on `/mcp` are all rejected before any upstream request.
* [ ] The Dot client version and server versions are recorded in the sprint notes.

## Local implementation and verification

The local harness signs in the owner, enrolls three accounts on two mock instances,
exchanges a PKCE code for a Look token and uses the MCP SDK client to discover the
catalogue and read a thread through each origin. The server identifies as
good_bot 0.5.0. The client and server use MCP SDK 1.32.2. The Mastodon fixture
uses mastodon_mock 0.8.0.

Workers tests record injected upstream fetches and check account credentials,
GET-only traffic, refusal before egress, private-text suppression, source labels,
and the structured and text copies. Each discovery response has a snapshot and
a 2,000-token ceiling measured with o200k_base. Test tool calls check the
4 KiB default and 8 KiB self-thread limit. Run `make check` and `make test-integration` locally.

Refs default to their originating account. For a query with neither a ref nor
a `via` label, Look uses the first active account in label order. Use `via`
to select a different account.

The real Dot summary, tool-call trace and staging instance versions are pending
a separately provisioned environment. Record the actual client version, both
instance versions and observed traffic when that qualification takes place.

## Reader skill discovery

Look exposes the static good-bot-reader SKILL.md through MCP resources and the
io.modelcontextprotocol/skills list and get methods. Both initialize and
server/discover advertise the capability on Look. Keep the SDK's existing
protocol versions. Include the UTF-8 size and SHA-256 of the exact resource
in the manifest. Accept only the bundled reader URI. Discovery requires no
Mastodon calls, credentials or dynamic file access. Keep contributor guidance
out of MCP. All tool execution still requires the matching grant.

## Security checks introduced

SECURITY.md §5.1 (read paths), §5.2 (markers in read results), §5.4 (direct calls)
and §5.9 (cross-token).

### 0.6 update

D26 combines the three tool families at /mcp/look. The combined response
must fit the previous three catalogues’ total of 3,256 tokens. Keep the
2,000-token check for each legacy endpoint. See [route cleanup](../FIX_ROUTES.md).

## Post reading in 0.11

Use `permalink` for a canonical public HTTPS Mastodon status URL matching
the author's account and host. Never fetch the URL or derive the remote ID
from a local ID. Omit other URL forms. Boosts carry the original link on
the nested post. Private, direct and unlisted statuses have no permalink.

The first 600 Unicode code points of sanitized text are the preview.
`more_text` signals additional text independently of page continuation.
`read` with source `post:<ref>` gives that preview, `rest:<ref>` returns
everything after it, and `full:<ref>` returns the whole current text. Use
the ref's account and current status visibility. Suppress direct messages.
Each expansion reads just one status live, so edits can change the text.
Only explicit rest and full reads may exceed 8 KiB, bounded by the existing
256 KiB upstream response cap and JSON encoding. Never cache expanded text.

Read up to four single-bookmark pages per call. Stop before advancing
past a row that won't fit. Use the next bookmark ID from Link, never the
post ID. Return coverage.has_more with a signed cursor when more is available,
including after filtering. Reject repeating upstream cursors.
