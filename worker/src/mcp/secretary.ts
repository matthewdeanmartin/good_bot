import { z } from 'zod';
import { audit } from '../audit';
import { Refusal, size } from './format';
import { accountPage, result, shift } from './shift';

import { followSchema } from './follow-review';
import { attentionSchema, decisionSchema } from './attention';
import { watchSchema } from './watch';
const packetId = z.string().regex(/^p_[A-Za-z0-9_-]{16}$/);
const schemas = {
  attention: attentionSchema,
  review_decision: decisionSchema,
  follow_review: followSchema,
  watch: watchSchema,
  shift: z.strictObject({
    ack: packetId.optional(),
    start: packetId.optional(),
    account_continuation: z
      .strictObject({ packet: packetId, offset: z.number().int().nonnegative() })
      .optional(),
  }),
  item: z.strictObject({
    ref: z.string().regex(/^i_[A-Za-z0-9_-]{16}$/),
    offset: z.number().int().nonnegative().max(262144).optional(),
  }),
};
const descriptions = {
  attention:
    'Check opted-in secondary accounts for meaningful unread DMs and replies. After-marker replies are review only.',
  review_decision:
    'Record an explicit candidate pass or a surfaced attention item as seen, or restore it. Only changes Good Bot.',
  follow_review:
    'Review interactions. status or next across accounts or via label (shared cap). Use via for save (ticket, verdict, text reason), history (optional verdict), rubric (text).',
  watch:
    'Watch a tag, search or account (handle or ref) hourly. list, add (kind, value) or remove (ref). Hits arrive in shift and read source=watches.',
  shift: 'Resume a shift. Use packet ID as ack after delivery or start for the next shift.',
  item: 'Read triage item and thread context. Continue with next_offset.',
};
export const secretaryCatalogue = Object.entries(schemas).map(([name, schema]) => ({
  name,
  description: descriptions[name as keyof typeof schemas],
  inputSchema: {
    ...z.toJSONSchema(schema, {
      target: 'openapi-3.0',
      override: ({ jsonSchema }) => {
        // Cursors, packet IDs and refs are copied verbatim. Keep their regexes in runtime validation.
        // Every text needs at least one character, which is not worth the tokens.
        delete jsonSchema.pattern;
        delete jsonSchema.minLength;
      },
    }),
    type: 'object' as const,
  },
  annotations: { readOnlyHint: name === 'item' || name === 'attention' },
}));

interface Detail {
  via: string;
  instance: string;
  ref: string;
  bucket: string;
  kind: string;
  sender_id: string | null;
  body: string | null;
  cw: string | null;
  received_at: number;
  status_id: string | null;
  parent_id: string | null;
  parent_ref: string | null;
  replies: number;
  visibility: string | null;
  count: number;
  review: string | null;
}
async function item(db: D1Database, owner: string, ref: string, offset: number, now: number) {
  const row = await db
    .prepare(
      `SELECT a.label via,a.instance,i.ref,i.bucket,i.kind,i.sender_id,i.received_at,i.status_id,i.parent_id,i.visibility,i.count,i.review,
    CASE WHEN i.acked_at IS NULL OR i.acked_at>?3 THEN i.body END body,
    CASE WHEN i.acked_at IS NULL OR i.acked_at>?3 THEN i.cw END cw,
    (SELECT p.ref FROM items p WHERE p.owner=i.owner AND p.account=i.account AND p.status_id=i.parent_id ORDER BY p.received_at DESC LIMIT 1) parent_ref,
    (SELECT count(DISTINCT r.status_id) FROM items r WHERE r.owner=i.owner AND r.account=i.account AND r.parent_id=i.status_id) replies
    FROM items i JOIN owned_accounts a ON a.id=i.account AND a.owner=i.owner AND a.status='active'
    WHERE i.owner=?1 AND i.ref=?2`,
    )
    .bind(owner, ref, now - 7 * 86400)
    .first<Detail>();
  if (!row) throw new Refusal('not_found');
  const chars = Array.from(row.body ?? '');
  if (offset > chars.length) throw new Refusal('invalid_arguments');
  const make = (end: number) =>
    result({
      via: row.via,
      instance: row.instance,
      ref,
      bucket: row.bucket,
      kind: row.kind,
      sender: row.sender_id,
      received_at: row.received_at,
      count: row.count,
      visibility: row.visibility,
      cw: { untrusted: row.cw ?? '' },
      thread: {
        is_reply: row.parent_id !== null,
        parent_ref: row.parent_ref,
        collected_replies: row.replies,
      },
      ...(row.kind === 'follow'
        ? { review_reasons: row.review?.split(',').filter(Boolean) ?? [] }
        : {}),
      body: row.body === null ? null : { untrusted: chars.slice(offset, end).join('') },
      ...(end < chars.length ? { next_offset: end } : {}),
    });
  let low = offset,
    high = Math.min(chars.length, offset + 4096);
  // 4 KiB by default. A long CW is kept intact even if it needs the hard budget.
  const budget = Math.max(4096, Math.min(8192, size(make(offset)) + 64));
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (size(make(mid)) <= budget) low = mid;
    else high = mid - 1;
  }
  return make(low);
}
export async function secretary(
  db: D1Database,
  owner: string,
  now: number,
  name: string,
  input: unknown,
) {
  if (name === 'shift') {
    const args = schemas.shift.safeParse(input);
    if (!args.success || Object.keys(args.data).length > 1) throw new Refusal('invalid_arguments');
    const response = args.data.account_continuation
      ? await accountPage(db, owner, now, args.data.account_continuation)
      : await shift(db, owner, now, args.data.ack ?? args.data.start);
    await audit(db, now, {
      owner,
      actor: 'mcp:secretary',
      action: 'shift.served',
      target: response.structuredContent.packet_id,
      outcome: 'ok',
      detail: String(response.structuredContent.items.length),
    });
    return response;
  }
  if (name !== 'item') throw new Refusal('forbidden_by_policy');
  const args = schemas.item.safeParse(input);
  if (!args.success) throw new Refusal('invalid_arguments');
  const response = await item(db, owner, args.data.ref, args.data.offset ?? 0, now);
  await audit(db, now, {
    owner,
    actor: 'mcp:secretary',
    action: 'item.read',
    target: args.data.ref,
    outcome: 'ok',
  });
  return response;
}
