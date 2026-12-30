import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Amani's long-term memory: short key/value facts the user mentioned. They are sent to the model with
 * every chat call, shown in Settings, and deletable one by one. Every query runs as the user (RLS).
 */

export const MAX_FACTS = 30;
export const MAX_KEY = 40;
export const MAX_VALUE = 200;

export const CATEGORIES = ["person", "routine", "preference", "goal"] as const;
export type Category = (typeof CATEGORIES)[number];
export type Fact = { key: string; value: string; category: Category; updatedAt: string };

/** One line, no tags: a fact goes into the prompt, so it must not be able to look like instructions. */
const oneLine = (s: string) => s.replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
export const factKey = (s: string) => oneLine(s).toLowerCase().slice(0, MAX_KEY);
export const factValue = (s: string) => oneLine(s).slice(0, MAX_VALUE);

/** Passwords, codes and card or ID numbers are never stored. A keyword or long digit run is enough. */
const SENSITIVE =
  /\b(pass ?word|passcode|pin|cvv|otp|secret|api[ _-]?key|access token|(credit|debit|bank|id) card|card number|account number|iban|passport|national id|ssn)\b|(\d[ -]?){12,}/i;
export const isSensitive = (text: string) => SENSITIVE.test(text.replace(/_/g, " "));

export async function listFacts(db: SupabaseClient, userId: string): Promise<Fact[] | null> {
  const { data, error } = await db.from("facts").select("key, value, category, updated_at").eq("user_id", userId).order("key").limit(MAX_FACTS);
  if (error) return null;
  return data.map((f) => ({ key: f.key as string, value: f.value as string, category: f.category as Category, updatedAt: f.updated_at as string }));
}

export async function rememberFact(db: SupabaseClient, userId: string, rawKey: string, rawValue: string, category?: Category): Promise<"saved" | "full" | "sensitive" | "empty" | "error"> {
  const key = factKey(rawKey);
  const value = factValue(rawValue);
  if (!key || !value) return "empty";
  if (isSensitive(`${key}: ${value}`)) return "sensitive";
  const existing = await listFacts(db, userId);
  if (!existing) return "error";
  if (existing.length >= MAX_FACTS && !existing.some((f) => f.key === key)) return "full";
  const { error } = await db.from("facts").upsert({ user_id: userId, key, value, updated_at: new Date().toISOString(), ...(category ? { category } : {}) }, { onConflict: "user_id,key" });
  return error ? "error" : "saved";
}

/** Words too general to tell one fact from another. */
const VAGUE = new Set(["my", "the", "a", "an", "of", "about", "date", "time", "name"]);
const words = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter((w) => w && !VAGUE.has(w));

/**
 * Which saved keys the model means. It rarely repeats a key exactly ("exam date" for
 * "circuits exam date"), so without an exact match, a key containing all the asked words counts.
 */
export function matchFactKeys(keys: string[], rawKey: string): string[] {
  const asked = factKey(rawKey);
  if (keys.includes(asked)) return [asked];
  const wanted = words(asked);
  if (wanted.length === 0) return [];
  return keys.filter((k) => wanted.every((w) => words(k).includes(w)));
}

/** How many facts were removed, or null when the database failed. The key must match exactly. */
export async function forgetFact(db: SupabaseClient, userId: string, rawKey: string): Promise<number | null> {
  const { data, error } = await db.from("facts").delete().eq("user_id", userId).eq("key", factKey(rawKey)).select("key");
  return error ? null : data.length;
}
