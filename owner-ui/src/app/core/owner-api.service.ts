import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import type { Capability } from './capabilities';
import { API_BASE } from './config';
import { Problems } from './problems';
import { SessionStore } from './session.store';

export type AuditSource = 'all' | 'agent' | 'owner' | 'background' | 'other';
export interface AuditEntry {
  source: Exclude<AuditSource, 'all'>;
  id: number;
  at: number;
  actor: string;
  action: string;
  target: string | null;
  outcome: string;
  detail: string | null;
}
export type DotRole = 'look' | 'secretary' | 'courier';
export interface Grant {
  role: DotRole;
  id: string;
  audience: string;
  created_at: number;
  calls: number;
}
export interface Account {
  id: string;
  label: string;
  handle: string;
  instance: string;
  purpose: string;
  capabilities: Capability[];
  scopes_granted: string[] | null;
  approver: boolean;
  courier_ok: boolean;
  secondary_attention: boolean;
  discovery: boolean;
  status: 'active' | 'revoked';
  health: string;
  created_at: number;
  last_verified_at: number | null;
}

export interface ConnectRequest {
  instance: string;
  access_token: string;
  label: string;
  purpose: string;
  capabilities: Capability[];
  client_id: string;
  client_secret: string;
}

export type AccountPatch = Partial<
  Pick<
    Account,
    'label' | 'purpose' | 'approver' | 'courier_ok' | 'secondary_attention' | 'discovery'
  >
>;

/** An error from the Worker, carrying its fixed error code. */
export interface MissingFollow {
  handle: string;
  uri: string;
  status: 'missing' | 'pending' | 'syncing' | 'mismatch' | 'unknown';
}
export interface CourierState {
  moderation?: boolean;
  missing?: MissingFollow[];
  paused: boolean;
  ready: boolean;
  account?: string;
  error?: string;
  checks?: string[];
  handle?: string;
  primary?: string;
  pins?: string;
  contacts: { key: string; handle: string; uri: string; self: boolean; approver: boolean }[];
}
export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
  }
}

/** Typed client for the Worker's `/owner/*` API. Only a rejected owner session signs the owner out. */
@Injectable({ providedIn: 'root' })
export class OwnerApi {
  private readonly problems = inject(Problems);
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE);
  private readonly sessions = inject(SessionStore);
  private readonly router = inject(Router);

  async createSession(instance: string, accessToken: string): Promise<void> {
    const res = await this.send<{ session: string; owner: string; expires_at: number }>(
      'POST',
      '/owner/session',
      { instance, access_token: accessToken },
      false,
    );
    this.sessions.set({ token: res.session, owner: res.owner, expiresAt: res.expires_at });
  }

  consent(query: string) {
    return this.send<{ redirect: string }>('POST', '/owner/mcp/consent', { query });
  }
  async audit(source: AuditSource = 'all', before?: number) {
    const params = new URLSearchParams();
    if (source !== 'all') params.set('source', source);
    if (before !== undefined) params.set('before', String(before));
    const page = await this.send<{
      entries: AuditEntry[];
      source?: AuditSource;
      nextBefore?: number | null;
    }>('GET', '/owner/audit' + (params.size ? '?' + params.toString() : ''));
    // An older Worker ignores query parameters. Never pass an unfiltered page
    // off as a filtered result.
    if (source !== 'all' && page.source !== source)
      throw new ApiError('audit_filter_unavailable', 400);
    return page;
  }
  async grants() {
    return (await this.send<{ grants: Grant[] }>('GET', '/owner/mcp/grants')).grants;
  }
  setRole(id: string, role: DotRole) {
    return this.send('PATCH', '/owner/mcp/grants/' + encodeURIComponent(id), { role });
  }
  revokeGrant(id: string) {
    return this.send('DELETE', '/owner/mcp/grants/' + encodeURIComponent(id));
  }

  people(command: object) {
    return this.send<Discovery>('POST', '/owner/people', command);
  }
  courier(command?: object) {
    return this.send<CourierState>(command ? 'POST' : 'GET', '/owner/courier', command);
  }
  async signOut(): Promise<void> {
    try {
      await this.send('DELETE', '/owner/session');
    } finally {
      this.sessions.clear();
    }
  }

  async listAccounts(): Promise<Account[]> {
    return (await this.send<{ accounts: Account[] }>('GET', '/owner/accounts')).accounts;
  }

  async connectAccount(req: ConnectRequest): Promise<Account> {
    return (await this.send<{ account: Account }>('POST', '/owner/accounts', req)).account;
  }

  async updateAccount(id: string, patch: AccountPatch): Promise<Account> {
    return (
      await this.send<{ account: Account }>(
        'PATCH',
        `/owner/accounts/${encodeURIComponent(id)}`,
        patch,
      )
    ).account;
  }

  async verifyAccount(id: string): Promise<Account> {
    return (
      await this.send<{ account: Account }>(
        'POST',
        `/owner/accounts/${encodeURIComponent(id)}/verify`,
      )
    ).account;
  }

  async revokeAccount(id: string): Promise<{ account: Account; revoked_upstream: boolean }> {
    return this.send('POST', `/owner/accounts/${encodeURIComponent(id)}/revoke`);
  }

  async purgeAccount(id: string): Promise<void> {
    await this.send('DELETE', `/owner/accounts/${encodeURIComponent(id)}`);
  }

  private async send<T>(method: string, path: string, body?: unknown, auth = true): Promise<T> {
    let headers = new HttpHeaders({ 'Content-Type': 'application/json' });
    const session = this.sessions.session();
    if (this.sessions.proxied) headers = headers.set('X-Good-Bot-API', this.base);
    else if (auth && session?.token)
      headers = headers.set('Authorization', `Bearer ${session.token}`);
    try {
      return await firstValueFrom(
        this.http.request<T>(method, this.sessions.proxied ? path : `${this.base}${path}`, {
          body,
          headers,
        }),
      );
    } catch (err) {
      if (err instanceof HttpErrorResponse) {
        const code = (err.error as { error?: unknown } | null)?.error;
        const apiError = new ApiError(
          typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? code : 'network_error',
          err.status,
        );
        if (
          err.status === 401 &&
          auth &&
          code === 'no_session' &&
          this.sessions.session() === session
        ) {
          this.problems.warning.set('Your session has expired. Sign in again to continue.');
          this.sessions.clear();
          await this.router.navigateByUrl('/sign-in');
        }
        throw apiError;
      }
      throw err;
    }
  }
}

export interface Discovery {
  rules: {
    days: number;
    activeDays: number;
    age: number;
    originals: number;
    boosts: number;
    links: number;
    volume: number;
    languages: string;
    avoidPosts: string;
    avoidBio: string;
    followersOnly: boolean;
    ratio: boolean;
    bots: boolean;
    bridges: boolean;
  };
  daily: number;
  used: number;
  reset: number;
  inherited: boolean;
  rubric: string;
  before: number | null;
  stats: {
    raw: number;
    qualified: number;
    awaiting_screening: number;
    issued_today: number;
    reviewed: number;
    excluded: number;
    reasons: Record<string, number>;
  };
  rows: {
    seq: number;
    handle: string;
    kind: string;
    state: string;
    preference: string | null;
    last_touch: number;
    metrics: null | {
      originals: number;
      replies: number;
      boosts: number;
      links: number;
      feed_24h: number;
      replies_24h: number;
      empty_bio: boolean;
    };
  }[];
}
