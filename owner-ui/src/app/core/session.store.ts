import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { API_BASE } from './config';
import { Browser } from './browser';

export interface OwnerSession {
  readonly token?: string;
  readonly owner: string;
  /** Unix seconds; the Worker's hard maximum. */
  readonly expiresAt?: number;
}

/** HTTPS uses a storage change only to signal other tabs. The local site holds the bearer in an
 * HttpOnly cookie. Direct ng serve sessions remain limited to the current tab. */
@Injectable({ providedIn: 'root' })
export class SessionStore {
  private readonly browser = inject(Browser);
  readonly proxied = [
    'https://goodbot.localhost:8843',
    'https://goodbot.local',
    'https://127.0.0.2',
  ].includes(this.browser.origin());
  private readonly storage = this.proxied ? this.browser.local : this.browser.session;
  private readonly key = 'gb.session.' + inject(API_BASE);
  private readonly state = signal<OwnerSession | null>(this.proxied ? null : this.restore());

  private readonly destroy = inject(DestroyRef);
  readonly unavailable = signal(false);
  readonly session = this.state.asReadonly();
  readonly signedIn = computed(() => this.state() !== null);

  watch(recheck: () => void): void {
    if (this.proxied) {
      const sync = (event: StorageEvent) => {
        if (event.key === this.key || event.key === null) recheck();
      };
      const resume = (event: PageTransitionEvent) => {
        if (event.persisted) recheck();
      };
      window.addEventListener('pageshow', resume);
      window.addEventListener('storage', sync);
      this.destroy.onDestroy(() => {
        window.removeEventListener('storage', sync);
        window.removeEventListener('pageshow', resume);
      });
    }
  }

  verified(owner: string | null, expiresAt?: number): void {
    this.state.set(owner ? { owner, expiresAt } : null);
  }

  set(session: OwnerSession): void {
    if (this.proxied) {
      this.verified(session.owner, session.expiresAt);
      this.storage.setItem(this.key, crypto.randomUUID());
    } else {
      this.storage.setItem(this.key, JSON.stringify(session));
      this.state.set(session);
    }
  }

  clear(): void {
    this.state.set(null);
    if (this.proxied) this.storage.setItem(this.key, crypto.randomUUID());
    else this.storage.removeItem(this.key);
  }

  private restore(): OwnerSession | null {
    const raw = this.storage.getItem(this.key);
    if (raw === null) return null;
    try {
      const s = JSON.parse(raw) as Partial<OwnerSession>;
      if (typeof s.owner !== 'string' || typeof s.expiresAt !== 'number') {
        return null;
      }
      if (Date.now() / 1000 >= s.expiresAt) {
        this.storage.removeItem(this.key);
        return null;
      }
      const metadata = { owner: s.owner, expiresAt: s.expiresAt };

      return typeof s.token === 'string' ? { ...metadata, token: s.token } : null;
    } catch {
      return null;
    }
  }
}
