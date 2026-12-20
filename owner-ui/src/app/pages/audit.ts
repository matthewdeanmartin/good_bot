import { Notice } from '../ui/notice';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { OnInit } from '@angular/core';
import { DatePipe } from '@angular/common';
import { OwnerApi } from '../core/owner-api.service';
import type { AuditEntry } from '../core/owner-api.service';

@Component({
  selector: 'app-audit',
  imports: [DatePipe, Notice],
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
    @if (loading()) {
      <p role="status">Loading recent activity…</p>
    }
    @if (error()) {
      <app-notice kind="error"
        >Could not load audit entries. Use Refresh to try again. Any rows shown are from the
        previous check.</app-notice
      >
    }
    @if (entries().length) {
      <table class="usa-table usa-table--striped usa-table--stacked">
        <caption>
          Recent activity
        </caption>
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Action</th>
            <th scope="col">Actor</th>
            <th scope="col">Target</th>
            <th scope="col">Outcome</th>
          </tr>
        </thead>
        <tbody>
          @for (entry of entries(); track entry.id) {
            <tr>
              <td data-label="Time">{{ entry.at * 1000 | date: 'short' }}</td>
              <td data-label="Action">{{ entry.action }}</td>
              <td data-label="Actor">{{ entry.actor }}</td>
              <td data-label="Target">{{ entry.target }}</td>
              <td data-label="Outcome">
                {{ entry.outcome }}
                @if (entry.detail) {
                  · {{ entry.detail }}
                  @if (entry.action === 'shift.served') {
                    items
                  }
                }
              </td>
            </tr>
          }
        </tbody>
      </table>
    } @else if (!loading() && !error()) {
      <p>No recent activity.</p>
    }
  `,
})
export class AuditPage implements OnInit {
  private readonly api = inject(OwnerApi);
  readonly loading = signal(true);
  readonly error = signal(false);
  readonly entries = signal<AuditEntry[]>([]);
  ngOnInit() {
    void this.load();
  }
  async load() {
    this.loading.set(true);
    this.error.set(false);
    try {
      this.entries.set(await this.api.audit());
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }
}
