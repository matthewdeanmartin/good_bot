import { describe, expect, it } from 'vitest';

describe('the entry module', () => {
  it('exports only the default handler', async () => {
    // workerd treats every named export of the entry module as an entrypoint and
    // refuses to start if one is not a handler. Unit tests that import the app
    // directly cannot see that failure, so this guards it.
    const entry = await import('../src/index');
    expect(Object.keys(entry)).toEqual(['default']);
  });
});
