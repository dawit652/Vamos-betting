-- The one writing scope of AI agent keys (owner, 2 Dec 2026: "fix issues through the MCP, in a safest
-- way"): feed_write decides feed review items that move no money (dismiss, map a name, add a team),
-- always with admin, never given to an existing key (core agent-keys.ts, apps/api/src/modules/agent).
ALTER TABLE "agent_keys" DROP CONSTRAINT "agent_keys_scopes";--> statement-breakpoint
ALTER TABLE "agent_keys" ADD CONSTRAINT "agent_keys_scopes" CHECK (cardinality("agent_keys"."scopes") > 0 AND "agent_keys"."scopes" <@ ARRAY['site', 'shop', 'admin', 'feed_write']::text[] AND (NOT ('feed_write' = ANY("agent_keys"."scopes")) OR 'admin' = ANY("agent_keys"."scopes")));