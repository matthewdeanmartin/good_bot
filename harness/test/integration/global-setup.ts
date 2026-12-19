import path from 'node:path';
import type { TestProject } from 'vitest/node';
import { baseFixture, scaleFixture, validateFixture } from '../../src/fixtures.ts';
import type { RunningMocks } from '../../src/mocks.ts';
import { startMocks } from '../../src/mocks.ts';
import type { RunningWorker } from '../../src/worker.ts';
import { startWorker } from '../../src/worker.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    baseUrls: Record<string, string>;
    scaleUrls: Record<string, string>;
    workerUrl: string;
    workerPersistDir: string;
    runDir: string;
  }
}

/** Starts both fixtures' mock servers once for the whole integration run. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const runDir = path.join(import.meta.dirname, '..', '..', '.run');
  const running: RunningMocks[] = [];
  const port = Number(process.env['SCALE_PORT'] ?? 3111);
  try {
    for (const fixture of [baseFixture(), scaleFixture(port)]) {
      const problems = validateFixture(fixture);
      if (problems.length > 0) throw new Error(problems.join('\n'));
      running.push(await startMocks(fixture, { runDir }));
    }
  } catch (err) {
    await Promise.all(running.map((m) => m.stop()));
    throw err;
  }
  const [base, scale] = running;
  project.provide('baseUrls', { ...base!.urls });
  project.provide('scaleUrls', { ...scale!.urls });

  // The real Worker, owned by `me` on base origin A, talking HTTP to the mocks.
  let worker: RunningWorker;
  try {
    worker = await startWorker({
      runDir,
      port: 8788,
      vars: {
        OWNER_ACTORS: `${baseFixture().accounts[0]!.username}@127.0.0.1:${String(baseFixture().origins[0]!.port)}`,
        TOKEN_MASTER_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
          'base64',
        ),
        ALLOW_HTTP_LOOPBACK: 'true',
        OWNER_UI_ORIGIN: 'http://127.0.0.1:4280',
        MCP_REDIRECT_URI: 'https://dot.example/callback',
      },
    });
  } catch (err) {
    await Promise.all(running.map((m) => m.stop()));
    throw err;
  }
  project.provide('workerUrl', worker.url);
  project.provide('workerPersistDir', worker.persistDir);
  project.provide('runDir', runDir);
  return async () => {
    await Promise.all([...running.map((m) => m.stop()), worker.stop()]);
  };
}
