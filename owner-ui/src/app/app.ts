import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  type ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  NavigationCancel,
  NavigationCancellationCode,
  NavigationEnd,
  NavigationError,
  NavigationStart,
  Router,
  RouterLink,
  RouterLinkActive,
  RouterOutlet,
} from '@angular/router';
import { OwnerApi } from './core/owner-api.service';
import { SessionStore } from './core/session.store';
import { Problems } from './core/problems';
import { Notice } from './ui/notice';
import { Footer } from './ui/footer';

@Component({
  imports: [DatePipe, RouterOutlet, RouterLink, RouterLinkActive, Notice, Footer],
  selector: 'app-root',
  templateUrl: './app.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App {
  protected readonly sessions = inject(SessionStore);
  protected readonly problems = inject(Problems);
  protected readonly navigating = signal(false);
  protected readonly leaving = signal(false);
  private readonly api = inject(OwnerApi);
  private readonly router = inject(Router);
  private readonly main = viewChild<ElementRef<HTMLElement>>('main');
  protected readonly nav = computed(() => [
    ...(this.sessions.signedIn()
      ? [
          { label: 'Accounts', path: '/accounts' },
          { label: 'Dot connections', path: '/connections' },
          { label: 'Courier account', path: '/courier' },
          { label: 'People', path: '/people' },
          { label: 'Polling', path: '/polling' },
          { label: 'Audit', path: '/audit' },
          { label: 'Control', path: '/control' },
        ]
      : [{ label: 'Sign in', path: '/sign-in' }]),
    { label: 'Help', path: '/help' },
  ]);
  constructor() {
    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationStart) {
        this.navigating.set(true);
        this.problems.message.set('');
      }
      if (
        event instanceof NavigationEnd ||
        event instanceof NavigationCancel ||
        event instanceof NavigationError
      ) {
        this.navigating.set(false);
        if (event instanceof NavigationEnd)
          this.main()?.nativeElement.focus({ preventScroll: true });
        if (
          event instanceof NavigationError ||
          (event instanceof NavigationCancel &&
            event.code !== NavigationCancellationCode.Redirect &&
            event.code !== NavigationCancellationCode.SupersededByNewNavigation)
        ) {
          this.problems.message.set(
            'Unable to open that section. Try the link again or reload the console.',
          );
        }
      }
    });
  }
  async signOut(): Promise<void> {
    this.leaving.set(true);
    try {
      await this.api.signOut();
    } catch {
      this.problems.warning.set(
        'Local sign-in was cleared. Server sign-out could not be confirmed. Clear site data before leaving a shared computer.',
      );
    } finally {
      this.leaving.set(false);
      await this.router.navigateByUrl('/sign-in');
    }
  }
}
