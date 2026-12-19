import { inject } from 'vitest';
import { describe, expect, it } from 'vitest';
import type { Fixture } from '../../src/fixtures.ts';
import { baseFixture, originHost, scaleFixture } from '../../src/fixtures.ts';

interface Account {
  username: string;
  acct: string;
  bot: boolean;
  locked: boolean;
}

async function get<T>(url: string, token?: string): Promise<T> {
  const headers: Record<string, string> =
    token === undefined ? {} : { Authorization: `Bearer ${token}` };
  const res = await fetch(url, { headers });
  expect(res.status, url).toBe(200);
  return (await res.json()) as T;
}

function suite(fixture: Fixture, urls: Readonly<Record<string, string>>): void {
  describe(`${fixture.name} fixture`, () => {
    it.each(fixture.accounts.map((a) => [a.key, a] as const))(
      '%s: verify_credentials returns the seeded account',
      async (_key, account) => {
        const url = urls[account.origin]!;
        const me = await get<Account>(`${url}/api/v1/accounts/verify_credentials`, account.token);
        expect(me.username).toBe(account.username);
        expect(me.bot).toBe(account.bot ?? false);
        expect(me.locked).toBe(account.locked ?? false);
      },
    );

    it('resolves accounts on other origins as remote handles', async () => {
      const [first, second] = fixture.origins;
      const remote = fixture.accounts.find((a) => a.origin === second!.name)!;
      const handle = `${remote.username}@${originHost(second!)}`;
      const found = await get<Account>(
        `${urls[first!.name]!}/api/v1/accounts/lookup?acct=${encodeURIComponent(handle)}`,
      );
      expect(found.acct).toBe(handle);
    });
  });
}

suite(baseFixture(), inject('baseUrls'));
suite(scaleFixture(Number(process.env['SCALE_PORT'] ?? 3111)), inject('scaleUrls'));
