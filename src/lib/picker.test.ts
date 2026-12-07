// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { pickElement } from "./picker";

describe("pickElement", () => {
  it("shares a pick already in progress instead of stacking a second outline", async () => {
    document.body.innerHTML = `<p>Pick me</p>`;
    const first = pickElement(document);
    const second = pickElement(document);
    expect(second).toBe(first);
    expect(document.querySelectorAll("insitu-picker")).toHaveLength(1);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await expect(first).resolves.toBeNull();
    expect(document.querySelectorAll("insitu-picker")).toHaveLength(0);
  });

  it("starts a new pick once the previous one has finished", async () => {
    document.body.innerHTML = `<p>Pick me</p>`;
    const first = pickElement(document);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await first;
    const second = pickElement(document);
    expect(second).not.toBe(first);
    expect(document.querySelectorAll("insitu-picker")).toHaveLength(1);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await second;
  });
});
