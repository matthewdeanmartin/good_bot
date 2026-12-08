import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { OwnerApi } from './core/owner-api.service';
import { SessionStore } from './core/session.store';

/** One entry in the Owner UI navigation. `sprint` is when a page arrives. */
export interface NavItem {
  readonly label: string;
  readonly path?: string;
  readonly sprint: number;
}

/** Owner UI shell: who's signed in, navigation, sign-out. */
@Component({
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  selector: 'app-root',
  templateUrl: './app.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App {
  protected readonly sessions = inject(SessionStore);
  private readonly api = inject(OwnerApi);
  private readonly router = inject(Router);

  protected readonly nav: readonly NavItem[] = [
    { label: 'Accounts', path: '/accounts', sprint: 2 },
    { label: 'Dot connections', path: '/connections', sprint: 3 },
    { label: 'Courier', sprint: 6 },
    { label: 'Approvals', sprint: 7 },
    { label: 'Memory', sprint: 9 },
    { label: 'Audit', path: '/audit', sprint: 5 },
    { label: 'Control', sprint: 6 },
  ];

  async signOut(): Promise<void> {
    try {
      await this.api.signOut();
    } finally {
      await this.router.navigateByUrl('/sign-in');
    }
  }
}
