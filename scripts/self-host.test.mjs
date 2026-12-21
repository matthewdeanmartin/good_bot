import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createdId, render, validate } from './self-host.mjs';

const template = readFileSync('worker/wrangler.toml', 'utf8');
const databaseId = '11111111-1111-1111-1111-111111111111';
const client = { id: 'reader', callback: 'https://agent.example/finish?name=$&' };
const profile = { databaseId, console: 'https://goodbot.localhost:8843', clients: [client] };
test('repository template has no personal bindings and a profile only affects its environment', () => {
  assert.equal(template.match(/database_id = "00000000-0000-0000-0000-000000000000"/g)?.length, 2);
  assert.equal(template.match(/MCP_CLIENTS = "\[\]"/g)?.length, 2);
  assert.equal(template.match(/MCP_REDIRECT_URI = ""/g)?.length, 2);
  for (const mode of ['production', 'staging']) {
    const sections = render(template, mode, profile).split(/^\[env\.staging\]\r?$/m);
    const target = mode === 'staging' ? 1 : 0;
    for (const value of [databaseId, client.callback, profile.console]) {
      assert.ok(sections[target].includes(value));
      assert.ok(!sections[1 - target].includes(value));
    }
  }
});
test('reject incomplete profiles, duplicate client IDs and non-HTTPS callbacks', () => {
  for (const override of [
    { databaseId: '' },
    { console: 'https://other.example' },
    { clients: [client, client] },
    ...['http://a.example', 'https://user@host.example/', 'https://host.example/#bad'].map(
      (callback) => ({ clients: [{ ...client, callback }] }),
    ),
  ])
    assert.throws(() => validate({ ...profile, ...override }));
  validate({ ...profile, clients: [] });
  assert.throws(() => render(template, 'unknown', profile));
});
test('parse Wrangler TOML or JSON output and fail closed on missing ID', () => {
  assert.equal(createdId('database_id = "' + databaseId + '"'), databaseId);
  assert.equal(createdId(JSON.stringify({ database_id: databaseId })), databaseId);
  assert.throws(() => createdId('missing'));
});
