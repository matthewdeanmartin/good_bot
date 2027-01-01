import { expect, it } from 'vitest';
import { evaluate, profileFilter, settings } from '../src/mcp/discovery';
const now = 1900000000;
const old = { created_at: '2015-10-20', note: 'making games' };
const post = {
  created_at: new Date(now * 1000).toISOString(),
  content: 'Ideas about games',
  language: 'en',
};
const sample = Array.from({ length: 10 }, () => post);
const rules = settings.parse({});
it('filters configurable profile traits independently of protected opt-outs', () => {
  const check = (account: Record<string, unknown>, changes: object = {}, include = false) =>
    profileFilter(account, 'alice@bsky.brid.gy', settings.parse(changes), now, include);
  expect(check({})).toBe('new_or_undated');
  expect(check({ ...old, bot: true })).toBe('declared_bot');
  expect(check({ ...old, bot: true }, { bots: true })).toBeNull();
  expect(check(old, { bridges: true })).toBe('bridge');
  expect(check(old, { avoidBio: 'cars, GAMES' })).toBe('bio_keyword');
  expect(check({ ...old, followers_count: 6000, following_count: 30000 }, { ratio: true })).toBe(
    'low_ratio',
  );
  expect(check({ bot: true }, {}, true)).toBeNull();
  expect(check({ ...old, note: '#nobot' }, {}, true)).toBe('unavailable_or_opted_out');
  expect(check({ suspended: true })).toBe('unavailable_or_opted_out');
});
it('scores observed activity without extrapolating or treating conversation as flooding', () => {
  const volume = (n: number) =>
    evaluate(
      old,
      Array.from({ length: n }, () => post),
      rules,
      now,
    );
  expect(volume(10).score).toBeGreaterThan(volume(16).score);
  expect(volume(16).score).toBeGreaterThan(volume(31).score);
  expect(volume(50).screening).toBe('qualified');
  expect(volume(51).screening).toBe('high_volume');
  const chat = evaluate(
    old,
    [
      ...sample.slice(0, 6),
      ...Array.from({ length: 50 }, () => ({ ...post, in_reply_to_id: '20' })),
    ],
    rules,
    now,
  );
  expect(chat).toMatchObject({
    screening: 'qualified',
    metrics: { feed_24h: 6, replies_24h: 50, replies: 4 },
  });
  expect(evaluate({ note: '' }, sample, rules, now).score).toBeLessThan(volume(10).score);
  expect(
    evaluate(
      old,
      [...sample, ...Array.from({ length: 41 }, () => ({ ...post, reblog: {} }))],
      rules,
      now,
    ).screening,
  ).toBe('high_volume');
});
it('matches writing, language and originality only against the sample', () => {
  const check = (p: Record<string, unknown>[], change: object = {}) =>
    evaluate(old, p, settings.parse(change), now).screening;
  expect(check(sample, { languages: 'de, es' })).toBe('language');
  expect(check(sample, { languages: 'de, en' })).toBe('qualified');
  expect(
    check(
      sample.map((p) => ({ ...p, language: null })),
      { languages: 'de' },
    ),
  ).toBe('qualified');
  expect(check(sample, { avoidPosts: 'GAME' })).toBe('post_keyword');
  expect(check(sample.map((p) => ({ ...p, content: 'https://site.test' })))).toBe('link_only');
  expect(check([post, ...sample.slice(1).map((p) => ({ ...p, reblog: {} }))])).toBe(
    'mostly_boosts',
  );
  expect(check([post])).toBe('few_originals');
  expect(check([old])).toBe('inactive_or_undated');
  expect(evaluate(old, [post], rules, now, true).screening).toBe('qualified');
});
