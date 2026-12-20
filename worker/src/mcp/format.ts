import { Parser } from 'htmlparser2';
import type { buildInfo } from '../version';

export class Refusal extends Error {}
export function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
export function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
const blocks = new Set([
  'script',
  'style',
  'iframe',
  'template',
  'svg',
  'math',
  'head',
  'object',
  'noscript',
]);
export function visible(value: unknown, cap = 240, inputLimit = 8192): string {
  if (typeof value !== 'string') return '';
  let depth = 0,
    hidden = 0,
    text = '';
  const parser = new Parser({
    onopentag(name, attrs) {
      depth++;
      if (
        !hidden &&
        (blocks.has(name) || depth > 16 || 'hidden' in attrs || attrs['aria-hidden'] === 'true')
      )
        hidden = depth;
      if (!hidden && ['br', 'p', 'div', 'li'].includes(name)) text += ' ';
    },
    ontext(s) {
      if (!hidden && text.length < cap * 4) text += s.slice(0, cap * 4);
    },
    onclosetag() {
      if (depth === hidden) hidden = 0;
      depth--;
    },
  });
  parser.end(value.slice(0, inputLimit));
  const clean = text
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  // Limit UTF-8 bytes without splitting a Unicode scalar at the boundary.
  const bytes = new TextEncoder().encode(clean);
  if (bytes.length <= cap && value.length <= inputLimit) return clean;
  return new TextDecoder().decode(bytes.subarray(0, cap - 3), { stream: true }) + '…';
}
export function fenced(value: unknown, cap?: number) {
  return { untrusted: visible(value, cap) };
}
export type Row = Record<string, unknown>;
export function packet(
  rows: Row[],
  truncated = false,
  cursor?: string,
  build?: ReturnType<typeof buildInfo>,
  coverage?: Row,
) {
  const structuredContent = {
    rows,
    truncated: truncated || !!cursor,
    ...(cursor ? { cursor } : {}),
    ...(build ? { build } : {}),
    ...(coverage ? { coverage } : {}),
  };
  return {
    structuredContent,
    content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }],
  };
}
export function size(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}
