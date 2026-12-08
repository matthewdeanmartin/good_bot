import type { Fetch } from '../src/mastodon/client';

export interface FakeAccount {
  instance: string;
  id: string;
  username: string;
  /** Defaults to `username` (a local account). */
  acct?: string;
  /** App scopes behind this token; `null` makes apps/verify_credentials fail. */
  scopes: string[] | null;
}

/**
 * A multi-instance fake Mastodon for unit tests. Tokens map to accounts;
 * `failures` forces an HTTP status per host. Every request is recorded so tests
 * can assert which hosts were (not) contacted.
 */
export class FakeMastodon {
  readonly calls: { method: string; url: string; body: string }[] = [];
  readonly failures = new Map<string, number>();
  readonly revoked = new Set<string>();

  constructor(readonly tokens: Map<string, FakeAccount>) {}

  hostsContacted(): Set<string> {
    return new Set(this.calls.map((c) => new URL(c.url).host));
  }

  readonly fetch: Fetch = (input, init) => Promise.resolve(this.respond(input, init));

  private respond(input: string, init: RequestInit | undefined): Response {
    const url = new URL(input);
    const body = typeof init?.body === 'string' ? init.body : '';
    this.calls.push({ method: init?.method ?? 'GET', url: input, body });
    const forced = this.failures.get(url.host);
    if (forced !== undefined)
      return new Response('{"error":"secret upstream text"}', { status: forced });

    const auth = new Headers(init?.headers).get('Authorization') ?? '';
    const token = auth.replace(/^Bearer /, '');
    const account = this.tokens.get(token);
    const local = account?.instance === url.host;

    switch (url.pathname) {
      case '/api/v1/accounts/verify_credentials':
        if (!local || this.revoked.has(token)) return json({ error: 'invalid' }, 401);
        return json({
          id: account.id,
          username: account.username,
          acct: account.acct ?? account.username,
          uri: `https://${account.instance}/users/${account.username}`,
        });
      case '/api/v1/apps/verify_credentials':
        if (!local || account.scopes === null) return json({ error: 'invalid' }, 401);
        return json({ name: 'good_bot', scopes: account.scopes });
      case '/oauth/revoke': {
        const form = new URLSearchParams(body);
        this.revoked.add(form.get('token') ?? '');
        return json({});
      }
      default:
        return json({ error: 'not found' }, 404);
    }
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
