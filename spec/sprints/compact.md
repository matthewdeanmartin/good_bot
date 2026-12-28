# Compact results

Added in 0.17.0. Results carry the same JSON twice: `structuredContent`, and a
text copy for older MCP clients. This records what that costs and what
`compact:true` does about it.

## What reaches the model

Measured on 2026-12-27 with a local MCP server that returned a different word in
each copy, by reading the tool result each client recorded for its model.

| Client | Both copies sent | Text only sent |
|---|---|---|
| Claude Code 2.1.358 | Structured copy only | Text |
| Codex 0.180.0 | Both | Text |
| ChatGPT (Dot) | Not measured. [OpenAI's docs](https://developers.openai.com/plugins/build/mcp-server) describe both as model-facing. | Not measured. `sweep` already relies on it. |

Wire bytes are therefore not a proxy for tokens. The second copy is only
bandwidth in Claude Code and doubles the tokens in Codex. No tool declares an
`outputSchema`, so MCP does not require a structured copy.

## Cost

Nine visible posts from a synthetic Home feed, read to the end. Tokens are counted with
`o200k_base`, so Claude's real counts differ. The live numbers are the
`compact results` snapshot in `worker/test/mcp.spec.ts`.

| | Standard | Compact | Saved |
|---|---|---|---|
| Calls | 6 | 2 | |
| Wire bytes | 15,532 | 4,205 | 73% |
| Tokens, one copy reaches the model | 2,092 | 1,093 | 48% |
| Tokens, both copies reach the model | 4,410 | 1,214 | 72% |

The catalogue grows by 25 tokens.

## Rows

Always kept: `withheld`, `filters`, `cw`, coverage, cursor, `truncated`, author,
permalink, visibility and the `untrusted` fence. Text is cut to 250 characters, as in
`sweep`. Opening one post by ref keeps its full text and drops only the second copy.

`compact.ts` removes named repetition and empty values. It does not pick fields to
keep, so a warning added later is not lost by default. `via` and `instance` are
stated once in coverage. A boost becomes the original post plus `boosted_by` and
`boosted_at`. Its filter warnings are already on the original.

Cursors are positions, so a client may switch `compact` between pages.
