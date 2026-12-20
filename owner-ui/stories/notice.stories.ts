import type { Meta, StoryObj } from '@storybook/angular-vite';
import { Notice } from '../src/app/ui/notice';
const meta = {
  title: 'Feedback/Notice',
  component: Notice,
  render: (args) => ({
    props: args,
    template:
      '<app-notice [kind]="kind" [heading]="heading">Check the account details before continuing.</app-notice>',
  }),
  argTypes: { kind: { control: 'select', options: ['info', 'warning', 'error', 'success'] } },
} satisfies Meta<Notice>;
export default meta;
type Story = StoryObj<Notice>;
export const Information: Story = { args: { kind: 'info', heading: 'Read-only access' } };
export const Warning: Story = { args: { kind: 'warning', heading: 'Sending disabled' } };
export const Failure: Story = { args: { kind: 'error', heading: 'Permission change failed' } };
export const Success: Story = { args: { kind: 'success', heading: 'Permissions saved' } };
