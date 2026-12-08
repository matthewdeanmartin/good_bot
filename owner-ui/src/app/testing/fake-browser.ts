import type { Browser } from '../core/browser';

/** In-memory Storage, so tests never touch the real localStorage. */
export class MemoryStorage implements Storage {
  private readonly items = new Map<string, string>();
  get length(): number {
    return this.items.size;
  }
  clear(): void {
    this.items.clear();
  }
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
}

/**
 * A Browser that records navigation instead of leaving the page. Structural
 * (not a subclass), so it can be built outside an injection context.
 */
export class FakeBrowser implements Pick<
  Browser,
  'local' | 'session' | 'origin' | 'search' | 'navigate'
> {
  readonly local = new MemoryStorage();
  readonly session = new MemoryStorage();
  readonly navigations: string[] = [];
  query = '';

  origin(): string {
    return 'http://127.0.0.1:4280';
  }

  search(): string {
    return this.query;
  }

  navigate(url: string): void {
    this.navigations.push(url);
  }
}
