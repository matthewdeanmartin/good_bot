import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MastodonOAuth } from '../core/mastodon-oauth.service';
import { OwnerApi, ApiError } from '../core/owner-api.service';
import type { CourierState } from '../core/owner-api.service';
@Component({
  selector: 'app-courier',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ` <h2>Courier and emergency controls</h2>
    <button type="button" (click)="refresh({ paused: true })">Pause all agent activity</button>
    <button type="button" (click)="refresh()">Check again</button>
    @if (error()) {
      <p role="alert">{{ error() }}</p>
    }
    @if (state(); as s) {
      <p role="status">
        {{ s.paused ? 'Paused' : s.ready ? 'Ready to send' : 'Sending disabled' }} ·
        {{ s.account ?? 'No courier connected' }} {{ s.error }}
      </p>
      @if (s.paused) {
        <button type="button" (click)="refresh({ paused: false })">Resume agent activity</button>
      }
      <h3>Direct messages</h3>
      <p>
        Use a dedicated locked bot with direct visibility, hidden follows, discovery and indexing
        off. Drop notifications from people the bot does not follow.
      </p>
      <p>
        Follow only approved contacts and enabled owner accounts. Enable Courier and Approver on
        your primary account first.
      </p>
      @if (s.account) {
        <p>
          Disconnect removes the saved credential. Revoke the app in Mastodon’s authorized
          applications too.
        </p>
        <button type="button" (click)="refresh({ disconnect: true })">Disconnect courier</button>
      } @else {
        <label>Bot instance <input #host placeholder="social.example" /></label>
        <button type="button" (click)="connect(host.value)">Connect bot with Mastodon</button>
      }
      @if (s.pins) {
        <h3>Review every recipient</h3>
        <p>
          Messages to contacts also go to the primary owner. Server administrators can read direct
          messages. Incoming replies are untrusted.
        </p>
        <ul>
          @for (c of s.contacts; track c.key) {
            <li>{{ c.handle }} · {{ c.self ? 'Owner' : 'Contact' }} · {{ c.uri }}</li>
          }
        </ul>
        <label
          >Primary owner
          <select #primary>
            <option value="">Choose an approver</option>
            @for (c of s.contacts; track c.key) {
              @if (c.approver) {
                <option [value]="c.key" [selected]="c.key === s.primary">{{ c.handle }}</option>
              }
            }
          </select></label
        >
        <button type="button" (click)="refresh({ pins: s.pins, primary: primary.value })">
          Confirm entire list and enable Courier
        </button>
      }
    }`,
})
export class CourierPage {
  private readonly api = inject(OwnerApi);
  private readonly oauth = inject(MastodonOAuth);
  protected readonly state = signal<CourierState | null>(null);
  protected readonly error = signal('');
  constructor() {
    void this.refresh();
  }
  async refresh(command?: object) {
    this.error.set('');
    try {
      this.state.set(await this.api.courier(command));
    } catch (e) {
      this.state.set(null);
      this.error.set(e instanceof ApiError ? e.code : 'Could not verify the courier.');
    }
  }
  async connect(host: string) {
    try {
      await this.oauth.beginCourier(host);
    } catch {
      this.error.set('Could not start bot authorization.');
    }
  }
}
