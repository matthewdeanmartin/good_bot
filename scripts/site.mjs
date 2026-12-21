import { createServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { proxyOwner } from './owner-proxy.mjs';
const portable = process.argv.includes('--portable');
const hosts = portable ? ['goodbot.localhost:8843'] : ['goodbot.local', '127.0.0.2'];
const folder = '.run/owner-ui/browser/';
const mime = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};
createServer(
  { key: readFileSync('.run/site.key'), cert: readFileSync('.run/site.pem') },
  (req, res) => {
    if (hosts.includes(req.headers.host) && req.url.startsWith('/owner/')) {
      void proxyOwner(req, res, () => readFileSync('.run/owner-ui/api-origin', 'utf8'));
      return;
    }
    const file = req.url.split('?')[0].slice(1);
    if (!hosts.includes(req.headers.host) || req.method !== 'GET' || !/^[\w.-]*$/.test(file)) {
      res.writeHead(403).end();
      return;
    }
    const name = file.includes('.') ? file : 'index.html';
    try {
      const data = readFileSync(folder + name);
      res
        .writeHead(200, {
          'Content-Type': mime[extname(name)] ?? 'application/octet-stream',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy':
            "default-src 'self'; connect-src https: http://127.0.0.1:*; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
        })
        .end(data);
    } catch {
      res.writeHead(404).end();
    }
  },
).listen(portable ? 8843 : 443, portable ? '127.0.0.1' : '127.0.0.2', () =>
  console.log('https://' + hosts[0]),
);
