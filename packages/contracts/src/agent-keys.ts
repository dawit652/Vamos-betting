import { z } from 'zod';
import { IsoDateTime } from './common';

/**
 * AI agent keys (owner, 1 Dec 2026): Back office → AI agent access makes, lists and revokes the
 * keys an MCP client reads with (POST /agent/mcp). The scopes are core AGENT_SCOPES.
 *   GET  /admin/agent-keys               (staff.manage)
 *   POST /admin/agent-keys               (staff.manage) → the key, shown once
 *   POST /admin/agent-keys/:id/revoke    (staff.manage)
 */
export const AGENT_KEY_SCOPES = [
  'site',
  'shop',
  'admin',
  'feed_write',
  'trading_write',
  'results_write',
  'settings_write',
] as const;
/** The scopes that write; each needs `admin` too (core AGENT_WRITE_SCOPES). */
export const AGENT_KEY_WRITE_SCOPES = [
  'feed_write',
  'trading_write',
  'results_write',
  'settings_write',
] as const;
export const AgentKeyScopeSchema = z.enum(AGENT_KEY_SCOPES);
export type AgentKeyScope = z.infer<typeof AgentKeyScopeSchema>;

export const AgentKeyView = z.object({
  id: z.string(),
  name: z.string(),
  scopes: z.array(AgentKeyScopeSchema),
  /** The key's first characters, to tell keys apart (never the key). */
  hint: z.string(),
  createdBy: z.string(),
  createdAt: IsoDateTime,
  expiresAt: IsoDateTime,
  lastUsedAt: IsoDateTime.nullable(),
  revokedAt: IsoDateTime.nullable(),
  status: z.enum(['active', 'expired', 'revoked']),
});
export type AgentKeyView = z.infer<typeof AgentKeyView>;

export const AgentKeyListResponse = z.object({
  items: z.array(AgentKeyView),
  /** Where MCP clients connect (PUBLIC_API_URL + /agent/mcp). */
  mcpUrl: z.string(),
});
export type AgentKeyListResponse = z.infer<typeof AgentKeyListResponse>;

export const CreateAgentKeyRequest = z.strictObject({
  name: z.string().trim().min(1).max(60),
  scopes: z
    .array(AgentKeyScopeSchema)
    .min(1)
    .max(AGENT_KEY_SCOPES.length)
    // A writing scope reads what it changes through `admin` (core normalizeAgentScopes).
    .refine(
      (scopes) =>
        scopes.includes('admin') ||
        !scopes.some((scope) => (AGENT_KEY_WRITE_SCOPES as readonly string[]).includes(scope)),
      { message: 'a writing scope needs admin too' },
    ),
  days: z.number().int().min(1).max(365).default(90),
});
export type CreateAgentKeyRequest = z.infer<typeof CreateAgentKeyRequest>;

export const CreateAgentKeyResponse = z.object({
  /** The key itself: shown this once, never again. */
  key: z.string(),
  agentKey: AgentKeyView,
  mcpUrl: z.string(),
});
export type CreateAgentKeyResponse = z.infer<typeof CreateAgentKeyResponse>;

export const AgentKeyResponse = z.object({ agentKey: AgentKeyView });
export type AgentKeyResponse = z.infer<typeof AgentKeyResponse>;
