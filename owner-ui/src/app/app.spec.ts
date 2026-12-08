import { TestBed } from '@angular/core/testing';
import type { UrlTree } from '@angular/router';
import { Router, provideRouter } from '@angular/router';
import { App } from './app';
import { signedIn } from './app.routes';
import { Browser } from './core/browser';
import { OwnerApi } from './core/owner-api.service';
import { SessionStore } from './core/session.store';
import { FakeBrowser } from './testing/fake-browser';

describe('App shell', () => {
  let signOut: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    signOut = vi.fn().mockResolvedValue(undefined);
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideRouter([]),
        { provide: Browser, useValue: new FakeBrowser() },
        { provide: OwnerApi, useValue: { signOut } },
      ],
    }).compileComponents();
  });

  async function render(): Promise<HTMLElement> {
    const f = TestBed.createComponent(App);
    await f.whenStable();
    return f.nativeElement as HTMLElement;
  }

  it('renders the owner title and says nobody is signed in', async () => {
    const el = await render();
    expect(el.querySelector('h1')?.textContent).toContain('good_bot · Owner');
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Not signed in');
    expect(el.querySelector('nav')).toBeNull();
  });

  it('shows the owner, the navigation, and signs out', async () => {
    TestBed.inject(SessionStore).set({
      token: 't',
      owner: 'me@x.io',
      expiresAt: Date.now() / 1000 + 60,
    });
    const nav = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const el = await render();
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Signed in as me@x.io');
    const labels = Array.from(el.querySelectorAll('nav li > a, nav li > span')).map((n) =>
      n.textContent.trim(),
    );
    expect(labels).toEqual([
      'Accounts',
      'Dot connections',
      'Courier',
      'Approvals',
      'Memory',
      'Audit',
      'Control',
    ]);
    expect(el.querySelector('nav a')?.getAttribute('href')).toBe('/accounts');
    el.querySelector<HTMLButtonElement>('header button')!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(signOut).toHaveBeenCalled();
    expect(nav).toHaveBeenCalledWith('/sign-in');
  });

  it('guards pages behind a session', () => {
    const guard = () => TestBed.runInInjectionContext(() => signedIn({} as never, {} as never));
    expect(TestBed.inject(Router).serializeUrl(guard() as UrlTree)).toBe('/sign-in');
    TestBed.inject(SessionStore).set({ token: 't', owner: 'o', expiresAt: Date.now() / 1000 + 60 });
    expect(guard()).toBe(true);
  });
});
