CREATE TABLE "waitlist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"price" text NOT NULL,
	"email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "waitlist_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "waitlist" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "water_every_min" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
-- Waitlist: visitors and signed-in users get nothing; only the server key reads and writes.
REVOKE ALL ON "waitlist" FROM anon, authenticated;--> statement-breakpoint
GRANT ALL ON "waitlist" TO service_role;
