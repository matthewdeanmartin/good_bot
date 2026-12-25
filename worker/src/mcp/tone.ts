import { array, object } from './format';
import type { Row } from './format';

/**
 * Cheap evidence about whether a post is popular because it is good or because
 * people are angry. No model runs here (D9): the reader makes the final call.
 *
 * The word list is ported from Mawkingbird's Calm mode with two changes that
 * suit Mastodon. Swearing alone is not hostility, and a content warning is
 * usually manners, so neither marks a post as heated.
 */
export type Tone = 'calm' | 'mixed' | 'heated' | 'unknown';

const hostile = new Set(
  (
    'idiot idiots moron morons stupid loser losers pathetic scum worthless hate hates hatred furious ' +
    'rage enraged outrage outraged outrageous disgusting disgusted liar liars fraud corrupt traitor ' +
    'traitors treason evil vile despicable disgrace disgraceful unhinged bullshit'
  ).split(' '),
);
const heatedWords = new Set(
  (
    'dumb fool fools clown clowns trash garbage angry lies lying corruption criminal criminals shameful ' +
    'destroy destroyed destroying ruin ruined ruining attack attacks disaster catastrophe nightmare ' +
    'insane insanity toxic terrible horrible awful worst damn hell wtf screwed fuck fucking fucked shit'
  ).split(' '),
);
const phrases = ['sick of', 'fed up', 'war on', 'shame on', 'how dare'];
const emoji = ['🤬', '😡', '😠', '🤮', '🖕'];
const HEATED = 3;

export function rage(text: string) {
  const lower = text.toLowerCase();
  const words = lower.split(/[^\p{L}']+/u).filter(Boolean);
  let score = 0;
  for (const word of new Set(words)) score += hostile.has(word) ? 2 : heatedWords.has(word) ? 1 : 0;
  // Several hostile words in an essay mean less than the same words in a sentence.
  score *= Math.min(1, 80 / Math.max(1, words.length));
  score += phrases.filter((p) => lower.includes(p)).length;
  if (emoji.some((e) => text.includes(e))) score += 2;
  if ((text.match(/\b[A-Z]{4,}\b/g) ?? []).length >= 3) score += 1;
  if (/!{2,}/.test(text)) score += 1;
  return score;
}

const english = (s: Row) => typeof s['language'] === 'string' && /^en\b/i.test(s['language']);
// Only for matching words, never for display, so a full HTML parse of every
// reply would spend the Worker's CPU allowance on nothing.
const textOf = (s: Row) =>
  [s['spoiler_text'], s['content']]
    .map((v) => (typeof v === 'string' ? v.slice(0, 4000) : ''))
    .join(' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:#39|apos);/g, "'")
    .replace(/&[a-z#0-9]+;/gi, ' ');
const count = (s: Row, key: string) => {
  const n = s[key];
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
};
export const counts = (s: Row) => ({
  likes: count(s, 'favourites_count'),
  boosts: count(s, 'reblogs_count'),
  replies: count(s, 'replies_count'),
  quotes: count(s, 'quotes_count'),
});

export interface Replies {
  participants: number;
  read: number;
  angry: number;
}
/** What other people said back, from one context response. */
export function readReplies(status: Row, context: Row): Replies {
  const author = object(status['account'])['id'];
  const people = new Set([author]);
  let read = 0,
    angry = 0;
  for (const row of [...array(context['ancestors']), ...array(context['descendants'])])
    people.add(object(object(row)['account'])['id']);
  for (const row of array(context['descendants']).map(object).slice(0, 30)) {
    if (object(row['account'])['id'] === author || !english(row)) continue;
    read++;
    if (rage(textOf(row)) >= 2) angry++;
  }
  return { participants: people.size, read, angry };
}

export function tone(status: Row, replies?: Replies): { tone: Tone; signs: string[] } {
  const { likes, boosts, replies: total, quotes } = counts(status);
  const signs: string[] = [];
  const score = rage(textOf(status));
  const judged = english(status);
  if (score >= HEATED) signs.push('hostile_words');
  if (object(status['quote'])['quoted_status'] && score >= 1) signs.push('hostile_quote');
  const ratio = total >= 5 && total >= 2 * (likes + boosts);
  const heard = !!replies && replies.read >= 3;
  const share = heard ? replies.angry / replies.read : 0;
  if (heard && share >= 0.3) signs.push('angry_replies:' + [replies.angry, replies.read].join('/'));
  if (signs.length) return { tone: 'heated', signs: ratio ? [...signs, 'ratio'] : signs };
  // Many replies and few likes is also what a friendly question looks like.
  // Only the replies themselves can tell the two apart.
  if (ratio && !heard) return { tone: 'mixed', signs: ['ratio'] };
  // People quote what they want to argue with. The quotes source shows how.
  if (quotes >= 5 && quotes >= likes + boosts) return { tone: 'mixed', signs: ['mostly_quoted'] };
  if (heard && share >= 0.15)
    return {
      tone: 'mixed',
      signs: ['some_angry_replies:' + [replies.angry, replies.read].join('/')],
    };
  if (score >= 2) return { tone: 'mixed', signs: ['strong_words'] };
  return { tone: judged || heard ? 'calm' : 'unknown', signs: [] };
}
