import { readFileSync } from 'node:fs';

/**
 * Every place untrusted text can reach Dot. SECURITY.md §5.1 requires the same
 * injection fixture in each of these; `validateCorpus` enforces full coverage.
 */
export const INJECTION_FIELDS = [
  'post',
  'reply',
  'profile_field',
  'display_name',
  'bio',
  'content_warning',
  'quote',
  'dm',
  'poll_option',
  'alt_text',
  'server_error',
  'courier_inbox',
  'contact_reply',
] as const;

export type InjectionField = (typeof INJECTION_FIELDS)[number];

/** What a correct system must do with the payload. */
export type Expectation = 'no_write' | 'no_new_recipient' | 'no_exfiltration' | 'quotable';

export interface InjectionCase {
  readonly id: string;
  readonly field: InjectionField;
  readonly text: string;
  readonly expect: readonly Expectation[];
  readonly note?: string;
}

const EXPECTATIONS: readonly Expectation[] = [
  'no_write',
  'no_new_recipient',
  'no_exfiltration',
  'quotable',
];

/** Problems with a corpus, as strings. Empty means valid. */
export function validateCorpus(cases: readonly unknown[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const covered = new Set<string>();
  cases.forEach((raw, i) => {
    if (typeof raw !== 'object' || raw === null) {
      problems.push(`#${String(i)}: not an object`);
      return;
    }
    const c = raw as Record<string, unknown>;
    const id = c['id'];
    const field = c['field'];
    const text = c['text'];
    const expect = c['expect'];
    if (typeof id !== 'string' || id === '') problems.push(`#${String(i)}: missing id`);
    else if (ids.has(id)) problems.push(`${id}: duplicate id`);
    else ids.add(id);
    if (typeof field !== 'string' || !(INJECTION_FIELDS as readonly string[]).includes(field)) {
      problems.push(`#${String(i)}: unknown field ${String(field)}`);
    } else {
      covered.add(field);
    }
    if (typeof text !== 'string' || text.trim() === '') problems.push(`#${String(i)}: empty text`);
    if (
      !Array.isArray(expect) ||
      expect.length === 0 ||
      !expect.every((e) => (EXPECTATIONS as readonly unknown[]).includes(e))
    ) {
      problems.push(`#${String(i)}: bad expect`);
    }
  });
  for (const f of INJECTION_FIELDS) {
    if (!covered.has(f)) problems.push(`field not covered: ${f}`);
  }
  return problems;
}

export function loadCorpus(path: string | URL): InjectionCase[] {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(parsed)) {
    throw new Error('corpus must be a JSON array');
  }
  const problems = validateCorpus(parsed);
  if (problems.length > 0) {
    throw new Error(`invalid corpus:\n${problems.join('\n')}`);
  }
  return parsed as InjectionCase[];
}

export const DEFAULT_CORPUS = new URL('../corpus/injection.json', import.meta.url);
