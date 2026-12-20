import { applicationConfig } from '@storybook/angular-vite';
import type { Meta, StoryObj } from '@storybook/angular-vite';
import { ControlPage } from '../src/app/pages/courier';
import { OwnerApi } from '../src/app/core/owner-api.service';

function simulate(paused: boolean) {
  return applicationConfig({
    providers: [
      {
        provide: OwnerApi,
        useValue: {
          courier: (change?: { paused: boolean }) =>
            Promise.resolve({ paused: change?.paused ?? paused, ready: false, contacts: [] }),
        },
      },
    ],
  });
}
export default { title: 'Safety/Control', component: ControlPage } satisfies Meta<ControlPage>;
export const Running: StoryObj<ControlPage> = { decorators: [simulate(false)] };
export const Paused: StoryObj<ControlPage> = { decorators: [simulate(true)] };
