/**
 * AI agent keys (owner, 1 Dec 2026: "an MCP for future AI agents and for Claude Code to read live
 * data"). A key lets an MCP client read through /agent/mcp, never write: no bet, payout, credit or
 * setting changes. Each key has scopes, and a scope names what its tools may read:
 *   - site: what nahubet.com shows (matches, odds, results);
 *   - shop: the agent shops (agents, shops, top-up balances, sales dashboards);
 *   - admin: back-office figures (owner reports from the ledger, service health, feed and
 *     boards, the feed review queue, liabilities, money waiting): amounts and counts, never a
 *     player's personal data;
 *   - feed_write (owner, 2 Dec 2026: "fix issues through the MCP, in a safest way"): the one scope
 *     that writes, and only in the feed review queue: dismiss an item that moves no money, map a
 *     name to a team or competition, add a team. Never a result, a price, a kickoff, money, a
 *     setting, staff, keys or player data. It needs `admin` too (to read what it decides), is
 *     never given to a key made before it, and acts as the admin who made the key (that admin's
 *     role must allow the decision, now).
 * A key is shown once when made; only its SHA-256 is stored. It always expires.
 */
export const AGENT_SCOPES = ['site', 'shop', 'admin', 'feed_write'] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];
/** The scopes that write (anything else only reads). */
export const AGENT_WRITE_SCOPES: readonly AgentScope[] = ['feed_write'];

export const AGENT_KEY_PREFIX = 'nhb_agent_';
/** 32 random bytes: 43 base64url characters after the prefix. */
export const AGENT_KEY_BYTES = 32;
const AGENT_KEY_RE = /^nhb_agent_[A-Za-z0-9_-]{43}$/;
/** Characters of the key shown in the back office after the prefix (to tell keys apart). */
export const AGENT_KEY_HINT_CHARS = 6;
export const AGENT_KEY_DEFAULT_DAYS = 90;
export const AGENT_KEY_MAX_DAYS = 365;
/** The longest name of a key ("Claude Code, owner's laptop"). */
export const AGENT_KEY_NAME_MAX = 60;

export function isAgentScope(value: unknown): value is AgentScope {
  return typeof value === 'string' && (AGENT_SCOPES as readonly string[]).includes(value);
}

/**
 * Scopes in their fixed order without repeats; null when one is unknown, none is given, or
 * `feed_write` comes without `admin`.
 */
export function normalizeAgentScopes(scopes: readonly string[]): AgentScope[] | null {
  if (scopes.length === 0 || !scopes.every(isAgentScope)) return null;
  if (scopes.includes('feed_write') && !scopes.includes('admin')) return null;
  return AGENT_SCOPES.filter((scope) => scopes.includes(scope));
}

/** Whether text has the shape of an agent key (no database lookup). */
export function isAgentKey(text: string): boolean {
  return AGENT_KEY_RE.test(text);
}

/** A key from 32 random bytes: the prefix and their base64url form (no padding). */
export function agentKeyFromBytes(bytes: Uint8Array): string {
  if (bytes.length !== AGENT_KEY_BYTES)
    throw new RangeError(`an agent key needs ${AGENT_KEY_BYTES} bytes`);
  return `${AGENT_KEY_PREFIX}${base64url(bytes)}`;
}

/** What the back office shows of a key: the prefix and its first characters. */
export function agentKeyHint(key: string): string {
  return `${key.slice(0, AGENT_KEY_PREFIX.length + AGENT_KEY_HINT_CHARS)}…`;
}

/** When a key made at `now` for `days` days stops working; null for a day count out of range. */
export function agentKeyExpiry(now: Date, days: number): Date | null {
  if (!Number.isInteger(days) || days < 1 || days > AGENT_KEY_MAX_DAYS) return null;
  return new Date(now.getTime() + days * 86_400_000);
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function base64url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const n = (a << 16) | (b << 8) | c;
    const left = bytes.length - i;
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]!;
    if (left > 1) out += ALPHABET[(n >> 6) & 63]!;
    if (left > 2) out += ALPHABET[n & 63]!;
  }
  return out;
}
