import { beforeEach, describe, expect, it, vi } from "vitest";

const NO_RECEIVER = new Error("Could not establish connection. Receiving end does not exist.");
const browser = {
  tabs: { sendMessage: vi.fn() },
  runtime: {
    getManifest: () => ({ content_scripts: [{ css: ["content-scripts/content.css"], js: ["content-scripts/content.js"] }] }),
  },
  scripting: undefined as { insertCSS: ReturnType<typeof vi.fn>; executeScript: ReturnType<typeof vi.fn> } | undefined,
};
vi.mock("wxt/browser", () => ({ browser }));
const { sendToTab } = await import("./tabs");

const STATE = { active: true, failed: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  browser.scripting = { insertCSS: vi.fn(async () => {}), executeScript: vi.fn(async () => []) };
});

describe("sendToTab", () => {
  it("does not inject into a tab whose content script answers", async () => {
    browser.tabs.sendMessage.mockResolvedValueOnce(STATE);
    await expect(sendToTab(1, { type: "get-state" })).resolves.toEqual(STATE);
    expect(browser.scripting!.executeScript).not.toHaveBeenCalled();
  });

  it("injects the manifest's content script into a tab without one", async () => {
    browser.tabs.sendMessage.mockRejectedValueOnce(NO_RECEIVER).mockResolvedValueOnce(STATE);
    await expect(sendToTab(1, { type: "translate-page" })).resolves.toEqual(STATE);
    expect(browser.scripting!.insertCSS).toHaveBeenCalledWith({ target: { tabId: 1 }, files: ["content-scripts/content.css"] });
    expect(browser.scripting!.executeScript).toHaveBeenCalledWith({ target: { tabId: 1 }, files: ["content-scripts/content.js"] });
  });

  it("fails without injecting where the browser has no scripting API", async () => {
    browser.scripting = undefined;
    browser.tabs.sendMessage.mockRejectedValueOnce(NO_RECEIVER);
    await expect(sendToTab(1, { type: "get-state" })).rejects.toBe(NO_RECEIVER);
  });

  it("fails when the page refuses injection, as browser-internal pages do", async () => {
    browser.tabs.sendMessage.mockRejectedValueOnce(NO_RECEIVER);
    browser.scripting!.insertCSS.mockRejectedValueOnce(new Error("Cannot access a chrome:// URL"));
    await expect(sendToTab(1, { type: "get-state" })).rejects.toThrow("chrome://");
  });
});
