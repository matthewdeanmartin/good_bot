import { applicationConfig } from '@storybook/angular-vite';
import type { Meta, StoryObj } from '@storybook/angular-vite';
import { provideRouter, withDisabledInitialNavigation } from '@angular/router';
import { provideLocationMocks } from '@angular/common/testing';
import { AuditPage } from '../src/app/pages/audit';
import { OwnerApi } from '../src/app/core/owner-api.service';
import type { AuditSource } from '../src/app/core/owner-api.service';

export default { title: 'Activity/Audit', component: AuditPage } satisfies Meta<AuditPage>;
const rows = [
  ['agent', 'mcp:look', 'mcp.tools.call', 'digest', 'ok', 'authenticated'],
  ['owner', 'owner:demo@example.org', 'account.update', 'garden', 'ok', ''],
  ['background', 'cron', 'poll.notifications', 'garden', 'ok', ''],
  ['other', 'mcp:look', 'oauth.token', '', 'ok', 'refresh'],
  ['agent', 'mcp:look', 'mcp.refusal', 'discover', 'denied', 'discovery_disabled'],
].map(([source, actor, action, target, outcome, detail], id) => ({
  source,
  actor,
  action,
  target,
  outcome,
  detail,
  id,
  at: 1800000000 - id * 300,
}));
const fixture = (audit: (source: AuditSource) => Promise<unknown>) =>
  applicationConfig({
    providers: [
      provideRouter([{ path: 'audit', component: AuditPage }], withDisabledInitialNavigation()),
      provideLocationMocks(),
      { provide: OwnerApi, useValue: { audit } },
    ],
  });
export const Recent: StoryObj<AuditPage> = {
  decorators: [
    fixture((source) =>
      Promise.resolve({
        source,
        entries: rows.filter((row) => source === 'all' || row.source === source),
      }),
    ),
  ],
};
export const Unavailable: StoryObj<AuditPage> = {
  decorators: [fixture(() => Promise.reject(new Error('Offline')))],
};
