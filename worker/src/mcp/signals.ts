import { Parser } from 'htmlparser2';
import { array, fenced, object, visible } from './format';
import type { Row } from './format';

/**
 * Evidence for and against a person being worth following, and no verdict. Real
 * people have default avatars too. Code only counts what can be counted: links,
 * repeats, who gets answered. It never guesses what words mean. A list of sales
 * phrases was tried, caught 1 of 36 sales accounts and accused an artist. The
 * reader is a language model, so it gets the text.
 */
const URL_TEXT = /https?:\/\/\S+/gi;
const day = 86400;

/** Links a post shares. Mentions and hashtags are links too, but not these. */
function sites(s: Row) {
  const html = typeof s['content'] === 'string' ? s['content'].slice(0, 8192) : '';
  const own = typeof s['url'] === 'string' && URL.canParse(s['url']) ? new URL(s['url']).host : '';
  const found = [...html.matchAll(/<a\b[^>]*>/gi)]
    .filter(([tag]) => !/\b(?:mention|hashtag)\b/i.test(tag))
    .map(([tag]) => /href=["'](https?:[^"']+)/i.exec(tag)?.[1] ?? '');
  const shown = html.includes('<a') ? [] : (html.match(URL_TEXT) ?? []);
  return new Set(
    [...found, ...shown]
      .filter((u) => URL.canParse(u))
      .map((u) => new URL(u).hostname.replace(/^www\./, ''))
      .filter((h) => h && h !== own),
  );
}

/** `same_site_link` has words, but like most of their posts it points to one site. */
export type Kind = 'writing' | 'short' | 'same_site_link' | 'link_only';
interface Read {
  post: Row;
  kind: Kind;
  sites: Set<string>;
  words: string;
  tags: number;
}
function read(post: Row): Read {
  const text = visible(post['content'], 2000);
  const words = text
    .replace(URL_TEXT, ' ')
    .replace(/[#@][\p{L}\p{N}_.@-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const shared = sites(post);
  const media = array(post['media_attachments']).length > 0;
  return {
    post,
    sites: shared,
    words,
    tags: Math.max(array(post['tags']).length, text.match(/#[\p{L}\p{N}_]+/gu)?.length ?? 0),
    kind:
      shared.size && !/[\p{L}\p{N}]/u.test(words) && !media
        ? 'link_only'
        : // Bytes, so that a sentence of Chinese or Japanese counts as one.
          new TextEncoder().encode(words).length >= 80
          ? 'writing'
          : 'short',
  };
}

/**
 * A shop that writes a full sentence about every product looks like an author
 * post by post. Only the sample as a whole shows where it all leads.
 */
function readAll(authored: Row[]) {
  const posts = authored.map(read);
  const tally = new Map<string, number>();
  for (const p of posts) for (const s of p.sites) tally.set(s, (tally.get(s) ?? 0) + 1);
  const [site, linked] = [...tally].sort((x, y) => y[1] - x[1])[0] ?? ['', 0];
  const oneSite = linked >= 3 && linked * 2 >= posts.length;
  if (oneSite)
    for (const p of posts)
      if (p.sites.has(site) && (p.kind === 'writing' || p.kind === 'short'))
        p.kind = 'same_site_link';
  return { posts, main: oneSite ? { site, linked } : null };
}

/** Signs in the profile alone, for notifications and for reviews. */
export function profileSigns(a: Row) {
  const bio = typeof a['note'] === 'string' ? a['note'].slice(0, 8192) : '';
  const spam: string[] = [];
  if (/\/missing\.png(?:\?|$)/.test(typeof a['avatar'] === 'string' ? a['avatar'] : ''))
    spam.push('default_avatar');
  if (typeof a['note'] === 'string' && !visible(bio, 2048)) spam.push('empty_bio');
  // Moderators of the owner's own server have already restricted this account.
  if (a['limited'] === true) spam.push('limited_by_server');
  const following = Number(a['following_count']),
    followers = Number(a['followers_count']);
  if (following >= 1000 && following >= 10 * Math.max(1, followers))
    spam.push('follows_many_followed_by_few');
  let href = '',
    label = '';
  new Parser({
    onopentag(name, attrs) {
      if (name === 'a') {
        href = attrs['href'] ?? '';
        label = '';
      }
    },
    ontext(text) {
      if (href) label += text;
    },
    onclosetag(name) {
      if (name !== 'a') return;
      const displayed = label.trim();
      if (
        /^https?:\/\//i.test(displayed) &&
        URL.canParse(displayed) &&
        URL.canParse(href) &&
        new URL(displayed).hostname !== new URL(href).hostname &&
        !spam.includes('link_host_mismatch')
      )
        spam.push('link_host_mismatch');
      href = '';
    },
  }).end(bio);
  return spam;
}

const weights: Readonly<Record<string, number>> = {
  limited_by_server: 4,
  link_host_mismatch: 4,
  default_avatar: 3,
  empty_bio: 2,
  follows_many_followed_by_few: 2,
  repeated_posts: 2,
  links_mostly_one_site: 2,
};

/** `authored` are this person's own posts from the sample, newest first. */
export function signals(a: Row, authored: Row[], now: number) {
  const { posts, main } = readAll(authored);
  const count = (kind: Kind) => posts.filter((p) => p.kind === kind).length;
  const self = object(authored[0]?.['account'])['id'] ?? a['id'];
  const partners = new Set(
    authored
      .filter((p) => p['in_reply_to_id'] && p['in_reply_to_account_id'] !== self)
      .map((p) => p['in_reply_to_account_id'] ?? 'unknown'),
  );
  const openings = posts
    .map((p) =>
      p.words
        .toLowerCase()
        .replace(/[\d\W_]+/gu, ' ')
        .trim()
        .slice(0, 80),
    )
    .filter((w) => w.length >= 20);
  const metrics = {
    writing: count('writing'),
    with_links: posts.filter((p) => p.sites.size).length,
    link_only: count('link_only'),
    repeated: openings.length - new Set(openings).size,
    talks_to: partners.size,
  };
  const spam = profileSigns(a);
  if (main) spam.push('links_mostly_one_site');
  if (metrics.repeated >= 2) spam.push('repeated_posts');
  const stuffed = posts.filter((p) => p.tags >= 6).length;
  if (stuffed >= 2 && stuffed * 2 >= posts.length) spam.push('hashtag_heavy');
  if (posts.length >= 5 && !partners.size) spam.push('no_conversation');

  const good: string[] = [];
  if (array(a['fields']).some((f) => !!object(f)['verified_at'])) good.push('verified_link');
  if (metrics.writing >= 3) good.push('original_writing');
  if (partners.size >= 2) good.push('converses');
  if (
    Date.parse(String(a['created_at'])) / 1000 <= now - 365 * day &&
    Number(a['statuses_count']) >= 100
  )
    good.push('established');
  return {
    metrics,
    signs: {
      spam_signs: spam,
      good_signs: good,
      ...(main ? { linked_site: { ...fenced(main.site, 80), posts: main.linked } } : {}),
    },
    score:
      good.filter((g) => g !== 'original_writing').length -
      spam.reduce((n, sign) => n + (weights[sign] ?? 1), 0),
  };
}

const order: Record<Kind, number> = {
  writing: 0,
  short: 2,
  same_site_link: 3,
  link_only: 4,
};
/**
 * Posts worth showing: the best of their own writing first, then one that leads
 * to their main site if there is any, so that neither hides the other. Recent
 * posts fill the rest.
 */
export function samples(authored: Row[], held: (s: Row) => boolean, limit = 3) {
  const { posts } = readAll(authored);
  const rank = (p: Read) =>
    (held(p.post) ? 10 : 0) +
    order[p.kind] +
    (p.sites.size ? 1 : 0) +
    (p.post['in_reply_to_id'] ? 0.5 : 0);
  const best = [...posts].sort((x, y) => rank(x) - rank(y))[0];
  const pitch = posts.find((p) => p !== best && p.kind === 'same_site_link');
  return [...new Set([best, pitch, ...posts])].filter((p) => p !== undefined).slice(0, limit);
}
