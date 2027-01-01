import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { OnInit } from '@angular/core';
import { ApiError, OwnerApi } from '../core/owner-api.service';
import type { Bell, Callback, Polling, PollingHours } from '../core/owner-api.service';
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

const states: Record<Polling['state'], string> = {
  on: 'Polling now.',
  off: 'Off.',
  no_callback: 'Off. No agent is subscribed.',
  not_requested: 'Off. No agent has asked for it.',
  quiet_hours: 'Quiet hours.',
  paused: 'Agent activity is paused in Control.',
};

const bells: Record<Bell['state'], string> = {
  on: 'on',
  idle: 'allowed, no agent subscribed',
  waiting: 'setting up',
  needs_reconnect: 'not allowed yet',
  failed: 'refused by Mastodon, will retry',
};

/** Which agents get woken, by what, and whether Good Bot may poll for them. */
@Component({
  selector: 'app-polling',
  imports: [Notice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Alerts</h2>
    <p>Good Bot fetches nothing until an agent asks to be woken.</p>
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
      <h3>Agents to wake</h3>
      @for (c of s.callbacks; track c.id) {
        <div class="panel">
          <strong>{{ c.client_id }} · {{ c.event }}</strong>
          <p>
            {{ c.host }}.
            @if (c.poll) {
              Asked for polling.
            }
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
        The agent sets this up itself. For conversations, give Dot the Courier role and ask:
        <q>Subscribe to Good Bot’s courier.reply event. When it arrives, call inbox and answer.</q>
        For your own accounts use <code>dm.received</code> or <code>inbox.updated</code>.
      </p>
      <h3>Instant alerts</h3>
      <p>
        Mastodon tells Good Bot when something arrives. Conversations only need the courier. Allow
        it under Courier account, or Reconnect your own under Accounts.
      </p>
      <ul class="usa-list">
        @if (s.push.courier; as courier) {
          <li><strong>Courier account</strong>: {{ bell(courier) }}</li>
        }
        @for (a of s.push.accounts; track a.label) {
          <li>
            <strong>{{ a.label }}</strong>: {{ bell(a) }}
          </li>
        }
      </ul>
      <h3>Timed polling</h3>
      <p>Slower. Checks every account each 15 minutes.</p>
      <p>
        <strong>{{ states[s.state] }}</strong>
        @if (s.state === 'on') {
          Until {{ hourName(s.end_hour) }}.
        } @else if (s.state === 'quiet_hours') {
          Starts again at {{ hourName(s.start_hour) }}.
        }
      </p>
      <form (submit)="save($event, mode.value, zone.value, start.value, end.value)">
        <label class="usa-label" for="mode">Allow timed polling</label>
        <select class="usa-select" #mode id="mode">
          <option value="never" [selected]="s.mode === 'never'">Never</option>
          <option value="agent" [selected]="s.mode === 'agent'">When the agent asks for it</option>
          <option value="always" [selected]="s.mode === 'always'">
            Whenever an agent is subscribed
          </option>
        </select>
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
        <p><button class="usa-button" type="submit" [disabled]="busy()">Save polling</button></p>
      </form>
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
  protected readonly states = states;
  protected bell({ state, last_ring }: Bell) {
    return bells[state] + (last_ring ? '. Last alert ' + this.date(last_ring) : '');
  }
  protected readonly zones = Intl.supportedValuesOf('timeZone');
  protected readonly starts = range(0);
  protected readonly ends = range(1);
  protected date(seconds: number) {
    return new Date(seconds * 1000).toLocaleString();
  }
  ngOnInit() {
    void this.run(async () => {
      this.state.set(await this.api.polling());
    }, 'Could not load alerts. Reload to try again.');
  }
  private async run(action: () => Promise<void>, problem = 'That did not work. Try again.') {
    this.busy.set(true);
    this.error.set('');
    this.saved.set('');
    try {
      await action();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : '';
      this.error.set(
        code === 'invalid_timezone'
          ? 'Choose a time zone from the list.'
          : code === 'empty_hours'
            ? 'Start and stop must be different hours.'
            : problem,
      );
    } finally {
      this.busy.set(false);
    }
  }
  protected save(event: Event, mode: string, timezone: string, start: string, end: string) {
    event.preventDefault();
    const hours: PollingHours = {
      mode: mode === 'never' || mode === 'always' ? mode : 'agent',
      timezone: timezone.trim(),
      start_hour: Number(start),
      end_hour: Number(end),
    };
    return this.run(async () => {
      this.state.set(await this.api.polling(hours));
      this.saved.set('Polling saved.');
    });
  }
  protected test(callback: Callback) {
    return this.run(async () => {
      const { result } = await this.api.testCallback(callback.id);
      this.state.set(await this.api.polling());
      if (result === 'ok') this.saved.set('Test delivered. Did your agent react?');
      else this.error.set('Test failed (' + result + ').');
    });
  }
  protected remove(callback: Callback) {
    return this.run(async () => {
      await this.api.removeCallback(callback.id);
      this.state.set(await this.api.polling());
      this.saved.set('Removed.');
    });
  }
}
