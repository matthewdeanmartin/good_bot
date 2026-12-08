/**
 * Run the mock Mastodon servers in the foreground for local development.
 *
 *   node scripts/mocks.ts up [base|scale]     serve until Ctrl-C
 *   node scripts/mocks.ts render [base|scale] write seed TOML to .run/ and exit
 *
 * The Makefile wraps these as `make mocks`, `make mocks-scale` and `make mocks-render`.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Fixture } from '../src/fixtures.ts';
import { baseFixture, originUrl, scaleFixture, validateFixture } from '../src/fixtures.ts';
import { startMocks } from '../src/mocks.ts';
import { renderSeed } from '../src/seed.ts';

const RUN_DIR = path.join(import.meta.dirname, '..', '.run');

function pick(name: string | undefined): Fixture {
  if (name === undefined || name === 'base') return baseFixture();
  if (name === 'scale') return scaleFixture();
  throw new Error(`unknown fixture ${name}; use base or scale`);
}

async function main(): Promise<void> {
  const [command, fixtureName] = process.argv.slice(2);
  const fixture = pick(fixtureName);
  const problems = validateFixture(fixture);
  if (problems.length > 0) throw new Error(problems.join('\n'));

  if (command === 'render') {
    mkdirSync(RUN_DIR, { recursive: true });
    for (const origin of fixture.origins) {
      const file = path.join(RUN_DIR, `${fixture.name}-${origin.name}.toml`);
      writeFileSync(file, renderSeed(fixture, origin));
      console.log(`wrote ${file}`);
    }
    return;
  }
  if (command !== 'up') throw new Error('usage: mocks.ts up|render [base|scale]');

  console.log(`starting ${fixture.name} fixture (${String(fixture.origins.length)} origins)...`);
  const mocks = await startMocks(fixture, { runDir: RUN_DIR });
  for (const origin of fixture.origins) console.log(`  ${origin.name}: ${originUrl(origin)}`);
  for (const a of fixture.accounts) {
    console.log(
      `  ${a.key.padEnd(10)} ${a.role.padEnd(8)} ${a.username}@${a.origin}  token=${a.token}`,
    );
  }
  console.log('Ctrl-C to stop.');
  const shutdown = (): void => {
    void mocks.stop().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
