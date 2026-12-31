import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

@Component({
  selector: 'app-permission',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles:
    ':host { display: block; margin-block: 0.6rem } .usa-checkbox { background: transparent }',
  template: ` <div class="usa-checkbox">
    <input
      #box
      class="usa-checkbox__input"
      type="checkbox"
      [id]="key()"
      [checked]="checked()"
      [disabled]="disabled()"
      [attr.aria-label]="label() + ' for ' + account()"
      [attr.aria-describedby]="helpId()"
      (change)="box.checked = checked(); permissionChange.emit()"
    />
    <label class="usa-checkbox__label" [for]="key()">{{ label() }}</label>
  </div>`,
})
export class Permission {
  readonly key = input.required<string>();
  readonly account = input.required<string>();
  readonly label = input.required<string>();
  readonly helpId = input.required<string>();
  readonly checked = input(false);
  readonly disabled = input(false);
  readonly permissionChange = output();
}
