import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MastodonOAuth } from '../core/mastodon-oauth.service';
import { OwnerApi, ApiError } from '../core/owner-api.service';
import type { CourierState } from '../core/owner-api.service';
import { Notice } from '../ui/notice';

abstract class CourierStatus {
  private readonly api = inject(OwnerApi);
  protected readonly state = signal<CourierState | null>(null);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  constructor() {
    void this.refresh();
  }
  async refresh(command?: object) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      this.state.set(await this.api.courier(command));
    } catch (e) {
      this.state.set(null);
      this.error.set(
        (command
          ? 'Change not confirmed. Check the current state before trying again.'
          : 'Could not verify the courier. Try again.') +
          (e instanceof ApiError ? ' Error: ' + e.code : ''),
      );
    } finally {
      this.busy.set(false);
    }
  }
}

@Component({
  selector: 'app-control',
  imports: [Notice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ` <h2>Control</h2>
    <p>
      Pause all agent tool calls and account polling across Good Bot. You can still use this console
      to review accounts and revoke connections.
    </p>
    @if (error()) {
      <app-notice kind="error">{{ error() }}</app-notice>
    }
    @if (busy()) {
      <p role="status">Checking agent activity…</p>
    }
    @if (state(); as s) {
      <app-notice
        [kind]="s.paused ? 'warning' : 'info'"
        [heading]="s.paused ? 'Agent activity paused' : 'Agent activity allowed'"
      >
        {{
          s.paused
            ? 'Resume only when you are ready to allow access again.'
            : 'Pausing keeps your accounts and connections in place.'
        }}
      </app-notice>
    }
    <div class="actions">
      @if (state()?.paused) {
        <button
          class="usa-button"
          type="button"
          [disabled]="busy()"
          (click)="refresh({ paused: false })"
        >
          Resume agent activity
        </button>
      } @else {
        <button
          class="usa-button usa-button--secondary"
          type="button"
          [disabled]="busy()"
          (click)="refresh({ paused: true })"
        >
          Pause all agent activity
        </button>
      }
      <button
        class="usa-button usa-button--outline"
        type="button"
        [disabled]="busy()"
        (click)="refresh()"
      >
        Check again
      </button>
    </div>`,
})
export class ControlPage extends CourierStatus {}

@Component({
  selector: 'app-courier',
  imports: [Notice, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ` <div class="section-head">
      <h2>Courier</h2>
      <button
        class="usa-button usa-button--outline"
        type="button"
        [disabled]="busy()"
        (click)="refresh()"
      >
        Check again
      </button>
    </div>
    <p>
      Courier is Dot’s dedicated Mastodon account for private delivery. Reading feeds works without
      it. Manage agent activity in <a class="usa-link" routerLink="/control">Control</a>.
    </p>
    @if (busy()) {
      <p role="status">Checking Courier…</p>
    }
    @if (error()) {
      <app-notice kind="error">{{ error() }}</app-notice>
    }
    @if (state(); as s) {
      <app-notice
        [kind]="s.paused || s.error ? 'warning' : s.ready ? 'success' : 'info'"
        [heading]="s.paused ? 'Paused' : s.ready ? 'Ready to send' : 'Sending disabled'"
      >
        {{ s.account ?? 'No courier connected' }}
        @if (s.error) {
          · {{ s.error }}. Check the bot’s privacy settings and follow list, then check again.
        }
      </app-notice>
      <fieldset class="usa-fieldset" [disabled]="busy()">
        <h3>Direct messages</h3>
        <p>
          Use a dedicated locked bot with direct visibility, hidden follows, discovery and indexing
          off. Drop notifications from people the bot does not follow.
        </p>
        <p>
          Follow only approved contacts and enabled owner accounts. Enable Courier may DM and
          Approver on your primary account first.
        </p>
        @if (s.account) {
          <p>
            Disconnect removes the saved credential. Revoke the app in Mastodon’s authorized
            applications too.
          </p>
          <button
            class="usa-button usa-button--secondary"
            type="button"
            (click)="refresh({ disconnect: true })"
          >
            Disconnect courier
          </button>
        } @else {
          <label>Bot instance <input class="usa-input" #host placeholder="social.example" /></label>
          <button class="usa-button" type="button" (click)="connect(host.value)">
            Connect bot with Mastodon
          </button>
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
            <select class="usa-select" #primary>
              <option value="">Choose an approver</option>
              @for (c of s.contacts; track c.key) {
                @if (c.approver) {
                  <option [value]="c.key" [selected]="c.key === s.primary">{{ c.handle }}</option>
                }
              }
            </select></label
          >
          <button
            class="usa-button"
            type="button"
            (click)="refresh({ pins: s.pins, primary: primary.value })"
          >
            Confirm entire list and enable Courier
          </button>
        }
      </fieldset>
    }`,
})
export class CourierPage extends CourierStatus {
  private readonly oauth = inject(MastodonOAuth);
  async connect(host: string) {
    this.busy.set(true);
    try {
      await this.oauth.beginCourier(host);
    } catch {
      this.error.set('Could not start bot authorization. Check the instance domain and try again.');
      this.busy.set(false);
    }
  }
}
