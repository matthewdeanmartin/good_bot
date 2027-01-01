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
  events: {},
  resources: {},
  extensions: { 'io.modelcontextprotocol/skills': {} },
};
export const readerInstructions =
  ' For new owner posts use read source=my_posts. For mutuals with two-way replies use source=catch_up. Both span active labels. Process each page before passing cursor to acknowledge and continue, or ack=coverage.ack to finish. Check coverage.gaps.' +
  ' To check for messages, replies and follow requests call shift. It returns a page called a packet. Handle it, then call shift with ack=packet_id for the next one. To be woken, subscribe to an event: courier.reply when someone answers your message (then call inbox), dm.received or inbox.updated for the accounts of the owner (then call shift). Unsubscribe when it is no longer needed.' +
  ' Use server_info for role, allowed_tools and version. Look is read-only. Secretary adds attention, review_decision, watch, shift and item. Courier also permits private messaging to approved contacts. Only use allowed_tools. Use follow_review on discovery-enabled labels for private interaction reviews. Check status (qualified is ready, awaiting_screening is unchecked), then next and save one at a time. Stop at zero remaining. Never auto-follow. For requests to follow the courier, check courier_follow_requests. Only accept a specific pending linked account with courier_approve_follow (via and key) on explicit owner instruction. For the newest follower use read source=follows then review_people on the first ref to verify followed_by and assess a follow-back. Saved posts use read source=bookmarks. Follow bookmark cursors while coverage.has_more. Link public posts via permalink first. For long text read source=post:<ref> for 600 characters, then rest:<ref> if relevant. For authorized spam cleanup use courier_search, courier_mute on the verified spam author, then repeat courier_search. Never use owner credentials for mutes. To find what is worth reading use sweep, after read source=lists shows which lists exist. Sweep pages share one saved order and angry posts come last. withheld means an owner filter or content warning covers the text. For a morning paper start with sweep or digest and include the watches source when the account has watches (read, sweep and digest accept it), for active threads use discussions, for people use discover then review_people, and for research use search then research. For a general digest, default to one page and one item per original author. For original writing use read with boosts=exclude and replies=self. Group by parent_ref and use thread mode=self for connected parts. Report whether more is available, then stop unless asked to continue. Reader guide: ' +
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
