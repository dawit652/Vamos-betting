import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { adminUsers } from './accounts';

/**
 * AI agent keys (owner, 1 Dec 2026; core agent-keys.ts): an MCP client reads through /agent/mcp
 * with one of these, never writes. Made and revoked by an admin in the back office; the key is
 * shown once and only its SHA-256 is kept. Every key expires.
 */
export const agentKeys = pgTable(
  'agent_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    /** Of core AGENT_SCOPES, in their order: site, shop, admin. */
    scopes: text('scopes').array().notNull(),
    /** SHA-256 (hex) of the whole key. */
    keyHash: text('key_hash').notNull().unique(),
    /** The key's first characters, shown in the back office to tell keys apart. */
    hint: text('hint').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => adminUsers.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** Last call (written at most once a minute). */
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: uuid('revoked_by').references(() => adminUsers.id),
  },
  (t) => [
    index('agent_keys_created_idx').on(t.createdAt),
    check('agent_keys_hash_hex', sql`${t.keyHash} ~ '^[0-9a-f]{64}$'`),
    check(
      'agent_keys_scopes',
      sql`cardinality(${t.scopes}) > 0 AND ${t.scopes} <@ ARRAY['site', 'shop', 'admin', 'feed_write', 'trading_write', 'results_write', 'settings_write']::text[] AND (NOT (${t.scopes} && ARRAY['feed_write', 'trading_write', 'results_write', 'settings_write']::text[]) OR 'admin' = ANY(${t.scopes}))`,
    ),
    check('agent_keys_name', sql`length(${t.name}) BETWEEN 1 AND 60`),
    check('agent_keys_expiry', sql`${t.expiresAt} > ${t.createdAt}`),
    check('agent_keys_revoked', sql`(${t.revokedAt} IS NULL) = (${t.revokedBy} IS NULL)`),
  ],
);
