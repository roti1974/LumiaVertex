import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 20000,
    hookTimeout: 30000,
    // loadConfig refuses to start without APP_ENV; the suite always runs as 'test'.
    env: { APP_ENV: 'test' },
  },
});
