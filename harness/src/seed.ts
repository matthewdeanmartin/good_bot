import { stringify } from 'smol-toml';
import type { Fixture, Origin } from './fixtures.ts';
import { originHost } from './fixtures.ts';

/**
 * Renders the `.mastodon_mock.toml` for one origin of a fixture.
 *
 * Local accounts get their seeded token. Accounts living on the *other* origins
 * are seeded as remote copies (with `domain`), so `accounts/lookup` and
 * search resolve cross-instance handles the way a federated server would.
 */
export function renderSeed(fixture: Fixture, origin: Origin): string {
  const byName = new Map(fixture.origins.map((o) => [o.name, o]));
  const local = fixture.accounts.filter((a) => a.origin === origin.name);
  const remote = fixture.accounts.filter((a) => a.origin !== origin.name);
  const localNames = new Set(local.map((a) => a.username));

  const accounts = [
    ...local.map((a) => ({
      username: a.username,
      display_name: a.displayName,
      access_token: a.token,
      bot: a.bot ?? false,
      locked: a.locked ?? false,
    })),
    ...remote.map((a) => {
      const home = byName.get(a.origin);
      if (home === undefined) {
        throw new Error(`${a.key}: unknown origin ${a.origin}`);
      }
      return {
        username: a.username,
        domain: originHost(home),
        display_name: a.displayName,
        bot: a.bot ?? false,
        locked: a.locked ?? false,
      };
    }),
  ];
  const follows = fixture.follows
    .filter((f) => localNames.has(f.follower) && localNames.has(f.following))
    .map((f) => ({ follower: f.follower, following: f.following }));

  return stringify({
    title: `good_bot harness: ${fixture.name}/${origin.name}`,
    description: 'Seeded by good_bot/harness. Disposable.',
    seed: { accounts, follows },
  });
}
