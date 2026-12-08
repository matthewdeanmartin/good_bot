import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { killTree, waitReady } from './mocks.ts';

export interface RunningWorker {
  readonly url: string;
  /** Where wrangler keeps the local D1 for this run (inspect it after a test). */
  readonly persistDir: string;
  stop(): Promise<void>;
}

export interface WorkerOptions {
  readonly runDir: string;
  readonly port: number;
  /** Plain vars and secrets, passed with `--var NAME:value`. */
  readonly vars: Readonly<Record<string, string>>;
}

export const WORKER_DIR = path.join(import.meta.dirname, '..', '..', 'worker');

function wrangler(args: string[], options: { stdio: 'ignore' | 'pipe' } = { stdio: 'ignore' }) {
  return spawnSync('npx', ['wrangler', ...args], {
    cwd: WORKER_DIR,
    stdio: options.stdio,
    shell: process.platform === 'win32',
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
}

/**
 * Runs the real Worker under `wrangler dev` with a fresh, migrated local D1, so
 * integration tests exercise the same code that deploys.
 */
export async function startWorker(options: WorkerOptions): Promise<RunningWorker> {
  const persistDir = path.join(options.runDir, `wrangler-${String(options.port)}`);
  rmSync(persistDir, { recursive: true, force: true });
  mkdirSync(persistDir, { recursive: true });
  const migrate = wrangler(
    ['d1', 'migrations', 'apply', 'good_bot', '--local', '--persist-to', persistDir],
    {
      stdio: 'pipe',
    },
  );
  if (migrate.status !== 0) throw new Error(`migrations failed: ${String(migrate.stderr)}`);

  const args = [
    'wrangler',
    'dev',
    '--ip',
    '127.0.0.1',
    '--port',
    String(options.port),
    '--persist-to',
    persistDir,
  ];
  for (const [k, v] of Object.entries(options.vars)) args.push('--var', `${k}:${v}`);
  const child: ChildProcess = spawn('npx', args, {
    cwd: WORKER_DIR,
    stdio: 'ignore',
    detached: process.platform !== 'win32',
    shell: process.platform === 'win32',
    windowsHide: true,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
  const url = `http://127.0.0.1:${String(options.port)}`;
  try {
    await waitReady(url, 120_000, '/health');
  } catch (err) {
    await killTree(child);
    throw err;
  }
  return { url, persistDir, stop: () => killTree(child) };
}

/**
 * Every row of every table in the Worker's local D1, as one string. Reads the
 * SQLite files wrangler keeps under `persistDir` directly (read-only), so it
 * works while `wrangler dev` is still running.
 */
export function dumpLocalD1(persistDir: string): string {
  const files = readdirSync(persistDir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.sqlite'))
    .map((f) => path.join(persistDir, f));
  if (files.length === 0) throw new Error(`no local D1 under ${persistDir}`);
  let dump = '';
  for (const file of files) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as {
        name: string;
      }[];
      for (const { name } of tables) {
        dump += `-- ${name}
${JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())}
`;
      }
    } finally {
      db.close();
    }
  }
  return dump;
}
