import { describe, expect, it } from "vitest";
import { badgeFor, stateReporter } from "./badge";
import type { ContentState } from "./messages";

describe("badgeFor", () => {
  it("is blank for a page with nothing translated", () => {
    expect(badgeFor({ active: false, pending: 0 }).text).toBe("");
  });

  it("counts the paragraphs in flight, even after a failure", () => {
    expect(badgeFor({ active: true, pending: 3, lastError: "boom" })).toMatchObject({
      text: "3",
      detail: ["translatingParagraphs", "3"],
    });
  });

  it("caps the count at two digits", () => {
    expect(badgeFor({ active: true, pending: 100 }).text).toBe("99+");
    expect(badgeFor({ active: true, pending: 99 }).text).toBe("99");
  });

  it("shows a failure once nothing is in flight", () => {
    expect(badgeFor({ active: true, pending: 0, lastError: "boom" })).toMatchObject({
      text: "!",
      detail: ["someParagraphsFailed", "boom"],
    });
  });

  it("marks a translated page as done", () => {
    expect(badgeFor({ active: true, pending: 0 })).toMatchObject({ text: "✓", detail: ["pageTranslated"] });
  });
});

describe("stateReporter", () => {
  const setup = () => {
    let state: ContentState = { active: false, pending: 0, engines: [] };
    const sent: ContentState[] = [];
    const report = stateReporter(
      () => state,
      (s) => sent.push(s),
    );
    return { report, sent, set: (s: ContentState) => (state = s) };
  };
  const tick = () => Promise.resolve();

  it("sends a run of changes once, with the state at the end of the run", async () => {
    const { report, sent, set } = setup();
    set({ active: true, pending: 1, engines: [] });
    report();
    set({ active: true, pending: 2, engines: [] });
    report();
    await tick();
    expect(sent).toEqual([{ active: true, pending: 2, engines: [] }]);
  });

  it("does not send a state equal to the last one sent", async () => {
    const { report, sent } = setup();
    report();
    await tick();
    expect(sent).toEqual([]);
  });

  it("sends an unchanged state when forced, even if a plain report is already queued", async () => {
    const { report, sent } = setup();
    report();
    report(true);
    await tick();
    expect(sent).toEqual([{ active: false, pending: 0, engines: [] }]);
    report();
    await tick();
    expect(sent).toHaveLength(1);
  });
});
