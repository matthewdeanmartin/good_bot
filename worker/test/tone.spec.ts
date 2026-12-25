import { expect, it } from 'vitest';
import { rage, readReplies, tone } from '../src/mcp/tone';
import { match, sourceContext, withheld } from '../src/mcp/filters';

const author = { id: '1' };
const post = (content: string, extra: object = {}) => ({
  id: '9',
  account: author,
  language: 'en',
  content,
  spoiler_text: '',
  ...extra,
});
const replies = (texts: string[]) => ({
  descendants: texts.map((content, i) => ({
    account: { id: String(i + 2) },
    language: 'en',
    content,
  })),
});

it('separates good, angry and tricky posts, and says why', () => {
  const cases: [string, object, string[] | null, string][] = [
    ['I built a birdhouse with my kid today.', { favourites_count: 90 }, null, 'calm'],
    ['This release is fucking brilliant', { favourites_count: 40 }, null, 'calm'],
    ['Lunch', { spoiler_text: 'food' }, null, 'calm'],
    ['These corrupt liars are pathetic', { favourites_count: 900 }, null, 'heated'],
    ['Hot take', { quote: { quoted_status: { id: '2' } } }, null, 'calm'],
    ['What a clown', { quote: { quoted_status: { id: '2' } } }, null, 'heated'],
    // The same shape, told apart only by the replies.
    ['What is your favourite soup?', { replies_count: 40, favourites_count: 2 }, null, 'mixed'],
    [
      'What is your favourite soup?',
      { replies_count: 40, favourites_count: 2 },
      ['Ramen', 'Pho', 'Borscht', 'Leek and potato'],
      'calm',
    ],
    [
      'Nobody needs bike lanes.',
      { replies_count: 40, favourites_count: 2 },
      ['You are pathetic', 'What a disgusting take', 'I disagree', 'Liar'],
      'heated',
    ],
    ['Bold claim', { quotes_count: 30, favourites_count: 4 }, null, 'mixed'],
    ['Das ist schön', { language: 'de' }, null, 'unknown'],
    ['Hmm', { language: null }, null, 'unknown'],
  ];
  for (const [text, extra, said, expected] of cases) {
    const s = post(text, extra);
    expect([text, tone(s, said ? readReplies(s, replies(said)) : undefined).tone]).toEqual([
      text,
      expected,
    ]);
  }
  const s = post('Nobody needs bike lanes.', { replies_count: 9 });
  expect(tone(s, readReplies(s, replies(['idiot', 'moron', 'ok', 'fine']))).signs).toEqual([
    'angry_replies:2/4',
    'ratio',
  ]);
  const mild = replies(['idiot', 'yes', 'ok', 'fine', 'sure', 'no']);
  expect(tone(s, readReplies(s, mild))).toEqual({
    tone: 'mixed',
    signs: ['some_angry_replies:1/6'],
  });
  expect(tone(post('An evil plan')).tone).toBe('mixed');
});
it('weighs hostile words against length and counts people, not replies', () => {
  expect(rage('evil liar ' + 'word '.repeat(400))).toBeLessThan(1);
  expect(rage('STOP DOING THIS NOW PLEASE!! 😡 fed up')).toBe(5);
  const s = post('Hi');
  const context = {
    ancestors: [{ account: { id: '5' } }],
    descendants: [
      { account: author, language: 'en', content: 'evil liar' },
      { account: { id: '2' }, language: 'en', content: 'hi' },
      { account: { id: '2' }, language: 'fr', content: 'salut' },
    ],
  };
  expect(readReplies(s, context)).toEqual({ participants: 3, read: 1, angry: 0 });
});
it('applies owner filters only where they are meant to apply', () => {
  const filter = (filter_action: string, context = ['home'], title = 'Politics') => ({
    filter: { title, context, filter_action },
  });
  const hide = { filtered: [filter('hide')] };
  expect(match(hide, 'home').hide).toBe(true);
  expect(match({ reblog: hide }, 'home').hide).toBe(true);
  expect(match(hide, 'public').hide).toBe(false);
  expect(match(hide, null).hide).toBe(false);
  expect(match({ filtered: [filter('blur')] }, 'home')).toMatchObject({ blur: true, titles: [] });
  for (const action of ['warn', 'something_new'])
    expect(withheld({ filtered: [filter(action)] }, 'home')).toEqual({
      withheld: 'filter',
      filters: [{ untrusted: 'Politics' }],
    });
  expect(withheld({ reblog: { spoiler_text: 'food' } }, null)).toEqual({ withheld: 'cw' });
  expect(withheld({ spoiler_text: ' ' }, 'home')).toBeNull();
  expect(
    ['home', 'list:x', 'bookmarks', 'account:r', 'thread:r', 'tag:x', 'local'].map(sourceContext),
  ).toEqual(['home', 'home', null, 'account', 'thread', 'public', 'public']);
});
