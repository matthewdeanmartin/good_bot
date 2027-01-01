import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { OnInit } from '@angular/core';
import { ApiError, OwnerApi } from '../core/owner-api.service';
import type { Callback, Polling } from '../core/owner-api.service';
import { Notice } from '../ui/notice';

const hourName = (hour: number) =>
  hour % 24 === 0
    ? 'midnight'
    : hour === 12
      ? 'noon'
      : hour < 12
        ? String(hour) + ' am'
        : String(hour - 12) + ' pm';
const range = (from: number) =>
  Array.from({ length: 24 }, (_, i) => ({ value: from + i, name: hourName(from + i) }));

/** When Good Bot may check Mastodon by itself, and which agents it wakes. */
@Component({
  selector: 'app-polling',
  imports: [Notice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Polling</h2>
    <p>
      Good Bot only checks Mastodon on a timer when it has an agent to wake. Otherwise it fetches
      what’s new when your agent asks.
    </p>
    @if (busy()) {
      <p role="status">Updating polling…</p>
    }
    @if (error()) {
      <app-notice kind="error">{{ error() }}</app-notice>
    }
    @if (saved()) {
      <app-notice kind="success">{{ saved() }}</app-notice>
    }
    @if (state(); as s) {
      @switch (s.state) {
        @case ('on') {
          <app-notice kind="success" heading="Polling is on"
            >Good Bot checks about every 15 minutes until {{ hourName(s.end_hour) }}.</app-notice
          >
        }
        @case ('quiet_hours') {
          <app-notice kind="info" heading="Quiet hours"
            >Polling starts again at {{ hourName(s.start_hour) }}.</app-notice
          >
        }
        @case ('paused') {
          <app-notice kind="warning" heading="Agent activity paused"
            >Resume it in Control to allow polling.</app-notice
          >
        }
        @default {
          <app-notice kind="info" heading="Polling is off"
            >No agent has subscribed, so there is nobody to wake.</app-notice
          >
        }
      }
      <h3>Hours</h3>
      <form (submit)="save($event, zone.value, start.value, end.value)">
        <label class="usa-label" for="zone">Your time zone</label>
        <input
          class="usa-input"
          #zone
          id="zone"
          list="zones"
          autocomplete="off"
          [value]="s.timezone"
        />
        <datalist id="zones">
          @for (name of zones; track name) {
            <option [value]="name"></option>
          }
        </datalist>
        <label class="usa-label" for="start">Start</label>
        <select class="usa-select" #start id="start">
          @for (h of starts; track h.value) {
            <option [value]="h.value" [selected]="h.value === s.start_hour">{{ h.name }}</option>
          }
        </select>
        <label class="usa-label" for="end">Stop</label>
        <select class="usa-select" #end id="end">
          @for (h of ends; track h.value) {
            <option [value]="h.value" [selected]="h.value === s.end_hour">{{ h.name }}</option>
          }
        </select>
        <p><button class="usa-button" type="submit" [disabled]="busy()">Save hours</button></p>
      </form>
      <h3>Agents to wake</h3>
      @for (c of s.callbacks; track c.id) {
        <div class="panel">
          <strong>{{ c.client_id }} · {{ c.host }}</strong>
          <p>
            Subscribed {{ date(c.created_at) }}. Renews by {{ date(c.expires_at) }}.
            @if (c.last_at) {
              Last message {{ date(c.last_at) }}:
              {{ c.last_result === 'ok' ? 'delivered' : 'failed (' + c.last_result + ')' }}.
            }
          </p>
          <div class="actions">
            <button class="usa-button" type="button" [disabled]="busy()" (click)="test(c)">
              Send a test
            </button>
            <button
              class="usa-button usa-button--outline"
              type="button"
              [disabled]="busy()"
              (click)="remove(c)"
            >
              Remove
            </button>
          </div>
        </div>
      } @empty {
        <p>No agent is subscribed yet.</p>
      }
      <p>
        The agent sets this up itself. It needs the Secretary or Courier role. Ask it:
        <q>Subscribe to Good Bot’s inbox.updated event. When it arrives, call shift.</q>
      </p>
      <ul class="usa-list">
        <li><strong>Dot</strong> supports events in ChatGPT. Refresh the plugin’s tools first.</li>
        <li>
          <strong>Hermes</strong> needs <code>events: true</code> on this MCP server and a public
          HTTPS address in <code>platforms.webhook.extra.public_url</code>.
        </li>
      </ul>
      <p>
        An agent can subscribe again after you remove it. To prevent that, change its role to Look
        or revoke it in Dot connections.
      </p>
    }
  `,
})
export class PollingPage implements OnInit {
  private readonly api = inject(OwnerApi);
  protected readonly state = signal<Polling | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly saved = signal('');
  protected readonly hourName = hourName;
  protected readonly zones = Intl.supportedValuesOf('timeZone');
  protected readonly starts = range(0);
  protected readonly ends = range(1);
  protected date(seconds: number) {
    return new Date(seconds * 1000).toLocaleString();
  }
  ngOnInit() {
    void this.run(async () => {
      this.state.set(await this.api.polling());
    }, 'Could not load polling settings. Reload to try again.');
  }
  private async run(action: () => Promise<void>, problem: string) {
    this.busy.set(true);
    this.error.set('');
    this.saved.set('');
    try {
      await action();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : '';
      this.error.set(
        code === 'invalid_timezone'
          ? 'Choose a time zone from the list, such as America/New_York.'
          : code === 'empty_hours'
            ? 'Start and stop must be different hours.'
            : problem,
      );
    } finally {
      this.busy.set(false);
    }
  }
  protected save(event: Event, timezone: string, start: string, end: string) {
    event.preventDefault();
    const hours = {
      timezone: timezone.trim(),
      start_hour: Number(start),
      end_hour: Number(end),
    };
    return this.run(async () => {
      this.state.set(await this.api.polling(hours));
      this.saved.set('Hours saved.');
    }, 'Could not save the hours.');
  }
  protected test(callback: Callback) {
    return this.run(async () => {
      const { result } = await this.api.testCallback(callback.id);
      this.state.set(await this.api.polling());
      if (result === 'ok') this.saved.set('Test delivered. Check that your agent reacted.');
      else this.error.set('The agent’s address did not accept the test (' + result + ').');
    }, 'Could not send the test.');
  }
  protected remove(callback: Callback) {
    return this.run(async () => {
      await this.api.removeCallback(callback.id);
      this.state.set(await this.api.polling());
      this.saved.set('Callback removed.');
    }, 'Could not remove the callback.');
  }
}
