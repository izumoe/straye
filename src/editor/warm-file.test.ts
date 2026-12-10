import { describe, expect, it } from "vitest";
import { takeWarmFile, warmFile } from "./warm-file";

describe("warm-file", () => {
  it("resolves cleanly as a no-op under Hocuspocus", async () => {
    await warmFile("f1");
    expect(takeWarmFile("f1")).toBeNull();
  });
});
