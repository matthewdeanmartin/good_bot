import { createHash } from 'node:crypto';

// The upstream is fixed by make site-build. A stale tab must never forward
// its Mastodon token to a newly selected Worker.
export async function proxyOwner(req, res, readBase, send = fetch) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const fail = (status, error) => res.writeHead(status).end(JSON.stringify({ error }));
  try {
    const origin = 'https://' + req.headers.host;
    const base = readBase();
    const method = req.method;
    if (
      !['GET', 'POST', 'PATCH', 'DELETE'].includes(method) ||
      req.headers['x-good-bot-api'] !== base ||
      (req.headers.origin !== origin && (method !== 'GET' || req.headers.origin !== undefined)) ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')
    )
      return fail(403, 'bad_origin');
    const url = new URL(req.url, base);
    if (
      url.origin !== base ||
      !url.pathname.startsWith('/owner/') ||
      (url.protocol !== 'https:' && base !== 'http://127.0.0.1:8787')
    )
      return fail(403, 'bad_target');
    const key = '__Host-gb-' + createHash('sha256').update(base).digest('hex').slice(0, 24);
    const cookie = (value, age) =>
      res.setHeader(
        'Set-Cookie',
        key + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + age,
      );
    const login = url.pathname === '/owner/session' && method === 'POST';
    const logout = url.pathname === '/owner/session' && method === 'DELETE';
    if (logout) cookie('', 0);
    const headers = { Origin: origin, 'Content-Type': 'application/json' };
    let token;
    if (!login) {
      token = req.headers.cookie
        ?.split(/;\s*/)
        .find((c) => c.startsWith(key + '='))
        ?.slice(key.length + 1);
      if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return fail(401, 'no_session');
      headers.Authorization = 'Bearer ' + token;
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > 65536) return fail(413, 'too_large');
      chunks.push(chunk);
    }
    const response = await send(url, {
      method,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
      body: length ? Buffer.concat(chunks) : undefined,
    });
    if (response.status === 204) return res.writeHead(204).end();
    const data = await response.json();
    if (
      method === 'GET' &&
      url.pathname === '/owner/session' &&
      response.ok &&
      Number.isSafeInteger(data.expires_at)
    ) {
      // Synchronize older cookies with the fixed deadline. No sliding expiry.
      cookie(token, Math.max(0, data.expires_at - Math.floor(Date.now() / 1000)));
    }
    if (login && response.ok) {
      if (
        typeof data.session !== 'string' ||
        !/^[A-Za-z0-9_-]{43}$/.test(data.session) ||
        !Number.isSafeInteger(data.expires_at)
      )
        return fail(502, 'bad_session');
      cookie(data.session, Math.max(0, data.expires_at - Math.floor(Date.now() / 1000)));
      return res
        .writeHead(response.status)
        .end(JSON.stringify({ owner: data.owner, expires_at: data.expires_at }));
    }
    res.writeHead(response.status).end(JSON.stringify(data));
  } catch {
    fail(502, 'worker_unavailable');
  }
}
