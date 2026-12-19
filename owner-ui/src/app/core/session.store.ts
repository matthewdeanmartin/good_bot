import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { API_BASE } from './config';
import { Browser } from './browser';

export interface OwnerSession {
  readonly token?: string;
  readonly owner: string;
  /** Unix seconds; the Worker's hard maximum. */
  readonly expiresAt: number;
}

/** HTTPS stores display metadata only. The local site holds the bearer in an
 * HttpOnly cookie. Direct ng serve sessions remain limited to the current tab. */
@Injectable({ providedIn: 'root' })
export class SessionStore {
  private readonly browser = inject(Browser);
  readonly proxied = ['https://goodbot.local', 'https://127.0.0.2'].includes(this.browser.origin());
  private readonly storage = this.proxied ? this.browser.local : this.browser.session;
  private readonly key = 'gb.session.' + inject(API_BASE);
  private readonly state = signal<OwnerSession | null>(this.restore());

  readonly session = this.state.asReadonly();
  readonly signedIn = computed(() => this.state() !== null);

  constructor() {
    if (this.proxied) {
      const sync = (event: StorageEvent) => {
        if (event.key === this.key || event.key === null) this.state.set(this.restore());
      };
      window.addEventListener('storage', sync);
      inject(DestroyRef).onDestroy(() => {
        window.removeEventListener('storage', sync);
      });
    }
  }

  set(session: OwnerSession): void {
    const value = this.proxied ? { owner: session.owner, expiresAt: session.expiresAt } : session;
    this.storage.setItem(this.key, JSON.stringify(value));
    this.state.set(value);
  }

  clear(): void {
    this.storage.removeItem(this.key);
    this.state.set(null);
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
      if (this.proxied) return metadata;
      return typeof s.token === 'string' ? { ...metadata, token: s.token } : null;
    } catch {
      return null;
    }
  }
}
