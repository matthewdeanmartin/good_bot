import { Notice } from '../ui/notice';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DatePipe } from '@angular/common';
import { ApiError, OwnerApi } from '../core/owner-api.service';
import type { AuditEntry, AuditSource } from '../core/owner-api.service';

@Component({
  selector: 'app-audit',
  imports: [DatePipe, Notice, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="section-head">
      <h2>Audit</h2>
      <button
        class="usa-button usa-button--outline"
        type="button"
        [disabled]="loading()"
        (click)="load()"
      >
        Refresh
      </button>
    </div>
    <div class="actions" role="group" aria-label="Show activity by">
      @for (item of filters; track item.key) {
        <a
          class="usa-button"
          [class.usa-button--outline]="source() !== item.key"
          [attr.aria-current]="source() === item.key ? 'page' : null"
          routerLink="/audit"
          [queryParams]="item.key === 'all' ? {} : { source: item.key }"
          >{{ item.label }}</a
        >
      }
    </div>
    <p class="usa-hint">{{ description() }}</p>
    @if (loading()) {
      <p role="status">Loading recent activity…</p>
    }
    @if (error(); as problem) {
      <app-notice kind="error">{{ problem }}</app-notice>
    }
    @if (entries().length) {
      <table class="usa-table usa-table--striped usa-table--stacked">
        <caption>
          Recent activity ·
          {{
            labels[source()]
          }}
        </caption>
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Action</th>
            <th scope="col">Who</th>
            <th scope="col">Target</th>
            <th scope="col">Outcome</th>
          </tr>
        </thead>
        <tbody>
          @for (entry of entries(); track entry.id) {
            <tr>
              <td data-label="Time">{{ entry.at * 1000 | date: 'short' }}</td>
              <td data-label="Action">{{ entry.action }}</td>
              <td data-label="Who">
                <strong>{{ labels[entry.source] }}</strong><br />{{ entry.actor }}
              </td>
              <td data-label="Target">{{ entry.target }}</td>
              <td data-label="Outcome">
                {{ describeOutcome(entry) }}
              </td>
            </tr>
          }
        </tbody>
      </table>
      @if (before(); as cursor) {
        <button
          class="usa-button usa-button--outline"
          type="button"
          [disabled]="loading()"
          (click)="load(cursor)"
        >
          Show older activity
        </button>
      }
    } @else if (!loading() && !error()) {
      <p role="status">No recent activity for this filter.</p>
    }
  `,
})
export class AuditPage {
  describeOutcome(entry: AuditEntry) {
    const { detail, action, outcome } = entry;
    if (action === 'courier.suspend') {
      if (detail === 'outside_contacts_changed')
        return 'Sending suspended. The outside recipient list changed.';
      if (detail === 'copy_account_or_courier_changed')
        return 'Sending suspended. The courier or copy account changed.';
      if (detail === 'legacy_contacts_changed')
        return 'Sending suspended. The contacts differ from the previous approval.';
    }
    if (action === 'courier.check' && detail) return 'Verification failed · ' + detail;
    if (action === 'poll.notifications' || action === 'poll.conversations') {
      const resized = /^resized:(\d+):(\d+):(\d+)$/.exec(detail ?? '');
      if (outcome === 'ok' && resized) {
        const [, before = '', after = '', count = ''] = resized;
        return `Response too large. Retry succeeded with a smaller batch (${before} → ${after}). Items received: ${count}.`;
      }
      if (detail === 'oversized' && outcome === 'retry')
        return 'Response too large. A smaller batch was requested. This entry doesn’t record the result.';
      if (detail === 'oversized' && outcome === 'failed')
        return 'Check failed. The response exceeded 256 KiB. Good Bot kept its place.';
    }
    return detail
      ? outcome + ' · ' + detail + (action === 'shift.served' ? ' items' : '')
      : outcome;
  }
  private readonly api = inject(OwnerApi);
  readonly filters = [
    {
      key: 'all',
      label: 'All',
      hint: 'Every recorded event, newest first. One tool call can produce several entries.',
    },
    {
      key: 'agent',
      label: 'Dot & other agents',
      hint: 'Tool calls from signed-in agents, including denied actions. The log identifies the connection, not the individual assistant.',
    },
    {
      key: 'owner',
      label: 'Owners',
      hint: 'Owner sign-ins, account changes and controls, including STOP replies from approvers.',
    },
    {
      key: 'background',
      label: 'Background jobs',
      hint: 'Automatic work by Good Bot, including scheduled Cloudflare checks and polling.',
    },
    {
      key: 'other',
      label: 'Connections & other',
      hint: 'Sign-in attempts, token refreshes, tool discovery and other activity without a confirmed initiator.',
    },
  ] as const;
  readonly labels = Object.fromEntries(this.filters.map((f) => [f.key, f.label]));
  readonly source = signal<AuditSource>('all');
  readonly loading = signal(true);
  readonly error = signal('');
  readonly entries = signal<AuditEntry[]>([]);
  readonly before = signal<number | null>(null);
  private request = 0;

  constructor() {
    inject(ActivatedRoute)
      .queryParamMap.pipe(takeUntilDestroyed())
      .subscribe((params) => {
        const source = this.filters.find((f) => f.key === params.get('source'))?.key ?? 'all';
        this.source.set(source);
        this.entries.set([]);
        this.before.set(null);
        void this.load();
      });
  }
  description() {
    return this.filters.find((f) => f.key === this.source())?.hint;
  }
  async load(before?: number) {
    const request = ++this.request;
    this.loading.set(true);
    this.error.set('');
    try {
      const page = await this.api.audit(this.source(), before);
      if (request !== this.request) return;
      this.entries.set(before ? [...this.entries(), ...page.entries] : page.entries);
      this.before.set(page.nextBefore ?? null);
    } catch (err) {
      if (request === this.request)
        this.error.set(
          err instanceof ApiError && err.code === 'audit_filter_unavailable'
            ? 'This Worker does not support filters yet. Choose All to see the full log.'
            : 'Could not load audit entries. Try again. Any rows shown are from the previous check.',
        );
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }
}
