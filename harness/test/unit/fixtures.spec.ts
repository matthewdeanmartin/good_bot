import { describe, expect, it } from 'vitest';
import type { Fixture } from '../../src/fixtures.ts';
import {
  baseFixture,
  originHost,
  originUrl,
  scaleFixture,
  validateFixture,
} from '../../src/fixtures.ts';

describe('baseFixture', () => {
  const f = baseFixture();

  it('is valid', () => {
    expect(validateFixture(f)).toEqual([]);
  });

  it('has 3 owned accounts over 2 origins', () => {
    const owned = f.accounts.filter((a) => a.role === 'owned');
    expect(owned).toHaveLength(3);
    expect(new Set(owned.map((a) => a.origin))).toEqual(new Set(['a', 'b']));
  });

  it('has one locked bot courier, contacts and five strangers', () => {
    const courier = f.accounts.filter((a) => a.role === 'courier');
    expect(courier).toEqual([
      expect.objectContaining({ bot: true, locked: true, username: 'dot' }),
    ]);
    expect(f.accounts.filter((a) => a.role === 'contact')).toHaveLength(2);
    expect(f.accounts.filter((a) => a.role === 'stranger')).toHaveLength(5);
  });

  it('honours a custom port base', () => {
    expect(baseFixture(4000).origins.map((o) => o.port)).toEqual([4000, 4001]);
  });
});

describe('scaleFixture', () => {
  it('has 20 owned accounts over 3 origins and is valid', () => {
    const f = scaleFixture();
    expect(validateFixture(f)).toEqual([]);
    const owned = f.accounts.filter((a) => a.role === 'owned');
    expect(owned).toHaveLength(20);
    const perOrigin = ['a', 'b', 'c'].map((o) => owned.filter((a) => a.origin === o).length);
    expect(perOrigin).toEqual([7, 7, 6]);
  });

  it('scales beyond 20', () => {
    const f = scaleFixture(5000, 41);
    expect(validateFixture(f)).toEqual([]);
    expect(f.accounts.filter((a) => a.role === 'owned')).toHaveLength(41);
  });
});

describe('origin helpers', () => {
  it('build host and url', () => {
    expect(originHost({ name: 'a', port: 3101 })).toBe('127.0.0.1:3101');
    expect(originUrl({ name: 'a', port: 3101 })).toBe('http://127.0.0.1:3101');
  });
});

describe('validateFixture', () => {
  const base = baseFixture();
  const withAccounts = (accounts: Fixture['accounts'], extra: Partial<Fixture> = {}): Fixture => ({
    ...base,
    accounts,
    ...extra,
  });

  it('rejects duplicate origins and ports', () => {
    const f: Fixture = { ...base, origins: [base.origins[0]!, base.origins[0]!] };
    const problems = validateFixture(f);
    expect(problems).toContain('duplicate origin name');
    expect(problems).toContain('duplicate origin port');
  });

  it('rejects duplicate keys, tokens and handles, and unknown origins', () => {
    const a = base.accounts[0]!;
    const problems = validateFixture(
      withAccounts([...base.accounts, { ...a }, { ...a, key: 'zz', origin: 'nowhere' }]),
    );
    expect(problems).toContain(`${a.key}: duplicate key`);
    expect(problems).toContain(`${a.key}: duplicate token`);
    expect(problems).toContain(`${a.key}: duplicate handle me@a`);
    expect(problems).toContain('zz: unknown origin nowhere');
  });

  it('requires 3 owned accounts across 2 origins', () => {
    const problems = validateFixture(
      withAccounts(base.accounts.filter((a) => a.role !== 'owned' || a.origin === 'a')),
    );
    expect(problems).toContain('needs >= 3 owned accounts, has 2');
    expect(problems).toContain('owned accounts must span >= 2 origins');
  });

  it('requires at most one courier, and that it is a locked bot', () => {
    const courier = base.accounts.find((a) => a.role === 'courier')!;
    const loose = { ...courier, key: 'courier2', username: 'dot2', token: 't2', locked: false };
    const problems = validateFixture(withAccounts([...base.accounts, loose]));
    expect(problems).toContain('at most one courier');
    expect(problems).toContain('courier2: courier must be bot and locked');
  });

  it('rejects unknown and cross-origin follows', () => {
    const problems = validateFixture(
      withAccounts(base.accounts, {
        follows: [
          { follower: 'ghost', following: 'me' },
          { follower: 'me', following: 'alt' },
        ],
      }),
    );
    expect(problems).toContain('follow ghost->me: unknown account');
    expect(problems).toContain('follow me->alt: cross-origin follows are not seedable');
  });
});
