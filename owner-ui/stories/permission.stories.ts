import type { Meta, StoryObj } from '@storybook/angular-vite';
import { Permission } from '../src/app/ui/permission';
const meta = {
  title: 'Accounts/Permission',
  component: Permission,
  args: {
    account: 'work',
    key: 'work-discovery',
    label: 'Discover people',
    helpId: 'discovery-help',
    checked: false,
    disabled: false,
  },
  render: (args) => ({
    props: args,
    template:
      '<div style="max-width:25rem;margin:auto"><app-permission [key]="key" [label]="label" [account]="account" [helpId]="helpId" [checked]="checked" [disabled]="disabled" (permissionChange)="checked=!checked"/><p [id]="helpId">Lets Look suggest people to review when asked. Nobody is followed automatically.</p></div>',
  }),
} satisfies Meta<Permission>;
export default meta;
export const Editable: StoryObj<Permission> = {};
export const Locked: StoryObj<Permission> = { args: { checked: true, disabled: true } };
