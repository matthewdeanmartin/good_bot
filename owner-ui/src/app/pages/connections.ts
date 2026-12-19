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
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (query) {
      <h2>Authorize Dot</h2>
      <p>Allow the good_bot_dot client to use {{ resource }}? It will return to {{ callback }}.</p>
      <button type="button" [disabled]="busy()" (click)="approve()">Authorize connection</button>
      <button type="button" (click)="cancel()">Cancel</button>
    } @else {
      <h2>Dot connections</h2>
      <p>
        Counts include authenticated requests only. Check Audit for anonymous tool discovery, calls
        and refusals.
      </p>
      @for (grant of grants(); track grant.id) {
        <p>
          {{ grant.audience }} · {{ grant.calls }} requests · Authorized
          {{ date(grant.created_at) }}
          <button type="button" (click)="revoke(grant.id)">Revoke</button>
        </p>
      } @empty {
        <p>No active connections.</p>
      }
    }
    @if (error()) {
      <p role="alert">{{ error() }}</p>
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
    try {
      this.grants.set(await this.api.grants());
    } catch {
      this.error.set('Could not load connections.');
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
    try {
      await this.api.revokeGrant(id);
      await this.load();
    } catch {
      this.error.set('Could not revoke this connection.');
    }
  }
}
