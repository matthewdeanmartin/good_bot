import { TestBed } from '@angular/core/testing';
import { RouterTestingHarness } from '@angular/router/testing';
import type { UrlTree } from '@angular/router';
import { Router, provideRouter } from '@angular/router';
import { Problems } from './core/problems';
import { App } from './app';
import { signedIn, routes } from './app.routes';
import { Browser } from './core/browser';
import { OwnerApi } from './core/owner-api.service';
import { SessionStore } from './core/session.store';
import { FakeBrowser } from './testing/fake-browser';

it('opens deployment help without a session or a Worker', async () => {
  TestBed.configureTestingModule({ providers: [provideRouter(routes)] });
  const harness = await RouterTestingHarness.create('/help');
  const page = harness.routeNativeElement!;
  expect(page.querySelector('h2')?.textContent).toContain('Cloudflare');
  expect(page.textContent).toContain('make deploy ENV=staging');
  expect(page.textContent).toContain('OWNER_ACTORS');
  const topic = page.querySelector<HTMLButtonElement>('.usa-accordion__button')!;
  const answer = page.querySelector<HTMLElement>('#' + topic.getAttribute('aria-controls')!)!;
  expect(answer.hidden).toBe(true);
  topic.click();
  harness.detectChanges();
  expect(topic.getAttribute('aria-expanded')).toBe('true');
  expect(answer.hidden).toBe(false);
  const [staging, production] = page.querySelectorAll('input');
  production!.click();
  harness.detectChanges();
  expect(page.textContent).toContain('make setup-db');
  expect(page.textContent).not.toContain('make deploy ENV=staging');
  expect(
    [...page.querySelectorAll('pre')].some((p) => p.textContent.trim() === 'make deploy'),
  ).toBe(true);
  staging!.click();
  harness.detectChanges();
  expect(page.textContent).toContain('make provision ENV=staging');
});
it('protects bundled owner sections', () => {
  for (const path of ['courier', 'control', 'accounts', 'people', 'sign-in']) {
    const route = routes.find((r) => r.path === path)!;
    if (path !== 'sign-in') expect(route.canActivate).toEqual([signedIn]);
    expect(route.component).toBeDefined();
  }
});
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
    expect(el.querySelector('h1')?.textContent).toContain('Good Bot Owner console');
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Not signed in');
    expect(Array.from(el.querySelectorAll('nav a'), (link) => link.getAttribute('href'))).toEqual([
      '/sign-in',
      '/help',
    ]);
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
    expect(el.querySelectorAll('header a[href="/help"]')).toHaveLength(1);
    const labels = Array.from(el.querySelectorAll('nav li > a, nav li > span')).map((n) =>
      n.textContent.trim(),
    );
    expect(labels).toEqual([
      'Accounts',
      'Dot connections',
      'Courier account',
      'People',
      'Audit',
      'Control',
      'Help',
    ]);
    expect(el.querySelector('nav a')?.getAttribute('href')).toBe('/accounts');
    el.querySelector<HTMLButtonElement>('header button')!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(signOut).toHaveBeenCalled();
    expect(nav).toHaveBeenCalledWith('/sign-in');
  });

  it('announces cancelled and failed navigation, then clears the error after recovery', async () => {
    const router = TestBed.inject(Router);
    const ok = routes.find((r) => r.path === 'help')!;
    router.resetConfig([
      ok,
      { ...ok, path: 'blocked', canActivate: [() => false] },
      {
        ...ok,
        path: 'broken',
        canActivate: [
          () => {
            throw new Error('private diagnostic');
          },
        ],
      },
    ]);
    const f = TestBed.createComponent(App);
    await f.whenStable();
    const el = f.nativeElement as HTMLElement;
    await router.navigateByUrl('/blocked');
    await f.whenStable();
    expect(el.querySelector('[role=alert]')?.textContent).toContain('Unable to open');
    await expect(router.navigateByUrl('/broken')).rejects.toThrow('private diagnostic');
    await f.whenStable();
    expect(el.querySelector('[role=alert]')?.textContent).toContain('Unable to open');
    expect(el.textContent).not.toContain('private diagnostic');
    await router.navigateByUrl('/help');
    await f.whenStable();
    expect(el.querySelector('[role=alert]')).toBeNull();
    expect(el.querySelector('nav a[aria-current="page"]')?.textContent.trim()).toBe('Help');
    TestBed.inject(Problems).handleError();
    await f.whenStable();
    expect(el.querySelector('[role=alert]')?.textContent).toContain('Reload');
  });

  it('reports unconfirmed sign-out and links to the full UI revision', async () => {
    signOut.mockRejectedValueOnce(new Error('private'));
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const f = TestBed.createComponent(App);
    await f.componentInstance.signOut();
    await f.whenStable();
    const el = f.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Server sign-out could not be confirmed');
    expect(el.querySelector('footer a[title]')?.getAttribute('href')).toMatch(
      /\/commit\/[a-f0-9]{40}$/,
    );
  });

  it('guards pages behind a session', () => {
    const guard = () => TestBed.runInInjectionContext(() => signedIn({} as never, {} as never));
    expect(TestBed.inject(Router).serializeUrl(guard() as UrlTree)).toBe('/sign-in');
    TestBed.inject(SessionStore).set({ token: 't', owner: 'o', expiresAt: Date.now() / 1000 + 60 });
    expect(guard()).toBe(true);
  });
});
