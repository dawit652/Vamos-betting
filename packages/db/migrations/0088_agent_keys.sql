-- AI agent keys (owner, 1 Dec 2026): an MCP client reads live data through /agent/mcp with one of
-- these keys, never writes. Made and revoked by an admin in the back office; only the SHA-256 of a
-- key is kept, and every key expires (core agent-keys.ts, packages/db/src/platform/agent-keys.ts).
CREATE TABLE "agent_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"scopes" text[] NOT NULL,
	"key_hash" text NOT NULL,
	"hint" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	CONSTRAINT "agent_keys_key_hash_unique" UNIQUE("key_hash"),
	CONSTRAINT "agent_keys_hash_hex" CHECK ("agent_keys"."key_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "agent_keys_scopes" CHECK (cardinality("agent_keys"."scopes") > 0 AND "agent_keys"."scopes" <@ ARRAY['site', 'shop', 'admin']::text[]),
	CONSTRAINT "agent_keys_name" CHECK (length("agent_keys"."name") BETWEEN 1 AND 60),
	CONSTRAINT "agent_keys_expiry" CHECK ("agent_keys"."expires_at" > "agent_keys"."created_at"),
	CONSTRAINT "agent_keys_revoked" CHECK (("agent_keys"."revoked_at" IS NULL) = ("agent_keys"."revoked_by" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "agent_keys" ADD CONSTRAINT "agent_keys_created_by_admin_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_keys" ADD CONSTRAINT "agent_keys_revoked_by_admin_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_keys_created_idx" ON "agent_keys" USING btree ("created_at");