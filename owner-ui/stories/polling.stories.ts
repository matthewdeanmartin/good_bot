import { applicationConfig } from '@storybook/angular-vite';
import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PollingPage } from '../src/app/pages/polling';
import { OwnerApi } from '../src/app/core/owner-api.service';
import type { Polling } from '../src/app/core/owner-api.service';

const callback = {
  id: 'sub_1',
  client_id: 'hermes',
  host: 'agent.example',
  created_at: 1_900_000_000,
  expires_at: 1_900_086_400,
  last_at: 1_900_003_600,
  last_result: 'ok',
};
function simulate(state: Polling['state'], callbacks = [callback]) {
  const polling = { timezone: 'America/New_York', start_hour: 8, end_hour: 23, state, callbacks };
  return applicationConfig({
    providers: [
      {
        provide: OwnerApi,
        useValue: {
          polling: (hours?: object) => Promise.resolve({ ...polling, ...hours }),
          testCallback: () => Promise.resolve({ result: 'ok' }),
          removeCallback: () => Promise.resolve(),
        },
      },
    ],
  });
}
export default { title: 'Owner/Polling', component: PollingPage } satisfies Meta<PollingPage>;
export const On: StoryObj<PollingPage> = { decorators: [simulate('on')] };
export const Off: StoryObj<PollingPage> = { decorators: [simulate('no_callback', [])] };
export const QuietHours: StoryObj<PollingPage> = { decorators: [simulate('quiet_hours')] };
