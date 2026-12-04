import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:18080',
    browserName: 'chromium',
    headless: true,
    trace: 'retain-on-failure',
  },
});
