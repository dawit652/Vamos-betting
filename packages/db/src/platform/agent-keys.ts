import { createHash, randomBytes as nodeRandomBytes } from 'node:crypto';
import {
  AGENT_KEY_BYTES,
  AGENT_KEY_NAME_MAX,
  agentKeyExpiry,
  agentKeyFromBytes,
  agentKeyHint,
  isAgentKey,
  normalizeAgentScopes,
  type AgentScope,
} from '@vamos/core';
import { and, desc, eq, gt, isNull, lt, or } from 'drizzle-orm';
import { domainBadRequest, domainNotFound } from '../errors';
import type { DbExecutor } from '../ledger/types';
import { adminUsers } from '../schema/accounts';
import { agentKeys } from '../schema/agents';
import { writeAudit } from './audit';

/**
 * AI agent keys (owner, 1 Dec 2026; core agent-keys.ts): made and revoked by an admin, used by an
 * MCP client to read through /agent/mcp. The key itself is returned once by createAgentKey and
 * never stored, logged or audited: only its SHA-256, and a hint of its first characters.
 */
export const AGENT_KEY_AUDIT = {
  created: 'agent_key.created',
  revoked: 'agent_key.revoked',
} as const;

/** last_used_at is written at most this often per key. */
const LAST_USED_RESOLUTION_MS = 60_000;

export type AgentKeyStatus = 'active' | 'expired' | 'revoked';

export interface AgentKeyView {
  id: string;
  name: string;
  scopes: AgentScope[];
  hint: string;
  createdBy: string;
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  status: AgentKeyStatus;
}

/** Who is calling: a live key's id, name and scopes. */
export interface AgentPrincipal {
  keyId: string;
  name: string;
  scopes: AgentScope[];
  /** The admin who made the key: a `feed_write` decision is taken as them, with their role now. */
  createdBy: string;
}

const sha256Hex = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

const columns = {
  id: agentKeys.id,
  name: agentKeys.name,
  scopes: agentKeys.scopes,
  hint: agentKeys.hint,
  createdBy: adminUsers.displayName,
  createdAt: agentKeys.createdAt,
  expiresAt: agentKeys.expiresAt,
  lastUsedAt: agentKeys.lastUsedAt,
  revokedAt: agentKeys.revokedAt,
};

interface Row {
  id: string;
  name: string;
  scopes: string[];
  hint: string;
  createdBy: string;
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

function view(row: Row, now: Date): AgentKeyView {
  const status: AgentKeyStatus =
    row.revokedAt !== null ? 'revoked' : row.expiresAt <= now ? 'expired' : 'active';
  return { ...row, scopes: normalizeAgentScopes(row.scopes) ?? [], status };
}

async function readKey(exec: DbExecutor, id: string, now: Date): Promise<AgentKeyView | null> {
  const [row] = await exec
    .select(columns)
    .from(agentKeys)
    .innerJoin(adminUsers, eq(adminUsers.id, agentKeys.createdBy))
    .where(eq(agentKeys.id, id))
    .limit(1);
  return row === undefined ? null : view(row, now);
}

export interface CreateAgentKeyInput {
  name: string;
  scopes: readonly string[];
  /** Days until it expires (1 to 365). */
  days: number;
  adminId: string;
  now: Date;
  ip?: string | null;
  randomBytes?: (size: number) => Uint8Array;
}

/** A new key: the key itself (shown once, never stored) and what the back office lists. */
export async function createAgentKey(
  exec: DbExecutor,
  input: CreateAgentKeyInput,
): Promise<{ key: string; agentKey: AgentKeyView }> {
  const name = input.name.trim();
  if (name.length === 0 || name.length > AGENT_KEY_NAME_MAX) {
    throw domainBadRequest(
      'invalid_name',
      `Give the key a name of 1 to ${AGENT_KEY_NAME_MAX} characters.`,
    );
  }
  const scopes = normalizeAgentScopes(input.scopes);
  if (scopes === null) {
    throw domainBadRequest('invalid_scopes', 'Choose at least one of site, shop and admin.');
  }
  const expiresAt = agentKeyExpiry(input.now, input.days);
  if (expiresAt === null) {
    throw domainBadRequest('invalid_expiry', 'A key lasts 1 to 365 days.');
  }
  const key = agentKeyFromBytes((input.randomBytes ?? nodeRandomBytes)(AGENT_KEY_BYTES));
  const hint = agentKeyHint(key);
  const [created] = await exec
    .insert(agentKeys)
    .values({
      name,
      scopes,
      keyHash: sha256Hex(key),
      hint,
      createdBy: input.adminId,
      createdAt: input.now,
      expiresAt,
    })
    .returning({ id: agentKeys.id });
  if (created === undefined) throw new Error('agent_keys insert returned no row');
  await writeAudit(exec, {
    actorType: 'admin',
    actorId: input.adminId,
    action: AGENT_KEY_AUDIT.created,
    targetType: 'agent_key',
    targetId: created.id,
    metadata: { name, scopes, hint, expiresAt },
    ip: input.ip ?? null,
  });
  const agentKey = await readKey(exec, created.id, input.now);
  if (agentKey === null) throw new Error('agent key not found after insert');
  return { key, agentKey };
}

/** Every key, newest first. */
export async function listAgentKeys(exec: DbExecutor, now: Date): Promise<AgentKeyView[]> {
  const rows = await exec
    .select(columns)
    .from(agentKeys)
    .innerJoin(adminUsers, eq(adminUsers.id, agentKeys.createdBy))
    .orderBy(desc(agentKeys.createdAt), desc(agentKeys.id));
  return rows.map((row) => view(row, now));
}

/** Stops a key at once. Revoking a revoked key changes nothing. */
export async function revokeAgentKey(
  exec: DbExecutor,
  input: { id: string; adminId: string; now: Date; ip?: string | null },
): Promise<AgentKeyView> {
  const [revoked] = await exec
    .update(agentKeys)
    .set({ revokedAt: input.now, revokedBy: input.adminId })
    .where(and(eq(agentKeys.id, input.id), isNull(agentKeys.revokedAt)))
    .returning({ id: agentKeys.id, name: agentKeys.name, hint: agentKeys.hint });
  if (revoked !== undefined) {
    await writeAudit(exec, {
      actorType: 'admin',
      actorId: input.adminId,
      action: AGENT_KEY_AUDIT.revoked,
      targetType: 'agent_key',
      targetId: revoked.id,
      metadata: { name: revoked.name, hint: revoked.hint },
      ip: input.ip ?? null,
    });
  }
  const agentKey = await readKey(exec, input.id, input.now);
  if (agentKey === null) throw domainNotFound('Agent key');
  return agentKey;
}

/**
 * The live key behind `key`, or null (not a key's shape, unknown, revoked or expired). Notes the
 * call in last_used_at at most once a minute.
 */
export async function authenticateAgentKey(
  exec: DbExecutor,
  key: string,
  now: Date,
): Promise<AgentPrincipal | null> {
  if (!isAgentKey(key)) return null;
  const [row] = await exec
    .select({
      id: agentKeys.id,
      name: agentKeys.name,
      scopes: agentKeys.scopes,
      createdBy: agentKeys.createdBy,
      lastUsedAt: agentKeys.lastUsedAt,
    })
    .from(agentKeys)
    .where(
      and(
        eq(agentKeys.keyHash, sha256Hex(key)),
        isNull(agentKeys.revokedAt),
        gt(agentKeys.expiresAt, now),
      ),
    )
    .limit(1);
  if (row === undefined) return null;
  if (
    row.lastUsedAt === null ||
    now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_RESOLUTION_MS
  ) {
    await exec
      .update(agentKeys)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(agentKeys.id, row.id),
          or(
            isNull(agentKeys.lastUsedAt),
            lt(agentKeys.lastUsedAt, new Date(now.getTime() - LAST_USED_RESOLUTION_MS)),
          ),
        ),
      );
  }
  return {
    keyId: row.id,
    name: row.name,
    scopes: normalizeAgentScopes(row.scopes) ?? [],
    createdBy: row.createdBy,
  };
}
