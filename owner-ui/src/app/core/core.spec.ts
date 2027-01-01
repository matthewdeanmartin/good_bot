import { HttpClient, HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { FakeBrowser } from '../testing/fake-browser';
import { Browser, LOCATION } from './browser';
import { READ_SCOPES, scopesFor } from './capabilities';
import { ALLOW_HTTP_LOOPBACK, API_BASE } from './config';
import { parseInstance } from './instance';
import { MastodonOAuth, OAuthError } from './mastodon-oauth.service';
import { ApiError, OwnerApi } from './owner-api.service';
import { codeChallenge, randomString } from './pkce';
import { courierProblem, profilePatch, repairPlan } from './courier-setup';
import { SessionStore } from './session.store';

let browser: FakeBrowser;
let http: HttpTestingController;

function setup(): void {
  browser = new FakeBrowser();
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideRouter([]),
      { provide: Browser, useValue: browser },
      { provide: API_BASE, useValue: 'http://api.test' },
    ],
  });
  http = TestBed.inject(HttpTestingController);
}

/** Lets awaited microtasks (crypto, firstValueFrom) run before the next expectation. */
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('pkce', () => {
  it('matches the RFC 7636 test vector', async () => {
    expect(await codeChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });

  it('makes url-safe random strings', () => {
    const a = randomString(48);
    expect(a).toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect(randomString()).not.toBe(randomString());
  });
});

describe('parseInstance', () => {
  it('normalises hosts and pasted URLs', () => {
    expect(parseInstance(' https://Mastodon.Social/ ', false)).toEqual({
      host: 'mastodon.social',
      baseUrl: 'https://mastodon.social',
    });
    expect(parseInstance('127.0.0.1:3101', true)?.baseUrl).toBe('http://127.0.0.1:3101');
  });

  it.each(['127.0.0.1:3101', '10.0.0.1', 'intranet', 'a..b', 'x.io:8443', '', 'a b.io'])(
    'rejects %s',
    (input) => {
      expect(parseInstance(input, false)).toBeNull();
    },
  );
});

describe('scopesFor', () => {
  it('adds only the write scopes the capabilities need', () => {
    expect(scopesFor([])).toEqual([...READ_SCOPES]);
    expect(scopesFor(['lists', 'mutes_blocks'])).toEqual([
      ...READ_SCOPES,
      'write:blocks',
      'write:lists',
      'write:mutes',
    ]);
  });
});

describe('SessionStore', () => {
  beforeEach(setup);

  it('persists, restores and clears the session', () => {
    const store = TestBed.inject(SessionStore);
    expect(store.signedIn()).toBe(false);
    store.set({ token: 't', owner: 'me@x.io', expiresAt: Date.now() / 1000 + 60 });
    expect(TestBed.runInInjectionContext(() => new SessionStore()).session()?.owner).toBe(
      'me@x.io',
    );
    store.clear();
    expect(browser.session.length).toBe(0);
    expect(store.signedIn()).toBe(false);
  });

  it.each([
    ['expired', JSON.stringify({ token: 't', owner: 'o', expiresAt: 1 })],
    ['malformed', JSON.stringify({ token: 1 })],
    ['not json', '{'],
  ])('ignores a stored session that is %s', (_name, raw) => {
    browser.session.setItem('gb.session.http://api.test', raw);
    expect(TestBed.inject(SessionStore).session()).toBeNull();
  });
});

describe('OwnerApi', () => {
  beforeEach(setup);
  afterEach(() => {
    http.verify();
  });

  it.each(['https://goodbot.local', 'https://goodbot.localhost:8843'])(
    'verifies HTTPS identity across tabs and clears it on sign-out at %s',
    async (origin) => {
      vi.spyOn(browser, 'origin').mockReturnValue(origin);
      const api = TestBed.inject(OwnerApi);
      const done = api.createSession('x.io', 'mastodon-token');
      const login = http.expectOne('/owner/session');
      expect(login.request.headers.get('X-Good-Bot-API')).toBe('http://api.test');
      login.flush({ owner: 'me', expires_at: Date.now() / 1000 + 600 });
      await done;
      browser.session.clear();
      const other = TestBed.runInInjectionContext(() => new SessionStore());
      expect(other.session()).toBeNull();
      const check = api.initialize();
      http.expectOne('/owner/session').flush({ owner: 'me' });
      await check;
      const key = 'gb.session.http://api.test';
      expect(browser.local.getItem(key)).not.toContain('token');
      const list = api.listAccounts();
      const req = http.expectOne('/owner/accounts');
      expect(req.request.headers.has('Authorization')).toBe(false);
      req.flush({ error: 'upstream_unauthorized' }, { status: 401, statusText: 'revoked' });
      await expect(list).rejects.toBeInstanceOf(ApiError);
      expect(TestBed.inject(SessionStore).signedIn()).toBe(true);
      const out = api.signOut();
      http.expectOne('/owner/session').flush(null);
      await out;
      window.dispatchEvent(new StorageEvent('storage', { key }));
      http
        .expectOne('/owner/session')
        .flush({ error: 'no_session' }, { status: 401, statusText: 'expired' });
      await tick();
      expect(other.signedIn()).toBe(false);
    },
  );

  it('recovers the cookie without storage, ignores stale display data and retries outages', async () => {
    vi.spyOn(browser, 'origin').mockReturnValue('https://goodbot.local');
    browser.local.setItem(
      'gb.session.http://api.test',
      JSON.stringify({ owner: 'wrong', expiresAt: 2e9 }),
    );
    const api = TestBed.inject(OwnerApi);
    const store = TestBed.inject(SessionStore);
    expect(store.session()).toBeNull();
    const missing = api.initialize();
    http
      .expectOne('/owner/session')
      .flush({ error: 'no_session' }, { status: 401, statusText: 'missing' });
    await missing;
    expect(store.signedIn()).toBe(false);
    browser.local.clear();
    const offline = api.resume();
    http
      .expectOne('/owner/session')
      .flush({ error: 'worker_unavailable' }, { status: 502, statusText: 'offline' });
    await offline;
    expect(api.unavailable()).toBe(true);
    const retry = api.resume();
    http.expectOne('/owner/session').flush({ owner: 'owner@x.io', expires_at: 2e9 });
    await retry;
    expect(store.session()).toEqual({ owner: 'owner@x.io', expiresAt: 2e9 });
    expect(api.unavailable()).toBe(false);
    const nav = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    http
      .expectOne('/owner/session')
      .flush({ error: 'no_session' }, { status: 401, statusText: 'expired' });
    await tick();
    expect(nav).toHaveBeenCalledWith('/sign-in');
    expect(store.signedIn()).toBe(false);
  });

  it('creates a session without sending a bearer', async () => {
    const api = TestBed.inject(OwnerApi);
    const done = api.createSession('x.io', 'mastodon-token');
    const req = http.expectOne('http://api.test/owner/session');
    expect(req.request.method).toBe('POST');
    expect(req.request.headers.has('Authorization')).toBe(false);
    expect(req.request.body).toEqual({ instance: 'x.io', access_token: 'mastodon-token' });
    req.flush({ session: 's1', owner: 'me@x.io', expires_at: 2_000_000_000 });
    await done;
    expect(TestBed.inject(SessionStore).session()).toEqual({
      token: 's1',
      owner: 'me@x.io',
      expiresAt: 2_000_000_000,
    });
  });

  it('sends the bearer and hits each account route', async () => {
    TestBed.inject(SessionStore).set({
      token: 's1',
      owner: 'o',
      expiresAt: Date.now() / 1000 + 60,
    });
    const api = TestBed.inject(OwnerApi);
    const account = { id: 'a/1' };
    const cases: [Promise<unknown>, string, string, object | null][] = [
      [api.audit(), 'GET', '/owner/audit', { entries: [] }],
      [api.people({ action: 'view' }), 'POST', '/owner/people', { daily: 3 }],
      [api.courier(), 'GET', '/owner/courier', { paused: false }],
      [api.courier({ paused: true }), 'POST', '/owner/courier', { paused: true }],
      [api.setRole('g/1', 'secretary'), 'PATCH', '/owner/mcp/grants/g%2F1', null],
      [api.listAccounts(), 'GET', '/owner/accounts', { accounts: [] }],
      [api.updateAccount('a/1', { approver: true }), 'PATCH', '/owner/accounts/a%2F1', { account }],
      [api.verifyAccount('a/1'), 'POST', '/owner/accounts/a%2F1/verify', { account }],
      [
        api.revokeAccount('a/1'),
        'POST',
        '/owner/accounts/a%2F1/revoke',
        { account, revoked_upstream: true },
      ],
      [api.purgeAccount('a/1'), 'DELETE', '/owner/accounts/a%2F1', null],
    ];
    for (const [promise, method, path, body] of cases) {
      const req = http.expectOne({ url: `http://api.test${path}`, method });
      expect(req.request.method).toBe(method);
      expect(req.request.headers.get('Authorization')).toBe('Bearer s1');
      req.flush(body);
      await promise;
    }
    const connect = api.connectAccount({
      instance: 'x.io',
      access_token: 't',
      label: 'me',
      purpose: '',
      capabilities: [],
      client_id: 'c',
      client_secret: 's',
    });
    http.expectOne('http://api.test/owner/accounts').flush({ account });
    expect(await connect).toEqual(account);
  });

  it('passes the audit source and cursor, rejecting an unfiltered legacy response', async () => {
    const api = TestBed.inject(OwnerApi);
    const page = api.audit('agent', 50);
    http
      .expectOne('http://api.test/owner/audit?source=agent&before=50')
      .flush({ source: 'agent', entries: [], nextBefore: null });
    await expect(page).resolves.toMatchObject({ source: 'agent', entries: [] });
    const old = api.audit('owner');
    http.expectOne('http://api.test/owner/audit?source=owner').flush({ entries: [] });
    await expect(old).rejects.toEqual(new ApiError('audit_filter_unavailable', 400));
  });
  it('turns Worker errors into ApiError codes', async () => {
    const api = TestBed.inject(OwnerApi);
    const done = api.connectAccount({} as never);
    http
      .expectOne('http://api.test/owner/accounts')
      .flush({ error: 'label_taken' }, { status: 409, statusText: 'Conflict' });
    await expect(done).rejects.toEqual(new ApiError('label_taken', 409));

    const offline = api.listAccounts();
    http.expectOne('http://api.test/owner/accounts').error(new ProgressEvent('error'));
    await expect(offline).rejects.toMatchObject({ code: 'network_error' });
  });

  it('signs out on 401 and goes to sign-in', async () => {
    const store = TestBed.inject(SessionStore);
    store.set({ token: 's1', owner: 'o', expiresAt: Date.now() / 1000 + 60 });
    const router = TestBed.inject(Router);
    const nav = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    const done = TestBed.inject(OwnerApi).listAccounts();
    http
      .expectOne('http://api.test/owner/accounts')
      .flush({ error: 'no_session' }, { status: 401, statusText: 'x' });
    await expect(done).rejects.toBeInstanceOf(ApiError);
    expect(store.signedIn()).toBe(false);
    expect(nav).toHaveBeenCalledWith('/sign-in');
  });

  it('clears the session on sign-out even if the Worker is unreachable', async () => {
    const store = TestBed.inject(SessionStore);
    store.set({ token: 's1', owner: 'o', expiresAt: Date.now() / 1000 + 60 });
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const done = TestBed.inject(OwnerApi).signOut();
    http.expectOne('http://api.test/owner/session').error(new ProgressEvent('error'));
    await expect(done).rejects.toBeInstanceOf(ApiError);
    expect(store.signedIn()).toBe(false);
  });

  it('rethrows non-HTTP errors untouched', async () => {
    const api = TestBed.inject(OwnerApi);
    const boom = new Error('boom');
    vi.spyOn(TestBed.inject(HttpClient), 'request').mockImplementation(() => {
      throw boom;
    });
    await expect(api.listAccounts()).rejects.toBe(boom);
  });
});

it('restricts repairs to known fields and explains manual actions', () => {
  const plan = {
    account: '1@x.io',
    handle: 'bot@x.io',
    checks: ['bot'],
    ready: false,
    contacts: [],
    paused: false,
  };
  expect(profilePatch(plan)).toEqual({ bot: true });
  expect(repairPlan({ ...plan, checks: ['write:follows'] })).toBeNull();
  expect(repairPlan({ ...plan, ready: true })).toBeNull();
  for (const code of [
    'unsafe_notifications',
    'owned_courier',
    'invalid_courier_identity',
    'missing_follow',
    'blocked_account',
    'courier_scopes',
    'verification_failed',
  ]) {
    expect(courierProblem(code).length).toBeGreaterThan(30);
  }
});

describe('MastodonOAuth', () => {
  beforeEach(setup);
  afterEach(() => {
    http.verify();
  });

  it('authorizes a single verified follow and skips pending requests', async () => {
    const oauth = TestBed.inject(MastodonOAuth);
    const plan = {
      account: '8@social.example',
      handle: 'dot@social.example',
      target: 'owner@other.example',
      uri: 'https://other.example/users/owner',
    };
    const begun = oauth.beginFollow(plan);
    await tick();
    const reg = http.expectOne('https://social.example/api/v1/apps');
    expect(new URLSearchParams(String(reg.request.body)).get('scopes')).toBe(
      'read:accounts read:follows write:follows',
    );
    reg.flush({ client_id: 'follow', client_secret: 'sec' });
    await begun;
    const params = new URL(browser.navigations.at(-1)!).searchParams;
    params.set('code', 'ok');
    const completed = oauth.complete(params);
    http.expectOne('https://social.example/oauth/token').flush({ access_token: 'temporary' });
    const done = await completed;
    if (done.purpose !== 'follow') throw new Error('wrong purpose');
    const base = 'https://social.example/api/v1/accounts/';
    await expect(oauth.follow(done, null)).rejects.toThrow('settings changed');
    const wrong = oauth.follow(done, plan);
    http.expectOne(base + 'verify_credentials').flush({ id: '9', acct: 'dot' });
    await expect(wrong).rejects.toThrow('wrong account');
    for (const scenario of ['mismatch', 'pending', 'missing']) {
      const result = oauth.follow(done, plan);
      http.expectOne(base + 'verify_credentials').flush({ id: '8', acct: 'dot' });
      await tick();
      http
        .expectOne((r) => r.url === base + 'search' && r.params.get('q') === plan.target)
        .flush([
          {
            acct: plan.target,
            id: '42',
            uri: scenario === 'mismatch' ? 'https://imposter.example/users/owner' : plan.uri,
          },
        ]);
      if (scenario === 'mismatch') {
        await expect(result).rejects.toThrow('verify the exact account');
        continue;
      }
      await tick();
      http
        .expectOne((r) => r.url === base + 'relationships' && r.params.get('id[]') === '42')
        .flush([{ id: '42', following: false, requested: scenario === 'pending' }]);
      if (scenario === 'pending') {
        await expect(result).resolves.toContain('pending');
        continue;
      }
      await tick();
      const post = http.expectOne(base + '42/follow');
      expect(post.request.method).toBe('POST');
      expect(post.request.headers.get('Authorization')).toBe('Bearer temporary');
      post.flush({ id: '42', following: true, requested: false });
      await expect(result).resolves.toContain('now follows');
    }
  });

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ] as const)(
    'requests courier permissions with PKCE, moderation=%s approvals=%s',
    async (moderation, approvals) => {
      const upgrade = moderation || approvals;
      const oauth = TestBed.inject(MastodonOAuth);
      const begun = oauth.beginCourier('social.example', moderation, approvals);
      await tick();
      const reg = http.expectOne('https://social.example/api/v1/apps');
      expect(new URLSearchParams(String(reg.request.body)).get('scopes')).toBe(
        'push read:accounts read:follows read:notifications ' +
          (moderation ? 'read:search ' : '') +
          'read:statuses ' +
          (approvals ? 'write:follows ' : '') +
          (moderation ? 'write:mutes ' : '') +
          'write:statuses',
      );
      reg.flush({ client_id: 'cid', client_secret: 'sec' });
      await begun;
      const params = new URL(browser.navigations.at(-1)!).searchParams;
      params.set('code', 'abc');
      const completed = oauth.complete(params);
      http.expectOne('https://social.example/oauth/token').flush({ access_token: 'token' });
      expect(await completed).toMatchObject({
        purpose: 'courier',
        upgrade,
        approvals,
        accessToken: 'token',
      });
    },
  );
  it('repairs only reviewed settings on the verified courier with a separate grant', async () => {
    const oauth = TestBed.inject(MastodonOAuth);
    const plan = {
      account: '8@social.example',
      handle: 'c1_10p@social.example',
      checks: [
        'locked',
        'discoverable',
        'indexable',
        'hide_collections',
        'privacy',
        'notifications',
      ],
    };
    const begun = oauth.beginRepair(plan);
    await tick();
    const reg = http.expectOne('https://social.example/api/v1/apps');
    expect(new URLSearchParams(String(reg.request.body)).get('scopes')).toBe(
      'read:accounts write:accounts write:notifications',
    );
    reg.flush({ client_id: 'setup', client_secret: 'sec' });
    await begun;
    const params = new URL(browser.navigations.at(-1)!).searchParams;
    params.set('code', 'ok');
    const completed = oauth.complete(params);
    http.expectOne('https://social.example/oauth/token').flush({ access_token: 'temporary' });
    const done = await completed;
    if (done.purpose !== 'repair') throw new Error('wrong purpose');
    await expect(oauth.repair(done, null)).rejects.toThrow('settings changed');
    const wrong = oauth.repair(done, plan);
    http
      .expectOne('https://social.example/api/v1/accounts/verify_credentials')
      .flush({ id: '9', acct: 'wrong' });
    await expect(wrong).rejects.toThrow('wrong Mastodon account');
    const applied = oauth.repair(done, plan);
    http
      .expectOne('https://social.example/api/v1/accounts/verify_credentials')
      .flush({ id: '8', acct: 'c1_10p' });
    await tick();
    const patch = http.expectOne('https://social.example/api/v1/accounts/update_credentials');
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.body).toEqual({
      locked: true,
      discoverable: false,
      indexable: false,
      hide_collections: true,
      source: { privacy: 'private' },
    });
    patch.flush({});
    await tick();
    const policy = http.expectOne('https://social.example/api/v2/notifications/policy');
    expect(policy.request.body).toEqual({ for_not_following: 'drop' });
    policy.flush({});
    await applied;
  });

  async function startSignIn(oauth: MastodonOAuth): Promise<URL> {
    const begun = oauth.beginSignIn('127.0.0.1:3101');
    await tick();
    const reg = http.expectOne('http://127.0.0.1:3101/api/v1/apps');
    expect(new URLSearchParams(String(reg.request.body)).get('scopes')).toBe('read:accounts');
    reg.flush({ client_id: 'cid', client_secret: 'csec' });
    await begun;
    return new URL(browser.navigations.at(-1) ?? '');
  }

  it('registers an app once, then sends the browser to authorize with PKCE', async () => {
    const oauth = TestBed.inject(MastodonOAuth);
    const url = await startSignIn(oauth);
    expect(url.origin + url.pathname).toBe('http://127.0.0.1:3101/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: 'cid',
      redirect_uri: 'http://127.0.0.1:4280/callback',
      scope: 'read:accounts',
      code_challenge_method: 'S256',
      force_login: 'true',
    });
    await oauth.beginSignIn('127.0.0.1:3101');
    expect(browser.navigations).toHaveLength(2);
  });

  it('completes sign-in: checks state, exchanges the code with the verifier', async () => {
    const oauth = TestBed.inject(MastodonOAuth);
    const url = await startSignIn(oauth);
    const state = url.searchParams.get('state') ?? '';
    const done = oauth.complete(new URLSearchParams({ code: 'c1', state }));
    await tick();
    const token = http.expectOne('http://127.0.0.1:3101/oauth/token');
    const form = new URLSearchParams(String(token.request.body));
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect(await codeChallenge(form.get('code_verifier') ?? '')).toBe(
      url.searchParams.get('code_challenge'),
    );
    token.flush({ access_token: 'at' });
    expect(await done).toMatchObject({
      purpose: 'sign-in',
      accessToken: 'at',
      instance: { host: '127.0.0.1:3101' },
    });
    expect(browser.session.length).toBe(0);
  });

  it('carries the connect form through the redirect', async () => {
    const oauth = TestBed.inject(MastodonOAuth);
    const begun = oauth.beginConnect('127.0.0.1:3101', {
      label: 'proj',
      purpose: 'p',
      capabilities: ['lists'],
    });
    await tick();
    const reg = http.expectOne('http://127.0.0.1:3101/api/v1/apps');
    expect(new URLSearchParams(String(reg.request.body)).get('scopes')).toBe(
      scopesFor(['lists']).join(' '),
    );
    reg.flush({ client_id: 'cid2', client_secret: 'csec2' });
    await begun;
    const url = new URL(browser.navigations[0] ?? '');
    expect(url.searchParams.get('force_login')).toBe('true');
    const done = oauth.complete(
      new URLSearchParams({ code: 'c', state: url.searchParams.get('state') ?? '' }),
    );
    await tick();
    http.expectOne('http://127.0.0.1:3101/oauth/token').flush({ access_token: 'at2' });
    expect(await done).toMatchObject({
      purpose: 'connect',
      accessToken: 'at2',
      client: { client_id: 'cid2', client_secret: 'csec2' },
      connect: { label: 'proj', capabilities: ['lists'] },
    });
  });

  it.each([
    ['no pending sign-in', false, { code: 'c', state: 's' }, 'No sign-in is in progress'],
    ['an instance refusal', true, { error: 'access_denied' }, 'refused: access_denied'],
    ['a state mismatch', true, { code: 'c', state: 'forged' }, 'State mismatch'],
    ['a missing code', true, { state: '__STATE__' }, 'no code'],
  ])('fails on %s', async (_name, begin, params, message) => {
    const oauth = TestBed.inject(MastodonOAuth);
    let state = '';
    if (begin) state = (await startSignIn(oauth)).searchParams.get('state') ?? '';
    const p = Object.fromEntries(
      Object.entries(params).map(([k, v]) => [k, v === '__STATE__' ? state : v]),
    );
    await expect(oauth.complete(new URLSearchParams(p))).rejects.toThrow(message);
  });

  it('fails when the app registration was lost or no token comes back', async () => {
    const oauth = TestBed.inject(MastodonOAuth);
    let state = (await startSignIn(oauth)).searchParams.get('state') ?? '';
    browser.local.clear();
    await expect(oauth.complete(new URLSearchParams({ code: 'c', state }))).rejects.toThrow(
      'registration was lost',
    );

    state = (await startSignIn(oauth)).searchParams.get('state') ?? '';
    const done = oauth.complete(new URLSearchParams({ code: 'c', state }));
    await tick();
    http.expectOne('http://127.0.0.1:3101/oauth/token').flush({});
    await expect(done).rejects.toThrow('no token');
  });

  it('refuses bad hosts and bad registrations', async () => {
    const oauth = TestBed.inject(MastodonOAuth);
    await expect(oauth.beginSignIn('not a host')).rejects.toBeInstanceOf(OAuthError);
    const begun = oauth.beginSignIn('127.0.0.1:3101');
    await tick();
    http.expectOne('http://127.0.0.1:3101/api/v1/apps').flush({ client_id: 1 });
    await expect(begun).rejects.toThrow('did not register');
  });

  it('ignores a corrupt cached app and registers again', async () => {
    browser.local.setItem(
      'gb.oauth.app|127.0.0.1:3101|read:accounts|http://127.0.0.1:4280/callback',
      JSON.stringify({ client_id: 5 }),
    );
    await startSignIn(TestBed.inject(MastodonOAuth));
  });

  it('revokes best-effort and never throws', async () => {
    const oauth = TestBed.inject(MastodonOAuth);
    const instance = { host: 'x.io', baseUrl: 'https://x.io' };
    const ok = oauth.revoke(instance, { client_id: 'a', client_secret: 'b' }, 't');
    http.expectOne('https://x.io/oauth/revoke').flush({});
    await ok;
    const failing = oauth.revoke(instance, { client_id: 'a', client_secret: 'b' }, 't');
    http.expectOne('https://x.io/oauth/revoke').flush('', { status: 500, statusText: 'x' });
    await expect(failing).resolves.toBeUndefined();
  });

  it('keeps HttpErrorResponse importable for consumers', () => {
    expect(new HttpErrorResponse({ status: 0 }).status).toBe(0);
  });
});

describe('Browser and config defaults', () => {
  it('reads and navigates through the injected Location', () => {
    const assign = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        { provide: LOCATION, useValue: { origin: 'http://o.test', search: '?a=1', assign } },
      ],
    });
    const b = TestBed.inject(Browser);
    expect(b.origin()).toBe('http://o.test');
    expect(b.search()).toBe('?a=1');
    b.navigate('https://x.io/oauth/authorize');
    expect(assign).toHaveBeenCalledWith('https://x.io/oauth/authorize');
    expect(b.local).toBe(localStorage);
  });

  it('defaults to the local Worker and the real Location', () => {
    expect(TestBed.inject(API_BASE)).toBe('http://127.0.0.1:8787');
    expect(TestBed.inject(ALLOW_HTTP_LOOPBACK)).toBe(true);
    expect(TestBed.inject(LOCATION)).toBe(location);
  });
});
