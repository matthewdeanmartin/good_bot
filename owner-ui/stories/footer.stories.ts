import type { Meta, StoryObj } from '@storybook/angular-vite';
import { Footer } from '../src/app/ui/footer';
export default {
  title: 'Shell/Footer',
  component: Footer,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<Footer>;
export const Local: StoryObj<Footer> = {};
