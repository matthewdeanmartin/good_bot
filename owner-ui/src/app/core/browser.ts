import { Injectable, InjectionToken, inject } from '@angular/core';

/** The page's `Location`; a token so tests can supply their own. */
export const LOCATION = new InjectionToken<Pick<Location, 'origin' | 'search' | 'assign'>>(
  'LOCATION',
  { providedIn: 'root', factory: () => location },
);

/**
 * The few browser globals the Owner UI touches, behind one seam so tests can
 * replace them. Navigation leaves the app (to the instance's sign-in page).
 */
@Injectable({ providedIn: 'root' })
export class Browser {
  readonly local: Storage = localStorage;
  readonly session: Storage = sessionStorage;
  private readonly location = inject(LOCATION);

  origin(): string {
    return this.location.origin;
  }

  /** The current query string, e.g. `?code=...&state=...`. */
  search(): string {
    return this.location.search;
  }

  navigate(url: string): void {
    this.location.assign(url);
  }
}
