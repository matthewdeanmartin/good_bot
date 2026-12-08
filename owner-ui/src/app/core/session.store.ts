import { Injectable, computed, inject, signal } from '@angular/core';
import { Browser } from './browser';

export interface OwnerSession {
  readonly token: string;
  readonly owner: string;
  /** Unix seconds; the Worker's hard maximum. */
  readonly expiresAt: number;
}

const KEY = 'gb.session';

/**
 * The owner session (a bearer token for `/owner/*`). Kept in sessionStorage so a
 * reload survives but closing the tab signs out. The Worker enforces the real
 * idle and maximum lifetimes.
 */
@Injectable({ providedIn: 'root' })
export class SessionStore {
  private readonly browser = inject(Browser);
  private readonly state = signal<OwnerSession | null>(this.restore());

  readonly session = this.state.asReadonly();
  readonly signedIn = computed(() => this.state() !== null);

  set(session: OwnerSession): void {
    this.browser.session.setItem(KEY, JSON.stringify(session));
    this.state.set(session);
  }

  clear(): void {
    this.browser.session.removeItem(KEY);
    this.state.set(null);
  }

  private restore(): OwnerSession | null {
    const raw = this.browser.session.getItem(KEY);
    if (raw === null) return null;
    try {
      const s = JSON.parse(raw) as Partial<OwnerSession>;
      if (
        typeof s.token !== 'string' ||
        typeof s.owner !== 'string' ||
        typeof s.expiresAt !== 'number'
      ) {
        return null;
      }
      return Date.now() / 1000 < s.expiresAt
        ? { token: s.token, owner: s.owner, expiresAt: s.expiresAt }
        : null;
    } catch {
      return null;
    }
  }
}
