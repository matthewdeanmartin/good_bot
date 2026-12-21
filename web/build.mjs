import { mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
export const base = new URL(
  process.env.PUBLIC_URL || 'https://matthewdeanmartin.github.io/good_bot/',
);
if (
  base.protocol !== 'https:' ||
  base.search ||
  base.hash ||
  base.username ||
  base.password ||
  !/^\/(?:[\w-]+\/)*$/.test(base.pathname)
)
  throw Error('PUBLIC_URL must be an HTTPS directory ending with /');
const repo = 'https://github.com/matthewdeanmartin/good_bot';
const esc = (value) => {
  if (typeof value !== 'string' || !value.trim()) throw Error('Expected nonempty copy');
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
};
const raw = (name) => JSON.parse(readFileSync('web/content/' + name + '.json', 'utf8'));
function escapeCopy(value) {
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map(escapeCopy);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, escapeCopy(v)]));
  return esc(value);
}
const data = raw('site');
const original = data.pages.map((slug) => {
  if (!/^[a-z0-9-]+$/.test(slug)) throw Error('Invalid page path');
  const p = raw(slug);
  if (p.slug !== slug || !p.sections.length || !p.calls.length || p.quote.length !== 2)
    throw Error('Incomplete page ' + slug);
  return p;
});
const site = escapeCopy(data),
  pages = escapeCopy(original);
const root = base.pathname;
const href = (p) => root + (p ? p.slug + '/' : '');
const url = (p) => base.origin + href(p);
const docs = repo + '/blob/main/SELF_HOSTING.md';
const mark = '<img src="' + root + 'mark.svg" alt="" width="44" height="40">';
const brand = '<a class="logo" href="' + root + '">' + mark + site.name + '</a>';
function conversation(p, showLink = false) {
  return `<article class="example" id="example-${p.slug}" aria-label="${p.label}">
 <div class="question">${p.prompt}</div>
 <div class="reply"><div class="by">${mark}${site.sample}</div>
 <h3>${p.answer}</h3><p>${p.body}</p>
 <figure><figcaption>${p.quote[0]}</figcaption><blockquote>${p.quote[1]}</blockquote></figure>
 <details><summary>${site.tools}</summary><ol>${p.calls.map((line) => '<li>' + line + '</li>').join('')}</ol></details>${showLink ? '<a class="more" href="' + href(p) + '">' + site.details + ' →</a>' : ''}</div></article>`;
}
const demos = pages.filter((p) => p.demo);
const icons = [
  'M4 5h16v15H4zM8 9h8M8 13h3M8 16h3M15 13h1v3h-1z',
  'M15 20v-2a5 5 0 00-5-5H7a5 5 0 00-5 5v2M12 7a3.5 3.5 0 11-7 0a3.5 3.5 0 117 0M19 7v7M15.5 10.5h7',
  'M17 10a7 7 0 11-14 0a7 7 0 1114 0M15 15l6 6',
  'M6 3h12v18l-6-4-6 4z',
  'M3 5h18v14H3zM3 6l9 7 9-7',
];
const label = (p, i) =>
  `<button type="button" class="choose" aria-controls="example-${p.slug}" aria-pressed="${i === 0}"><svg viewBox="0 0 24 24" width="23" height="23" aria-hidden="true"><path d="${icons[i] || icons[0]}"/></svg>${p.label}<span aria-hidden="true">→</span></button>`;
const target = (link) =>
  link.startsWith('@') ? repo + '/blob/main/' + link.slice(1) : root + link;
function documentation() {
  return `<section class="guides" id="docs"><div class="wrap block"><h2>${site.docTitle}</h2><div class="paths">${site.docPaths.map(([name, copy, links]) => `<div><h3>${name}</h3><p>${copy}</p>${links.map(([text, link]) => `<a href="${target(link)}">${text} →</a>`).join('')}</div>`).join('')}</div></div></section>`;
}
function agentDocs(full) {
  const lines = ['# ' + data.name, '', '> ' + data.agentIntro, ''];
  for (const [name, copy, links] of data.docPaths) {
    lines.push('## ' + name, '', copy, '');
    for (const [text, link] of links) {
      if (link === 'llms.txt' || (full && link === 'llms-full.txt')) continue;
      lines.push('- [' + text + '](' + new URL(target(link), base).href + ')');
    }
    lines.push('');
  }
  lines.push('## ' + data.topicsTitle, '');
  for (const p of original) {
    lines.push('- [' + p.heading + '](' + url(p) + '): ' + p.description);
  }
  if (full)
    for (const p of original) {
      lines.push('', '## ' + p.heading, '', p.description, '');
      for (const [heading, copy] of p.sections) lines.push('### ' + heading, '', copy, '');
      if (p.demo) lines.push('> ' + p.prompt, '');
    }
  return lines.join('\n') + '\n';
}
function home() {
  return `<section class="hero wrap"><div><span class="kicker">${site.tagline}</span>
 <h1>${site.intro} <em>${site.accent}</em></h1>
 <p>${site.lede}</p><div class="actions"><a class="btn" href="#demo">${site.primary} <span>↓</span></a><a class="btn light" href="${root}self-hosting/">${site.secondary} <span>→</span></a></div></div>
 <img src="${root}bird.svg" width="540" height="410" fetchpriority="high" alt="${site.heroAlt}"></section>
 <section class="tint" id="demo"><div class="wrap demo"><div><span class="kicker">${site.demoTag}</span><h2>${site.demoTitle}</h2><p>${site.demoIntro}</p><div class="choices">${demos.map(label).join('')}</div></div><div class="examples" aria-live="polite">${demos.map((item) => conversation(item, true)).join('')}</div></div></section>
 <section class="wrap block" id="setup"><h2>${site.setupTitle}</h2><p>${site.setupIntro}</p><div class="steps">${site.steps.map(([num, title, copy]) => `<div><b>${num}</b><h3>${title}</h3><p>${copy}</p></div>`).join('')}</div><a class="btn" href="${docs}">${site.docs} ↗</a></section>
 <section class="faq wrap"><h2>${site.faqTitle}</h2><div>${site.faq.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}</div></section>`;
}
function article(p) {
  return `<div class="wrap article"><div><a href="${root}">← ${site.home}</a><h1>${p.heading}</h1><p class="lead">${p.description}</p>
 ${p.sections.map(([title, copy]) => `<h2>${title}</h2><p>${copy}</p>`).join('')}
 <div class="actions"><a class="btn" href="${docs}">${site.docs} ↗</a><a href="${root}#demo">${site.back}</a></div></div>
 <aside>${conversation(p)}</aside></div>`;
}
export function render(i = -1) {
  const p = pages[i],
    o = original[i];
  const title = p ? p.heading + ' | ' + site.name : site.title;
  const description = p?.description ?? site.description;
  const structured = {
    '@context': 'https://schema.org',
    ...(p
      ? { '@type': 'TechArticle', headline: o.heading, description: o.description }
      : {
          '@type': 'SoftwareSourceCode',
          name: data.name,
          description: data.description,
          codeRepository: repo,
          programmingLanguage: 'TypeScript',
          license: repo + '/blob/main/LICENSE',
        }),
    url: url(p),
  };
  return `<!doctype html><html lang="${site.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>${title}</title><meta name="description" content="${description}"><link rel="canonical" href="${url(p)}">
 <meta property="og:type" content="${p ? 'article' : 'website'}"><meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:url" content="${url(p)}"><meta property="og:image" content="${base.href}bird.svg">
 <link rel="alternate" type="text/plain" href="${root}llms.txt"><link rel="icon" href="${root}mark.svg"><link rel="stylesheet" href="${root}site.css">
 <script type="application/ld+json">${JSON.stringify(structured).replaceAll('<', '\\u003c')}</script>
 ${p ? '' : '<script defer src="' + root + 'demo.js"></script><noscript><style>.choices{display:none}</style></noscript>'}</head>
 <body><header class="wrap">${brand}<nav><a href="${root}#demo">${site.nav[0]}</a><a href="${root}mastodon-mcp-server/">${site.nav[1]}</a><a href="${root}self-hosting/">${site.nav[2]}</a><a href="${root}#docs">${site.nav[4]}</a><a class="github" href="${repo}">${site.nav[3]} ↗</a></nav></header>
 <main>${p ? article(p) : home()}
 ${documentation()}<section class="guides"><div class="wrap block"><h2>${p ? site.more : site.topicsTitle}</h2><p>${site.topicsIntro}</p><div class="grid">${pages
   .filter((item) => item !== p)
   .map((item) => `<a href="${href(item)}">${item.heading}<span>→</span></a>`)
   .join('')}</div></div></section>
 </main><footer class="wrap">${brand}<p>${site.foot}</p><a href="${repo}">${site.repo}</a><a href="${repo}/blob/main/LICENSE">${site.license}</a></footer></body></html>`;
}
export function build(dir) {
  mkdirSync(dir, { recursive: true });
  for (const asset of ['site.css', 'mark.svg', 'bird.svg', 'demo.js'])
    copyFileSync('web/' + asset, dir + '/' + asset);
  const urls = [url()];
  writeFileSync(dir + '/index.html', render());
  pages.forEach((p, i) => {
    mkdirSync(dir + '/' + p.slug, { recursive: true });
    writeFileSync(dir + '/' + p.slug + '/index.html', render(i));
    urls.push(url(p));
  });
  writeFileSync(dir + '/llms.txt', agentDocs(false));
  writeFileSync(dir + '/llms-full.txt', agentDocs(true));
  writeFileSync(dir + '/.nojekyll', '');
  writeFileSync(
    dir + '/robots.txt',
    'User-agent: *\nAllow: /\nSitemap: ' + base.href + 'sitemap.xml\n',
  );
  writeFileSync(
    dir + '/sitemap.xml',
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      urls.map((u) => '<url><loc>' + u + '</loc></url>').join('\n') +
      '</urlset>',
  );
  return urls;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  rmSync('web/dist', { force: true, recursive: true });
  console.log(build('web/dist').length + ' pages built for ' + base.href);
}
