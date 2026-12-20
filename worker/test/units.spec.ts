import { describe, expect, it } from 'vitest';
import { checkScopes, isCapability, READ_SCOPES, scopesFor } from '../src/capabilities';
import { importMasterKey, open, seal, VaultError } from '../src/crypto/vault';
import { appScopes, revokeToken, UpstreamError, verifyCredentials } from '../src/mastodon/client';
import { parseInstance } from '../src/mastodon/instance';
import { hostOf, parseOwnerHandles } from '../src/owner/config';
import { fromB64, toB64u } from '../src/util/b64';
import { bool, listOf, parseBody, text } from '../src/util/validate';

const KEY = toB64u(new Uint8Array(32).fill(7));

describe('vault', () => {
  it('round-trips and binds the envelope to its associated data', async () => {
    const key = await importMasterKey(KEY);
    const sealed = await seal(key, 'owner|acct_1|token', 'tok_secret');
    expect(sealed).not.toContain('tok_secret');
    expect(await open(key, 'owner|acct_1|token', sealed)).toBe('tok_secret');
    await expect(open(key, 'owner|acct_2|token', sealed)).rejects.toThrow(VaultError);
  });

  it('produces a fresh envelope every time', async () => {
    const key = await importMasterKey(KEY);
    expect(await seal(key, 'a', 'x')).not.toBe(await seal(key, 'a', 'x'));
  });

  it('refuses another master key, tampering and junk', async () => {
    const key = await importMasterKey(KEY);
    const other = await importMasterKey(toB64u(new Uint8Array(32).fill(9)));
    const sealed = await seal(key, 'a', 'x');
    await expect(open(other, 'a', sealed)).rejects.toThrow('does not open');
    const env = JSON.parse(sealed) as Record<string, string>;
    await expect(
      open(key, 'a', JSON.stringify({ ...env, ct: toB64u(new Uint8Array(20)) })),
    ).rejects.toThrow(VaultError);
    await expect(open(key, 'a', 'not json')).rejects.toThrow('not JSON');
    await expect(open(key, 'a', JSON.stringify({ v: 2 }))).rejects.toThrow('unsupported');
  });

  it('requires a 32-byte base64 master key', async () => {
    await expect(importMasterKey(toB64u(new Uint8Array(16)))).rejects.toThrow('32 bytes');
    await expect(importMasterKey('***')).rejects.toThrow('base64');
  });

  it('accepts standard base64 with padding', () => {
    expect([...fromB64('AAEC/w==')]).toEqual([0, 1, 2, 255]);
  });
});

describe('parseInstance', () => {
  it.each([
    ['mastodon.social', false, { host: 'mastodon.social', baseUrl: 'https://mastodon.social' }],
    [' Mastodon.Social. ', false, { host: 'mastodon.social', baseUrl: 'https://mastodon.social' }],
    ['hachyderm.io:443', false, { host: 'hachyderm.io', baseUrl: 'https://hachyderm.io' }],
    ['127.0.0.1:3101', true, { host: '127.0.0.1:3101', baseUrl: 'http://127.0.0.1:3101' }],
    ['localhost:3101', true, { host: 'localhost:3101', baseUrl: 'http://localhost:3101' }],
  ])('accepts %s', (input, loopback, expected) => {
    expect(parseInstance(input, loopback)).toEqual(expected);
  });

  it.each([
    ['127.0.0.1:3101', false],
    ['https://mastodon.social', false],
    ['mastodon.social/path', false],
    ['user@mastodon.social', false],
    ['10.0.0.1', true],
    ['intranet', false],
    ['.evil.example', false],
    ['a..b', false],
    ['mastodon.social:8443', false],
    ['', false],
    [42, false],
    ['x'.repeat(254) + '.io', false],
  ])('rejects %s', (input, loopback) => {
    expect(parseInstance(input, loopback)).toBeNull();
  });
});

describe('capabilities', () => {
  it('maps capabilities to exact scopes', () => {
    expect(scopesFor([])).toEqual([...READ_SCOPES]);
    expect(scopesFor(['lists', 'mutes_blocks'])).toEqual([
      ...READ_SCOPES,
      'write:blocks',
      'write:lists',
      'write:mutes',
    ]);
  });

  it('never grants a forbidden scope for any capability set', () => {
    const all = scopesFor(['mutes_blocks', 'favourites', 'follows', 'lists']);
    for (const s of ['write:statuses', 'write:accounts', 'follow', 'write', 'read', 'push']) {
      expect(all).not.toContain(s);
    }
  });

  it('flags admin scopes as excess', () => {
    expect(checkScopes([...READ_SCOPES, 'admin:read:accounts'], [])).toEqual({
      ok: false,
      reason: 'excess_scopes',
      scopes: ['admin:read:accounts'],
    });
    expect(checkScopes([...READ_SCOPES], [])).toEqual({ ok: true });
  });

  it('recognises capability names', () => {
    expect(isCapability('lists')).toBe(true);
    expect(isCapability('statuses')).toBe(false);
    expect(isCapability(3)).toBe(false);
  });
});

describe('owner handles', () => {
  it('parses OWNER_ACTORS leniently and drops junk', () => {
    expect([...parseOwnerHandles(' @Me@Social.Example, alt@127.0.0.1:3102\njunk  bad@ ')]).toEqual([
      'me@social.example',
      'alt@127.0.0.1:3102',
    ]);
    expect(parseOwnerHandles(undefined).size).toBe(0);
    expect(hostOf('alt@127.0.0.1:3102')).toBe('127.0.0.1:3102');
  });
});

describe('mastodon client', () => {
  const ok = (body: unknown) => () => Promise.resolve(new Response(JSON.stringify(body)));

  it('rejects malformed account payloads', async () => {
    await expect(verifyCredentials(ok({ id: 1 }), 'https://x.example', 't')).rejects.toEqual(
      new UpstreamError('bad_response'),
    );
    await expect(verifyCredentials(ok('str'), 'https://x.example', 't')).rejects.toThrow(
      'bad_response',
    );
    await expect(
      verifyCredentials(() => Promise.resolve(new Response('<html>')), 'https://x.example', 't'),
    ).rejects.toThrow('bad_response');
    await expect(
      verifyCredentials(
        () => Promise.resolve(new Response('x'.repeat(300_000))),
        'https://x.example',
        't',
      ),
    ).rejects.toThrow('bad_response');
  });

  it('decodes split UTF-8 characters in a response exactly at the byte limit', async () => {
    const account = { id: '1', username: 'é', acct: 'a' };
    const bytes = new TextEncoder().encode(JSON.stringify(account));
    const split = bytes.indexOf(0xc3) + 1;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, split));
        controller.enqueue(bytes.slice(split));
        controller.enqueue(new Uint8Array(256 * 1024 - bytes.length).fill(32));
        controller.close();
      },
    });
    const fetch = () => Promise.resolve(new Response(body));
    await expect(verifyCredentials(fetch, 'https://x.example', 't')).resolves.toMatchObject(
      account,
    );
  });

  it('cancels an oversized body even when the reported length is small', async () => {
    let cancelled = false;
    let chunksSent = 0;
    const chunk = new TextEncoder().encode('é'.repeat(65_536));
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(chunk);
        if (++chunksSent === 5) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetch = () => Promise.resolve(new Response(body, { headers: { 'Content-Length': '1' } }));
    await expect(verifyCredentials(fetch, 'https://x.example', 't')).rejects.toEqual(
      new UpstreamError('bad_response', undefined, 'oversized'),
    );
    expect(cancelled).toBe(true);
  });

  it('maps body read failures and missing bodies to fixed errors', async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('upstream detail'));
      },
    });
    await expect(
      verifyCredentials(() => Promise.resolve(new Response(body)), 'https://x.example', 't'),
    ).rejects.toEqual(new UpstreamError('unavailable', undefined, 'body_read'));
    await expect(
      verifyCredentials(() => Promise.resolve(new Response(null)), 'https://x.example', 't'),
    ).rejects.toEqual(new UpstreamError('bad_response'));
  });

  it('treats network errors and redirects as unavailable', async () => {
    await expect(
      verifyCredentials(() => Promise.reject(new Error('dns')), 'https://x.example', 't'),
    ).rejects.toThrow('unavailable');
    const redirect = () =>
      Promise.resolve(
        new Response(null, { status: 302, headers: { Location: 'https://evil.example' } }),
      );
    await expect(verifyCredentials(redirect, 'https://x.example', 't')).rejects.toThrow(
      'unavailable',
    );
  });

  it('reads app scopes as an array or a space-separated string, else null', async () => {
    expect(await appScopes(ok({ scopes: 'read:accounts  write:lists' }), 'https://x', 't')).toEqual(
      ['read:accounts', 'write:lists'],
    );
    expect(await appScopes(ok({ scopes: [1] }), 'https://x', 't')).toBeNull();
    expect(await appScopes(ok(null), 'https://x', 't')).toBeNull();
  });

  it('reports a failed revoke as false', async () => {
    const down = () => Promise.resolve(new Response('', { status: 500 }));
    expect(await revokeToken(down, 'https://x', { clientId: 'a', clientSecret: 'b' }, 't')).toBe(
      false,
    );
  });
});

describe('parseBody', () => {
  const spec = {
    name: { field: text(1, 5), required: true },
    on: { field: bool, required: false },
  };

  it('validates known fields only', () => {
    expect(parseBody(spec, { name: 'ab', on: true })).toEqual({
      ok: true,
      value: { name: 'ab', on: true },
    });
    expect(parseBody(spec, { name: 'toolong' })).toEqual({
      ok: false,
      error: 'invalid_field:name',
    });
    expect(parseBody(spec, { name: 'a', extra: 1 })).toEqual({
      ok: false,
      error: 'unknown_field:extra',
    });
    expect(parseBody(spec, null)).toEqual({ ok: false, error: 'body_not_object' });
  });

  it('enforces list bounds and uniqueness', () => {
    const isStr = (v: unknown): v is string => typeof v === 'string';
    expect(listOf(isStr, 2)(['a', 'b'])).toEqual({ ok: true, value: ['a', 'b'] });
    expect(listOf(isStr, 2)(['a', 'b', 'c'])).toEqual({ ok: false });
    expect(listOf(isStr, 2)('a')).toEqual({ ok: false });
  });
});
