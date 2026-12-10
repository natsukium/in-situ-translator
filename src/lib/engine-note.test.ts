import { describe, expect, it } from "vitest";
import { engineNote } from "./engine-note";

describe("engineNote", () => {
  it("says nothing before anything is translated", () => {
    expect(engineNote([], "http://localhost:8000")).toBeUndefined();
  });

  it("names the server's host", () => {
    expect(engineNote(["server"], "http://gpu-box:8000/v1")).toEqual(["translatedByServer", "gpu-box:8000"]);
  });

  it("names the in-browser model when it is the chosen engine", () => {
    expect(engineNote(["local"], "http://localhost:8000")).toEqual(["translatedByLocal"]);
  });

  it("reports the fallback even when the server translated part of the page", () => {
    expect(engineNote(["server", "fallback"], "http://localhost:8000")).toEqual(["translatedByFallback"]);
  });
});
