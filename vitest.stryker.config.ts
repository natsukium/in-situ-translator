import type { TestProjectInlineConfiguration } from "vitest/config";
import base from "./vitest.config";

const projects = (base.test?.projects ?? []) as TestProjectInlineConfiguration[];

/** Stryker cannot pick a project, and re-running every mutant in three browsers would take hours. */
export default {
  ...base,
  test: { ...base.test, projects: projects.filter((p) => p.test?.name === "unit") },
};
