import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cacheKey } from "./cache";

describe("cacheKey", () => {
  it("gives different part lists different keys", async () => {
    const parts = fc.array(fc.string({ unit: "binary" }), { maxLength: 4 });
    await fc.assert(
      fc.asyncProperty(parts, parts, async (a, b) => {
        fc.pre(JSON.stringify(a) !== JSON.stringify(b));
        expect(await cacheKey(a)).not.toBe(await cacheKey(b));
      }),
      { examples: [[["a\u0000b"], ["a", "b"]], [[""], []]] },
    );
  });
});
