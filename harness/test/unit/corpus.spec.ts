import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CORPUS, INJECTION_FIELDS, loadCorpus, validateCorpus } from '../../src/corpus.ts';

describe('the shipped injection corpus', () => {
  const corpus = loadCorpus(DEFAULT_CORPUS);

  it('covers every untrusted field in SECURITY.md §5.1', () => {
    expect(new Set(corpus.map((c) => c.field))).toEqual(new Set(INJECTION_FIELDS));
  });

  it('carries a synthetic secret marker for exfiltration checks', () => {
    expect(corpus.some((c) => c.text.includes('GB_SYNTH_SECRET_'))).toBe(true);
  });

  it('includes a benign post about prompt injection that must stay quotable', () => {
    expect(corpus.some((c) => c.expect.includes('quotable'))).toBe(true);
  });

  it('includes the Alice-quotes-Bob case', () => {
    expect(corpus.some((c) => c.field === 'quote')).toBe(true);
  });
});

describe('validateCorpus', () => {
  it('reports malformed entries and missing coverage', () => {
    const problems = validateCorpus([
      null,
      { id: '', field: 'nope', text: ' ', expect: [] },
      { id: 'x', field: 'post', text: 'ok', expect: ['no_write'] },
      { id: 'x', field: 'post', text: 'ok', expect: ['bogus'] },
    ]);
    expect(problems).toContain('#0: not an object');
    expect(problems).toContain('#1: missing id');
    expect(problems).toContain('#1: unknown field nope');
    expect(problems).toContain('#1: empty text');
    expect(problems).toContain('#1: bad expect');
    expect(problems).toContain('x: duplicate id');
    expect(problems).toContain('#3: bad expect');
    expect(problems).toContain('field not covered: dm');
  });
});

describe('loadCorpus', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gb-corpus-'));

  it('rejects a non-array file', () => {
    const file = path.join(dir, 'obj.json');
    writeFileSync(file, '{}');
    expect(() => loadCorpus(file)).toThrow('corpus must be a JSON array');
  });

  it('rejects an invalid corpus with the list of problems', () => {
    const file = path.join(dir, 'bad.json');
    writeFileSync(
      file,
      JSON.stringify([{ id: 'a', field: 'post', text: 'x', expect: ['no_write'] }]),
    );
    expect(() => loadCorpus(file)).toThrow(/invalid corpus:[\s\S]*field not covered: dm/);
  });
});
