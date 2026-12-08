/** A Mastodon instance good_bot may talk to. */
export interface Instance {
  /** Canonical host (lowercase, no scheme, no default port). */
  readonly host: string;
  readonly baseUrl: string;
}

const HOST_RE = /^[a-z0-9.-]+(?::\d{1,5})?$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * Parses an owner-supplied instance host. Production accepts only public DNS
 * names over HTTPS on 443. `allowHttpLoopback` (dev and tests only) also admits
 * `127.0.0.1` / `localhost` over plain HTTP, for mastodon_mock.
 *
 * Returns null for anything else: schemes, paths, credentials, IP literals,
 * single-label names, non-default ports.
 */
export function parseInstance(input: unknown, allowHttpLoopback: boolean): Instance | null {
  if (typeof input !== 'string') return null;
  const host = input.trim().toLowerCase().replace(/\.$/, '');
  if (host.length === 0 || host.length > 253 || !HOST_RE.test(host)) return null;
  const [name = '', port] = host.split(':');
  if (name === '127.0.0.1' || name === 'localhost') {
    return allowHttpLoopback ? { host, baseUrl: `http://${host}` } : null;
  }
  if (IPV4_RE.test(name) || !name.includes('.') || name.startsWith('.') || name.includes('..')) {
    return null;
  }
  if (port !== undefined && port !== '443') return null;
  return { host: name, baseUrl: `https://${name}` };
}
