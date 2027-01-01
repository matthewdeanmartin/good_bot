import { TestBed } from '@angular/core/testing';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, OwnerApi } from '../core/owner-api.service';
import type { Polling } from '../core/owner-api.service';
import { PollingPage } from './polling';

const callback = {
  id: 'sub_1',
  client_id: 'hermes',
  event: 'courier.reply',
  poll: false,
  host: 'agent.example',
  created_at: 1,
  expires_at: 2,
  last_at: null,
  last_result: null,
};
const base: Polling = {
  mode: 'agent',
  push: { courier: null, accounts: [] },
  timezone: 'America/New_York',
  start_hour: 8,
  end_hour: 23,
  state: 'on',
  callbacks: [callback],
};
const api = { polling: vi.fn(), testCallback: vi.fn(), removeCallback: vi.fn() };
beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
  TestBed.configureTestingModule({ providers: [{ provide: OwnerApi, useValue: api }] });
});
async function render(state: Partial<Polling> = {}) {
  api.polling.mockResolvedValue({ ...base, ...state });
  const f = TestBed.createComponent(PollingPage);
  await f.whenStable();
  const el = f.nativeElement as HTMLElement;
  const click = async (label: string) => {
    Array.from(el.querySelectorAll('button'))
      .find((b) => b.textContent.includes(label))!
      .click();
    await f.whenStable();
  };
  return { el, click };
}

it('explains each polling state', async () => {
  expect((await render()).el.textContent).toContain('Until 11 pm');
  expect((await render({ state: 'quiet_hours' })).el.textContent).toContain('again at 8 am');
  expect((await render({ state: 'paused' })).el.textContent).toContain('paused in Control');
  const { el } = await render({ state: 'no_callback', callbacks: [] });
  expect(el.textContent).toContain('No agent is subscribed.');
  expect(el.textContent).toContain('No agent is subscribed yet');
});
it('saves the hours in the chosen time zone and explains mistakes', async () => {
  const { el, click } = await render();
  expect(el.querySelector<HTMLSelectElement>('#start')!.value).toBe('8');
  expect(el.querySelector<HTMLSelectElement>('#end')!.value).toBe('23');
  const mode = el.querySelector<HTMLSelectElement>('#mode')!;
  expect(mode.value).toBe('agent');
  mode.value = 'never';
  el.querySelector('input')!.value = ' Europe/Paris ';
  el.querySelector<HTMLSelectElement>('#end')!.value = '24';
  await click('Save polling');
  expect(api.polling).toHaveBeenLastCalledWith({
    mode: 'never',
    timezone: 'Europe/Paris',
    start_hour: 8,
    end_hour: 24,
  });
  expect(el.textContent).toContain('Polling saved');
  for (const [code, message] of [
    ['invalid_timezone', 'Choose a time zone'],
    ['empty_hours', 'must be different'],
    ['network_error', 'did not work'],
  ] as const) {
    api.polling.mockRejectedValueOnce(new ApiError(code, 400));
    await click('Save polling');
    expect(el.textContent).toContain(message);
  }
});
it('tests and removes a callback', async () => {
  const { el, click } = await render({
    callbacks: [{ ...callback, last_at: 5, last_result: 'http_500' }],
  });
  expect(el.textContent).toContain('failed (http_500)');
  api.testCallback
    .mockResolvedValueOnce({ result: 'ok' })
    .mockResolvedValueOnce({ result: 'network' });
  await click('Send a test');
  expect(api.testCallback).toHaveBeenCalledWith('sub_1');
  expect(el.textContent).toContain('Test delivered');
  await click('Send a test');
  expect(el.textContent).toContain('Test failed (network)');
  api.testCallback.mockRejectedValueOnce(new Error());
  await click('Send a test');
  expect(el.textContent).toContain('did not work');
  api.removeCallback.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error());
  await click('Remove');
  expect(el.textContent).toContain('Removed');
  await click('Remove');
  expect(el.textContent).toContain('did not work');
});
it('says which accounts can ring and what to do about the others', async () => {
  const { el } = await render({
    callbacks: [{ ...callback, poll: true }],
    push: {
      courier: { state: 'needs_reconnect', last_ring: null },
      accounts: [
        { label: 'one', state: 'on', last_ring: 5 },
        { label: 'two', state: 'idle', last_ring: null },
        { label: 'three', state: 'waiting', last_ring: null },
        { label: 'four', state: 'failed', last_ring: null },
        { label: 'five', state: 'needs_reconnect', last_ring: null },
      ],
    },
  });
  for (const message of [
    'Asked for polling',
    'on. Last alert',
    'no agent subscribed',
    'setting up',
    'refused by Mastodon',
    'not allowed yet',
  ])
    expect(el.textContent).toContain(message);
});
it('reports a failed load', async () => {
  api.polling.mockRejectedValue(new Error());
  const f = TestBed.createComponent(PollingPage);
  await f.whenStable();
  await vi.waitFor(() => {
    expect((f.nativeElement as HTMLElement).textContent).toContain('Could not load');
  });
});
