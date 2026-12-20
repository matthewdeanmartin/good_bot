import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { proxyOwner } from './owner-proxy.mjs';

const base = 'https://staging.example';
const token = 't'.repeat(43);
async function request(method, headers, send, path = '/owner/session') {
  const req = Object.assign(Readable.from([]), {
    method,
    url: path,
    headers: {
      host: 'goodbot.local',
      origin: 'https://goodbot.local',
      'x-good-bot-api': base,
      ...headers,
    },
  });
  const res = {
    setHeader(key, val) {
      this[key] = val;
    },
    writeHead(status) {
      this.status = status;
      return this;
    },
    end(data) {
      this.data = data;
    },
  };
  await proxyOwner(req, res, () => base, send);
  return res;
}
test('only the matching Worker receives the bearer, sign-out expires it even offline', async () => {
  const login = await request('POST', {}, () =>
    Response.json(
      { session: token, owner: 'me', expires_at: Math.floor(Date.now() / 1000) + 86400 },
      { status: 201 },
    ),
  );
  assert.equal(login.status, 201);
  assert.ok(!login.data.includes(token));
  assert.match(
    login['Set-Cookie'],
    /^__Host-gb-.*; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=\d+/,
  );
  const cookie = login['Set-Cookie'].split(';')[0];
  let options;
  const result = await request('GET', { cookie, origin: undefined }, (_, init) => {
    options = init;
    return Response.json({ owner: 'me', expires_at: Math.floor(Date.now() / 1000) + 360 * 86400 });
  });
  assert.equal(result.status, 200);
  assert.ok(
    result['Set-Cookie'].startsWith(cookie + '; Path=/; Secure; HttpOnly; SameSite=Strict;'),
  );
  assert.ok(Number(result['Set-Cookie'].split('Max-Age=')[1]) > 359 * 86400);
  assert.ok(!result.data.includes(token));
  assert.equal(options.headers.Authorization, 'Bearer ' + token);
  assert.equal(options.redirect, 'error');
  const logout = await request('DELETE', { cookie }, () => {
    throw Error('offline');
  });
  assert.match(logout['Set-Cookie'], /Max-Age=0$/);
});
test('rejects cross-site, stale builds, missing sessions and paths outside owner API', async () => {
  let calls = 0;
  const send = () => {
    calls++;
  };
  for (const headers of [
    { origin: 'https://other.example' },
    { 'x-good-bot-api': 'https://other.example' },
    { 'sec-fetch-site': 'cross-site' },
  ]) {
    assert.equal((await request('POST', headers, send)).status, 403);
  }
  assert.equal((await request('GET', {}, send)).status, 401);
  assert.equal((await request('POST', {}, send, '/owner/../mcp/look')).status, 403);
  assert.equal(calls, 0);
});
