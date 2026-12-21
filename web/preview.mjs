import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { base } from './build.mjs';
const port = 4173;
createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/' && base.pathname !== '/')
    return res.writeHead(302, { Location: base.pathname }).end();
  const file = path.slice(base.pathname.length) + (path.endsWith('/') ? 'index.html' : '');
  if (
    !path.startsWith(base.pathname) ||
    !/^([a-z0-9-]+\/)?[a-z0-9.-]+\.(html|svg|css|js|txt|xml)$/.test(file)
  )
    return res.writeHead(404).end();
  try {
    const data = await readFile('web/dist/' + file);
    const mime = {
      svg: 'image/svg+xml',
      css: 'text/css',
      html: 'text/html',
      xml: 'application/xml',
      txt: 'text/plain',
      js: 'text/javascript',
    };
    res
      .writeHead(200, {
        'Content-Type': mime[file.split('.').at(-1)] + '; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      .end(data);
  } catch {
    res.writeHead(404).end();
  }
}).listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port + base.pathname));
