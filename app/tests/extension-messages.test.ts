import { describe, expect, it } from "vitest";
import { appMessage, parseExtensionMessage } from "../src/lib/extension-messages";

const ORIGIN = "https://amani.example";

describe("parseExtensionMessage", () => {
  it("accepts hello and count from this page", () => {
    expect(parseExtensionMessage({ source: "amani-extension", type: "hello", version: "1.0.0" }, ORIGIN, ORIGIN)).toEqual({ type: "hello", version: "1.0.0" });
    expect(parseExtensionMessage({ source: "amani-extension", type: "count", sessionId: "s1", count: 4 }, ORIGIN, ORIGIN)).toEqual({ type: "count", sessionId: "s1", count: 4 });
  });
  it("ignores messages from another origin or another source", () => {
    expect(parseExtensionMessage({ source: "amani-extension", type: "hello", version: "1" }, "https://evil.example", ORIGIN)).toBeNull();
    expect(parseExtensionMessage({ source: "something-else", type: "hello", version: "1" }, ORIGIN, ORIGIN)).toBeNull();
    expect(parseExtensionMessage({ source: "amani-app", type: "ping" }, ORIGIN, ORIGIN)).toBeNull();
  });
  it("rejects malformed counts and junk", () => {
    for (const count of [-1, 1.5, "3", null, NaN]) {
      expect(parseExtensionMessage({ source: "amani-extension", type: "count", sessionId: "s", count }, ORIGIN, ORIGIN)).toBeNull();
    }
    expect(parseExtensionMessage("hello", ORIGIN, ORIGIN)).toBeNull();
    expect(parseExtensionMessage(null, ORIGIN, ORIGIN)).toBeNull();
  });
});

describe("appMessage", () => {
  it("tags messages so the extension can recognise them, and carries only the given fields", () => {
    expect(appMessage({ type: "ping" })).toEqual({ source: "amani-app", type: "ping" });
  });
});
