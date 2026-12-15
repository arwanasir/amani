import { describe, expect, it } from "vitest";
import { normalizeDomain, normalizeDomains } from "../worker/domains";

describe("normalizeDomain", () => {
  it.each([
    ["instagram.com", "instagram.com"],
    ["  TikTok.COM ", "tiktok.com"],
    ["https://www.instagram.com/reels/abc?x=1#y", "instagram.com"],
    ["http://snapchat.com:8080/path", "snapchat.com"],
    ["www.facebook.com.", "facebook.com"],
    ["m.youtube.com", "m.youtube.com"],
    ["bbc.co.uk", "bbc.co.uk"],
  ])("accepts %s", (input, out) => {
    expect(normalizeDomain(input)).toBe(out);
  });

  it.each([
    "",
    "   ",
    "localhost",
    "not a site",
    "10.0.0.1",
    "-bad-.com",
    "a..com",
    "exa mple.com",
    "site.c",
    "javascript:alert(1)",
    "x".repeat(300) + ".com",
  ])("rejects %j", (input) => {
    expect(normalizeDomain(input)).toBeNull();
  });
});

describe("normalizeDomains", () => {
  it("de-duplicates, skips blanks and reports invalid entries", () => {
    const r = normalizeDomains(["instagram.com", "", "https://instagram.com/x", "nonsense"]);
    expect(r.domains).toEqual(["instagram.com"]);
    expect(r.invalid).toEqual(["nonsense"]);
  });
});
