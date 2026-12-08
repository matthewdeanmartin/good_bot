import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Fixture, Origin } from './fixtures.ts';
import { originHost, originUrl } from './fixtures.ts';
import { renderSeed } from './seed.ts';

/** Pinned so a mock release can't silently change test behaviour. */
export const MASTODON_MOCK_VERSION = '0.8.0';

export interface RunningMocks {
  readonly fixture: Fixture;
  readonly urls: Readonly<Record<string, string>>;
  stop(): Promise<void>;
}

export interface StartOptions {
  /** Where rendered seed files and logs go. */
  readonly runDir: string;
  readonly timeoutMs?: number;
}

/**
 * Starts one in-memory mastodon_mock per origin (via `uvx`), seeded from the
 * fixture, and waits until every origin answers `/api/v1/instance`.
 */
export async function startMocks(fixture: Fixture, options: StartOptions): Promise<RunningMocks> {
  mkdirSync(options.runDir, { recursive: true });
  const children: ChildProcess[] = [];
  const urls: Record<string, string> = {};
  const stop = async (): Promise<void> => {
    await Promise.all(children.map(killTree));
  };
  try {
    for (const origin of fixture.origins) {
      children.push(spawnMock(fixture, origin, options.runDir));
      urls[origin.name] = originUrl(origin);
    }
    await Promise.all(
      fixture.origins.map((o) => waitReady(originUrl(o), options.timeoutMs ?? 120_000)),
    );
  } catch (err) {
    await stop();
    throw err;
  }
  return { fixture, urls, stop };
}

function spawnMock(fixture: Fixture, origin: Origin, runDir: string): ChildProcess {
  const config = path.join(runDir, `${fixture.name}-${origin.name}.toml`);
  writeFileSync(config, renderSeed(fixture, origin));
  const args = [
    `mastodon_mock@${MASTODON_MOCK_VERSION}`,
    'serve',
    '--config',
    config,
    '--host',
    '127.0.0.1',
    '--port',
    String(origin.port),
    '--domain',
    originHost(origin),
    '--in-memory',
    '--log-level',
    'warning',
  ];
  return spawn('uvx', args, {
    stdio: 'ignore',
    // A process group on POSIX so the whole uvx -> python tree can be killed.
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
}

export async function waitReady(
  url: string,
  timeoutMs: number,
  path = '/api/v1/instance',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no response';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}${path}`);
      if (res.ok) return;
      lastError = `HTTP ${String(res.status)}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`mock at ${url} not ready after ${String(timeoutMs)}ms: ${lastError}`);
}

export async function killTree(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null) return;
  const exited = new Promise<void>((resolve) =>
    child.once('exit', () => {
      resolve();
    }),
  );
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
  }
  await Promise.race([exited, new Promise((r) => setTimeout(r, 5_000))]);
}
