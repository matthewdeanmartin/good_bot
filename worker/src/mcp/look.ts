import { z } from 'zod';
import { UpstreamError, mastodonRead } from '../mastodon/client';
import { parseInstance } from '../mastodon/instance';
import { credentials, listAccounts } from '../owner/accounts';
import { readOwnerConfig } from '../owner/config';
import type { Deps } from '../owner/routes';
import { array, fenced, object, packet, Refusal, size, visible } from './format';
import type { Row } from './format';
import { cursor, saveRef, loadRef } from './refs';

const via = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
  .optional();
const ref = z.string().regex(/^r_[A-Za-z0-9_-]{16}$/);
const handle = /^@?[a-zA-Z0-9_]+(?:@[a-zA-Z0-9.-]+(?::[0-9]{1,5})?)?$/;
const schemas = {
  accounts: z.strictObject({}),
  read: z.strictObject({
    source: z.string().min(1).max(100),
    via,
    cursor: z
      .string()
      .regex(/^\d{1,40}\.[A-Za-z0-9_-]{43}$/)
      .optional(),
  }),
  thread: z.strictObject({ ref, via }),
  who: z.strictObject({ ref_or_handle: z.string().min(1).max(260), via }),
  search: z.strictObject({
    q: z.string().trim().min(1).max(160),
    kind: z.enum(['accounts', 'statuses', 'hashtags']).optional(),
    via,
  }),
};
type Name = keyof typeof schemas;
const descriptions: Record<Name, string> = {
  accounts: 'List owned accounts and labels.',
  read: 'Read home, bookmarks, local, tag:<tag>, list:<name> or account:<ref>. Use via for an account label.',
  thread: 'Read a conversation using an account-scoped status ref.',
  who: 'Look up an account ref or handle and its relationships.',
  search: 'Search the selected instance for accounts, hashtags and indexed statuses.',
};
export const catalogue = Object.entries(schemas).map(([name, schema]) => ({
  name,
  description: descriptions[name as Name],
  inputSchema: { ...z.toJSONSchema(schema), type: 'object' as const },
  annotations: { readOnlyHint: true },
}));
function remoteId(v: unknown): string {
  if (typeof v !== 'string' || !/^\d{1,40}$/.test(v)) throw new Refusal('instance_unavailable');
  return v;
}

export async function look(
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
  const args: Record<string, string | undefined> = parsed.data;
  const accounts = await listAccounts(env.DB, owner);
  const rows: Row[] = [];
  let truncated = false;
  let next: string | undefined;
  const add = (row: Row, prepend = false) => {
    if (!rows.length && size(packet([row], true, next)) > 3900 && 'cw' in row) {
      row = {
        via: row['via'],
        instance: row['instance'],
        ref: row['ref'],
        cw: row['cw'],
        visibility: row['visibility'],
        omitted: 'row_too_large',
      };
      truncated = true;
    }
    if (size(packet([...rows, row], true, next)) > 3900) {
      truncated = true;
      return false;
    }
    if (prepend) rows.unshift(row);
    else rows.push(row);
    return true;
  };
  if (name === 'accounts') {
    for (const a of accounts)
      if (
        !add({
          via: a.label,
          instance: a.instance,
          purpose: fenced(a.purpose, 120),
          capabilities: a.capabilities,
          health: a.health,
          status: a.status,
        })
      )
        break;
    return packet(rows, truncated);
  }
  const source = args['source'] ?? '';
  const who = args['ref_or_handle'] ?? '';
  const refKey =
    args['ref'] ??
    (source.startsWith('account:') ? source.slice(8) : ref.safeParse(who).success ? who : '');

  const bound = refKey
    ? await loadRef(env.DB, owner, refKey, name === 'thread' ? 'status' : 'account')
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
  const key = env.TOKEN_MASTER_KEY ?? '';
  async function reader(a: (typeof accounts)[number]) {
    const instance = parseInstance(a.instance, allowHttpLoopback);
    const creds = await credentials(env.DB, masterKey, owner, a.id);
    const required =
      name === 'who'
        ? ['read:accounts', 'read:follows']
        : name === 'search'
          ? ['read:search']
          : source === 'bookmarks'
            ? ['read:bookmarks']
            : source.startsWith('list:')
              ? ['read:lists', 'read:statuses']
              : ['read:statuses'];
    if (!instance || !creds || !required.every((scope) => a.scopes_granted?.includes(scope)))
      throw new Refusal('insufficient_scope');
    return (
      path: string,
      params: Record<string, string> = {},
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
  const get = await reader(account);
  const reference = (kind: string, id: unknown) =>
    saveRef(env.DB, owner, account.id, account.instance, kind, remoteId(id));
  const sourceLabel = { via: account.label, instance: account.instance };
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
  async function status(raw: unknown, nested = false): Promise<Row> {
    const s = object(raw),
      author = object(s['account']);
    const visibility = s['visibility'];
    if (!['public', 'unlisted', 'private', 'direct'].some((v) => v === visibility))
      throw new Refusal('instance_unavailable');
    return {
      ...sourceLabel,
      ref: await reference('status', s['id']),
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
            text: fenced(s['content'], nested ? 80 : 240),
            ...(!nested && s['reblog'] ? { boost: await status(s['reblog'], true) } : {}),
            ...(!nested && object(s['quote'])['quoted_status']
              ? { quote: await status(object(s['quote'])['quoted_status'], true) }
              : {}),
            alt: array(s['media_attachments'])
              .slice(0, 2)
              .map((v) => fenced(object(v)['description'], 60)),
            poll: array(object(s['poll'])['options'])
              .slice(0, 3)
              .map((v) => fenced(object(v)['title'], 40)),
          }),
    };
  }
  if (name === 'read') {
    const scope = [owner, account.id, account.instance, grant, source];
    const params: Record<string, string> = { limit: source === 'bookmarks' ? '1' : '10' };
    if (args['cursor']) {
      const [id = '', sig = ''] = args['cursor'].split('.');
      await cursor(key, scope, id, sig);
      params['max_id'] = id;
    }
    let path: string;
    if (source === 'home') path = '/api/v1/timelines/home';
    else if (source === 'bookmarks') path = '/api/v1/bookmarks';
    else if (source === 'local') {
      path = '/api/v1/timelines/public';
      params['local'] = 'true';
    } else if (/^tag:[\p{L}\p{N}_]+$/u.test(source))
      path = '/api/v1/timelines/tag/' + encodeURIComponent(source.slice(4));
    else if (source.startsWith('account:') && bound)
      path = '/api/v1/accounts/' + bound.remote_id + '/statuses';
    else if (source.startsWith('list:') && source.length > 5) {
      const list = array(await get('/api/v1/lists')).find(
        (v) => object(v)['title'] === source.slice(5),
      );
      if (!list) throw new Refusal('not_found');
      path = '/api/v1/timelines/list/' + remoteId(object(list)['id']);
    } else throw new Refusal('invalid_arguments');
    // Bookmark pagination uses bookmark IDs, which differ from status IDs.
    // Extract only the decimal max_id and rebuild all requests at the pinned origin.
    let bookmarkId = '';
    const page = array(
        await get(path, params, (headers) => {
          const target = /<([^>]+)>;\s*rel="next"/i.exec(headers.get('Link') ?? '')?.[1];
          if (target && URL.canParse(target)) {
            const id = new URL(target).searchParams.get('max_id') ?? '';
            if (/^\d{1,40}$/.test(id)) bookmarkId = id;
          }
        }),
      ),
      seen = new Set<string>();
    let last = '';
    for (const v of page.slice(0, 10)) {
      const id = remoteId(object(v)['id']);
      if (seen.has(id)) continue;
      seen.add(id);
      if (!add(await status(v))) break;
      last = id;
    }
    if (source === 'bookmarks') last = bookmarkId;
    if (last && (page.length >= Number(params['limit']) || rows.length < seen.size))
      next = await cursor(key, scope, last);
  } else if (name === 'thread' && bound) {
    const path = '/api/v1/statuses/' + bound.remote_id;
    const root = await get(path),
      context = object(await get(path + '/context'));
    const ancestors = array(context['ancestors']),
      descendants = array(context['descendants']);
    truncated = ancestors.length > 3 || descendants.length > 6;
    add(await status(root));
    for (const v of ancestors.slice(-3).reverse()) {
      if (!add(await status(v), true)) break;
    }
    for (const v of descendants.slice(0, 6)) if (!add(await status(v))) break;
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
    const kind = args['kind'];
    const result = object(
      await get('/api/v2/search', {
        q: args['q'] ?? '',
        limit: '10',
        resolve: 'false',
        ...(kind ? { type: kind } : {}),
      }),
    );
    for (const group of ['accounts', 'statuses', 'hashtags']) {
      if (kind && kind !== group) continue;
      for (const v of array(result[group]).slice(0, 10)) {
        if (
          rows.length >= 10 ||
          !add(
            group === 'accounts'
              ? await profile(v)
              : group === 'statuses'
                ? await status(v)
                : { ...sourceLabel, tag: fenced(object(v)['name'], 80) },
          )
        ) {
          truncated = true;
          break;
        }
      }
    }
  }
  return packet(rows, truncated, next);
}
