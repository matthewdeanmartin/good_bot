import { compile } from 'sass';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

// The local HTTPS server only serves flat files. Embed the selected USWDS
// icons so Storybook and the local site work offline with the same stylesheet.
const root = 'node_modules/@uswds/uswds';
const { css } = compile('src/theme.scss', { loadPaths: [root + '/packages'], quietDeps: true });
// USWDS uses the same icon for a background and its high-contrast mask.
const icons = new Map();
const local = css.replace(/url\(["']?\/uswds\/([\w./-]+\.svg)["']?\)/g, (_, path) => {
  const svg = readFileSync(root + '/dist/img/' + path);
  const data = svg.toString('base64');
  if (!icons.has(data)) icons.set(data, '--gb-icon-' + icons.size);
  return 'var(' + icons.get(data) + ')';
});
if (/url\(["']?\/uswds/.test(local)) throw new Error('Unbundled USWDS image');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const revision = git('rev-parse', 'HEAD');
const modified = Boolean(git('status', '--porcelain', '--', '.'));
mkdirSync('.generated', { recursive: true });
const definitions = Array.from(
  icons,
  ([data, name]) => name + ':url("data:image/svg+xml;base64,' + data + '")',
).join(';');
writeFileSync('.generated/theme.css', local + '\n:root{' + definitions + '}');
writeFileSync(
  '.generated/build.ts',
  'export const build = ' + JSON.stringify({ revision, modified }) + ';\n',
);
