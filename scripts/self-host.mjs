import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';

const empty = '00000000-0000-0000-0000-000000000000';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function validate(profile) {
  if (!uuid.test(profile.databaseId) || profile.databaseId === empty)
    throw Error('Enter the D1 database UUID printed by Wrangler.');
  if (!['https://goodbot.localhost:8843', 'https://goodbot.local'].includes(profile.console))
    throw Error('Unknown local console URL.');
  if (!Array.isArray(profile.clients) || profile.clients.length > 32)
    throw Error('Expected up to 32 clients.');
  const ids = new Set();
  for (const { id, callback } of profile.clients) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9._-]{1,100}$/.test(id) || ids.has(id))
      throw Error('Use a distinct public client ID for each registration.');
    ids.add(id);
    if (
      typeof callback !== 'string' ||
      !URL.canParse(callback) ||
      callback.length > 1024 ||
      /[\s#\\]/.test(callback)
    )
      throw Error('Enter an exact HTTPS callback without a fragment.');
    const u = new URL(callback);
    if (u.protocol !== 'https:' || u.username || u.password)
      throw Error('Use HTTPS callbacks without credentials.');
  }
  if (JSON.stringify(profile.clients).length > 4500) throw Error('Client list too long.');
}
export function render(template, env, profile) {
  validate(profile);
  const sections = template.split(/^\[env\.staging\]\r?$/m);
  if (sections.length !== 2 || !['staging', 'production'].includes(env))
    throw Error('Invalid deployment environment.');
  const n = env === 'staging' ? 1 : 0;
  for (const [key, value] of Object.entries({
    database_id: profile.databaseId,
    OWNER_UI_ORIGIN: profile.console,
    MCP_CLIENTS: JSON.stringify(profile.clients),
  })) {
    const pattern = new RegExp('^' + key + ' = "[^"]*"', 'gm');
    if (sections[n].match(pattern)?.length !== 1)
      throw Error('Missing or repeated configuration field ' + key);
    sections[n] = sections[n].replace(pattern, () => key + ' = ' + JSON.stringify(value));
  }
  return sections.join('[env.staging]');
}

export function createdId(output) {
  const match = /["']?database_id["']?\s*[:=]\s*["']([0-9a-f-]{36})["']/i.exec(output);
  if (!match || !uuid.test(match[1]))
    throw Error('Could not detect the new UUID. Use make configure with the ID from Cloudflare.');
  return match[1];
}
function run(...args) {
  const task = spawnSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...args], {
    cwd: 'worker',
    encoding: 'utf8',
    stdio: ['inherit', 'pipe', 'inherit'],
    env: { ...process.env, NO_COLOR: '1' },
  });
  process.stdout.write(task.stdout || '');
  if (task.status !== 0)
    throw Error(
      'Wrangler did not finish. Check the account and existing resources before retrying.',
    );
  return task.stdout;
}
async function main() {
  const [mode, env] = process.argv.slice(2);
  if (!['staging', 'production'].includes(env)) throw Error('Use staging or production.');
  const file = 'worker/.run/' + env + '.json';
  const out = 'worker/wrangler.' + env + '.local.toml';
  const template = readFileSync('worker/wrangler.toml', 'utf8');
  mkdirSync('worker/.run', { recursive: true });
  const previous = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  let profile = previous;
  if (mode === 'configure' || mode === 'provision') {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const ask = async (prompt, fallback = '') =>
        (await rl.question(prompt + (fallback ? ' [' + fallback + ']' : '') + ' > ')).trim() ||
        fallback;
      const staging = env === 'staging';
      let id = previous?.databaseId;
      if (mode === 'provision') {
        if (previous) throw Error('Profile already exists. Use make configure to update it.');
        run('whoami');
        const db = staging ? 'good_bot_staging' : 'good_bot';
        const queue = staging ? 'good-bot-prep-staging' : 'good-bot-prep';
        if (
          (await ask(
            'Create ' +
              db +
              ' and ' +
              queue +
              ' on this Cloudflare account? Type ' +
              env +
              ' to proceed',
          )) !== env
        )
          throw Error('Cancelled.');
        id = createdId(run('d1', 'create', db, '--no-update-config'));
        profile = { databaseId: id, console: 'https://goodbot.localhost:8843', clients: [] };
        writeFileSync(file, JSON.stringify(profile, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        console.log(
          'Saved ' +
            file +
            '. If queue creation fails, use make setup-queue for the same environment.',
        );
        run('queues', 'create', queue, '--env', staging ? 'staging' : '');
      } else {
        id = await ask('D1 UUID for ' + env, id);
      }
      const origin = await ask(
        'Local console URL',
        previous?.console ?? 'https://goodbot.localhost:8843',
      );
      const clients = [...(previous?.clients ?? [])];
      console.log('Registered client IDs:', clients.map((c) => c.id).join(', ') || 'none');
      for (;;) {
        const name = await ask('Client ID to add or change (e.g. good_bot_dot), Enter to finish');
        if (!name) break;
        const cb = await ask('Exact HTTPS callback, or - to remove this client');
        const idx = clients.findIndex((c) => c.id === name);
        if (idx !== -1) clients.splice(idx, 1);
        if (cb !== '-') clients.push({ id: name, callback: cb });
      }
      profile = { databaseId: id, console: origin, clients };
      validate(profile);
      writeFileSync(file + '.tmp', JSON.stringify(profile, null, 2) + '\n', { mode: 0o600 });
      renameSync(file + '.tmp', file);
    } finally {
      rl.close();
    }
  }
  if (!profile)
    throw Error(
      'No ' +
        env +
        ' profile. Run make provision for new resources or make configure for existing resources, using the same ENV.',
    );
  writeFileSync(out, render(template, env, profile), { mode: 0o600 });
  console.log(
    'Ready:',
    env,
    profile.console,
    profile.clients.length,
    'OAuth clients.',
    profile.clients.length ? '' : 'Agent authorization disabled.',
  );
}
if (import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
