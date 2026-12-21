import { Notice } from '../ui/notice';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { OnInit } from '@angular/core';
import { Router } from '@angular/router';
import { Browser } from '../core/browser';
import { OwnerApi } from '../core/owner-api.service';
import type { Grant, DotRole } from '../core/owner-api.service';
import { SessionStore } from '../core/session.store';

/** Only the local owner session can consent to or revoke a Dot connection. */
@Component({
  selector: 'app-connections',
  imports: [Notice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (query) {
      <h2>Authorize Dot</h2>
      <p>Allow the {{ client }} client to use {{ resource }}? It will return to {{ callback }}.</p>
      @if (resource?.endsWith('/mcp/look')) {
        <p>Dot starts with read-only access. You can change its role later in Dot connections.</p>
      }
      <button class="usa-button" type="button" [disabled]="busy()" (click)="approve()">
        Authorize connection
      </button>
      <button class="usa-button" type="button" (click)="cancel()">Cancel</button>
    } @else {
      <h2>Dot connections</h2>
      <p>Use one connection for all three roles. Changes take effect on Dot’s next call.</p>
      <ul class="usa-list">
        <li>
          <strong>Look</strong> lets Dot read feeds, search and research people and discussions.
        </li>
        <li>
          <strong>Secretary</strong> adds notification review, conversation tracking and saving
          review decisions.
        </li>
        <li>
          <strong>Courier</strong> adds reading and sending private messages through the courier
          account. Dot can only message approved recipients. Set up the account and recipients under
          Courier account.
        </li>
      </ul>
      <p>
        The address still ends in /look for every role. Ask Dot to call <code>server_info</code> to
        check its access. If tools are missing, refresh the plugin’s tools once.
      </p>
      @if (busy()) {
        <p role="status">Updating connections…</p>
      }
      @if (saved()) {
        <app-notice kind="success">{{ saved() }}</app-notice>
      }
      @for (grant of grants(); track grant.id) {
        <div class="panel">
          <strong>{{ grant.client_id }} · {{ grant.audience }}</strong>
          <p>{{ grant.calls }} authenticated requests · Authorized {{ date(grant.created_at) }}</p>
          @if (grant.audience.endsWith('/mcp/look') && grant.role) {
            <label class="usa-label" [for]="'role-' + grant.id"
              >Dot’s role · currently {{ labels[grant.role] }}</label
            >
            <select
              class="usa-select"
              #choice
              [id]="'role-' + grant.id"
              [disabled]="busy()"
              [value]="draft()[grant.id] ?? grant.role"
              (change)="choose(grant.id, choice.value)"
            >
              <option value="look">Look</option>
              <option value="secretary">Secretary</option>
              <option value="courier">Courier</option>
            </select>
            <p>
              <button
                class="usa-button"
                type="button"
                [disabled]="busy() || !draft()[grant.id] || draft()[grant.id] === grant.role"
                (click)="save(grant)"
              >
                Save role
              </button>
            </p>
          } @else {
            <p>
              This connection has fixed permissions. Use the updated Worker’s /mcp/look address to
              manage roles.
            </p>
          }
          <button
            class="usa-button usa-button--unstyled"
            type="button"
            [disabled]="busy()"
            (click)="revoke(grant.id)"
          >
            Revoke connection
          </button>
        </div>
      } @empty {
        @if (!busy() && !error()) {
          <p>No active connections.</p>
        }
      }
    }
    @if (error()) {
      <app-notice kind="error"
        >{{ error() }}
        @if (!query) {
          <button class="usa-button usa-button--unstyled" type="button" (click)="load()">
            Refresh connections
          </button>
        }
      </app-notice>
    }
  `,
})
export class ConnectionsPage implements OnInit {
  private readonly api = inject(OwnerApi);
  private readonly browser = inject(Browser);
  private readonly router = inject(Router);
  private readonly sessions = inject(SessionStore);
  readonly query = this.browser.search().slice(1);
  readonly client = new URLSearchParams(this.query).get('client_id');
  readonly resource = new URLSearchParams(this.query).get('resource');
  readonly callback = new URLSearchParams(this.query).get('redirect_uri');
  readonly grants = signal<Grant[]>([]);
  readonly error = signal('');
  readonly busy = signal(false);
  readonly saved = signal('');
  readonly labels = { look: 'Look', secretary: 'Secretary', courier: 'Courier' };
  readonly draft = signal<Partial<Record<string, DotRole>>>({});
  choose(id: string, value: string) {
    this.saved.set('');
    if (value === 'look' || value === 'secretary' || value === 'courier')
      this.draft.update((d) => ({ ...d, [id]: value }));
  }
  async save(grant: Grant) {
    const role = this.draft()[grant.id];
    if (!role || role === grant.role) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.api.setRole(grant.id, role);
      this.grants.update((rows) =>
        rows.map((row) => (row.id === grant.id ? { ...row, role } : row)),
      );
      this.saved.set('Dot’s role is now ' + this.labels[role] + '.');
    } catch {
      this.draft.update((d) => ({ ...d, [grant.id]: grant.role }));
      this.error.set(
        'Could not confirm the role change. Refresh connections to check Dot’s access.',
      );
    } finally {
      this.busy.set(false);
    }
  }
  date(seconds: number) {
    return new Date(seconds * 1000).toLocaleString();
  }
  ngOnInit(): void {
    void this.initialize();
  }
  private async initialize() {
    if (!this.sessions.signedIn()) {
      if (this.query) this.browser.session.setItem('pending_mcp', this.query);
      await this.router.navigateByUrl('/sign-in');
    } else if (!this.query) await this.load();
  }
  async load() {
    this.saved.set('');
    this.draft.set({});
    this.error.set('');
    this.busy.set(true);
    try {
      this.grants.set(await this.api.grants());
    } catch {
      this.error.set('Could not load connections. Refresh before acting on previous results.');
    } finally {
      this.busy.set(false);
    }
  }
  async approve() {
    this.busy.set(true);
    try {
      this.browser.navigate((await this.api.consent(this.query)).redirect);
    } catch {
      this.error.set('Authorization failed. Restart the connection from Dot.');
      this.busy.set(false);
    }
  }
  async cancel() {
    await this.router.navigateByUrl('/accounts');
  }
  async revoke(id: string) {
    this.busy.set(true);
    try {
      await this.api.revokeGrant(id);
      await this.load();
    } catch {
      this.busy.set(false);
      this.error.set('Could not revoke this connection.');
    }
  }
}
