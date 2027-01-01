import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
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
export interface PollingHours {
  mode: 'never' | 'agent' | 'always';
  timezone: string;
  start_hour: number;
  end_hour: number;
}
export interface Callback {
  id: string;
  client_id: string;
  event: string;
  poll: boolean;
  host: string;
  created_at: number;
  expires_at: number;
  last_at: number | null;
  last_result: string | null;
}
export type BellState = 'on' | 'idle' | 'waiting' | 'needs_reconnect' | 'failed';
export interface Bell {
  state: BellState;
  last_ring: number | null;
}
export interface Polling extends PollingHours {
  state: 'on' | 'off' | 'no_callback' | 'not_requested' | 'quiet_hours' | 'paused';
  push: { courier: Bell | null; accounts: (Bell & { label: string })[] };
  callbacks: Callback[];
}
export type DotRole = 'look' | 'secretary' | 'courier';
export interface Grant {
  client_id?: string;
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
  is_default: boolean;
  scopes_granted: string[] | null;
  approver: boolean;
  courier_ok: boolean;
  secondary_attention: boolean;
  discovery: boolean;
  reading_history: boolean;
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
  client_id: string;
  client_secret: string;
  reconnect?: string;
  courier_ok?: boolean;
}

export type AccountPatch = Partial<
  Pick<
    Account,
    | 'label'
    | 'purpose'
    | 'approver'
    | 'courier_ok'
    | 'secondary_attention'
    | 'discovery'
    | 'reading_history'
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
  approvals?: boolean;
  push?: boolean;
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

  readonly unavailable = this.sessions.unavailable;
  private generation = 0;
  initialize() {
    if (!this.sessions.proxied) return;
    this.sessions.watch(() => {
      void this.resume(true);
    });
    const check = this.resume(false);
    if (location.pathname !== '/help') return check;
    return undefined;
  }
  async resume(sync = false): Promise<void> {
    if (!this.sessions.proxied) return;
    const generation = ++this.generation;
    const before = this.sessions.session();
    let owner: string | null;
    let expiresAt: number | undefined;
    try {
      const result = await this.send<{ owner: string; expires_at?: number }>(
        'GET',
        '/owner/session',
        undefined,
        false,
      );
      if (typeof result.owner !== 'string' || !result.owner) throw new Error('invalid_session');
      owner = result.owner;
      expiresAt = result.expires_at;
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401 && err.code === 'no_session')) {
        if (this.generation === generation) this.unavailable.set(true);
        return;
      }
      owner = null;
    }
    if (this.generation !== generation || this.sessions.session() !== before) return;
    this.unavailable.set(false);
    this.sessions.verified(owner, expiresAt);
    if (
      sync &&
      (before?.owner ?? null) !== owner &&
      !['/callback', '/help'].includes(location.pathname)
    ) {
      if (!owner) await this.router.navigateByUrl('/sign-in');
      else if (this.router.url === '/sign-in') await this.router.navigateByUrl('/accounts');
      else if (before) location.reload();
    }
  }

  async createSession(instance: string, accessToken: string): Promise<void> {
    const res = await this.send<{ session: string; owner: string; expires_at: number }>(
      'POST',
      '/owner/session',
      { instance, access_token: accessToken },
      false,
    );
    this.generation++;
    this.unavailable.set(false);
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

  polling(hours?: PollingHours) {
    return this.send<Polling>(hours ? 'PATCH' : 'GET', '/owner/polling', hours);
  }
  testCallback(id: string) {
    return this.send<{ result: string }>(
      'POST',
      '/owner/polling/callbacks/' + encodeURIComponent(id) + '/test',
    );
  }
  removeCallback(id: string) {
    return this.send('DELETE', '/owner/polling/callbacks/' + encodeURIComponent(id));
  }
  people(command: object) {
    return this.send<Discovery>('POST', '/owner/people', command);
  }
  courier(command?: object) {
    return this.send<CourierState>(command ? 'POST' : 'GET', '/owner/courier', command);
  }
  async signOut(): Promise<void> {
    this.generation++;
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

  async makeDefault(id: string): Promise<void> {
    await this.send('POST', `/owner/accounts/${encodeURIComponent(id)}/default`);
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
      link_only: number;
      feed_24h: number;
      replies_24h: number;
      empty_bio: boolean;
    };
  }[];
}
