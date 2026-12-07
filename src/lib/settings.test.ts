import { beforeEach, describe, expect, it, vi } from "vitest";

let stored: unknown = null;
const tick = () => new Promise((r) => setTimeout(r));
const getValue = vi.fn();
const setValue = vi.fn();
vi.mock("wxt/utils/storage", () => ({
  storage: {
    defineItem: (_key: string, { fallback }: { fallback: unknown }) => ({
      getValue: async () => {
        await getValue();
        return stored ?? fallback;
      },
      setValue: async (value: unknown) => {
        await setValue(value);
        stored = value;
      },
    }),
  },
}));
const sendMessage = vi.fn();
vi.mock("wxt/browser", () => ({ browser: { runtime: { sendMessage } } }));
const { changeSettings, getSettings, updateSettings } = await import("./settings");

beforeEach(() => {
  stored = null;
  getValue.mockReset().mockImplementation(tick);
  setValue.mockReset().mockImplementation(tick);
  sendMessage.mockReset();
});

describe("changeSettings", () => {
  it("keeps both of two changes made in quick succession", async () => {
    await Promise.all([changeSettings(() => ({ sourceLang: "fr" })), changeSettings(() => ({ targetLang: "de" }))]);
    expect(await getSettings()).toMatchObject({ sourceLang: "fr", targetLang: "de" });
  });

  it("starts each change from the settings the one before it wrote", async () => {
    await Promise.all([
      changeSettings(() => ({ alwaysTranslate: ["a.example"] })),
      changeSettings(({ alwaysTranslate }) => ({ alwaysTranslate: [...alwaysTranslate, "b.example"] })),
    ]);
    expect((await getSettings()).alwaysTranslate).toEqual(["a.example", "b.example"]);
  });

  it("applies the changes queued behind one whose read or write failed", async () => {
    getValue.mockRejectedValueOnce(new Error("read failed"));
    setValue.mockImplementationOnce(tick).mockRejectedValueOnce(new Error("quota"));
    const results = await Promise.allSettled([
      changeSettings(() => ({ sourceLang: "fr" })),
      changeSettings(() => ({ targetLang: "de" })),
      changeSettings(() => ({ concurrency: 3 })),
      changeSettings(() => ({ model: "m" })),
    ]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled", "rejected", "fulfilled"]);
    expect(await getSettings()).toMatchObject({ targetLang: "de", model: "m" });
  });
});

describe("updateSettings", () => {
  it("asks the background to apply the change, so it outlives a closing popup", async () => {
    sendMessage.mockResolvedValue({ ok: true, value: { sourceLang: "fr" } });
    await expect(updateSettings({ sourceLang: "fr" })).resolves.toEqual({ sourceLang: "fr" });
    expect(sendMessage).toHaveBeenCalledWith({ type: "settings-update", patch: { sourceLang: "fr" } });
  });
});
