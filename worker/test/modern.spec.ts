import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import { createApp } from '../src/app';

const app = createApp({ fetch: () => Promise.reject(new Error('no Mastodon request expected')) });
const _meta = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'modern', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': {},
};
async function call(
  method: string,
  params: object = {},
  headers: Record<string, string> = {},
  connection = 'look',
) {
  const res = await app.request(
    'https://good-bot.test/mcp/' + connection,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': method,
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta } }),
    },
    env,
  );
  // Never a stream, which would keep the Worker running.
  expect(res.headers.get('content-type')).toContain('application/json');
  return {
    status: res.status,
    ...(await res.json<{
      result?: Record<string, unknown>;
      error?: { code: number; message: string; data?: object };
    }>()),
  };
}

it('serves MCP 2026-07-28 without a handshake', async () => {
  const discovered = await call('server/discover');
  expect(discovered).toMatchObject({
    status: 200,
    result: {
      supportedVersions: ['2026-07-28'],
      capabilities: {
        tools: { listChanged: false },
        events: {},
        extensions: { 'io.modelcontextprotocol/events': {} },
      },
    },
  });
  const { result } = await call('tools/list');
  expect((result?.['tools'] as { name: string }[]).map((t) => t.name)).toContain('server_info');
  expect((await call('events/list')).result?.['events']).toHaveLength(3);
  expect((await call('skills/list')).result?.['skills']).toHaveLength(1);
  // The same guard as for older clients: everything needs a connection.
  const denied = await call(
    'tools/call',
    { name: 'server_info', arguments: {} },
    { 'Mcp-Name': 'server_info' },
  );
  expect(denied.result).toMatchObject({
    isError: true,
    _meta: { 'mcp/www_authenticate': [expect.stringContaining('/mcp/look')] },
  });
});
it('accepts event requests without the name header, and refuses open streams', async () => {
  const params = {
    name: 'courier.reply',
    delivery: { mode: 'webhook', url: 'https://agent.example/x', secret: 'x' },
  };
  for (const headers of [{}, { 'Mcp-Name': 'courier.reply' }])
    expect((await call('events/subscribe', params, headers)).error).toMatchObject({
      code: -32024,
      data: { reason: 'authentication_required' },
    });
  expect((await call('events/subscribe', { ...params, name: 'Nope!' })).status).toBe(400);
  expect(
    (await call('subscriptions/listen', { notifications: { toolsListChanged: true } })).error,
  ).toBeDefined();
  expect((await call('events/list', {}, {}, 'courier')).error?.code).toBe(-32601);
});
