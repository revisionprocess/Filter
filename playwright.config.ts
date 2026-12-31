import { defineConfig, devices } from '@playwright/test';

/** Software WebGL, so tests also run on machines without a graphics card. */
const chromium = { launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } };
const firefox = { launchOptions: { firefoxUserPrefs: { 'webgl.force-enabled': true, 'webgl.disabled': false } } };

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  workers: process.env['CI'] ? 2 : 4,
  timeout: 60_000,
  expect: { timeout: 20_000 },
  reporter: 'list',
  use: { baseURL: 'http://localhost:4173', trace: 'off' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], ...chromium } },
    { name: 'mobile', testMatch: /mobile/, use: { ...devices['Pixel 7'], ...chromium } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], ...firefox } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ].map((p) => (p.name === 'mobile' ? p : { ...p, testIgnore: /mobile/ })),
  // The app is tested as built; engine tests import source modules directly.
  webServer: [
    { command: 'npx vite preview --port 4173 --strictPort', port: 4173, reuseExistingServer: true },
    { command: 'npx vite --port 4174 --strictPort', port: 4174, reuseExistingServer: true },
  ],
});
