import { ChangeDetectionStrategy, Component, input } from '@angular/core';

@Component({
  selector: 'app-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div
    [class]="'usa-alert usa-alert--' + kind()"
    [attr.role]="kind() === 'error' ? 'alert' : 'status'"
  >
    <div class="usa-alert__body">
      @if (heading()) {
        <h3 class="usa-alert__heading">{{ heading() }}</h3>
      }
      <div class="usa-alert__text"><ng-content /></div>
    </div>
  </div>`,
})
export class Notice {
  readonly kind = input<'info' | 'success' | 'warning' | 'error'>('info');
  readonly heading = input('');
}
