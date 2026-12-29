import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  timeout: 120000,

  expect: { timeout: 20000 },
  use: {
    baseURL: 'http://127.0.0.1:3218',
    actionTimeout: 15000,
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  },
  webServer: [
    {
      command: 'cd ../api && ./node_modules/.bin/tsx --env-file-if-exists=.env.test tests/e2e/server.ts',
      url: 'http://127.0.0.1:3217/healthz',
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10000 },
    },
    {
      command: './node_modules/.bin/next dev --webpack -H 127.0.0.1 -p 3218',
      env: { API_ORIGIN: 'http://127.0.0.1:3217' },
      url: 'http://127.0.0.1:3218/signup',
      timeout: 120000,
    },
  ],
})
