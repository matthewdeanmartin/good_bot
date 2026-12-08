import { InjectionToken } from '@angular/core';

// Angular substitutes this build-time value for a staging Owner UI.
declare const GOOD_BOT_API: string | undefined;

/** Where the good_bot Worker's `/owner/*` API lives (`make dev` serves 8787). */
export const API_BASE = new InjectionToken<string>('API_BASE', {
  providedIn: 'root',
  factory: () => (typeof GOOD_BOT_API === 'string' ? GOOD_BOT_API : 'http://127.0.0.1:8787'),
});

/**
 * Allow plain-HTTP loopback instances (mastodon_mock). The Worker has its own
 * ALLOW_HTTP_LOOPBACK switch and refuses them in production regardless.
 */
export const ALLOW_HTTP_LOOPBACK = new InjectionToken<boolean>('ALLOW_HTTP_LOOPBACK', {
  providedIn: 'root',
  factory: () => true,
});

/** Name the Owner UI registers itself as on each instance. */
export const CLIENT_NAME = 'good_bot owner';
