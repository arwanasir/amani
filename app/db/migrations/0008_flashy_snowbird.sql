CREATE TABLE "daily_summaries" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"highlights" text[] DEFAULT '{}' NOT NULL,
	"open_loops" text[] DEFAULT '{}' NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "daily_summaries_user_id_day_pk" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
ALTER TABLE "daily_summaries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "facts" ADD COLUMN "category" text DEFAULT 'preference' NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "memory_from" date;--> statement-breakpoint
ALTER TABLE "daily_summaries" ADD CONSTRAINT "daily_summaries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "daily_summaries_own_rows" ON "daily_summaries" AS PERMISSIVE FOR ALL TO "authenticated" USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
--> statement-breakpoint
-- Signed-in users get their own rows only (RLS); visitors get nothing.
REVOKE ALL ON "daily_summaries" FROM anon, authenticated;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "daily_summaries" TO authenticated;--> statement-breakpoint
GRANT ALL ON "daily_summaries" TO service_role;
