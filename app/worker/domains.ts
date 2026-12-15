/**
 * Turns what a person types ("https://www.Instagram.com/reels", "tiktok.com:443") into a bare domain
 * ("instagram.com"), or null if it is not a usable website name.
 * The browser extension has its own copy of this logic (extension/lib.js); keep both in step.
 */
export function normalizeDomain(input: string): string | null {
  let s = input.trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, ""); // scheme
  s = s.split(/[/?#]/)[0] ?? ""; // path, query, fragment
  s = s.replace(/^[^@]*@/, ""); // user info
  s = s.replace(/:\d+$/, ""); // port
  s = s.replace(/^www\./, "");
  s = s.replace(/\.$/, "");
  if (s.length < 4 || s.length > 253) return null;
  const labels = s.split(".");
  if (labels.length < 2) return null;
  const ok = labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l));
  if (!ok) return null;
  const tld = labels[labels.length - 1]!;
  if (!/^[a-z]{2,}$/.test(tld)) return null; // also rejects IP addresses such as 10.0.0.1
  return s;
}

export const MAX_BLOCKED_SITES = 30;

/** Normalises a list, drops duplicates, and reports any entry that is not a website. */
export function normalizeDomains(inputs: string[]): { domains: string[]; invalid: string[] } {
  const domains: string[] = [];
  const invalid: string[] = [];
  for (const raw of inputs) {
    if (!raw.trim()) continue;
    const d = normalizeDomain(raw);
    if (d === null) invalid.push(raw);
    else if (!domains.includes(d)) domains.push(d);
  }
  return { domains, invalid };
}
