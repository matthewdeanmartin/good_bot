import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Browser } from '../core/browser';
import { MastodonOAuth, OAuthError } from '../core/mastodon-oauth.service';
import type { Account } from '../core/owner-api.service';
import { ApiError, OwnerApi } from '../core/owner-api.service';
import { FakeBrowser } from '../testing/fake-browser';
import { ControlPage, CourierPage } from './courier';
import { AccountsPage } from './accounts';
import { AuditPage } from './audit';
import { ConnectionsPage } from './connections';
import { SessionStore } from '../core/session.store';
import { CallbackPage } from './callback';
import { SignInPage } from './sign-in';

const account = (over: Partial<Account> = {}): Account => ({
  id: 'a1',
  label: 'me',
  handle: 'me@x.io',
  instance: 'x.io',
  purpose: '',
  capabilities: [],
  scopes_granted: null,
  approver: false,
  courier_ok: false,
  secondary_attention: false,
  discovery: false,
  status: 'active',
  health: 'ok',
  created_at: 1,
  last_verified_at: null,
  ...over,
});

let oauth: Record<string, ReturnType<typeof vi.fn>>;
let api: Record<string, ReturnType<typeof vi.fn>>;
let browser: FakeBrowser;
let navigate: ReturnType<typeof vi.fn>;

beforeEach(() => {
  oauth = { beginSignIn: vi.fn(), beginConnect: vi.fn(), complete: vi.fn(), revoke: vi.fn() };
  api = {
    createSession: vi.fn(),
    connectAccount: vi.fn(),
    listAccounts: vi
      .fn()
      .mockResolvedValue([account(), account({ id: 'a2', label: 'old', status: 'revoked' })]),
    updateAccount: vi.fn(),
    verifyAccount: vi.fn(),
    revokeAccount: vi.fn(),
    purgeAccount: vi.fn(),
  };
  browser = new FakeBrowser();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: MastodonOAuth, useValue: oauth },
      { provide: OwnerApi, useValue: api },
      { provide: Browser, useValue: browser },
    ],
  });
  navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
});

const text = (el: HTMLElement) => el.textContent.replace(/\s+/g, ' ').trim();

it('reviews pinned actors, controls pause and starts courier OAuth', async () => {
  const state = {
    paused: true,
    ready: false,
    pins: 'hash',
    contacts: [
      {
        key: '1',
        handle: 'me@example.org',
        uri: 'https://example.org/users/me',
        self: true,
        approver: true,
      },
    ],
  };
  const command = vi.fn().mockResolvedValue(state);
  api['courier'] = command;
  oauth['beginCourier'] = vi.fn().mockRejectedValue(new Error());
  const f = TestBed.createComponent(CourierPage);
  await f.whenStable();
  const el = f.nativeElement as HTMLElement;
  const click = async (label: string) => {
    Array.from(el.querySelectorAll('button'))
      .find((b) => b.textContent.includes(label))!
      .click();
    await f.whenStable();
  };
  expect(text(el)).toContain('me@example.org');
  el.querySelector('select')!.value = '1';
  await click('Confirm');
  expect(command).toHaveBeenCalledWith({ pins: 'hash', primary: '1' });
  const control = TestBed.createComponent(ControlPage);
  await control.whenStable();
  command.mockResolvedValueOnce({ ...state, paused: false });
  const actions = control.nativeElement as HTMLElement;
  actions.querySelector('button')!.click();
  await control.whenStable();
  expect(command).toHaveBeenCalledWith({ paused: false });
  actions.querySelector('button')!.click();
  await control.whenStable();
  expect(command).toHaveBeenCalledWith({ paused: true });
  expect(text(el)).not.toContain('Pause all agent activity');
  await click('Connect bot');
  expect(text(el)).toContain('Could not start');
  command.mockRejectedValue(new Error());
  await click('Check again');
  expect(text(el)).toContain('Could not verify');
});
describe('Audit', () => {
  it('displays activities and refreshes after an error', async () => {
    api['audit'] = vi
      .fn()
      .mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce([
        {
          id: 1,
          at: 1000,
          actor: 'mcp:secretary',
          action: 'shift.served',
          target: 'packet',
          outcome: 'ok',
          detail: '3',
        },
      ])
      .mockResolvedValue([]);
    const f = TestBed.createComponent(AuditPage);
    await f.whenStable();
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('[role=alert]')).toBeTruthy();
    el.querySelector('button')!.click();
    await f.whenStable();
    expect(text(el)).toContain('shift.served');
    expect(text(el)).toContain('3 items');
    el.querySelector('button')!.click();
    await f.whenStable();
    expect(text(el)).toContain('No recent activity');
  });
});
describe('Dot connections', () => {
  it('resumes consent after sign-in and redirects only after approval', async () => {
    browser.query =
      '?resource=https%3A%2F%2Fbot.example%2Fmcp%2Flook&redirect_uri=https%3A%2F%2Fdot.example';
    const f = TestBed.createComponent(ConnectionsPage);
    await f.whenStable();
    expect(browser.session.getItem('pending_mcp')).toBe(browser.query.slice(1));
    expect(navigate).toHaveBeenCalledWith('/sign-in');
    api['consent'] = vi.fn().mockResolvedValue({ redirect: 'https://dot.example/?code=one' });
    TestBed.inject(SessionStore).set({ token: 's', owner: 'owner', expiresAt: 2e9 });
    const consent = TestBed.createComponent(ConnectionsPage);
    await consent.whenStable();
    expect(browser.navigations).toEqual([]);
    (consent.nativeElement as HTMLElement).querySelector('button')!.click();
    await consent.whenStable();
    expect(api['consent']).toHaveBeenCalledWith(browser.query.slice(1));
    expect(browser.navigations).toEqual(['https://dot.example/?code=one']);
    await consent.componentInstance.cancel();
    expect(navigate).toHaveBeenCalledWith('/accounts');
    api['consent'].mockRejectedValue(new Error());
    await consent.componentInstance.approve();
    expect(consent.componentInstance.error()).toContain('Authorization failed');
  });
  it('lists grants, revokes a selected grant and reports failures', async () => {
    TestBed.inject(SessionStore).set({ token: 's', owner: 'owner', expiresAt: 2e9 });
    api['grants'] = vi
      .fn()
      .mockResolvedValueOnce([
        { id: 'g', audience: 'https://bot/mcp/look', calls: 2, created_at: 1 },
      ])
      .mockResolvedValue([]);
    api['revokeGrant'] = vi.fn().mockResolvedValue(undefined);
    const f = TestBed.createComponent(ConnectionsPage);
    await f.whenStable();
    const el = f.nativeElement as HTMLElement;
    expect(el.textContent).toContain('2 requests');
    el.querySelector('button')!.click();
    await f.whenStable();
    expect(api['revokeGrant']).toHaveBeenCalledWith('g');
    expect(el.textContent).toContain('No active connections');
    api['grants'].mockRejectedValue(new Error());
    await f.componentInstance.load();
    expect(f.componentInstance.error()).toContain('Could not load');
    api['revokeGrant'].mockRejectedValue(new Error());
    await f.componentInstance.revoke('g');
    expect(f.componentInstance.error()).toContain('Could not revoke');
  });
});

describe('SignInPage', () => {
  it('starts sign-in for the typed instance', async () => {
    const f = TestBed.createComponent(SignInPage);
    await f.whenStable();
    const el = f.nativeElement as HTMLElement;
    const input = el.querySelector('input')!;
    input.value = 'mastodon.social';
    input.dispatchEvent(new Event('input'));
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await f.whenStable();
    expect(oauth['beginSignIn']).toHaveBeenCalledWith('mastodon.social');
  });

  it('shows why it could not start', async () => {
    oauth['beginSignIn']?.mockRejectedValue(
      new OAuthError('That is not a Mastodon instance host.'),
    );
    const f = TestBed.createComponent(SignInPage);
    await f.componentInstance.submit();
    await f.whenStable();
    expect(text(f.nativeElement as HTMLElement)).toContain('That is not a Mastodon instance host.');
    oauth['beginSignIn']?.mockRejectedValue('weird');
    await f.componentInstance.submit();
    await f.whenStable();
    expect(text(f.nativeElement as HTMLElement)).toContain('Could not reach that instance.');
  });
});

describe('CallbackPage', () => {
  const instance = { host: 'x.io', baseUrl: 'https://x.io' };
  const client = { client_id: 'c', client_secret: 's' };

  it('creates a session, revokes the sign-in token and goes to accounts', async () => {
    browser.query = '?code=1&state=2';
    oauth['complete']?.mockResolvedValue({
      purpose: 'sign-in',
      instance,
      accessToken: 'at',
      client,
    });
    await TestBed.createComponent(CallbackPage).componentInstance.finish();
    expect((oauth['complete']?.mock.calls[0]?.[0] as URLSearchParams).get('code')).toBe('1');
    expect(api['createSession']).toHaveBeenCalledWith('x.io', 'at');
    expect(oauth['revoke']).toHaveBeenCalledWith(instance, client, 'at');
    expect(navigate).toHaveBeenCalledWith('/accounts');
  });

  it('connects an account with the form carried through the redirect', async () => {
    oauth['complete']?.mockResolvedValue({
      purpose: 'connect',
      instance,
      accessToken: 'at',
      client,
      connect: { label: 'proj', purpose: 'p', capabilities: ['lists'] },
    });
    await TestBed.createComponent(CallbackPage).componentInstance.finish();
    expect(api['connectAccount']).toHaveBeenCalledWith({
      instance: 'x.io',
      access_token: 'at',
      label: 'proj',
      purpose: 'p',
      capabilities: ['lists'],
      client_id: 'c',
      client_secret: 's',
    });
  });

  it.each([
    [new ApiError('not_owner', 403), 'not one of the owner accounts'],
    [new ApiError('something_new', 400), 'Error: something_new'],
    [new OAuthError('State mismatch. Start again.'), 'State mismatch'],
    ['weird', 'Unknown error'],
  ])('explains failure %#', async (err, message) => {
    oauth['complete']?.mockRejectedValue(err);
    const f = TestBed.createComponent(CallbackPage);
    await f.componentInstance.finish();
    await f.whenStable();
    expect(text(f.nativeElement as HTMLElement)).toContain(message);
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('AccountsPage', () => {
  async function render() {
    const f = TestBed.createComponent(AccountsPage);
    await f.whenStable();
    await f.componentInstance.load();
    await f.whenStable();
    return f;
  }

  it('lists accounts and hides actions for revoked ones', async () => {
    const f = await render();
    const rows = (f.nativeElement as HTMLElement).querySelectorAll('tbody tr');
    expect(rows).toHaveLength(2);
    expect(text(rows[0] as HTMLElement)).toContain('me@x.io');
    expect(text(rows[0] as HTMLElement)).toContain('read only');
    expect(text(rows[1] as HTMLElement)).not.toContain('Revoke');
  });

  it('shows the empty state', async () => {
    api['listAccounts']?.mockResolvedValue([]);
    const f = await render();
    expect(text(f.nativeElement as HTMLElement)).toContain('No accounts connected yet.');
  });

  it('starts a connect with exactly the ticked capabilities', async () => {
    const f = await render();
    const page = f.componentInstance;
    page.toggle('lists');
    page.toggle('favourites');
    page.toggle('favourites');
    (page as unknown as { form: { setValue: (v: object) => void } }).form.setValue({
      instance: 'x.io',
      label: 'proj',
      purpose: 'project',
    });
    await page.connect();
    expect(oauth['beginConnect']).toHaveBeenCalledWith('x.io', {
      label: 'proj',
      purpose: 'project',
      capabilities: ['lists'],
    });
  });

  it('explains each account permission without changing it', async () => {
    const f = await render();
    const el = f.nativeElement as HTMLElement;
    const buttons = el.querySelectorAll<HTMLButtonElement>(
      'tbody tr:first-child app-permission button',
    );
    const checks = el.querySelectorAll('tbody tr:first-child input');
    expect(buttons).toHaveLength(4);
    for (const [i, text] of [
      'admin sign-in',
      'direct messages',
      'suggest people',
      'unread direct',
    ].entries()) {
      const button = buttons[i]!;
      const tip = el.querySelector<HTMLElement>('#' + button.getAttribute('aria-describedby')!)!;
      expect(checks[i]?.getAttribute('aria-describedby')).toBe(tip.id);
      expect(tip.hidden).toBe(true);
      button.parentElement!.dispatchEvent(new MouseEvent('mouseenter'));
      await f.whenStable();
      expect(tip.hidden).toBe(false);
      button.parentElement!.dispatchEvent(new MouseEvent('mouseleave'));
      await f.whenStable();
      expect(tip.hidden).toBe(true);
      button.focus();
      await f.whenStable();
      expect(tip.hidden).toBe(false);
      expect(tip.textContent).toContain(text);
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await f.whenStable();
      expect(tip.hidden).toBe(true);
      button.click();
      await f.whenStable();
      expect(tip.hidden).toBe(false);
      button.blur();
      await f.whenStable();
      expect(tip.hidden).toBe(true);
    }
    expect(api['updateAccount']).not.toHaveBeenCalled();
  });

  it('explains blocked connections and accepts a read-only account on mstdn.social', async () => {
    const f = await render();
    const el = f.nativeElement as HTMLElement;
    const submit = el.querySelector<HTMLButtonElement>('button[type=submit]')!;
    const hint = el.querySelector('#connect-help')!;
    const fill = async (id: string, value: string) => {
      const input = el.querySelector<HTMLInputElement>(id)!;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await f.whenStable();
    };
    expect(hint.textContent).toContain('instance domain');
    await fill('#c-instance', 'mstdn.social');
    expect(hint.textContent).toContain('Enter a label');
    await fill('#c-label', 'mstdn.social');
    expect(hint.textContent).toContain('Invalid label');
    expect(submit.disabled).toBe(true);
    await f.componentInstance.connect();
    expect(oauth['beginConnect']).not.toHaveBeenCalled();
    await fill('#c-label', 'mstdn');
    await fill('#c-purpose', 'x'.repeat(501));
    expect(hint.textContent).toContain('500');
    expect(submit.disabled).toBe(true);
    await fill('#c-purpose', '');
    expect(hint.textContent.trim()).toBe('');
    expect(submit.disabled).toBe(false);
    submit.click();
    expect(oauth['beginConnect']).toHaveBeenCalledWith('mstdn.social', {
      label: 'mstdn',
      purpose: '',
      capabilities: [],
    });
  });

  it('wires the checkboxes and buttons in the table and the connect form', async () => {
    const f = await render();
    const el = f.nativeElement as HTMLElement;
    const page = f.componentInstance;
    const update = vi.spyOn(page, 'update').mockResolvedValue();
    const verify = vi.spyOn(page, 'verify').mockResolvedValue();
    const revoke = vi.spyOn(page, 'revoke').mockResolvedValue();
    const purge = vi.spyOn(page, 'purge').mockResolvedValue();
    const connect = vi.spyOn(page, 'connect').mockResolvedValue();
    const firstRow = el.querySelector<HTMLElement>('tbody tr')!;
    const [approver, courier, discovery, secondary] = Array.from(
      firstRow.querySelectorAll('input'),
    );
    approver?.dispatchEvent(new Event('change'));
    courier?.dispatchEvent(new Event('change'));
    discovery?.dispatchEvent(new Event('change'));
    secondary?.dispatchEvent(new Event('change'));
    expect(update.mock.calls.map((c) => c[1])).toEqual([
      { approver: true },
      { courier_ok: true },
      { discovery: true },
      { secondary_attention: true },
    ]);
    const buttons = Array.from(firstRow.querySelectorAll<HTMLButtonElement>('.actions button'));
    buttons.forEach((b) => {
      b.click();
    });
    expect([verify, revoke, purge].map((s) => s.mock.calls.length)).toEqual([1, 1, 1]);
    const cap = el.querySelector<HTMLInputElement>('fieldset input')!;
    cap.dispatchEvent(new Event('change'));
    await f.whenStable();
    expect(cap.checked).toBe(true);
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    expect(connect).toHaveBeenCalled();
  });

  it('updates, verifies, revokes and purges', async () => {
    const f = await render();
    const page = f.componentInstance;
    const a = account();
    api['updateAccount']?.mockResolvedValue(account({ approver: true }));
    await page.update(a, { approver: true });
    expect(api['updateAccount']).toHaveBeenCalledWith('a1', { approver: true });
    api['verifyAccount']?.mockResolvedValue(account({ health: 'unauthorized' }));
    await page.verify(a);
    await f.whenStable();
    expect(text(f.nativeElement as HTMLElement)).toContain('unauthorized');

    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await page.revoke(a);
    await page.purge(a);
    expect(api['revokeAccount']).not.toHaveBeenCalled();
    expect(api['purgeAccount']).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    api['revokeAccount']?.mockResolvedValue({
      account: account({ status: 'revoked' }),
      revoked_upstream: true,
    });
    await page.revoke(a);
    await page.purge(a);
    await f.whenStable();
    expect((f.nativeElement as HTMLElement).querySelectorAll('tbody tr')).toHaveLength(1);
  });

  it('restores a rejected setting and allows retry without showing a false success', async () => {
    const f = await render();
    const el = f.nativeElement as HTMLElement;
    const box = el.querySelector<HTMLInputElement>(
      'input[aria-describedby$="secondary_attention-help"]',
    )!;
    api['updateAccount']
      ?.mockRejectedValueOnce(new ApiError('primary_account', 409))
      .mockResolvedValueOnce(account({ secondary_attention: true }));
    box.click();
    await f.whenStable();
    expect(box.checked).toBe(false);
    expect(el.querySelector('[role=alert]')?.textContent).toContain('configured owner');
    box.click();
    await f.whenStable();
    expect(box.checked).toBe(true);
    expect(el.querySelector('[role=alert]')).toBeNull();
    expect(text(el)).toContain('Permissions saved');
  });

  it('shows errors', async () => {
    api['listAccounts']?.mockRejectedValue(new ApiError('no_session', 401));
    let f = await render();
    expect(text(f.nativeElement as HTMLElement)).toContain('Error: no_session');
    api['listAccounts']?.mockRejectedValue(new Error('offline'));
    f = await render();
    expect(text(f.nativeElement as HTMLElement)).toContain('Unknown error');
    api['listAccounts']?.mockRejectedValue('weird');
    f = await render();
    expect(text(f.nativeElement as HTMLElement)).toContain('Unknown error');
  });
});
