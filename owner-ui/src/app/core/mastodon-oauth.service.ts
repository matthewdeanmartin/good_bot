import { profilePatch } from './courier-setup';
import type { FollowPlan, RepairPlan } from './courier-setup';
import { Problems } from './problems';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Browser } from './browser';
import type { Capability } from './capabilities';
import { SIGN_IN_SCOPES, scopesFor } from './capabilities';
import { ALLOW_HTTP_LOOPBACK, CLIENT_NAME } from './config';
import type { Instance } from './instance';
import { parseInstance } from './instance';
import { codeChallenge, randomString } from './pkce';

export interface ConnectForm {
  /** Replace the token of this enrolled account instead of adding one. */
  reconnect?: string;
  courier_ok?: boolean;
  label: string;
  purpose: string;
  capabilities: Capability[];
}

interface AppCredentials {
  client_id: string;
  client_secret: string;
}

interface Pending {
  state: string;
  verifier: string;
  host: string;
  scopes: string;
  purpose:
    'sign-in' | 'connect' | 'courier' | 'courier-upgrade' | 'moderation' | 'repair' | 'follow';
  follow?: FollowPlan;
  repair?: RepairPlan;
  connect?: ConnectForm;
}

export type Completed =
  | {
      purpose: 'follow';
      follow: FollowPlan;
      instance: Instance;
      accessToken: string;
      client: AppCredentials;
    }
  | {
      purpose: 'repair';
      repair: RepairPlan;
      instance: Instance;
      accessToken: string;
      client: AppCredentials;
    }
  | {
      purpose: 'courier';
      upgrade: boolean;
      approvals: boolean;
      instance: Instance;
      accessToken: string;
      client: AppCredentials;
    }
  | { purpose: 'sign-in'; instance: Instance; accessToken: string; client: AppCredentials }
  | {
      purpose: 'connect';
      instance: Instance;
      accessToken: string;
      client: AppCredentials;
      connect: ConnectForm;
    };

export class OAuthError extends Error {}

const PENDING_KEY = 'gb.oauth.pending';

/**
 * Mastodon OAuth (authorization code + PKCE S256), done entirely in the owner's
 * browser. One app registration per instance and scope set is cached; the
 * client secret is only ever sent to the instance itself and, when connecting
 * an account, to the Worker (which needs it to revoke the token later).
 */
@Injectable({ providedIn: 'root' })
export class MastodonOAuth {
  private readonly problems = inject(Problems);
  private readonly http = inject(HttpClient);
  private readonly browser = inject(Browser);
  private readonly allowLoopback = inject(ALLOW_HTTP_LOOPBACK);

  redirectUri(): string {
    return `${this.browser.origin()}/callback`;
  }

  /** `upgrade` replaces the token of the connected courier instead of adding one. */
  async beginCourier(
    host: string,
    moderation = false,
    approvals = false,
    upgrade = moderation || approvals,
  ): Promise<void> {
    await this.begin(
      host,
      [
        'push',
        'read:accounts',
        'read:follows',
        'read:notifications',
        ...(moderation ? ['read:search'] : []),
        'read:statuses',
        ...(approvals ? ['write:follows'] : []),
        ...(moderation ? ['write:mutes'] : []),
        'write:statuses',
      ],
      upgrade ? 'courier-upgrade' : 'courier',
    );
  }

  async beginFollow(plan: FollowPlan) {
    await this.begin(
      plan.account.split('@')[1] ?? '',
      ['read:accounts', 'read:follows', 'write:follows'],
      'follow',
      undefined,
      undefined,
      plan,
    );
  }

  async follow(done: Extract<Completed, { purpose: 'follow' }>, current: FollowPlan | null) {
    const { instance, accessToken, follow } = done;
    if (
      current?.account !== follow.account ||
      follow.handle !== current.handle ||
      follow.target !== current.target ||
      follow.uri !== current.uri ||
      !current.account.endsWith('@' + instance.host)
    )
      throw new OAuthError(
        'The follow settings changed. Check the Courier account again before continuing.',
      );
    const options = {
      headers: { Authorization: 'Bearer ' + accessToken },
      redirect: 'error' as const,
    };
    const base = instance.baseUrl + '/api/v1/accounts/';
    const me = await firstValueFrom(
      this.http.get<{ id: string; acct: string }>(base + 'verify_credentials', options),
    );
    if (
      me.id + '@' + instance.host !== current.account ||
      me.acct.toLowerCase() + '@' + instance.host !== current.handle
    )
      throw new OAuthError(
        'You signed in as the wrong account. Sign in as ' +
          current.handle +
          ' to follow ' +
          current.target +
          '.',
      );
    const results = await firstValueFrom(
      this.http.get<
        { id: string; uri: string; acct: string; moved?: unknown; suspended?: boolean }[]
      >(base + 'search', {
        ...options,
        params: { q: current.target, resolve: 'true', limit: '5' },
      }),
    );
    const target = results.find(
      (a) =>
        a.uri === current.uri &&
        !a.moved &&
        !a.suspended &&
        (a.acct.includes('@') ? a.acct : a.acct + '@' + instance.host).toLowerCase() ===
          current.target,
    );
    if (!target || !/^\d{1,40}$/.test(target.id) || target.id === me.id)
      throw new OAuthError(
        'Could not verify the exact account ' + current.target + '. No follow request was sent.',
      );
    interface Relationship {
      id: string;
      following: unknown;
      requested: unknown;
    }
    const [before] = await firstValueFrom(
      this.http.get<Relationship[]>(base + 'relationships', {
        ...options,
        params: { 'id[]': target.id },
      }),
    );
    if (
      before?.id !== target.id ||
      typeof before.following !== 'boolean' ||
      typeof before.requested !== 'boolean'
    )
      throw new OAuthError(
        'Could not check whether Dot already follows this account. No request was sent.',
      );
    const after =
      before.following || before.requested
        ? before
        : await firstValueFrom(
            this.http.post<Relationship>(base + target.id + '/follow', {}, options),
          );
    if (after.id !== target.id || (after.following !== true && after.requested !== true))
      throw new OAuthError('Mastodon could not confirm the follow. Check again before retrying.');
    return after.following === true
      ? current.handle + ' now follows ' + current.target + '.'
      : 'Follow request pending. Sign in as ' +
          current.target +
          ' on Mastodon and accept the request from ' +
          current.handle +
          '.';
  }

  async beginRepair(plan: RepairPlan): Promise<void> {
    const scopes = ['read:accounts'];
    if (Object.keys(profilePatch(plan)).length) scopes.push('write:accounts');
    if (plan.checks.includes('notifications')) scopes.push('write:notifications');
    await this.begin(plan.account.split('@')[1] ?? '', scopes, 'repair', undefined, plan);
  }

  async repair(
    done: Extract<Completed, { purpose: 'repair' }>,
    current: RepairPlan | null,
  ): Promise<void> {
    const { instance, accessToken, repair } = done;
    const mismatch =
      'The Courier account settings changed or the wrong Mastodon account was selected. Return to the Courier account page and check again.';
    if (
      current?.account !== repair.account ||
      current.handle !== repair.handle ||
      current.checks.join(',') !== repair.checks.join(',') ||
      !current.account.endsWith('@' + instance.host)
    )
      throw new OAuthError(mismatch);
    const options = {
      headers: { Authorization: 'Bearer ' + accessToken },
      redirect: 'error' as const,
    };
    const base = instance.baseUrl + '/api/';
    const me = await firstValueFrom(
      this.http.get<{ id: string; acct: string }>(base + 'v1/accounts/verify_credentials', options),
    );
    if (
      me.id + '@' + instance.host !== current.account ||
      me.acct.toLowerCase() + '@' + instance.host !== current.handle
    )
      throw new OAuthError(mismatch);
    const patch = profilePatch(current);
    if (Object.keys(patch).length)
      await firstValueFrom(
        this.http.patch(base + 'v1/accounts/update_credentials', patch, options),
      );
    if (current.checks.includes('notifications'))
      await firstValueFrom(
        this.http.patch(base + 'v2/notifications/policy', { for_not_following: 'drop' }, options),
      );
  }

  async beginSignIn(host: string): Promise<void> {
    await this.begin(host, [...SIGN_IN_SCOPES], 'sign-in');
  }

  async beginConnect(host: string, form: ConnectForm): Promise<void> {
    await this.begin(host, scopesFor(form.capabilities), 'connect', form);
  }

  /** Finishes the redirect: checks `state`, exchanges the code for a token. */
  async complete(params: URLSearchParams): Promise<Completed> {
    const raw = this.browser.session.getItem(PENDING_KEY);
    this.browser.session.removeItem(PENDING_KEY);
    if (raw === null) throw new OAuthError('No sign-in is in progress. Start again.');
    const pending = JSON.parse(raw) as Pending;
    const denied = params.get('error');
    if (denied !== null)
      throw new OAuthError(
        `The instance refused: ${denied === 'access_denied' ? denied : 'authorization declined'}`,
      );
    if (params.get('state') !== pending.state) throw new OAuthError('State mismatch. Start again.');
    const code = params.get('code');
    if (code === null || code === '') throw new OAuthError('The instance sent no code.');

    const instance = this.instance(pending.host);
    const client = this.cachedApp(instance, pending.scopes);
    if (client === null) throw new OAuthError('App registration was lost. Start again.');
    const body = new HttpParams({
      fromObject: {
        grant_type: 'authorization_code',
        code,
        client_id: client.client_id,
        client_secret: client.client_secret,
        redirect_uri: this.redirectUri(),
        code_verifier: pending.verifier,
        scope: pending.scopes,
      },
    });
    const token = await firstValueFrom(
      this.http.post<{ access_token?: unknown }>(`${instance.baseUrl}/oauth/token`, body),
    );
    if (typeof token.access_token !== 'string')
      throw new OAuthError('The instance returned no token.');
    if (pending.purpose === 'connect' && pending.connect !== undefined) {
      return {
        purpose: 'connect',
        instance,
        accessToken: token.access_token,
        client,
        connect: pending.connect,
      };
    }
    if (pending.purpose === 'follow' && pending.follow)
      return {
        purpose: 'follow',
        follow: pending.follow,
        instance,
        accessToken: token.access_token,
        client,
      };
    if (pending.purpose === 'repair' && pending.repair)
      return {
        purpose: 'repair',
        repair: pending.repair,
        instance,
        accessToken: token.access_token,
        client,
      };
    if (
      pending.purpose === 'courier' ||
      pending.purpose === 'courier-upgrade' ||
      pending.purpose === 'moderation'
    )
      return {
        purpose: 'courier',
        upgrade: pending.purpose !== 'courier',
        approvals: pending.scopes.split(' ').includes('write:follows'),
        instance,
        accessToken: token.access_token,
        client,
      };
    return { purpose: 'sign-in', instance, accessToken: token.access_token, client };
  }

  /** Best-effort revoke of a token the UI no longer needs (the sign-in token). */
  async revoke(instance: Instance, client: AppCredentials, token: string): Promise<void> {
    const body = new HttpParams({
      fromObject: { client_id: client.client_id, client_secret: client.client_secret, token },
    });
    try {
      await firstValueFrom(this.http.post(`${instance.baseUrl}/oauth/revoke`, body));
    } catch {
      this.problems.warning.set(
        'Mastodon could not confirm token revocation. Review authorized applications on that instance.',
      );
    }
  }

  private instance(host: string): Instance {
    const instance = parseInstance(host, this.allowLoopback);
    if (instance === null) throw new OAuthError('That is not a Mastodon instance host.');
    return instance;
  }

  private async begin(
    host: string,
    scopes: string[],
    purpose: Pending['purpose'],
    connect?: ConnectForm,
    repair?: RepairPlan,
    follow?: FollowPlan,
  ): Promise<void> {
    const instance = this.instance(host);
    const scope = scopes.join(' ');
    const client = this.cachedApp(instance, scope) ?? (await this.registerApp(instance, scope));
    const verifier = randomString(48);
    const state = randomString(24);
    const pending: Pending = { state, verifier, host: instance.host, scopes: scope, purpose };
    if (follow) pending.follow = follow;
    if (repair) pending.repair = repair;
    if (connect !== undefined) pending.connect = connect;
    this.browser.session.setItem(PENDING_KEY, JSON.stringify(pending));
    const url = new URL(`${instance.baseUrl}/oauth/authorize`);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: this.redirectUri(),
      scope,
      state,
      code_challenge: await codeChallenge(verifier),
      code_challenge_method: 'S256',
      // The active Mastodon browser session may belong to the courier.
      force_login: 'true',
    }).toString();
    this.browser.navigate(url.toString());
  }

  private appKey(instance: Instance, scope: string): string {
    return `gb.oauth.app|${instance.host}|${scope}|${this.redirectUri()}`;
  }

  private cachedApp(instance: Instance, scope: string): AppCredentials | null {
    const raw = this.browser.local.getItem(this.appKey(instance, scope));
    if (raw === null) return null;
    const app = JSON.parse(raw) as Partial<AppCredentials>;
    return typeof app.client_id === 'string' && typeof app.client_secret === 'string'
      ? { client_id: app.client_id, client_secret: app.client_secret }
      : null;
  }

  private async registerApp(instance: Instance, scope: string): Promise<AppCredentials> {
    const body = new HttpParams({
      fromObject: { client_name: CLIENT_NAME, redirect_uris: this.redirectUri(), scopes: scope },
    });
    const app = await firstValueFrom(
      this.http.post<Partial<AppCredentials>>(`${instance.baseUrl}/api/v1/apps`, body),
    );
    if (typeof app.client_id !== 'string' || typeof app.client_secret !== 'string') {
      throw new OAuthError('The instance did not register the app.');
    }
    const creds = { client_id: app.client_id, client_secret: app.client_secret };
    this.browser.local.setItem(this.appKey(instance, scope), JSON.stringify(creds));
    return creds;
  }
}
