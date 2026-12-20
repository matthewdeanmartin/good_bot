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
  purpose: 'sign-in' | 'connect' | 'courier';
  connect?: ConnectForm;
}

export type Completed =
  | { purpose: 'courier'; instance: Instance; accessToken: string; client: AppCredentials }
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

  async beginCourier(host: string): Promise<void> {
    await this.begin(
      host,
      ['read:accounts', 'read:follows', 'read:notifications', 'read:statuses', 'write:statuses'],
      'courier',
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
    if (pending.purpose === 'courier')
      return { purpose: 'courier', instance, accessToken: token.access_token, client };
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
  ): Promise<void> {
    const instance = this.instance(host);
    const scope = scopes.join(' ');
    const client = this.cachedApp(instance, scope) ?? (await this.registerApp(instance, scope));
    const verifier = randomString(48);
    const state = randomString(24);
    const pending: Pending = { state, verifier, host: instance.host, scopes: scope, purpose };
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
      // Connecting a second account on the same instance needs a fresh login.
      force_login: purpose === 'connect' ? 'true' : 'false',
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
