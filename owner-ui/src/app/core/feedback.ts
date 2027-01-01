import { ApiError } from './owner-api.service';
import { OAuthError } from './mastodon-oauth.service';

const remedies: Record<string, string> = {
  network_error: 'Check the network and the configured Worker, then retry.',
  label_taken: 'Another account already uses that label.',
  no_session: 'Sign in again to continue.',
  primary_account: 'Secondary alerts are for accounts outside the configured owner list.',
  upstream_unauthorized: 'Check the app authorization on Mastodon.',
  rate_limited: 'Wait before retrying. The server did not provide a reset time.',
};
export function feedback(
  err: unknown,
  fallback = 'Unknown error. Check the current state before retrying.',
): string {
  if (err instanceof ApiError) return (remedies[err.code] ?? fallback) + ' Error: ' + err.code;
  if (err instanceof OAuthError) return err.message;
  return fallback;
}
