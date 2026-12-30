import { describe, expect, it } from "vitest";
import { matchFactKeys } from "../worker/facts";

describe("which fact to forget", () => {
  const keys = ["circuits exam date", "best friend", "math exam"];

  it("takes an exact key first", () => expect(matchFactKeys(keys, "Best Friend")).toEqual(["best friend"]));
  it("finds the fact when the model shortens the key", () => expect(matchFactKeys(keys, "circuits exam")).toEqual(["circuits exam date"]));
  it("returns every candidate so Amani can ask", () => expect(matchFactKeys(keys, "exam date")).toEqual(["circuits exam date", "math exam"]));
  it("deletes nothing for an unrelated or vague key", () => {
    expect(matchFactKeys(keys, "gym")).toEqual([]);
    expect(matchFactKeys(keys, "my name")).toEqual([]);
  });
});
