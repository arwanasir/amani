-- Table privileges for Supabase's API roles.
-- Postgres checks these BEFORE row-level security. Without them every request
-- fails with "permission denied" (error 42501), even for the row's owner.
-- Safe to run more than once. Run in Supabase: SQL Editor -> New query -> Run.
--
-- Least privilege:
--   authenticated (signed-in users): only the rows RLS allows, only the verbs below.
--   anon (signed-out visitors):      nothing.
--   service_role (server secret key): everything (used only by the Worker/tests).

-- Start clean so re-running never leaves stray privileges behind.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- Users manage their own data (RLS limits them to their own rows).
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.profiles,
  public.fixed_commitments,
  public.day_inputs,
  public.tasks,
  public.plans,
  public.schedule_blocks,
  public.check_ins,
  public.focus_sessions,
  public.messages,
  public.reminders,
  public.facts,
  public.daily_summaries
TO authenticated;

-- agent_runs: users can only read. Only the server writes it.
GRANT SELECT ON public.agent_runs TO authenticated;

-- The server (secret key) has full access.
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
