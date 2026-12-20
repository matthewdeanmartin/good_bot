import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { API_BASE } from '../core/config';
import { build } from '../../../.generated/build';

@Component({
  selector: 'app-footer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<footer>
    <div class="wrap">
      <div>
        <strong>Good Bot</strong> · Owner console
        <div class="endpoint">Worker · {{ api }}</div>
      </div>
      <div class="actions">
        <a class="usa-link" [href]="repo">GitHub repository</a>
        <span
          >UI build
          <a class="usa-link" [href]="repo + '/commit/' + build.revision" [title]="build.revision"
            ><code>{{ build.revision.slice(0, 10) }}</code></a
          >
          @if (build.modified) {
            + local changes
          }
        </span>
      </div>
    </div>
  </footer>`,
})
export class Footer {
  protected readonly api = inject(API_BASE);
  protected readonly repo = 'https://github.com/matthewdeanmartin/good_bot';
  protected readonly build = build;
}
