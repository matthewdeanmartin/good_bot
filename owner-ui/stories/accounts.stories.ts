import { applicationConfig } from '@storybook/angular-vite';
import type { Meta, StoryObj } from '@storybook/angular-vite';
import { AccountsPage } from '../src/app/pages/accounts';
import { OwnerApi, ApiError } from '../src/app/core/owner-api.service';
import type { AccountPatch } from '../src/app/core/owner-api.service';
import { MastodonOAuth } from '../src/app/core/mastodon-oauth.service';

function fixture(mode: 'ready' | 'empty' | 'failed' | 'denied') {
  const rows = ['personal', 'work', 'garden'].map((label, i) => ({
    id: String(i),
    label,
    handle: label + '@' + (i === 1 ? 'example.net' : 'example.org'),
    capabilities: i === 1 ? ['lists'] : [],
    health: i === 1 ? 'unauthorized' : 'ok',
    status: i === 2 ? 'revoked' : 'active',
    approver: !i,
    courier_ok: false,
    reading_history: false,
    secondary_attention: false,
    discovery: i === 1,
  }));
  const denied = () => Promise.reject(new ApiError('network_error', 0));
  return applicationConfig({
    providers: [
      { provide: MastodonOAuth, useValue: { beginConnect: denied } },
      {
        provide: OwnerApi,
        useValue: {
          listAccounts:
            mode === 'failed' ? denied : () => Promise.resolve(mode === 'empty' ? [] : rows),
          updateAccount:
            mode === 'denied'
              ? denied
              : (id: string, patch: AccountPatch) =>
                  Promise.resolve({ ...rows[Number(id)], ...patch }),
          verifyAccount: denied,
          revokeAccount: denied,
          purgeAccount: denied,
        },
      },
    ],
  });
}
export default { title: 'Accounts/Overview', component: AccountsPage } satisfies Meta<AccountsPage>;
type Story = StoryObj<AccountsPage>;
export const Connected: Story = { decorators: [fixture('ready')] };
export const Empty: Story = { decorators: [fixture('empty')] };
export const Offline: Story = { decorators: [fixture('failed')] };
export const FailedSave: Story = { decorators: [fixture('denied')] };
