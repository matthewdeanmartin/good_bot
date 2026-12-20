import { Notice } from '../ui/notice';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { OnInit } from '@angular/core';
import { Router } from '@angular/router';
import { Browser } from '../core/browser';
import { OwnerApi } from '../core/owner-api.service';
import type { Grant } from '../core/owner-api.service';
import { SessionStore } from '../core/session.store';

/** Only the local owner session can consent to or revoke a Dot connection. */
@Component({
  selector: 'app-connections',
  imports: [Notice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (query) {
      <h2>Authorize Dot</h2>
      <p>Allow the good_bot_dot client to use {{ resource }}? It will return to {{ callback }}.</p>
      <button class="usa-button" type="button" [disabled]="busy()" (click)="approve()">
        Authorize connection
      </button>
      <button class="usa-button" type="button" (click)="cancel()">Cancel</button>
    } @else {
      <h2>Dot connections</h2>
      <p>
        Counts include authenticated requests only. Check Audit for anonymous tool discovery, calls
        and refusals.
      </p>
      @if (busy()) {
        <p role="status">Checking connections…</p>
      }
      @for (grant of grants(); track grant.id) {
        <div class="panel section-head">
          <div>
            <strong>{{ grant.audience }}</strong><br />{{ grant.calls }} requests · Authorized
            {{ date(grant.created_at) }}
          </div>
          <button class="usa-button" type="button" [disabled]="busy()" (click)="revoke(grant.id)">
            Revoke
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
  readonly resource = new URLSearchParams(this.query).get('resource');
  readonly callback = new URLSearchParams(this.query).get('redirect_uri');
  readonly grants = signal<Grant[]>([]);
  readonly error = signal('');
  readonly busy = signal(false);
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
