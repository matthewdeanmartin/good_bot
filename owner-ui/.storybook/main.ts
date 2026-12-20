import type { StorybookConfig } from '@storybook/angular-vite';
const config: StorybookConfig = {
  stories: ['../stories/**/*.stories.ts'],
  framework: { name: '@storybook/angular-vite', options: { tsconfig: 'tsconfig.stories.json' } },
  core: { disableTelemetry: true },
};
export default config;
