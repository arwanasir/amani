import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Approve or reject a PROPOSED plan. Only the owner can (RLS plus explicit user_id filter),
 * and only a plan that is still "proposed". Shared by the Plan tab and the chat.
 */
export async function decidePlanRow(
  db: SupabaseClient,
  userId: string,
  id: string,
  status: "approved" | "rejected",
): Promise<"ok" | "not_found_or_not_proposed" | "db_error"> {
  const { data, error } = await db
    .from("plans")
    .update({ status, ...(status === "approved" ? { approved_at: new Date().toISOString() } : {}) })
    .eq("id", id)
    .eq("user_id", userId)
    .eq("status", "proposed")
    .select("id, day");
  if (error) return "db_error";
  if (!data || data.length === 0) return "not_found_or_not_proposed";

  if (status === "approved") {
    // A re-plan replaces the plan it was made from: only one approved plan per day.
    await db
      .from("plans")
      .update({ status: "superseded" })
      .eq("user_id", userId)
      .eq("day", data[0].day)
      .eq("status", "approved")
      .neq("id", id);
  }
  return "ok";
}
