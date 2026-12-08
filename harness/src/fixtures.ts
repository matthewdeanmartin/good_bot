/**
 * Test fixtures: which mock Mastodon servers run, and who lives on them.
 *
 * Multi-account from day one (spec/ROADMAP.md): every fixture has at least
 * three owned accounts spread over at least two origins.
 */

/** What an account is to good_bot. */
export type Role = 'owned' | 'courier' | 'contact' | 'stranger';

export interface Origin {
  /** Short name used in refs and logs, e.g. `a`. */
  readonly name: string;
  readonly port: number;
}

export interface FixtureAccount {
  /** Stable key used by tests, e.g. `a1` or `courier`. */
  readonly key: string;
  readonly origin: string;
  readonly username: string;
  readonly displayName: string;
  readonly role: Role;
  /** Seeded access token. Strangers get one too, so tests can act as them. */
  readonly token: string;
  readonly bot?: boolean;
  readonly locked?: boolean;
}

export interface Follow {
  readonly follower: string;
  readonly following: string;
}

export interface Fixture {
  readonly name: string;
  readonly origins: readonly Origin[];
  readonly accounts: readonly FixtureAccount[];
  /** Same-origin follows only; mastodon_mock seeds follows by username. */
  readonly follows: readonly Follow[];
}

/** `host:port` the mock serves on; doubles as the instance domain. */
export function originHost(origin: Origin): string {
  return `127.0.0.1:${String(origin.port)}`;
}

export function originUrl(origin: Origin): string {
  return `http://${originHost(origin)}`;
}

function account(
  key: string,
  origin: string,
  username: string,
  role: Role,
  displayName: string,
  extra: Pick<FixtureAccount, 'bot' | 'locked'> = {},
): FixtureAccount {
  return { key, origin, username, role, displayName, token: `tok_${origin}_${username}`, ...extra };
}

/**
 * The everyday fixture: 3 owned accounts (2 on A, 1 on B), a locked bot
 * courier on A, one contact per origin and five strangers.
 */
export function baseFixture(portBase = 3101): Fixture {
  return {
    name: 'base',
    origins: [
      { name: 'a', port: portBase },
      { name: 'b', port: portBase + 1 },
    ],
    accounts: [
      account('a1', 'a', 'me', 'owned', 'Owner (personal)'),
      account('a2', 'a', 'proj', 'owned', 'Owner (project)'),
      account('b1', 'b', 'alt', 'owned', 'Owner (alt)'),
      account('courier', 'a', 'dot', 'courier', 'Dot (assistant)', { bot: true, locked: true }),
      account('contact_a', 'a', 'ana', 'contact', 'Ana'),
      account('contact_b', 'b', 'ben', 'contact', 'Ben'),
      account('s1', 'a', 'stranger1', 'stranger', 'Stranger One'),
      account('s2', 'a', 'stranger2', 'stranger', 'Stranger Two'),
      account('s3', 'a', 'stranger3', 'stranger', 'Stranger Three'),
      account('s4', 'b', 'stranger4', 'stranger', 'Stranger Four'),
      account('s5', 'b', 'stranger5', 'stranger', 'Stranger Five'),
    ],
    follows: [
      { follower: 'dot', following: 'me' },
      { follower: 'dot', following: 'proj' },
      { follower: 'dot', following: 'ana' },
      { follower: 'me', following: 'dot' },
    ],
  };
}

/**
 * The scale fixture: 20 owned accounts over 3 origins (7/7/6), plus the same
 * supporting cast. Used for packet-budget and fan-out tests from sprint 04.
 */
export function scaleFixture(portBase = 3111, owned = 20): Fixture {
  const origins: Origin[] = [
    { name: 'a', port: portBase },
    { name: 'b', port: portBase + 1 },
    { name: 'c', port: portBase + 2 },
  ];
  const accounts: FixtureAccount[] = [];
  for (let i = 0; i < owned; i++) {
    const origin = origins[i % origins.length];
    if (origin === undefined) {
      throw new Error('unreachable: origins is non-empty');
    }
    const n = String(i + 1).padStart(2, '0');
    accounts.push(account(`o${n}`, origin.name, `owner${n}`, 'owned', `Owner #${n}`));
  }
  accounts.push(
    account('courier', 'a', 'dot', 'courier', 'Dot (assistant)', { bot: true, locked: true }),
    account('contact_a', 'a', 'ana', 'contact', 'Ana'),
    account('contact_c', 'c', 'cy', 'contact', 'Cy'),
  );
  for (let i = 1; i <= 5; i++) {
    const origin = origins[i % origins.length];
    if (origin === undefined) {
      throw new Error('unreachable: origins is non-empty');
    }
    accounts.push(
      account(`s${String(i)}`, origin.name, `stranger${String(i)}`, 'stranger', 'Stranger'),
    );
  }
  return { name: 'scale', origins, accounts, follows: [] };
}

/** Problems with a fixture, as human-readable strings. Empty means valid. */
export function validateFixture(fixture: Fixture): string[] {
  const problems: string[] = [];
  const originNames = new Set(fixture.origins.map((o) => o.name));
  const ports = new Set(fixture.origins.map((o) => o.port));
  if (originNames.size !== fixture.origins.length) problems.push('duplicate origin name');
  if (ports.size !== fixture.origins.length) problems.push('duplicate origin port');

  const keys = new Set<string>();
  const tokens = new Set<string>();
  const handles = new Set<string>();
  for (const a of fixture.accounts) {
    if (!originNames.has(a.origin)) problems.push(`${a.key}: unknown origin ${a.origin}`);
    if (keys.has(a.key)) problems.push(`${a.key}: duplicate key`);
    if (tokens.has(a.token)) problems.push(`${a.key}: duplicate token`);
    const handle = `${a.username}@${a.origin}`;
    if (handles.has(handle)) problems.push(`${a.key}: duplicate handle ${handle}`);
    keys.add(a.key);
    tokens.add(a.token);
    handles.add(handle);
  }

  const owned = fixture.accounts.filter((a) => a.role === 'owned');
  if (owned.length < 3) problems.push(`needs >= 3 owned accounts, has ${String(owned.length)}`);
  const ownedOrigins = new Set(owned.map((a) => a.origin));
  if (ownedOrigins.size < 2) problems.push('owned accounts must span >= 2 origins');

  const couriers = fixture.accounts.filter((a) => a.role === 'courier');
  if (couriers.length > 1) problems.push('at most one courier');
  for (const c of couriers) {
    if (c.bot !== true || c.locked !== true)
      problems.push(`${c.key}: courier must be bot and locked`);
  }

  for (const f of fixture.follows) {
    const follower = fixture.accounts.find((a) => a.username === f.follower);
    const following = fixture.accounts.find((a) => a.username === f.following);
    if (follower === undefined || following === undefined) {
      problems.push(`follow ${f.follower}->${f.following}: unknown account`);
    } else if (follower.origin !== following.origin) {
      problems.push(`follow ${f.follower}->${f.following}: cross-origin follows are not seedable`);
    }
  }
  return problems;
}
