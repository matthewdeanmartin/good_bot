/**
 * Minimal strict body validation: known fields only, typed, bounded.
 * Unknown fields are rejected (SECURITY.md §5.4: reject unexpected arguments).
 */
export type Field<T> = (value: unknown) => { ok: true; value: T } | { ok: false };

export type Spec = Record<string, { field: Field<unknown>; required: boolean }>;

export type Parsed<S extends Spec> = {
  [K in keyof S]?: S[K]['field'] extends Field<infer T> ? T : never;
};

export function parseBody<S extends Spec>(
  spec: S,
  body: unknown,
): { ok: true; value: Parsed<S> } | { ok: false; error: string } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, error: 'body_not_object' };
  }
  const input = body as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(spec, key)) return { ok: false, error: `unknown_field:${key}` };
  }
  const out: Record<string, unknown> = {};
  for (const [key, { field, required }] of Object.entries(spec)) {
    if (!Object.hasOwn(input, key)) {
      if (required) return { ok: false, error: `missing_field:${key}` };
      continue;
    }
    const r = field(input[key]);
    if (!r.ok) return { ok: false, error: `invalid_field:${key}` };
    out[key] = r.value;
  }
  return { ok: true, value: out as Parsed<S> };
}

export const text =
  (min: number, max: number, pattern?: RegExp): Field<string> =>
  (v) =>
    typeof v === 'string' &&
    v.length >= min &&
    v.length <= max &&
    (pattern === undefined || pattern.test(v))
      ? { ok: true, value: v }
      : { ok: false };

export const bool: Field<boolean> = (v) =>
  typeof v === 'boolean' ? { ok: true, value: v } : { ok: false };

export const listOf =
  <T>(item: (v: unknown) => v is T, max: number): Field<T[]> =>
  (v) =>
    Array.isArray(v) && v.length <= max && v.every(item) && new Set(v).size === v.length
      ? { ok: true, value: v }
      : { ok: false };
