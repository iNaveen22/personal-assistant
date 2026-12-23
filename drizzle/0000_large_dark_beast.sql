CREATE TABLE "channel_identifiers" (
	"platform" text DEFAULT 'telegram' NOT NULL,
	"external_user_id" text NOT NULL,
	"clerk_user_id" text NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "channel_identifiers_platform_external_uidx" ON "channel_identifiers" USING btree ("platform","external_user_id");--> statement-breakpoint
CREATE INDEX "channel_identifiers_clerk_user_idx" ON "channel_identifiers" USING btree ("clerk_user_id");