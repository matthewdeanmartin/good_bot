/** Same rules as worker/src/mastodon/instance.ts, for building URLs in the browser. */
export interface Instance {
  readonly host: string;
  readonly baseUrl: string;
}

const HOST_RE = /^[a-z0-9.-]+(?::\d{1,5})?$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export function parseInstance(input: string, allowHttpLoopback: boolean): Instance | null {
  const host = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '')
    .replace(/\.$/, '');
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
