import { applicationConfig } from '@storybook/angular-vite';
import type { Meta, StoryObj } from '@storybook/angular-vite';
import { provideRouter, withDisabledInitialNavigation } from '@angular/router';
import { provideLocationMocks } from '@angular/common/testing';
import { ConnectionsPage } from '../src/app/pages/connections';
import { OwnerApi } from '../src/app/core/owner-api.service';
import { SessionStore } from '../src/app/core/session.store';
import { Browser } from '../src/app/core/browser';

export default {
  title: 'Access/Dot connections',
  component: ConnectionsPage,
} satisfies Meta<ConnectionsPage>;
export const Roles: StoryObj<ConnectionsPage> = {
  decorators: [
    applicationConfig({
      providers: [
        provideRouter([], withDisabledInitialNavigation()),
        provideLocationMocks(),
        { provide: Browser, useValue: { search: () => '' } },
        { provide: SessionStore, useValue: { signedIn: () => true } },
        {
          provide: OwnerApi,
          useFactory: () => {
            let active = true;
            return {
              grants: () =>
                Promise.resolve(
                  active
                    ? [
                        {
                          id: 'demo',
                          role: 'look',
                          calls: 18,
                          created_at: 1800000000,
                          audience: 'https://staging.example.org/mcp/look',
                        },
                      ]
                    : [],
                ),
              setRole: () => Promise.resolve(),
              revokeGrant: () => {
                active = false;
                return Promise.resolve();
              },
            };
          },
        },
      ],
    }),
  ],
};
