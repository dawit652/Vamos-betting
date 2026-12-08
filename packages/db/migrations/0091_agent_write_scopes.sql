-- More writing scopes of AI agent keys (owner, 3 and 4 Dec 2026: "the MCP should be able to write or
-- flip switches on the admin dashboard", "Claude Code approve odds and other fixes"): trading_write
-- opens betting, approves price moves and takes kickoffs, results_write applies results,
-- settings_write flips the feed switches; each needs admin, never on an existing key
-- (core agent-keys.ts, apps/api/src/modules/agent/tools.ts).
ALTER TABLE "agent_keys" DROP CONSTRAINT "agent_keys_scopes";--> statement-breakpoint
ALTER TABLE "agent_keys" ADD CONSTRAINT "agent_keys_scopes" CHECK (cardinality("agent_keys"."scopes") > 0 AND "agent_keys"."scopes" <@ ARRAY['site', 'shop', 'admin', 'feed_write', 'trading_write', 'results_write', 'settings_write']::text[] AND (NOT ("agent_keys"."scopes" && ARRAY['feed_write', 'trading_write', 'results_write', 'settings_write']::text[]) OR 'admin' = ANY("agent_keys"."scopes")));