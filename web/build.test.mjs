import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { base, build } from './build.mjs';

test('publishable HTML, local links, agent docs and sitemap agree', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'good-bot-web-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const urls = build(dir);
  const text = (path) => readFileSync(join(dir, path), 'utf8');
  const titles = new Set(),
    descriptions = new Set();
  const sitemap = text('sitemap.xml');
  const index = text('llms.txt'),
    full = text('llms-full.txt');
  assert.ok(index.includes('server_info') && full.length > index.length);
  assert.ok(text('robots.txt').includes(base.href + 'sitemap.xml'));
  assert.ok(urls.length >= 9);
  assert.equal(new Set(urls).size, urls.length);
  for (const u of urls) {
    const file = u.slice(base.href.length) + 'index.html';
    const html = text(file);
    assert.ok(sitemap.includes('<loc>' + u + '</loc>'));
    assert.ok(html.includes('rel="canonical" href="' + u + '"'));
    assert.equal(JSON.parse(html.match(/ld\+json">([^<]+)</)[1]).url, u);
    assert.equal(html.match(/<h1>/g)?.length, 1);
    assert.doesNotMatch(
      html,
      /undefined|\.workers\.dev|goodbot\.local\b|@[\w.-]+@(?![\w.-]+\.example\b)|\/connector\/oauth\/|acct_[\w-]{10,}/i,
    );
    titles.add(html.match(/<title>([^<]+)</)[1]);
    descriptions.add(html.match(/name="description" content="([^"]+)"/)[1]);
    if (u !== base.href) {
      assert.ok(index.includes(u));
      assert.ok(full.includes(html.match(/<h1>([^<]+)</)[1].replaceAll('&amp;', '&')));
    }
    for (const [, attr, path] of html.matchAll(/\b(src|href)="([^"]+)"/g)) {
      const link = new URL(path, u);
      if (link.origin !== base.origin) {
        assert.equal(attr, 'href');
        const prefix = 'https://github.com/matthewdeanmartin/good_bot/blob/main/';
        if (path.startsWith(prefix)) assert.ok(existsSync(path.slice(prefix.length)), path);
        continue;
      }
      assert.ok(link.pathname.startsWith(base.pathname), path);
      const local =
        link.pathname.slice(base.pathname.length) +
        (link.pathname.endsWith('/') ? 'index.html' : '');
      assert.ok(existsSync(join(dir, local)), path);
      if (link.hash) assert.ok(text(local).includes('id="' + link.hash.slice(1) + '"'), path);
    }
  }
  assert.equal(titles.size, urls.length);
  assert.equal(descriptions.size, urls.length);
  const home = text('index.html');
  const controls = [...home.matchAll(/aria-controls="([^"]+)"/g)];
  assert.ok(controls.length >= 5);
  for (const [, id] of controls) assert.ok(home.includes('id="' + id + '"'));
  assert.doesNotMatch(text('demo.js'), /fetch\(|XMLHttpRequest|WebSocket|sendBeacon/);
});
