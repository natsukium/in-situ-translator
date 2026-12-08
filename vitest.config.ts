import { playwright } from "@vitest/browser-playwright";
import { configDefaults, defineConfig } from "vitest/config";

/** Tests that touch the DOM; they also run in real browsers, whose DOM happy-dom only imitates. */
const DOM_TESTS = [
  "src/lib/segment.test.ts",
  "src/lib/segment.property.test.ts",
  "src/lib/dom.property.test.ts",
  "src/lib/page.property.test.ts",
];

/** Tests that need a browser API happy-dom lacks, so they run only in real browsers. */
const BROWSER_ONLY_TESTS = ["src/**/*.browser.test.ts"];

export default defineConfig({
  // FC_NUM_RUNS=5000 pnpm test digs deeper than the default 100 cases per property.
  // Inlined so the setup file can read it inside a browser too.
  define: { __FC_NUM_RUNS__: JSON.stringify(process.env.FC_NUM_RUNS ?? "") },
  test: {
    setupFiles: ["test/fast-check.setup.ts"],
    // A deep run scales the state-machine test well past the default 5 s.
    testTimeout: process.env.FC_NUM_RUNS ? 30 * 60_000 : 5_000,
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          // Lets the state-machine test check that what the page removed can be collected.
          execArgv: ["--expose-gc"],
          // direnv keeps a copy of the flake source, tests included, under .direnv/flake-inputs.
          // e2e/ belongs to Playwright, .stryker-tmp/ to an interrupted mutation run, .claude/ to agent worktrees.
          exclude: [...configDefaults.exclude, ".direnv/**", "e2e/**", ".stryker-tmp/**", ".claude/**", ...BROWSER_ONLY_TESTS],
        },
      },
      {
        extends: true,
        test: {
          name: "browser",
          // Each zero-delay timer the state-machine test waits on is clamped to a few ms.
          testTimeout: process.env.FC_NUM_RUNS ? 30 * 60_000 : 60_000,
          include: [...DOM_TESTS, ...BROWSER_ONLY_TESTS],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: "chromium" }, { browser: "firefox" }, { browser: "webkit" }],
          },
        },
      },
    ],
  },
});
