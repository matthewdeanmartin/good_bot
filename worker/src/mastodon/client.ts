/**
 * The typed Mastodon adapter. Every upstream call goes through `call`, which
 * rejects redirects, bounds time and size, and maps failures to fixed codes so
 * no upstream error text ever reaches a caller (SECURITY.md §3).
 */
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type UpstreamCode =
  | 'unauthorized'
  | 'rate_limited'
  | 'not_found'
  | 'index_unavailable'
  | 'unavailable'
  | 'bad_response';

export class UpstreamError extends Error {
  constructor(
    readonly code: UpstreamCode,
    readonly retryAfter?: number,
    readonly reason?:
      'oversized' | 'invalid_cursor' | 'invalid_json' | 'network' | 'body_read' | `http_${number}`,
  ) {
    super(code);
  }
}

export interface MastodonAccount {
  readonly id: string;
  readonly username: string;
  readonly acct: string;
  readonly uri: string | null;
}

const TIMEOUT_MS = 10_000;
export const MAX_BYTES = 256 * 1024;

export async function call(
  fetchFn: Fetch,
  url: string,
  init: RequestInit = {},
  onHeaders?: (headers: Headers) => void,
  onBytes?: (bytes: number) => void,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchFn(url, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new UpstreamError('unavailable', undefined, 'network');
  }
  onHeaders?.(res.headers);
  if (res.status === 401 || res.status === 403) throw new UpstreamError('unauthorized');
  if (res.status === 404) throw new UpstreamError('not_found');
  if (res.status === 429) {
    const seconds = Number(res.headers.get('Retry-After'));
    throw new UpstreamError(
      'rate_limited',
      Number.isFinite(seconds) && seconds > 0 ? Math.min(3600, Math.ceil(seconds)) : 60,
    );
  }
  if (res.status === 422 && new URL(url).pathname === '/api/v2/search')
    throw new UpstreamError('index_unavailable');
  if (!res.ok) throw new UpstreamError('unavailable', undefined, `http_${res.status}`);
  const body: ReadableStream<Uint8Array> | null = res.body;
  if (!body) throw new UpstreamError('bad_response');
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for await (const chunk of body) {
      bytes += chunk.byteLength;
      // Exiting the iterator cancels the unread portion of the response.
      if (bytes > MAX_BYTES) throw new UpstreamError('bad_response', undefined, 'oversized');
      text += decoder.decode(chunk, { stream: true });
    }
    text += decoder.decode();
  } catch (error) {
    if (error instanceof UpstreamError) throw error;
    throw new UpstreamError('unavailable', undefined, 'body_read');
  }
  onBytes?.(bytes);
  try {
    return JSON.parse(text);
  } catch {
    throw new UpstreamError('bad_response', undefined, 'invalid_json');
  }
}

function bearer(token: string): RequestInit {
  return { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } };
}

/** Only Worker-built API paths may use an owned credential. */
export function mastodonRead(
  fetchFn: Fetch,
  base: string,
  token: string,
  path: string,
  params: URLSearchParams,
  onHeaders?: (headers: Headers) => void,
  onBytes?: (bytes: number) => void,
) {
  if (!path.startsWith('/api/') || new URL(path, base).origin !== base)
    throw new UpstreamError('bad_response');
  return call(fetchFn, base + path + '?' + params.toString(), bearer(token), onHeaders, onBytes);
}

function str(o: Record<string, unknown>, key: string): string | null {
  const v = o[key];
  return typeof v === 'string' ? v : null;
}

/** `GET /api/v1/accounts/verify_credentials`: who this token belongs to. */
export async function verifyCredentials(
  fetchFn: Fetch,
  baseUrl: string,
  token: string,
  onHeaders?: (headers: Headers) => void,
): Promise<MastodonAccount> {
  const body = await call(
    fetchFn,
    `${baseUrl}/api/v1/accounts/verify_credentials`,
    bearer(token),
    onHeaders,
  );
  if (typeof body !== 'object' || body === null) throw new UpstreamError('bad_response');
  const o = body as Record<string, unknown>;
  const id = str(o, 'id');
  const username = str(o, 'username');
  const acct = str(o, 'acct');
  if (id === null || username === null || acct === null || id === '' || username === '') {
    throw new UpstreamError('bad_response');
  }
  return { id, username, acct, uri: str(o, 'uri') };
}

/**
 * `GET /api/v1/apps/verify_credentials`: the scopes of the app behind a token.
 * Returns null when the instance can't say (older servers, seeded test tokens);
 * callers record that as unverified rather than failing.
 */
export async function appScopes(
  fetchFn: Fetch,
  baseUrl: string,
  token: string,
  propagateFailure = false,
): Promise<string[] | null> {
  try {
    const body = await call(fetchFn, `${baseUrl}/api/v1/apps/verify_credentials`, bearer(token));
    if (typeof body !== 'object' || body === null) return null;
    const scopes = (body as Record<string, unknown>)['scopes'];
    if (Array.isArray(scopes) && scopes.every((s) => typeof s === 'string')) return scopes;
    if (typeof scopes === 'string') return scopes.split(/\s+/).filter((s) => s !== '');
    return null;
  } catch (err) {
    if (propagateFailure) throw err;
    return null;
  }
}

/** `POST /oauth/revoke`. Best effort: returns whether the instance accepted it. */
export async function revokeToken(
  fetchFn: Fetch,
  baseUrl: string,
  client: { clientId: string; clientSecret: string },
  token: string,
): Promise<boolean> {
  const form = new URLSearchParams({
    client_id: client.clientId,
    client_secret: client.clientSecret,
    token,
  });
  try {
    await call(fetchFn, `${baseUrl}/oauth/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    return true;
  } catch {
    return false;
  }
}
