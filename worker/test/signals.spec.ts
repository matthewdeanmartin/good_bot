import { expect, it } from 'vitest';
import { evaluate, settings } from '../src/mcp/discovery';
import { profileSigns, samples, signals } from '../src/mcp/signals';

const now = 1_900_000_000;
const person = {
  id: '9',
  note: 'Gardener',
  created_at: '2015-10-20',
  statuses_count: 500,
  avatar: 'https://files.example/avatars/9.png',
};
let serial = 0;
const post = (content: string, extra: object = {}) => ({
  id: String(++serial),
  account: { id: '9' },
  created_at: new Date(now * 1000).toISOString(),
  visibility: 'public',
  url: 'https://home.example/@me/1',
  content,
  ...extra,
});
const link = (host: string, cls = '') =>
  '<a href="https://' + host + '/x" class="' + cls + '">https://' + host + '/x</a>';
const essay = (n: number) =>
  '<p>Number ' +
  ['zero', 'one', 'two', 'three', 'four'][n]! +
  ' of my notes on growing tomatoes from seed in a cold and rather windy back garden.</p>';
const reply = (to: string) =>
  post('That worked for me', { in_reply_to_id: '5', in_reply_to_account_id: to });

it('reads profile signs without treating an ordinary profile as suspect', () => {
  expect(profileSigns(person)).toEqual([]);
  expect(profileSigns({})).toEqual([]);
  expect(
    profileSigns({
      avatar: 'https://social.example/avatars/original/missing.png',
      note: '<p></p>',
      limited: true,
      following_count: 5000,
      followers_count: 12,
    }),
  ).toEqual(['default_avatar', 'empty_bio', 'limited_by_server', 'follows_many_followed_by_few']);
  expect(profileSigns({ avatar: 'https://x.example/avatars/missing.png.jpg' })).toEqual([]);
  expect(profileSigns({ following_count: 1500, followers_count: 900 })).toEqual([]);
  // What the words mean is for the reader to judge.
  expect(profileSigns({ note: 'Get 20% off with promo code X' })).toEqual([]);
});
it('sees a link-heavy account that used to pass as an original writer', () => {
  const ads = Array.from({ length: 6 }, (_, i) =>
    post(
      '<p>' +
        ['Spring', 'Summer', 'Autumn', 'Winter', 'Weekend', 'Holiday'][i]! +
        ' is here and so are our products for your home. Shop now! ' +
        link('www.shop.example') +
        '</p>',
    ),
  );
  const result = evaluate(person, ads, settings.parse({}), now);
  expect(result).toMatchObject({
    screening: 'link_feed',
    metrics: { originals: 6, writing: 0, with_links: 6, link_only: 0 },
    signs: {
      spam_signs: ['links_mostly_one_site', 'no_conversation'],
      good_signs: ['established'],
      linked_site: { untrusted: 'shop.example', posts: 6 },
    },
  });
  const writer = evaluate(
    person,
    [0, 1, 2, 3, 4].map((n) => post(essay(n))),
    settings.parse({}),
    now,
  );
  expect(writer.score).toBeGreaterThan(result.score);
});
it('does not take a shop for an author because it writes whole sentences', () => {
  const goods = [0, 1, 2, 3, 4].map((n) => post(essay(n) + link('store.example')));
  const { metrics, signs } = signals(person, [...goods, post('Good morning!')], now);
  expect(metrics).toMatchObject({ writing: 0, with_links: 5 });
  expect(signs.good_signs).not.toContain('original_writing');
  expect(samples(goods, () => false)[0]?.kind).toBe('same_site_link');
  // Sharing three different sites is ordinary reading, not promotion.
  const reader = ['a.example', 'b.example', 'c.example'].map((h, n) => post(essay(n) + link(h)));
  expect(signals(person, reader, now)).toMatchObject({
    metrics: { writing: 3 },
    signs: { spam_signs: [] },
  });
});
it('prefers people who talk over accounts that only broadcast', () => {
  const screen = (posts: object[], include = false) =>
    evaluate(person, posts as Record<string, unknown>[], settings.parse({}), now, include)
      .screening;
  const chatty = [post(essay(0)), ...['3', '4', '5', '3', '6'].map(reply)];
  expect(screen(chatty)).toBe('qualified');
  // Answering one person, or only oneself, is not yet a conversation.
  expect(screen([post(essay(0)), ...['3', '3', '3', '3'].map(reply)])).toBe('few_originals');
  expect(screen([post(essay(0)), ...['9', '9', '9', '9'].map(reply)])).toBe('few_originals');
  expect(screen(chatty.slice(0, 3))).toBe('few_originals');
  const feed = [0, 1, 2, 3, 4].map((n) => post(essay(n) + link('news.example')));
  expect(screen(feed)).toBe('link_feed');
  // Any sign of a person leaves the decision to the reader. So does the owner.
  expect(screen([...feed, post(essay(0))])).toBe('qualified');
  expect(screen([...feed, reply('3')])).toBe('qualified');
  expect(screen(feed, true)).toBe('qualified');
});
it('counts real conversation, not threads with oneself, and honours good signs', () => {
  const { metrics, signs } = signals(
    { ...person, fields: [{ name: 'Web', value: 'x', verified_at: '2024-01-01' }] },
    [
      post(essay(0)),
      post(essay(1)),
      post(essay(2)),
      reply('9'),
      reply('3'),
      reply('3'),
      reply('4'),
    ],
    now,
  );
  expect(metrics).toMatchObject({ talks_to: 2, writing: 3 });
  expect(signs).toEqual({
    spam_signs: [],
    good_signs: ['verified_link', 'original_writing', 'converses', 'established'],
  });
  expect(
    signals(
      person,
      [0, 1, 2, 3, 4].map((n) =>
        post(essay(n), { in_reply_to_id: '1', in_reply_to_account_id: '9' }),
      ),
      now,
    ).signs.spam_signs,
  ).toEqual(['no_conversation']);
});
it('tells bare links, repeated text and hashtag stuffing apart from ordinary posts', () => {
  const tags = '#a #b #c #d #e #f';
  const { metrics, signs } = signals(
    person,
    [
      post(link('one.example')),
      post(link('two.example') + ' ' + link('home.example/tags/x', 'mention hashtag') + ' #tag'),
      post('https://three.example/plain'),
      post('Offer number 1 for lovely garden gnomes ' + tags),
      post('Offer number 2 for lovely garden gnomes ' + tags),
      post('Offer number 3 for lovely garden gnomes ' + tags),
      post('A photo ' + link('four.example')),
      post(link('five.example'), { media_attachments: [{ type: 'image' }] }),
      post('Hello ' + link('other.example/@you', 'u-url mention')),
    ],
    now,
  );
  expect(metrics).toMatchObject({ link_only: 3, with_links: 5, repeated: 2 });
  expect(signs.spam_signs).toEqual(['repeated_posts', 'no_conversation']);
  expect(
    signals(
      person,
      [1, 2].map((n) => post('Word ' + String(n) + ' ' + tags)),
      now,
    ).signs.spam_signs,
  ).toEqual(['hashtag_heavy']);
});
it('shows their own writing first and still shows where the rest leads', () => {
  const shop = [0, 1, 3].map((n) => post(essay(n) + link('store.example'))),
    bare = post(link('one.example')),
    short = post('Morning!'),
    plain = post(essay(2));
  const pick = (posts: object[]) =>
    samples(posts as Record<string, unknown>[], () => false).map((s) => s.kind);
  expect(samples([bare, short, ...shop, plain], () => false).map((s) => s.post)).toEqual([
    plain,
    shop[0],
    bare,
  ]);
  expect(pick([bare, short])).toEqual(['short', 'link_only']);
  // Text behind the owner's filter cannot be the example.
  expect(samples([plain, short], (p) => p === plain)[0]?.post).toBe(short);
  expect(
    pick([post('これは私が庭で育てているトマトについての短い記録です。今年は雨が多いですね。')]),
  ).toEqual(['writing']);
  expect(pick([])).toEqual([]);
});
