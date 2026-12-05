import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainError } from '../src/errors';
import {
  AGENT_KEY_AUDIT,
  authenticateAgentKey,
  createAgentKey,
  listAgentKeys,
  revokeAgentKey,
} from '../src/platform/index';
import { adminUsers, agentKeys, auditLog } from '../src/schema/index';
import { createTestDatabase } from '../src/testing';
import { dropTestDatabase } from './helpers';

/**
 * AI agent keys (owner, 1 Dec 2026): made by an admin, shown once, only the SHA-256 kept; they
 * read until they expire or are revoked; the audit trail never holds a key.
 */

type TestDb = Awaited<ReturnType<typeof createTestDatabase>>;
let handle: TestDb;
let adminId: string;
const NOW = new Date('2026-12-01T09:00:00Z');
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
const json = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? String(v) : v));

beforeAll(async () => {
  handle = await createTestDatabase();
  const [row] = await handle.db
    .insert(adminUsers)
    .values({
      email: 'agent-keys@example.com',
      passwordHash: 'not-a-real-hash',
      displayName: 'Key Maker',
      role: 'admin',
    })
    .returning({ id: adminUsers.id });
  adminId = row!.id;
});

afterAll(async () => {
  await dropTestDatabase(handle);
});

describe('AI agent keys', () => {
  it('makes a key shown once, keeps only its hash, and lets it read until revoked', async () => {
    const { key, agentKey } = await handle.db.transaction((tx) =>
      createAgentKey(tx, {
        name: '  Claude Code, laptop ',
        scopes: ['admin', 'site'],
        days: 30,
        adminId,
        now: NOW,
        ip: '10.0.0.1',
      }),
    );
    expect(key).toMatch(/^nhb_agent_[A-Za-z0-9_-]{43}$/);
    expect(agentKey).toMatchObject({
      name: 'Claude Code, laptop',
      scopes: ['site', 'admin'],
      hint: `${key.slice(0, 16)}…`,
      createdBy: 'Key Maker',
      status: 'active',
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(agentKey.expiresAt.toISOString()).toBe('2026-12-31T09:00:00.000Z');

    // Only the SHA-256 is stored; the audit trail names the key by its hint, never in full.
    const [stored] = await handle.db.select().from(agentKeys).where(eq(agentKeys.id, agentKey.id));
    expect(stored?.keyHash).toBe(createHash('sha256').update(key).digest('hex'));
    const audits = await handle.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.targetId, agentKey.id));
    expect(audits.map((a) => a.action)).toEqual([AGENT_KEY_AUDIT.created]);
    expect(json(audits)).not.toContain(key);
    expect(json(stored)).not.toContain(key.slice(16));

    // It reads, and the call is noted (at most once a minute).
    expect(await authenticateAgentKey(handle.db, key, minutes(1))).toEqual({
      keyId: agentKey.id,
      name: 'Claude Code, laptop',
      scopes: ['site', 'admin'],
      createdBy: adminId,
    });
    await authenticateAgentKey(handle.db, key, new Date(minutes(1).getTime() + 30_000));
    const used = (await listAgentKeys(handle.db, minutes(2))).find((k) => k.id === agentKey.id);
    expect(used?.lastUsedAt?.toISOString()).toBe(minutes(1).toISOString());

    // Revoked: it stops at once; revoking again changes nothing and is audited once.
    const revoked = await handle.db.transaction((tx) =>
      revokeAgentKey(tx, { id: agentKey.id, adminId, now: minutes(3) }),
    );
    expect(revoked.status).toBe('revoked');
    expect(await authenticateAgentKey(handle.db, key, minutes(4))).toBeNull();
    await handle.db.transaction((tx) =>
      revokeAgentKey(tx, { id: agentKey.id, adminId, now: minutes(5) }),
    );
    const after = await handle.db.select().from(auditLog).where(eq(auditLog.targetId, agentKey.id));
    expect(after.map((a) => a.action).sort()).toEqual(
      [AGENT_KEY_AUDIT.created, AGENT_KEY_AUDIT.revoked].sort(),
    );
  });

  it('stops reading when the key expires, and refuses what is not a live key', async () => {
    const { key } = await handle.db.transaction((tx) =>
      createAgentKey(tx, { name: 'Short', scopes: ['shop'], days: 1, adminId, now: NOW }),
    );
    expect(await authenticateAgentKey(handle.db, key, minutes(60))).not.toBeNull();
    expect(await authenticateAgentKey(handle.db, key, minutes(24 * 60))).toBeNull();
    const listed = (await listAgentKeys(handle.db, minutes(24 * 60))).find(
      (k) => k.name === 'Short',
    );
    expect(listed).toMatchObject({ name: 'Short', status: 'expired' });
    for (const wrong of ['', 'Bearer x', `${key.slice(0, -1)}A`, key.toUpperCase()]) {
      expect(await authenticateAgentKey(handle.db, wrong, minutes(5)), wrong).toBeNull();
    }
  });

  it('refuses a bad name, no or unknown scopes and a lifetime out of range', async () => {
    const make = (over: Partial<{ name: string; scopes: readonly string[]; days: number }>) =>
      handle.db.transaction((tx) =>
        createAgentKey(tx, { name: 'Bad', scopes: ['site'], days: 30, adminId, now: NOW, ...over }),
      );
    for (const [over, code] of [
      [{ name: '   ' }, 'invalid_name'],
      [{ name: 'x'.repeat(61) }, 'invalid_name'],
      [{ scopes: [] }, 'invalid_scopes'],
      [{ scopes: ['site', 'write'] }, 'invalid_scopes'],
      // A writing scope reads what it changes through admin (owner, 2 and 3 Dec 2026).
      [{ scopes: ['site', 'feed_write'] }, 'invalid_scopes'],
      [{ scopes: ['site', 'trading_write'] }, 'invalid_scopes'],
      [{ scopes: ['shop', 'settings_write'] }, 'invalid_scopes'],
      [{ days: 0 }, 'invalid_expiry'],
      [{ days: 366 }, 'invalid_expiry'],
    ] as const) {
      await expect(make(over)).rejects.toSatisfy(
        (error: unknown) => error instanceof DomainError && error.code === code,
      );
    }
    await expect(
      handle.db.transaction((tx) =>
        revokeAgentKey(tx, { id: '00000000-0000-4000-8000-000000000000', adminId, now: NOW }),
      ),
    ).rejects.toBeInstanceOf(DomainError);
  });

  it('takes feed_write only with admin, and the database refuses it alone', async () => {
    const { agentKey } = await handle.db.transaction((tx) =>
      createAgentKey(tx, {
        name: 'Claude fixes',
        scopes: ['feed_write', 'admin'],
        days: 30,
        adminId,
        now: NOW,
      }),
    );
    expect(agentKey.scopes).toEqual(['admin', 'feed_write']);
    await expect(
      handle.db
        .update(agentKeys)
        .set({ scopes: ['feed_write'] })
        .where(eq(agentKeys.id, agentKey.id)),
    ).rejects.toThrow();
  });

  it('takes trading_write and settings_write only with admin (owner, 3 Dec 2026)', async () => {
    const { agentKey } = await handle.db.transaction((tx) =>
      createAgentKey(tx, {
        name: 'Claude trading',
        scopes: ['settings_write', 'trading_write', 'admin'],
        days: 30,
        adminId,
        now: NOW,
      }),
    );
    expect(agentKey.scopes).toEqual(['admin', 'trading_write', 'settings_write']);
    for (const scopes of [['trading_write'], ['site', 'settings_write'], ['admin', 'write']]) {
      await expect(
        handle.db.update(agentKeys).set({ scopes }).where(eq(agentKeys.id, agentKey.id)),
      ).rejects.toThrow();
    }
  });
});
