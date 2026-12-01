import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  AGENT_KEY_BYTES,
  agentKeyExpiry,
  agentKeyFromBytes,
  agentKeyHint,
  isAgentKey,
  isAgentScope,
  normalizeAgentScopes,
} from './agent-keys';

describe('AI agent keys (owner, 1 Dec 2026)', () => {
  it('makes a key of 32 random bytes, the same as base64url, that passes its own check', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 32, maxLength: 32 }), (bytes) => {
        const key = agentKeyFromBytes(bytes);
        expect(key).toBe(`nhb_agent_${Buffer.from(bytes).toString('base64url')}`);
        expect(isAgentKey(key)).toBe(true);
        expect(agentKeyHint(key)).toBe(`${key.slice(0, 16)}…`);
      }),
    );
    expect(() => agentKeyFromBytes(new Uint8Array(AGENT_KEY_BYTES - 1))).toThrow(RangeError);
  });

  it('refuses what is not a key', () => {
    const good = agentKeyFromBytes(new Uint8Array(32).fill(7));
    for (const text of [
      '',
      'nhb_agent_',
      `${good}x`,
      good.slice(0, -1),
      good.replace('nhb_', 'xyz_'),
      `${good.slice(0, -1)}=`,
      ` ${good}`,
    ]) {
      expect(isAgentKey(text), text).toBe(false);
    }
  });

  it('keeps the scopes in their order, without repeats, and refuses unknown or none', () => {
    expect(normalizeAgentScopes(['admin', 'site', 'admin'])).toEqual(['site', 'admin']);
    expect(normalizeAgentScopes(['shop'])).toEqual(['shop']);
    expect(normalizeAgentScopes([])).toBeNull();
    expect(normalizeAgentScopes(['site', 'write'])).toBeNull();
    expect(isAgentScope('admin')).toBe(true);
    expect(isAgentScope('players')).toBe(false);
  });

  it('expires after 1 to 365 days, never never', () => {
    const now = new Date('2026-12-01T10:00:00Z');
    expect(agentKeyExpiry(now, 90)?.toISOString()).toBe('2027-03-01T10:00:00.000Z');
    expect(agentKeyExpiry(now, 365)).not.toBeNull();
    for (const days of [0, -1, 366, 1.5, Number.NaN]) expect(agentKeyExpiry(now, days)).toBeNull();
  });
});
