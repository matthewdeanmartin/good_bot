import { searchHistory, remember } from './history';
import { watchedThreads, threadUpdates } from './thread-updates';
import { body, permalink } from './post';
import { z } from 'zod';
import { buildInfo } from '../version';
import { UpstreamError, mastodonRead } from '../mastodon/client';
import { parseInstance } from '../mastodon/instance';
import { credentials, listAccounts } from '../owner/accounts';
import { readOwnerConfig } from '../owner/config';
import type { Deps } from '../owner/routes';
import { compact } from './compact';
import { array, fenced, object, packet, Refusal, single, size, visible } from './format';
import type { Row } from './format';
import { cursor, saveRef, loadRef, referencer, statusRefs, selfRefs } from './refs';
import { conversation, createdAt, includePost, remoteId, replyKind } from './conversation';

import {
  feedPath,
  inWindow,
  pagedByLink,
  pageLink,
  position,
  resolve,
  windowScope,
} from './browse';
import { match, sourceContext, withheld } from './filters';
import type { Context } from './filters';
import { sample, stories } from './stories';
import { modes, sweep } from './sweep';
import { counts } from './tone';
import type { Mode } from './sweep';
import { isWatch, watchPosts } from './watch';
import { checkBatch, people, research } from './review';
import { reading } from './reading';
import type { ReadingAccount } from './reading-sync';
const continuation = z
  .string()
  .regex(/^\d{1,40}\.[A-Za-z0-9_-]{43}$/)
  .optional();
const via = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
  .optional();
const ref = z.string().regex(/^r_[A-Za-z0-9_-]{16}$/);
const handle = /^@?[a-zA-Z0-9_]+(?:@[a-zA-Z0-9.-]+(?::[0-9]{1,5})?)?$/;
const dates = {
  since: z.iso.datetime({ offset: true }).optional(),
  until: z.iso.datetime({ offset: true }).optional(),
};
const paging = { via, cursor: continuation };
const sourceSchema = z.string().min(1).max(100);
const batch = z.array(ref).min(1).max(5);
const schemas = {
  accounts: z.strictObject({
    cursor: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,31}\.[A-Za-z0-9_-]{43}$/)
      .optional(),
  }),
  read: z.strictObject({
    source: sourceSchema,
    ack: continuation,
    ...dates,
    via,
    cursor: continuation,
    replies: z.enum(['all', 'self', 'none']).optional(),
    boosts: z.enum(['include', 'exclude']).optional(),
    verbose: z.boolean().optional(),
    compact: z.boolean().optional(),
  }),
  thread: z.strictObject({
    ref,
    ...dates,
    via,
    cursor: continuation,
    mode: z.enum(['conversation', 'self', 'watch', 'updates', 'unwatch']).optional(),
    label: z.string().trim().min(1).max(80).optional(),
    ack: continuation,
    verbose: z.boolean().optional(),
    compact: z.boolean().optional(),
  }),
  who: z.strictObject({ ref_or_handle: z.string().min(1).max(260), via }),
  search: z.strictObject({
    ...dates,
    cursor: continuation,
    author: ref.optional(),
    q: z.string().trim().min(1).max(160),
    kind: z.enum(['accounts', 'statuses', 'hashtags', 'history']).optional(),
    via,
    compact: z.boolean().optional(),
  }),
  version: z.strictObject({}),
  discussions: z.strictObject({
    ...paging,
    ...dates,
    source: sourceSchema.optional(),
    sort: z.enum(['recent', 'participants']).optional(),
  }),
  digest: z.strictObject({
    ...paging,
    ...dates,
    sources: z.array(sourceSchema).min(1).max(3).optional(),
  }),
  discover: z.strictObject({ ...paging, ...dates, seed: sourceSchema }),
  review_people: z.strictObject({ ...paging, refs: batch }),
  research: z.strictObject({ ...paging, refs: batch }),
  sweep: z.strictObject({
    ...paging,
    ...dates,
    sources: z.array(sourceSchema).min(1).max(5).optional(),
    mode: z.enum(modes).optional(),
    exclude_withheld: z.boolean().optional(),
    compact: z.boolean().optional(),
  }),
};
type Name = keyof typeof schemas;
/** What the ref in a source such as `list:r_...` points at. */
const refKinds: Partial<Record<string, string>> = {
  list: 'list',
  members: 'list',
  link: 'link',
  thread: 'status',
  quotes: 'status',
  watch: 'watch',
};
const descriptions: Record<Name, string> = {
  discussions: 'Threads by latest reply or participants.',
  digest: 'Cluster stories across 1–3 feeds (default home).',
  discover: 'Suggest people from home, tag:name, thread:ref or account:ref. Opt-in.',
  review_people: 'Compare accounts, relationships and sample posts.',
  research: 'Status refs with parent context, by thread.',
  sweep: 'Rank up to five feeds with reasons. Angry posts last.',
  accounts: 'Page through owned account labels.',
  read: 'Read feeds or refs. my_posts/catch_up span accounts; cursor continues, ack finishes. watched_threads lists tracked threads.',
  thread: 'Read or watch a thread. Updates: cursor continues, ack finishes.',
  who: 'Profile and relationships including pending requests.',
  search: 'Search an instance or opted-in reading history.',
  version: 'Version, build, features.',
};
export const catalogue = Object.entries(schemas).map(([name, schema]) => ({
  name,
  description: descriptions[name as Name],
  inputSchema: {
    type: 'object' as const,
    additionalProperties: false,
    properties: Object.fromEntries(
      Object.entries<z.ZodType>(schema.shape).map(([k, v]) => {
        const spec = z.toJSONSchema(v, { target: 'openapi-3.0' });
        return [
          k,
          k === 'since' || k === 'until'
            ? { type: 'string', format: 'date-time' }
            : k === 'cursor' || k === 'via' || k === 'ack'
              ? { type: 'string' }
              : spec,
        ];
      }),
    ),
    required: Object.entries<z.ZodType>(schema.shape)
      .filter(([, v]) => !v.safeParse(undefined).success)
      .map(([k]) => k),
  },
  annotations: { readOnlyHint: name !== 'thread' },
}));

async function runLook(
  env: Env,
  deps: Deps,
  owner: string,
  grant: string,
  name: string,
  input: unknown,
) {
  if (!Object.hasOwn(schemas, name)) throw new Refusal('forbidden_by_policy');
  const parsed = schemas[name as Name].safeParse(input);
  if (!parsed.success) throw new Refusal('invalid_arguments');
  const args: Record<string, string | undefined> = Object.fromEntries(
    Object.entries(parsed.data).filter((e): e is [string, string] => typeof e[1] === 'string'),
  );
  const opts = { since: args['since'], until: args['until'] };
  if (opts.since && opts.until && Date.parse(opts.since) >= Date.parse(opts.until))
    throw new Refusal('invalid_arguments');
  const fields: Record<string, string | string[] | boolean | undefined> = parsed.data;
  const verbose = fields['verbose'] === true;
  const brief = fields['compact'] === true;
  // Callers see one shape. Only the wire loses its structured copy.
  const pack = brief ? (single as typeof packet) : packet;
  const refs = Array.isArray(fields['refs']) ? fields['refs'] : [];
  const sources = Array.isArray(fields['sources'])
    ? fields['sources']
    : [args['seed'] ?? args['source'] ?? 'home'];
  if (name === 'version')
    return packet([
      {
        ...buildInfo(env),
        features: [
          'reader_skill',
          'paged_accounts',
          'my_posts',
          'catch_up',
          'feed_filters',
          'follow_notifications',
          'courier_follow_requests',
          'bookmarks',
          'public_permalinks',
          'post_preview',
          'bookmark_paging',
          'parent_refs',
          'paged_threads',
          'self_threads',
          'discussions',
          'digest',
          'discover',
          'review_people',
          'research',
          'server_info',
          'list_catalogue',
          'owner_filters',
          'sweep',
          'trending',
          'favourites',
          'verbose',
          'watches',
          'compact',
          'thread_updates',
          'surfaced_history',
        ],
      },
    ]);
  const build = name === 'accounts' ? buildInfo(env) : undefined;
  const rows: Row[] = [];
  let truncated = false;
  let next: string | undefined;
  // Reserve room for a signed cursor in both copies of the result.
  let budget = name === 'thread' && args['mode'] === 'self' ? 8192 : 4096;
  const coverage: Row | undefined = ['read', 'thread', 'search'].includes(name)
    ? { scanned: 0 }
    : undefined;
  const reserve = coverage || build ? '0'.repeat(84) : undefined;
  const add = (row: Row) => {
    if (brief) row = compact(row);
    if (
      !rows.length &&
      (brief || 'cw' in row) &&
      size(pack([row], false, reserve, build, coverage)) > budget
    )
      budget = 8192;
    if (
      !rows.length &&
      size(pack([row], false, reserve, build, coverage)) > budget &&
      'cw' in row
    ) {
      row = {
        via: row['via'],
        instance: row['instance'],
        ref: row['ref'],
        author_ref: row['author_ref'],
        parent_ref: row['parent_ref'],
        parent_author_ref: row['parent_author_ref'],
        created_at: row['created_at'],
        reply_kind: row['reply_kind'],
        kind: row['kind'],
        focus: row['focus'],
        cw: row['cw'],
        visibility: row['visibility'],
        permalink: row['permalink'],
        omitted: 'row_too_large',
      };
      truncated = true;
    }
    if (size(pack([...rows, row], false, reserve, build, coverage)) > budget) {
      truncated = true;
      return false;
    }
    rows.push(row);
    return true;
  };
  if (name === 'accounts') {
    const scope = [owner, grant, 'accounts'];
    const [after = '', signature = ''] = (args['cursor'] ?? '').split('.');
    if (after) await cursor(env.TOKEN_MASTER_KEY, scope, after, signature);
    let last = '';
    const page = await listAccounts(env.DB, owner, after);
    const self = await selfRefs(
      env.DB,
      owner,
      page.map((a) => a.id),
    );
    for (const a of page) {
      if (
        rows.length === 10 ||
        !add({
          via: a.label,
          self_ref: self.get(a.id),
          instance: a.instance,
          purpose: fenced(a.purpose, 120),
          capabilities: a.capabilities,
          health: a.health,
          discovery: a.discovery,
          secondary_attention: a.secondary_attention,
          status: a.status,
        })
      ) {
        if (!last) throw new Refusal('row_too_large');
        next = await cursor(env.TOKEN_MASTER_KEY, scope, last);
        break;
      }
      last = a.label;
    }
    return pack(rows, !!next, next, build);
  }
  const accounts = await listAccounts(env.DB, owner);
  const source = args['source'] ?? args['seed'] ?? '';
  const incremental = name === 'read' && (source === 'my_posts' || source === 'catch_up');
  if (args['label'] && args['mode'] !== 'watch') throw new Refusal('invalid_arguments');
  const tracking =
    name === 'thread' && ['watch', 'unwatch', 'updates'].includes(args['mode'] ?? '');
  if (
    tracking &&
    (brief ||
      verbose ||
      opts.since ||
      opts.until ||
      ((args['cursor'] || args['ack']) && args['mode'] !== 'updates'))
  )
    throw new Refusal('invalid_arguments');
  if (
    (args['ack'] && ((!incremental && !tracking) || args['cursor'])) ||
    (incremental && (args['boosts'] || args['replies'] || opts.since || opts.until || verbose))
  )
    throw new Refusal('invalid_arguments');
  const who = args['ref_or_handle'] ?? '';
  const part = name === 'read' ? /^(post|rest|full):(r_[A-Za-z0-9_-]{16})$/.exec(source) : null;
  if (part && (args['cursor'] || args['boosts'] || args['replies'] || opts.since || opts.until))
    throw new Refusal('invalid_arguments');
  // A source that names a ref also names the account it belongs to.
  const scoped = sources
    .map((s) => /^(account|thread|list|members|link|quotes|watch):(r_[A-Za-z0-9_-]{16})$/.exec(s))
    .find((m) => m);
  const refKey =
    part?.[2] ??
    args['ref'] ??
    scoped?.[2] ??
    /^(?:account|thread):(.*)$/.exec(source)?.[1] ??
    (ref.safeParse(who).success ? who : (refs[0] ?? args['author'] ?? ''));

  const bound = refKey
    ? await loadRef(
        env.DB,
        owner,
        refKey,
        part || name === 'thread' || name === 'research'
          ? 'status'
          : (refKinds[scoped?.[1] ?? ''] ?? 'account'),
      )
    : null;
  const viaLabel = args['via'];
  const account = viaLabel
    ? accounts.find((a) => a.label === viaLabel)
    : bound
      ? accounts.find((a) => a.id === bound.account)
      : accounts.find((a) => a.status === 'active');
  if (
    account?.status !== 'active' ||
    (bound && (bound.account !== account.id || bound.instance !== account.instance))
  )
    throw new Refusal('forbidden_by_policy');
  const config = await readOwnerConfig(env);
  if (!config) throw new Refusal('instance_unavailable');
  const { allowHttpLoopback, masterKey } = config;
  const key = env.TOKEN_MASTER_KEY;
  async function reader(a: (typeof accounts)[number]) {
    const instance = parseInstance(a.instance, allowHttpLoopback);
    const creds = await credentials(env.DB, masterKey, owner, a.id);
    const required =
      name === 'read' && source === 'follows'
        ? ['read:notifications']
        : source === 'lists'
          ? ['read:lists']
          : name === 'who'
            ? ['read:accounts', 'read:follows']
            : name === 'search' && args['kind'] !== 'history'
              ? ['read:search']
              : source === 'bookmarks'
                ? ['read:bookmarks']
                : source.startsWith('list:')
                  ? ['read:lists', 'read:statuses']
                  : ['read:statuses'];
    if (name === 'sweep') required.push('read:follows', 'read:bookmarks');
    if (incremental && source === 'catch_up')
      required.push('read:notifications', 'read:follows', 'read:lists');
    if (name === 'discover' || name === 'review_people')
      required.push('read:accounts', 'read:follows', 'read:statuses');
    if (sources.includes('bookmarks')) required.push('read:bookmarks');
    if (sources.includes('favourites')) required.push('read:favourites');
    if (source.startsWith('members:')) required.push('read:lists');
    if (sources.some((s) => s.startsWith('list:'))) required.push('read:lists');
    if (!instance || !creds || !required.every((scope) => a.scopes_granted?.includes(scope)))
      throw new Refusal('insufficient_scope');
    return (
      path: string,
      params: Record<string, string> | URLSearchParams = {},
      onHeaders?: (headers: Headers) => void,
    ) =>
      mastodonRead(
        deps.fetch,
        instance.baseUrl,
        creds.token,
        path,
        new URLSearchParams(params),
        onHeaders,
      );
  }
  if (name === 'read' && source === 'watched_threads') {
    if (opts.since || opts.until || args['boosts'] || args['replies'] || brief || verbose)
      throw new Refusal('invalid_arguments');
    return watchedThreads(env, owner, grant, viaLabel, args['cursor']);
  }
  if (name === 'search' && args['kind'] === 'history') {
    if (args['author'] || brief) throw new Refusal('invalid_arguments');
    return searchHistory(
      env,
      owner,
      grant,
      deps.now(),
      accounts,
      reader,
      args['q'] ?? '',
      viaLabel,
      opts,
      args['cursor'],
    );
  }
  if (incremental) {
    const chosen = accounts.filter((a) => a.status === 'active' && (!viaLabel || a === account));
    const ids = await env.DB.prepare(
      "SELECT id,account_id FROM owned_accounts WHERE owner=? AND status='active'",
    )
      .bind(owner)
      .all<{ id: string; account_id: string }>();
    const selves = new Map(ids.results.map((a) => [a.id, a.account_id]));
    const readers: ReadingAccount[] = [];
    for (const a of chosen) {
      try {
        const self = selves.get(a.id);
        if (!self) continue;
        readers.push({
          ...referencer(env.DB, owner, a.id, a.instance),
          key,
          grant,
          owner,
          db: env.DB,
          account: a.id,
          instance: a.instance,
          via: a.label,
          now: deps.now(),
          scopes: new Set(a.scopes_granted),
          debug: false,
          self,
          get: await reader(a),
          known: new Map(),
        });
      } catch (error) {
        if (!(error instanceof Refusal) || error.message !== 'insufficient_scope') throw error;
      }
    }
    return reading(
      readers,
      new Set([...config.ownerHandles, ...accounts.map((a) => a.handle)]),
      source,
      viaLabel,
      args['cursor'],
      args['ack'],
      brief,
      chosen.length - readers.length,
    );
  }
  if (name === 'read' && source === 'lists') {
    if (args['boosts'] || args['replies'] || opts.since || opts.until)
      throw new Refusal('invalid_arguments');
    // One request per account. The position holds the account and list index,
    // so a later page never asks the earlier accounts again.
    const scope = [owner, grant, 'lists', viaLabel ?? ''];
    const start = await position(key, scope, args['cursor']);
    const chosen = accounts.filter((a) => a.status === 'active' && (!viaLabel || a === account));
    let skip = start % 1000;
    const offset = Math.floor(start / 1000);
    for (const [n0, a] of chosen.slice(offset).entries()) {
      const i = offset + n0;
      let found: unknown[];
      try {
        found = array(await (await reader(a))('/api/v1/lists')).slice(0, 1000);
      } catch (e) {
        if (!(e instanceof UpstreamError) && !(e instanceof Refusal)) throw e;
        if (viaLabel) throw e;
        found = [{ error: e instanceof UpstreamError ? e.code : e.message }];
      }
      for (let n = skip; n < found.length; n++) {
        const list = object(found[n]);
        const row = list['error']
          ? { via: a.label, error: list['error'] }
          : {
              via: a.label,
              title: fenced(list['title'], 90),
              source:
                'list:' +
                (await saveRef(env.DB, owner, a.id, a.instance, 'list', remoteId(list['id']))),
              replies_policy: ['followed', 'list', 'none'].find(
                (p) => p === list['replies_policy'],
              ),
              hidden_from_home: list['exclusive'] === true,
            };
        if (!add(row)) return pack(rows, true, await cursor(key, scope, String(i * 1000 + n)));
      }
      skip = 0;
    }
    return pack(rows);
  }
  const get = await reader(account);
  const { reference, prime } = referencer(env.DB, owner, account.id, account.instance);
  const sourceLabel = { via: account.label, instance: account.instance };
  // Said once here instead of on every row.
  if (brief && coverage) Object.assign(coverage, sourceLabel);
  const r = {
    get,
    reference,
    prime,
    debug: env.DEBUG === 'true',
    key,
    grant,
    owner,
    db: env.DB,
    account: account.id,
    instance: account.instance,
    via: account.label,
    now: deps.now(),
    scopes: new Set(account.scopes_granted),
  };
  if (['digest', 'discussions', 'discover', 'review_people', 'research', 'sweep'].includes(name)) {
    const scope = windowScope(
      [
        owner,
        account.id,
        account.instance,
        grant,
        name,
        JSON.stringify(sources),
        JSON.stringify(refs),
        args['sort'] ?? args['mode'] ?? 'recent',
      ],
      opts,
    );
    if (name === 'sweep') {
      if (
        new Set(sources).size !== sources.length ||
        sources.some((s) => /^(thread|quotes):/.test(s))
      )
        throw new Refusal('invalid_arguments');
      const own = new Set(accounts.map((a) => a.handle.toLowerCase()));
      const mode = (args['mode'] ?? 'mix') as Mode;
      const exclude = fields['exclude_withheld'] === true;
      if (exclude) scope.push('exclude_withheld');
      // Not part of the scope: `compact` changes how a saved sweep is shown, not its order.
      return sweep(r, sources, mode, opts, own, scope, args['cursor'], exclude, brief);
    }
    if (name === 'digest' || name === 'discussions')
      return stories(
        r,
        () => sample(r, sources, opts, name === 'digest'),
        name === 'digest',
        args['sort'],
        scope,
        args['cursor'],
      );
    const start = await position(key, scope, args['cursor']);
    checkBatch(refs);
    if (name === 'research') return research(r, refs, scope, start);
    if (name === 'review_people') return people(r, refs, scope, start);
    if (name === 'discover' && !account.discovery) throw new Refusal('discovery_disabled');
    return people(r, refs, scope, start, await sample(r, sources, opts));
  }
  async function profile(raw: unknown) {
    const a = object(raw);
    return {
      ...sourceLabel,
      ref: await reference('account', a['id']),
      handle: fenced(a['acct'], 96),
      name: fenced(a['display_name'], 80),
      bio: fenced(a['note']),
      nobot: /#nobot\b/i.test(visible(a['note'], 8192)),
      fields: array(a['fields'])
        .slice(0, 3)
        .map((v) => ({
          name: fenced(object(v)['name'], 32),
          value: fenced(object(v)['value'], 64),
        })),
    };
  }
  // Costs tokens on every row, so only on request.
  const details = (s: Row, held: boolean): Row => {
    if (!verbose) return {};
    const n = counts(s);
    const card = object(s['card']),
      poll = object(s['poll']);
    const edited = createdAt(s['edited_at']);
    return {
      counts: [n.likes, n.boosts, n.replies, n.quotes],
      ...(edited ? { edited_at: edited } : {}),
      ...(!held && card['url']
        ? {
            card: {
              title: fenced(card['title'], 100),
              site: fenced(card['provider_name'], 40),
              url: fenced(card['url'], 300),
            },
          }
        : {}),
      ...(!held && poll['id']
        ? {
            poll_votes: array(poll['options'])
              .slice(0, 3)
              .map((o) => object(o)['votes_count'] ?? null),
            poll_closed: poll['expired'] === true,
          }
        : {}),
    };
  };
  let hidden = 0;
  const hides = (post: Row, context: Context | null) => {
    const hide = match(post, context).hide;
    if (hide && coverage) coverage['hidden_by_filter'] = ++hidden;
    return hide;
  };
  type Held = ReturnType<typeof withheld>;
  // A null `held` shows the text. Feeds pass what `withheld` decides.
  async function status(
    raw: unknown,
    context: Context | null,
    held: Held,
    nested = false,
  ): Promise<Row> {
    const s = object(raw),
      author = object(s['account']);
    const quoted = object(object(s['quote'])['quoted_status']);
    // Every row of a quotes page would repeat the same quoted post.
    const quote = !nested && !held && quoted['id'] && !source.startsWith('quotes:') ? quoted : null;
    const quoteHidden = quote && match(quote, context).hide;
    const visibility = s['visibility'];
    if (!['public', 'unlisted', 'private', 'direct'].some((v) => v === visibility))
      throw new Refusal('instance_unavailable');
    return {
      ...sourceLabel,
      ref: await reference('status', s['id']),
      created_at: createdAt(s['created_at']),
      parent_ref:
        s['in_reply_to_id'] == null ? null : await reference('status', s['in_reply_to_id']),
      parent_author_ref:
        s['in_reply_to_account_id'] == null
          ? null
          : await reference('account', s['in_reply_to_account_id']),
      reply_kind: replyKind(s),
      kind: s['reblog'] ? 'boost' : replyKind(s) === 'original' ? 'original' : 'reply',
      author: fenced(author['acct'], 80),
      author_ref: await reference('account', author['id']),
      owned: accounts.some(
        (a) =>
          a.handle ===
          (String(author['acct']).includes('@')
            ? author['acct']
            : String(author['acct']) + '@' + sourceLabel.instance),
      ),
      visibility,
      cw: fenced(s['spoiler_text'], 120),
      ...(visibility === 'direct'
        ? {}
        : {
            ...permalink(s, sourceLabel.instance),
            ...(held ?? body(s)),
            ...(s['reblog'] ? {} : details(s, !!held)),
            ...(!nested && s['reblog']
              ? { boost: await status(s['reblog'], context, held, true) }
              : {}),
            ...(quoteHidden ? { quote: { withheld: 'filter' } } : {}),
            ...(quote && !quoteHidden
              ? { quote: await status(quote, context, withheld(quote, context), true) }
              : {}),
            ...(held
              ? {}
              : {
                  alt: array(s['media_attachments'])
                    .slice(0, 2)
                    .map((v) => fenced(object(v)['description'], 60)),
                  poll: array(object(s['poll'])['options'])
                    .slice(0, 3)
                    .map((v) => fenced(object(v)['title'], 40)),
                }),
          }),
    };
  }
  if (part && bound) {
    const post = object(await get('/api/v1/statuses/' + bound.remote_id));
    if (post['id'] !== bound.remote_id) throw new Refusal('instance_unavailable');
    const visibility = post['visibility'];
    if (visibility !== 'public' && visibility !== 'unlisted' && visibility !== 'private')
      throw new Refusal('forbidden_by_policy');
    const selection = part[1] === 'rest' ? 'rest' : part[1] === 'full' ? 'full' : 'post';
    return pack([
      {
        ...sourceLabel,
        ref: refKey,
        visibility,
        author: fenced(object(post['account'])['acct'], 96),
        created_at: createdAt(post['created_at']),
        cw: fenced(post['spoiler_text'], 120),
        ...permalink(post, account.instance),
        ...body(post, selection),
        ...details(post, false),
      },
    ]);
  }
  const feed = (post: unknown, context: Context | null) =>
    status(post, context, withheld(object(post), context));
  if (name === 'read') {
    const context = sourceContext(source);
    const replies = args['replies'] ?? 'all';
    const boosts = args['boosts'] ?? 'include';
    const scope = windowScope([owner, account.id, account.instance, grant, source], opts);
    if (replies !== 'all' || boosts !== 'include') scope.push(replies, boosts);
    const params: Record<string, string> = { limit: pagedByLink(source) ? '1' : '10' };
    if (args['cursor']) {
      const [id = '', sig = ''] = args['cursor'].split('.');
      await cursor(key, scope, id, sig);
      params['max_id'] = id;
    }
    if (source === 'follows') {
      if (args['replies'] || args['boosts']) throw new Refusal('invalid_arguments');
      params['types[]'] = 'follow';
      params['limit'] = '5';
      let link = '';
      const raw = await get('/api/v1/notifications', params, (h) => {
        link = pageLink(h);
      });
      if (!Array.isArray(raw) || raw.length > 5) throw new Refusal('instance_unavailable');
      if (coverage) coverage['scanned'] = raw.length;
      // Keep notification IDs as decimal strings. Mastodon IDs can exceed 2^53.
      const events = raw
        .map((value) => {
          const event = object(value);
          return { event, id: remoteId(event['id']) };
        })
        .sort((a, b) => b.id.length - a.id.length || b.id.localeCompare(a.id));
      const seen = new Set<string>();
      let last = '';
      for (const { event, id } of events) {
        if (seen.has(id)) continue;
        seen.add(id);
        if (event['type'] === 'follow' && inWindow(event, opts)) {
          const actor = object(event['account']);
          const acct = actor['acct'];
          if (typeof acct !== 'string' || !handle.test(acct))
            throw new Refusal('instance_unavailable');
          const row = {
            ...sourceLabel,
            type: 'follow',
            created_at: createdAt(event['created_at']),
            ref: await reference('account', actor['id']),
            handle: fenced(acct.includes('@') ? acct : acct + '@' + account.instance, 260),
            name: fenced(actor['display_name'], 64),
            bot: actor['bot'] === true,
          };
          if (!add(row)) {
            if (!last) throw new Refusal('row_too_large');
            next = await cursor(key, scope, last);
            break;
          }
        }
        last = id;
      }
      const more = link || (raw.length === 5 ? last : '');
      if (!next && more && more !== params['max_id']) next = await cursor(key, scope, more);
      return pack(rows, truncated, next, undefined, coverage);
    }
    if (source === 'trending' || source === 'trending_links') {
      const links = source === 'trending_links';
      if (links && (args['replies'] || args['boosts'] || opts.since || opts.until))
        throw new Refusal('invalid_arguments');
      const offset = Number(params['max_id'] ?? 0);
      const page = array(
        await get('/api/v1/trends/' + (links ? 'links' : 'statuses'), {
          limit: '10',
          offset: String(offset),
        }),
      ).slice(0, 10);
      if (!links) await prime(page.flatMap(statusRefs));
      if (coverage) coverage['scanned'] = page.length;
      for (const [i, raw] of page.entries()) {
        const v = object(raw);
        const url = v['url'];
        let row: Row;
        if (links) {
          if (typeof url !== 'string' || !/^https?:/.test(url) || url.length > 1000) continue;
          const recent = array(v['history']).slice(0, 2).map(object);
          const total = (key: string) =>
            recent.reduce((sum, day) => sum + (Number(day[key]) || 0), 0);
          row = {
            via: account.label,
            source:
              'link:' + (await saveRef(env.DB, owner, account.id, account.instance, 'link', url)),
            title: fenced(v['title'], 120),
            site: fenced(v['provider_name'], 40),
            url: fenced(url, 300),
            summary: fenced(v['description'], 140),
            posts: total('uses'),
            people: total('accounts'),
          };
        } else {
          if (!inWindow(v, opts) || !includePost(v, replies, boosts) || hides(v, context)) continue;
          row = await feed(v, context);
        }
        if (!add(row)) {
          next = await cursor(key, scope, String(offset + i));
          return pack(rows, true, next, undefined, coverage);
        }
      }
      if (page.length === 10) next = await cursor(key, scope, String(offset + 10));
      return pack(rows, truncated, next, undefined, coverage);
    }
    if (source.startsWith('members:')) {
      if (args['replies'] || args['boosts'] || opts.since || opts.until)
        throw new Refusal('invalid_arguments');
      const list = await resolve(r, source.slice(8), 'list');
      const page = array(await get('/api/v1/lists/' + list + '/accounts', params)).slice(0, 10);
      let last = '';
      for (const raw of page) {
        const a = object(raw);
        const member = {
          ref: await reference('account', a['id']),
          handle: fenced(a['acct'], 96),
          name: fenced(a['display_name'], 40),
        };
        if (!add(member)) return pack(rows, true, await cursor(key, scope, last));
        last = remoteId(a['id']);
      }
      if (page.length === 10) next = await cursor(key, scope, last);
      return pack(rows, false, next);
    }
    if (isWatch(source)) {
      const before = Number(params['max_id'] ?? 0);
      const { hits, more, coverage: checks } = await watchPosts(r, source, opts, 10, before);
      if (coverage) Object.assign(coverage, { scanned: hits.length }, checks);
      await prime(hits.flatMap(({ post }) => statusRefs(post)));
      let last = before;
      for (const { seq, watch, post } of hits) {
        if (
          post &&
          includePost(post, replies, boosts) &&
          !hides(post, context) &&
          !add({ ...(await feed(post, context)), watch })
        )
          return pack(
            rows,
            true,
            last ? await cursor(key, scope, String(last)) : undefined,
            undefined,
            coverage,
          );
        last = seq;
      }
      if (more) next = await cursor(key, scope, String(last));
      return pack(rows, truncated, next, undefined, coverage);
    }
    const path = await feedPath(r, source, params);
    if (source.startsWith('account:')) {
      if (boosts === 'exclude') params['exclude_reblogs'] = 'true';
      if (replies === 'none') params['exclude_replies'] = 'true';
    }
    if (pagedByLink(source) && coverage) {
      // Mastodon paginates by bookmark, like or quote ID, not status ID. Advance only
      // after the associated row fits, including when filters skip it.
      const seen = new Set<string>();
      const cursors = new Set<string>();
      let after = params['max_id'] ?? '';
      coverage['has_more'] = false;
      for (let i = 0; i < 4; i++) {
        if (after) {
          params['max_id'] = after;
          cursors.add(after);
        }
        let link = '';
        const page = await get(path, params, (h) => {
          link = pageLink(h);
        });
        if (!Array.isArray(page) || page.length > 1) throw new Refusal('instance_unavailable');
        if (!page.length) {
          // A quote the owner may not see leaves a gap, not the end.
          after = link && !cursors.has(link) ? link : '';
          if (after) continue;
          break;
        }
        const v = object(page[0]);
        const id = remoteId(v['id']);
        if (
          !seen.has(id) &&
          inWindow(v, opts) &&
          includePost(v, replies, boosts) &&
          !hides(v, context) &&
          !add(await feed(v, context))
        )
          break;
        seen.add(id);
        coverage['scanned'] = i + 1;
        if (link && cursors.has(link)) throw new Refusal('invalid_cursor');
        after = link;
        if (!after) break;
      }
      coverage['has_more'] = !!after;
      return pack(
        rows,
        truncated,
        after ? await cursor(key, scope, after) : undefined,
        undefined,
        coverage,
      );
    }
    let linkId = '';
    const page = array(
        await get(path, params, (h) => {
          linkId = pageLink(h);
        }),
      ),
      seen = new Set<string>();
    if (coverage) coverage['scanned'] = page.length;
    await prime(page.slice(0, 10).flatMap(statusRefs));
    let last = '',
      overflow = false;
    for (const v of page.slice(0, 10)) {
      const id = remoteId(object(v)['id']);
      if (seen.has(id)) continue;
      seen.add(id);
      if (
        inWindow(v, opts) &&
        includePost(object(v), replies, boosts) &&
        !hides(object(v), context) &&
        !add(await feed(v, context))
      ) {
        overflow = true;
        break;
      }
      last = id;
    }
    if (last && (page.length >= Number(params['limit']) || overflow || linkId))
      next = await cursor(key, scope, last);
  } else if (name === 'thread' && bound) {
    const path = '/api/v1/statuses/' + bound.remote_id;
    const mode = args['mode'] ?? 'conversation';
    if (tracking)
      return threadUpdates(
        r,
        refKey,
        bound.remote_id,
        mode,
        async (post) => {
          const author = object(post['account']);
          const held = withheld(post, 'thread');
          return {
            via: r.via,
            ref: await reference('status', post['id']),
            parent_ref: post['in_reply_to_id']
              ? await reference('status', post['in_reply_to_id'])
              : null,
            at: createdAt(post['created_at']),
            author: fenced(author['acct'], 72),
            visibility: post['visibility'],
            ...permalink(post, r.instance),
            ...(held
              ? { ...held, cw: fenced(post['spoiler_text'], 80) }
              : { text: fenced(post['content'], 320) }),
          };
        },
        args['ack'] ?? args['cursor'],
        !!args['ack'],
        args['label'],
      );
    const scope = windowScope(
      [owner, account.id, account.instance, grant, 'thread', refKey, mode],
      opts,
    );
    const [anchor = '', signature = ''] = (args['cursor'] ?? '').split('.');
    if (anchor) await cursor(key, scope, anchor, signature);
    const focus = object(await get(path));
    if (focus['id'] !== bound.remote_id) throw new Refusal('instance_unavailable');
    const posts = conversation(focus, object(await get(path + '/context')), mode === 'self');
    if (coverage) coverage['scanned'] = posts.length;
    const start = anchor ? posts.findIndex((p) => p['id'] === anchor) + 1 : 0;
    if (anchor && !start) throw new Refusal('invalid_cursor');
    let delivered = '';
    await prime(posts.slice(start, start + 20).flatMap(statusRefs));
    for (const post of posts.slice(start)) {
      if (!inWindow(post, opts)) continue;
      // The requested post was opened on purpose. Around it, owner filters
      // still apply, but repeating the thread's content warning would not help.
      if (post !== focus && hides(post, 'thread')) {
        delivered = remoteId(post['id']);
        continue;
      }
      const held = post === focus ? null : withheld(post, 'thread');
      const row = await status(post, 'thread', held?.withheld === 'filter' ? held : null);
      if (!add({ ...row, focus: post === focus })) {
        if (delivered) next = await cursor(key, scope, delivered);
        break;
      }
      delivered = remoteId(post['id']);
    }
    if (rows.length)
      await env.DB.prepare(
        `INSERT OR IGNORE INTO thread_seen(watch,status)
      SELECT w.id,r.remote_id FROM watched_threads w JOIN mcp_refs r ON r.account=w.account
      WHERE w.account=? AND w.grant_id=? AND w.ref=? AND r.kind='status'
      AND r.ref IN (SELECT value FROM json_each(?))`,
      )
        .bind(account.id, grant, refKey, JSON.stringify(rows.map((row) => row['ref'])))
        .run();
  } else if (name === 'who') {
    if (!bound && !handle.test(who)) throw new Refusal('invalid_arguments');
    const raw = object(
      bound
        ? await get('/api/v1/accounts/' + bound.remote_id)
        : await get('/api/v1/accounts/lookup', { acct: who.replace(/^@/, '') }),
    );
    add(await profile(raw));
    const acct = raw['acct'];
    if (typeof acct !== 'string' || !handle.test(acct)) throw new Refusal('instance_unavailable');
    const qualified = acct.includes('@') ? acct : acct + '@' + account.instance;
    for (const a of accounts.filter((a) => a.status === 'active')) {
      try {
        const read = a.id === account.id ? get : await reader(a);
        const id =
          a.id === account.id
            ? raw['id']
            : object(await read('/api/v1/accounts/lookup', { acct: qualified }))['id'];
        const rel = object(
          array(await read('/api/v1/accounts/relationships', { 'id[]': remoteId(id) }))[0],
        );
        if (
          !add({
            via: a.label,
            following: rel['following'] === true,
            followed_by: rel['followed_by'] === true,
            requested: typeof rel['requested'] === 'boolean' ? rel['requested'] : null,
            requested_by: typeof rel['requested_by'] === 'boolean' ? rel['requested_by'] : null,
            muting: rel['muting'] === true,
            blocking: rel['blocking'] === true,
          })
        )
          break;
      } catch (err) {
        if (!(err instanceof UpstreamError)) throw err;
        if (!add({ via: a.label, relationship: 'unknown' })) break;
      }
    }
  } else {
    const author = args['author'];
    const kind = args['kind'] ?? (author || opts.since || opts.until ? 'statuses' : '');
    if ((author || opts.since || opts.until) && kind !== 'statuses')
      throw new Refusal('invalid_arguments');
    const scope = windowScope(
      [owner, account.id, account.instance, grant, 'search', args['q'] ?? '', kind, author ?? ''],
      opts,
    );
    const offset = await position(key, scope, args['cursor']);
    const result = object(
      await get('/api/v2/search', {
        q: args['q'] ?? '',
        limit: '10',
        resolve: 'false',
        offset: String(Math.floor(offset / 30) * 10),
        ...(kind ? { type: kind } : {}),
        ...(author ? { account_id: await resolve(r, author, 'account') } : {}),
      }),
    );
    const groups = ['accounts', 'statuses', 'hashtags'].filter((g) => !kind || kind === g);
    const matches = groups.flatMap((group) =>
      array(result[group])
        .slice(0, 10)
        .map((v) => ({ group, v })),
    );
    if (coverage) coverage['scanned'] = matches.length;
    await prime(matches.flatMap(({ group, v }) => (group === 'statuses' ? statusRefs(v) : [])));
    for (const [i, { group, v }] of matches.entries()) {
      if (i < offset % 30 || !inWindow(v, opts)) continue;
      if (author && object(object(v)['account'])['id'] !== bound?.remote_id) continue;
      if (group === 'statuses' && hides(object(v), 'public')) continue;
      if (
        rows.length >= 10 ||
        !add(
          group === 'accounts'
            ? await profile(v)
            : group === 'statuses'
              ? await feed(v, 'public')
              : { ...sourceLabel, tag: fenced(object(v)['name'], 80) },
        )
      ) {
        next = await cursor(key, scope, String(offset - (offset % 30) + i));
        truncated = true;
        break;
      }
    }
    if (!next && groups.some((g) => array(result[g]).length >= 10))
      next = await cursor(key, scope, String(offset - (offset % 30) + 30));
  }
  return pack(rows, truncated, next, undefined, coverage);
}

export async function look(...args: Parameters<typeof runLook>) {
  const result = await runLook(...args);
  const [env, deps, owner, grant, name, input] = args;
  if (!['accounts', 'version', 'who'].includes(name) && object(input)['kind'] !== 'history') {
    const projected = Object.hasOwn(result, 'structuredContent')
      ? result.structuredContent
      : (JSON.parse(result.content[0]?.text ?? '{}') as unknown);
    await remember(env.DB, owner, grant, deps.now(), object(projected)['rows']);
  }
  return result;
}
