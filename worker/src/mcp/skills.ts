import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  ErrorCode,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import text from '../../../.agents/skills/good-bot-reader/SKILL.md';
import { sha256Hex } from '../util/b64';

const name = 'good-bot-reader';
const uri = 'skill://good-bot/' + name + '/SKILL.md';
// A single bundled document. Never resolve a client-supplied path or URL.
const header = /^---\r?\nname: good-bot-reader\r?\ndescription: ([^\r\n]+)\r?\n---\r?\n/.exec(text);
if (!header?.[1]) throw new Error('invalid_reader_frontmatter');
const frontmatter = { name, description: header[1] };
const resource = { uri, ...frontmatter, mimeType: 'text/markdown' };
const complete = { resultType: 'complete', cacheScope: 'public', ttlMs: 300000 };
export const readerCapabilities = {
  tools: {},
  resources: {},
  extensions: { 'io.modelcontextprotocol/skills': {} },
};
export const readerInstructions =
  ' Look is read-only. Use server_info for the deployed version. For a morning paper start with digest, for active threads use discussions, for people use discover then review_people, and for research use search then research. For a general digest, default to one page and one item per original author. For original writing use read with boosts=exclude and replies=self. Group by parent_ref and use thread mode=self for connected parts. Report whether more is available, then stop unless asked to continue. Reader guide: ' +
  uri;

async function manifest() {
  return {
    uri,
    frontmatter,
    resources: [
      {
        uri,
        digest: 'sha256:' + (await sha256Hex(text)),
        size: new TextEncoder().encode(text).byteLength,
      },
    ],
  };
}
function requireReader(requested: string) {
  if (requested !== uri) throw new McpError(ErrorCode.InvalidParams, 'Unknown skill resource');
}
export function registerReader(
  server: McpServer,
  instructions: string,
  serverInfo: { name: string; version: string },
) {
  const rpc = server.server;
  rpc.setRequestHandler(z.object({ method: z.literal('server/discover') }), () => ({
    ...complete,
    supportedVersions: SUPPORTED_PROTOCOL_VERSIONS,
    capabilities: readerCapabilities,
    _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
    instructions,
  }));
  rpc.setRequestHandler(z.object({ method: z.literal('skills/list') }), async () => ({
    ...complete,
    skills: [await manifest()],
  }));
  rpc.setRequestHandler(
    z.object({ method: z.literal('skills/get'), params: z.object({ uri: z.string() }) }),
    async ({ params }) => {
      requireReader(params.uri);
      return { ...complete, skill: await manifest() };
    },
  );
  rpc.setRequestHandler(ListResourcesRequestSchema, () => ({ ...complete, resources: [resource] }));
  rpc.setRequestHandler(ListResourceTemplatesRequestSchema, () => ({
    ...complete,
    resourceTemplates: [],
  }));
  rpc.setRequestHandler(ReadResourceRequestSchema, ({ params }) => {
    requireReader(params.uri);
    return { ...complete, contents: [{ uri, mimeType: resource.mimeType, text }] };
  });
}
