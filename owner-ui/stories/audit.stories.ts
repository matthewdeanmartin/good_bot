import { applicationConfig } from '@storybook/angular-vite';
import type { Meta, StoryObj } from '@storybook/angular-vite';
import { AuditPage } from '../src/app/pages/audit';
import { OwnerApi } from '../src/app/core/owner-api.service';

export default { title: 'Activity/Audit', component: AuditPage } satisfies Meta<AuditPage>;
const fixture = (audit: () => Promise<unknown>) =>
  applicationConfig({ providers: [{ provide: OwnerApi, useValue: { audit } }] });
export const Recent: StoryObj<AuditPage> = {
  decorators: [
    fixture(() =>
      Promise.resolve([
        {
          id: 1,
          at: 1800000000,
          actor: 'mcp:look',
          action: 'mcp.refusal',
          target: 'discover',
          outcome: 'denied',
          detail: 'discovery_disabled',
        },
        {
          id: 2,
          at: 1799999100,
          actor: 'mcp:look',
          action: 'mcp.call',
          target: 'digest',
          outcome: 'ok',
        },
      ]),
    ),
  ],
};
export const Unavailable: StoryObj<AuditPage> = {
  decorators: [fixture(() => Promise.reject(new Error('Offline')))],
};
