import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { OnInit } from '@angular/core';
import { DatePipe } from '@angular/common';
import { OwnerApi } from '../core/owner-api.service';
import type { AuditEntry } from '../core/owner-api.service';

@Component({
  selector: 'app-audit',
  imports: [DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Audit</h2>
    <button type="button" [disabled]="loading()" (click)="load()">Refresh</button>
    @if (error()) {
      <p role="alert">Could not load audit entries.</p>
    }
    @if (entries().length) {
      <table>
        <caption>
          Recent activity
        </caption>
        <thead>
          <tr>
            <th>Time</th>
            <th>Action</th>
            <th>Actor</th>
            <th>Target</th>
            <th>Outcome</th>
          </tr>
        </thead>
        <tbody>
          @for (entry of entries(); track entry.id) {
            <tr>
              <td>{{ entry.at * 1000 | date: 'short' }}</td>
              <td>{{ entry.action }}</td>
              <td>{{ entry.actor }}</td>
              <td>{{ entry.target }}</td>
              <td>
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
