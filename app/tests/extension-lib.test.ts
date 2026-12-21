import { describe, expect, it } from "vitest";
import {
  GRACE_MS,
  MAX_LEAD_MS,
  MAX_SITES,
  OVERRIDE_MS,
  buildRules,
  isBlockedSite,
  isBlocking,
  nextWake,
  normalizeDomain as extNormalize,
  normalizeDomains,
  originPatterns,
  MAX_NUDGE_CHARS,
  MAX_SEEN_NUDGES,
  isNewNudge,
  rememberNudge,
  sanitizeFocusMessage,
  sanitizeNudge,
} from "../../extension/lib.js";
import { normalizeDomain as serverNormalize } from "../worker/domains";

const NOW = 1_800_000_000_000;
const state = (over: Partial<{ active: boolean; endsAt: number; sites: string[] }> = {}) => ({
  active: true,
  sessionId: "s1",
  endsAt: NOW + 10 * 60_000,
  sites: ["instagram.com", "tiktok.com"],
  ...over,
});

describe("domain rules stay identical to the server's", () => {
  const samples = [
    "instagram.com", "  TikTok.COM ", "https://www.instagram.com/reels/abc?x=1#y", "http://snapchat.com:8080/p",
    "www.facebook.com.", "m.youtube.com", "bbc.co.uk", "", "  ", "localhost", "not a site", "10.0.0.1",
    "-bad-.com", "a..com", "site.c", "javascript:alert(1)", "user@evil.com", "x".repeat(300) + ".com",
  ];
  it.each(samples)("agrees on %j", (s) => {
    expect(extNormalize(s)).toBe(serverNormalize(s));
  });
  it("ignores non-strings", () => {
    expect(extNormalize(42 as unknown)).toBeNull();
    expect(normalizeDomains("nope" as unknown)).toEqual([]);
  });
  it("drops junk, de-duplicates and caps the list", () => {
    expect(normalizeDomains(["a.com", "https://a.com/x", "junk", "b.org"])).toEqual(["a.com", "b.org"]);
    const many = Array.from({ length: 100 }, (_, i) => `site${i}.com`);
    expect(normalizeDomains(many)).toHaveLength(MAX_SITES);
  });
});

describe("sanitizeFocusMessage", () => {
  const good = { active: true, sessionId: "s1", endsAt: NOW + 60_000, sites: ["Instagram.com", "bad site"] };
  it("cleans a good message", () => {
    expect(sanitizeFocusMessage(good, NOW)).toEqual({ active: true, sessionId: "s1", endsAt: NOW + 60_000, sites: ["instagram.com"] });
  });
  it("clamps an end time that is far in the future", () => {
    expect(sanitizeFocusMessage({ ...good, endsAt: NOW + 10 * 365 * 86_400_000 }, NOW)!.endsAt).toBe(NOW + MAX_LEAD_MS);
  });
  it("an inactive message clears sites and time", () => {
    expect(sanitizeFocusMessage({ active: false, sessionId: "s1" }, NOW)).toEqual({ active: false, sessionId: "s1", endsAt: 0, sites: [] });
  });
  it.each([null, "x", 5, {}, { ...good, active: "yes" }, { ...good, sessionId: "" }, { ...good, sessionId: "x".repeat(65) }, { ...good, endsAt: NaN }, { ...good, endsAt: "soon" }])(
    "rejects %j",
    (m) => {
      expect(sanitizeFocusMessage(m, NOW)).toBeNull();
    },
  );
});

describe("isBlocking and nextWake", () => {
  it("blocks during the session", () => {
    expect(isBlocking(state(), NOW, 0)).toBe(true);
  });
  it("keeps blocking through the grace period, then stops by itself", () => {
    const s = state({ endsAt: NOW });
    expect(isBlocking(s, NOW + GRACE_MS - 1, 0)).toBe(true);
    expect(isBlocking(s, NOW + GRACE_MS, 0)).toBe(false);
  });
  it("does not block when inactive or when there are no sites", () => {
    expect(isBlocking(state({ active: false }), NOW, 0)).toBe(false);
    expect(isBlocking(state({ sites: [] }), NOW, 0)).toBe(false);
  });
  it("an urgent pause lifts blocking until it ends", () => {
    const until = NOW + OVERRIDE_MS;
    expect(isBlocking(state(), NOW + 1, until)).toBe(false);
    expect(isBlocking(state({ endsAt: NOW + 60 * 60_000 }), until, until)).toBe(true);
  });
  it("wakes at the earliest future moment", () => {
    const s = state({ endsAt: NOW });
    expect(nextWake(s, NOW, NOW + 5 * 60_000)).toBe(NOW + 5 * 60_000);
    expect(nextWake(s, NOW, 0)).toBe(NOW + GRACE_MS);
    expect(nextWake(s, NOW + GRACE_MS + 1, 0)).toBeNull();
    expect(nextWake(state({ active: false }), NOW, 0)).toBeNull();
  });
});

describe("rules and permissions", () => {
  it("builds one main-frame redirect rule per site with unique ids", () => {
    const rules = buildRules(["instagram.com", "tiktok.com"]);
    expect(rules.map((r) => r.id)).toEqual([1, 2]);
    for (const r of rules) {
      expect(r.action.type).toBe("redirect");
      expect(r.condition.resourceTypes).toEqual(["main_frame"]);
    }
    expect(rules[0]!.condition.requestDomains).toEqual(["instagram.com"]);
    expect(rules[0]!.action.redirect.extensionPath).toBe("/blocked.html?site=instagram.com");
    expect(buildRules([])).toEqual([]);
  });
  it("asks for the site and its subdomains only", () => {
    expect(originPatterns(["instagram.com"])).toEqual(["*://*.instagram.com/*"]);
  });
  it("the urgent button may only lead to a site on the list", () => {
    expect(isBlockedSite(state(), "instagram.com")).toBe(true);
    expect(isBlockedSite(state(), "evil.com")).toBe(false);
    expect(isBlockedSite(state(), "javascript:alert(1)")).toBe(false);
  });
});

describe("desktop notifications for Amani reminders", () => {
  it("accepts a clean nudge and tidies the text", () => {
    expect(sanitizeNudge({ id: "abc", text: "  Reminder:   call mom " })).toEqual({ id: "abc", text: "Reminder: call mom" });
  });
  it("caps the length and rejects malformed messages", () => {
    expect(sanitizeNudge({ id: "a", text: "x".repeat(500) })!.text).toHaveLength(MAX_NUDGE_CHARS);
    for (const bad of [null, "x", {}, { id: "", text: "hi" }, { id: "a".repeat(65), text: "hi" }, { id: "a", text: "   " }, { id: "a", text: 5 }, { id: 1, text: "hi" }]) {
      expect(sanitizeNudge(bad), JSON.stringify(bad)).toBeNull();
    }
  });
  it("shows each id once and remembers only the newest ones", () => {
    expect(isNewNudge([], "a")).toBe(true);
    expect(isNewNudge(["a"], "a")).toBe(false);
    let seen: string[] = [];
    for (let i = 0; i < MAX_SEEN_NUDGES + 5; i++) seen = rememberNudge(seen, `n${i}`);
    expect(seen).toHaveLength(MAX_SEEN_NUDGES);
    expect(seen.at(-1)).toBe(`n${MAX_SEEN_NUDGES + 4}`);
    expect(isNewNudge(seen, "n0")).toBe(true); // forgotten long ago
  });
});
