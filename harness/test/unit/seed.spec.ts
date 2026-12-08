import { parse } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import type { Fixture } from '../../src/fixtures.ts';
import { baseFixture, scaleFixture } from '../../src/fixtures.ts';
import { renderSeed } from '../../src/seed.ts';

interface SeedAccount {
  username: string;
  domain?: string;
  access_token?: string;
  bot: boolean;
  locked: boolean;
}
interface Seed {
  title: string;
  seed: { accounts: SeedAccount[]; follows: { follower: string; following: string }[] };
}

function seedFor(fixture: Fixture, originName: string): Seed {
  const origin = fixture.origins.find((o) => o.name === originName)!;
  return parse(renderSeed(fixture, origin)) as unknown as Seed;
}

describe('renderSeed', () => {
  const f = baseFixture();
  const a = seedFor(f, 'a');

  it('gives local accounts their tokens and no domain', () => {
    const me = a.seed.accounts.find((x) => x.username === 'me')!;
    expect(me.access_token).toBe('tok_a_me');
    expect(me.domain).toBeUndefined();
  });

  it('seeds the courier as a locked bot', () => {
    expect(a.seed.accounts.find((x) => x.username === 'dot')).toMatchObject({
      bot: true,
      locked: true,
    });
  });

  it('seeds other origins as remote copies without tokens', () => {
    const alt = a.seed.accounts.find((x) => x.username === 'alt')!;
    expect(alt.domain).toBe('127.0.0.1:3102');
    expect(alt.access_token).toBeUndefined();
  });

  it('only seeds follows between local accounts', () => {
    expect(a.seed.follows).toContainEqual({ follower: 'dot', following: 'me' });
    expect(seedFor(f, 'b').seed.follows).toEqual([]);
  });

  it('keeps every account exactly once per origin', () => {
    for (const origin of f.origins) {
      expect(seedFor(f, origin.name).seed.accounts).toHaveLength(f.accounts.length);
    }
  });

  it('renders the scale fixture for every origin', () => {
    const s = scaleFixture();
    const tokens = s.origins.flatMap((o) =>
      seedFor(s, o.name).seed.accounts.flatMap((x) => (x.access_token ? [x.access_token] : [])),
    );
    expect(new Set(tokens).size).toBe(s.accounts.length);
  });

  it('rejects an account on an unknown origin', () => {
    const broken: Fixture = {
      ...f,
      accounts: [...f.accounts, { ...f.accounts[0]!, key: 'x', origin: 'zz', token: 'tx' }],
    };
    expect(() => renderSeed(broken, f.origins[0]!)).toThrow('x: unknown origin zz');
  });
});
