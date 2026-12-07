import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';

export default defineConfig({
  plugins: [
    storybookTest({
      configDir: fileURLToPath(new URL('./.storybook', import.meta.url)),
    }),
  ],
  test: {
    name: 'learning-ui',
    browser: {
      enabled: true,
      provider: playwright({
        launchOptions: {
          channel: 'chromium',
          // storybook/test dispatches synthetic clicks (isTrusted=false), so
          // allow media playback in automated story runs while keeping
          // autoplay-rejection UI covered by dedicated stories/unit tests.
          args: ['--autoplay-policy=no-user-gesture-required'],
        },
      }),
      headless: true,
      instances: [{ browser: 'chromium' }],
    },
  },
});
