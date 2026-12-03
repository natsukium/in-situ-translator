import { defineConfig } from "@playwright/test";

/** Runs against the built extension: `pnpm test:e2e`, `pnpm test:e2e:firefox` and `pnpm test:e2e:android` build it first. */
export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? "github" : "list",
  use: { trace: "retain-on-failure" },
  projects: [
    { name: "chromium", testIgnore: ["firefox/**", "android/**"] },
    { name: "firefox", testDir: "e2e/firefox" },
    // A session restarts the app on the one device, so its tests cannot run side by side.
    { name: "android", testDir: "e2e/android", timeout: 120_000, fullyParallel: false, workers: 1 },
  ],
});
