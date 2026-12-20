import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';

@Component({
  selector: 'app-permission',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'open.set(false)' },
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: 0.3rem;
    }
    .usa-checkbox {
      background: transparent;
    }
    .usa-checkbox__label {
      margin: 0.45rem 0;
    }
    .info {
      position: relative;
    }
    button.usa-button {
      font-size: 1.18rem;
      min-width: 1.7rem;
      height: 1.8rem;
    }
    [role='tooltip'] {
      position: absolute;
      z-index: 2;
      top: 100%;
      right: 0;
      background: #162e51;
      color: white;
      padding: 0.85rem;
      width: min(16rem, 74vw);
      font-size: 0.95rem;
      line-height: 1.5;
      text-align: left;
    }
    @media (max-width: 55rem) {
      :host {
        position: relative;
      }
      .info {
        position: static;
      }
      [role='tooltip'] {
        left: 0;
        max-width: 100%;
      }
    }
  `,
  template: ` <div class="usa-checkbox">
      <input
        #box
        class="usa-checkbox__input"
        type="checkbox"
        [id]="key()"
        [checked]="checked()"
        [disabled]="disabled()"
        [attr.aria-label]="label() + ' for ' + account()"
        [attr.aria-describedby]="key() + '-help'"
        (change)="box.checked = checked(); permissionChange.emit()"
      />
      <label class="usa-checkbox__label" [for]="key()">{{ label() }}</label>
    </div>
    <span class="info" (mouseenter)="open.set(true)" (mouseleave)="open.set(false)">
      <button
        type="button"
        class="usa-button usa-button--unstyled"
        [attr.aria-label]="'About ' + label()"
        [attr.aria-describedby]="key() + '-help'"
        (focus)="open.set(true)"
        (blur)="open.set(false)"
        (click)="open.set(true)"
      >
        ⓘ
      </button>
      <span [id]="key() + '-help'" role="tooltip" [hidden]="!open()">{{ help() }}</span>
    </span>`,
})
export class Permission {
  readonly key = input.required<string>();
  readonly account = input.required<string>();
  readonly label = input.required<string>();
  readonly help = input.required<string>();
  readonly checked = input(false);
  readonly disabled = input(false);
  readonly permissionChange = output();
  protected readonly open = signal(false);
}
