import { applicationConfig } from '@storybook/angular-vite';
import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PeoplePage } from '../src/app/pages/people';
import { OwnerApi } from '../src/app/core/owner-api.service';
import { discoveryDemo } from '../src/app/testing/discovery';
export default {
  title: 'Activity/People discovery',
  component: PeoplePage,
} satisfies Meta<PeoplePage>;
export const Screening: StoryObj<PeoplePage> = {
  decorators: [
    applicationConfig({
      providers: [
        {
          provide: OwnerApi,
          useValue: {
            listAccounts: () =>
              Promise.resolve([
                {
                  label: 'garden',
                  handle: 'garden@example.org',
                  id: '1',
                  status: 'active',
                  discovery: true,
                },
              ]),
            people: () => Promise.resolve(structuredClone(discoveryDemo)),
          },
        },
      ],
    }),
  ],
};
