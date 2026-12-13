import { type MarketTypeCode, parseHandicap, parseLine, selectionsFor } from '@vamos/core';
import { handicapSignsAgree, type BoardMarket, type BoardMatch } from './board';
import { decimalToMilli } from './odds-price';

/**
 * meribets' board as the owner's mr-r proxy serves it (owner, 13 Dec 2026: mr-r in place of mr-z;
 * docs/plans/mr-r-board.md). mr-r keeps the upcoming football matches of the site's best leagues (up
 * to 1600, kicking off within 14 days) with the main line of their main markets, and renews their
 * prices in the background (`GET /api/top`). A reader takes the whole feed once, then only what
 * changed after the last answer's `next` (`removed` ids, then the matches as they are now; `reset`
 * starts over, as after every restart of mr-r). Reading it makes mr-r ask meribets nothing. Read as a
 * price source only: the pricing step removes meribets' margin and applies ours, and only while the
 * back office switch `meribets_pricing` is on. Pure: no I/O.
 */

export const MERIBETS_BOARD = 'meribets';
/** meribets' sport id for football. */
export const MERIBETS_FOOTBALL = 6046;

/** mr-r's feed: the whole of it (`since` null), else what changed after an answer's `next`. */
export const mrrTopPath = (since: number | null): string =>
  since === null
    ? `/api/top?sport=${MERIBETS_FOOTBALL}`
    : `/api/top?sport=${MERIBETS_FOOTBALL}&since=${since}`;

/** One match of mr-r's feed as it was last served. */
export interface MrrTopMatch {
  id: string;
  leagueId: string;
  league: string | null;
  country: string | null;
  home: string | null;
  away: string | null;
  kickoff: Date;
  /** When meribets last gave the prices (changed or not); null: not asked for yet. */
  oddsAt: Date | null;
  /** The markets as mr-r serves them; null until mr-r first asked for them. */
  markets: unknown[] | null;
}

/** One answer of `/api/top`. */
export interface MrrTopPage {
  next: number;
  /** True: the answer holds the whole feed (mr-r restarted, or the reader fell too far behind). */
  reset: boolean;
  more: boolean;
  /** True while mr-r has not ranked the leagues since it started, or for 15 minutes. */
  stale: boolean;
  updatedAt: Date | null;
  removed: string[];
  matches: MrrTopMatch[];
}

/** The feed as the reader rebuilt it from the answers so far (kept in memory). */
export interface MrrTopState {
  /** The change number to read on from; null: read the whole feed. */
  next: number | null;
  matches: Map<string, MrrTopMatch>;
  updatedAt: Date | null;
  stale: boolean;
}

export const newMrrTopState = (): MrrTopState => ({
  next: null,
  matches: new Map(),
  updatedAt: null,
  stale: true,
});

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
const idOf = (value: unknown): string | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? String(value)
    : typeof value === 'string' && /^\d{1,15}$/.test(value)
      ? value
      : null;
function dateOf(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}

function matchOf(raw: unknown): MrrTopMatch | null {
  if (!isObject(raw)) return null;
  const id = idOf(raw.id);
  const leagueId = idOf(raw.leagueId);
  const kickoff = dateOf(raw.kickoff);
  if (id === null || leagueId === null || kickoff === null) return null;
  if (raw.sportId !== undefined && raw.sportId !== MERIBETS_FOOTBALL) return null;
  return {
    id,
    leagueId,
    league: text(raw.league),
    country: text(raw.country),
    home: text(raw.home),
    away: text(raw.away),
    kickoff,
    oddsAt: dateOf(raw.oddsAt),
    markets: Array.isArray(raw.markets) ? (raw.markets as unknown[]) : null,
  };
}

/** An answer of `/api/top`, or null when the body is not one. Matches that cannot be read are left out. */
export function parseMrrTopPage(body: string): MrrTopPage | null {
  let doc: unknown;
  try {
    doc = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isObject(doc) || !Array.isArray(doc.matches)) return null;
  if (typeof doc.next !== 'number' || !Number.isSafeInteger(doc.next) || doc.next < 0) return null;
  const removed = Array.isArray(doc.removed)
    ? doc.removed.map(idOf).filter((id): id is string => id !== null)
    : [];
  const matches: MrrTopMatch[] = [];
  for (const raw of doc.matches) {
    const match = matchOf(raw);
    if (match !== null) matches.push(match);
  }
  return {
    next: doc.next,
    reset: doc.reset === true,
    more: doc.more === true,
    stale: doc.stale === true,
    updatedAt: dateOf(doc.updatedAt),
    removed,
    matches,
  };
}

/**
 * The feed after one answer: a whole read (`whole`, the reader asked without `since`) or a reset
 * replaces it; otherwise the removed matches go, then the matches served replace theirs.
 */
export function foldMrrTopPage(state: MrrTopState, page: MrrTopPage, whole: boolean): MrrTopState {
  const anew = whole || page.reset;
  const matches = anew ? new Map<string, MrrTopMatch>() : new Map(state.matches);
  if (!anew) for (const id of page.removed) matches.delete(id);
  for (const match of page.matches) matches.set(match.id, match);
  return {
    next: page.next,
    matches,
    updatedAt: page.updatedAt ?? state.updatedAt,
    stale: page.stale,
  };
}

/** meribets' market name to the Vamos type, its selections by name and the kind of line. */
const MARKETS: Readonly<
  Record<
    string,
    { type: MarketTypeCode; line: 'none' | 'total' | 'handicap'; codes?: Record<string, string> }
  >
> = {
  'Match Result': { type: '1x2', line: 'none', codes: { W1: '1', Draw: 'X', W2: '2' } },
  'Double Chance': { type: 'dc', line: 'none', codes: { '1X': '1X', '12': '12', X2: 'X2' } },
  'Both Teams To Score': { type: 'btts', line: 'none', codes: { Yes: 'yes', No: 'no' } },
  // "Over (2.5)" / "Under (2.5)": the match's goals, never a team's (their markets are named so).
  'Total Goals': { type: 'ou', line: 'total' },
  // "<home> (-0.75)" / "<away> (+0.75)": the line is the home team's.
  'Asian Handicap': { type: 'ah', line: 'handicap' },
};

const TOTAL = /^(Over|Under) \((\d{1,2}(?:\.\d{1,2})?)\)$/;
const HANDICAP = /^(.+) \(([+-]?\d{1,2}(?:\.\d{1,2})?)\)$/;

/** The Vamos line of a total or handicap, or null when it cannot be offered. */
function lineOf(kind: 'total' | 'handicap', value: number): string | null {
  try {
    if (kind === 'total') return String(parseLine(String(value)));
    return String(parseHandicap(String(value + 0)));
  } catch {
    return null;
  }
}

/** One line of a known market as a Vamos market, or null when it is not a complete open book. */
function marketOf(
  spec: (typeof MARKETS)[string],
  selections: unknown,
  home: string,
  away: string,
): BoardMarket | null {
  if (!Array.isArray(selections)) return null;
  const order = selectionsFor(spec.type);
  const found = new Map<string, number>();
  let value: number | null = null;
  for (const raw of selections) {
    if (!isObject(raw) || raw.open !== true) return null;
    const name = text(raw.name);
    const price = decimalToMilli(raw.price);
    if (name === null || price === null || !price.ok) return null;
    let code: string | undefined;
    if (spec.codes !== undefined) {
      code = spec.codes[name];
    } else if (spec.line === 'total') {
      const m = TOTAL.exec(name);
      if (m === null) return null;
      const total = Number(m[2]);
      if (value !== null && value !== total) return null;
      value = total;
      code = m[1] === 'Over' ? 'over' : 'under';
    } else {
      const m = HANDICAP.exec(name);
      if (m === null) return null;
      const side = m[1] === home ? '1' : m[1] === away ? '2' : undefined;
      if (side === undefined) return null;
      // Both sides carry the line: the home team's as it is, the away team's the other way round.
      const homeLine = side === '1' ? Number(m[2]) : -Number(m[2]);
      if (value !== null && Math.round(value * 100) !== Math.round(homeLine * 100)) return null;
      value = homeLine;
      code = side;
    }
    if (code === undefined || found.has(code)) return null;
    found.set(code, price.milli);
  }
  if (found.size !== order.length) return null;
  let line: string | null = null;
  if (spec.line !== 'none') {
    if (value === null) return null;
    line = lineOf(spec.line, value);
    if (line === null) return null;
  }
  return {
    type: spec.type,
    line,
    prices: order.map((code) => ({ code, priceMilli: found.get(code)! })),
  };
}

/**
 * The markets Vamos can settle, by name only when certain (fail closed): complete open books, a
 * market met twice trusted in neither copy, a market of one half or period (`sequence`) never, and
 * the handicaps only when their sign agrees with the 1X2 (handicapSignsAgree). Others of a known
 * name count as dropped.
 */
export function meribetsMarkets(
  markets: readonly unknown[] | null,
  home: string,
  away: string,
): { markets: BoardMarket[]; dropped: number } {
  const kept: BoardMarket[] = [];
  const seen = new Set<string>();
  const twice = new Set<string>();
  let dropped = 0;
  for (const raw of markets ?? []) {
    if (!isObject(raw)) continue;
    const name = text(raw.name);
    const spec = name === null ? undefined : MARKETS[name];
    if (spec === undefined) continue;
    if (raw.sequence !== undefined && raw.sequence !== null) {
      dropped += 1;
      continue;
    }
    const lines = Array.isArray(raw.lines) ? (raw.lines as unknown[]) : [];
    if (lines.length === 0) dropped += 1;
    for (const rawLine of lines) {
      const market = isObject(rawLine) ? marketOf(spec, rawLine.selections, home, away) : null;
      if (market === null) {
        dropped += 1;
        continue;
      }
      const key = `${market.type}:${market.line ?? ''}`;
      if (seen.has(key)) twice.add(key);
      seen.add(key);
      kept.push(market);
    }
  }
  let out = kept.filter((m) => !twice.has(`${m.type}:${m.line ?? ''}`));
  dropped += kept.length - out.length;
  if (out.some((m) => m.type === 'ah') && !handicapSignsAgree(out)) {
    const plain = out.filter((m) => m.type !== 'ah');
    dropped += out.length - plain.length;
    out = plain;
  }
  return { markets: out, dropped };
}

/**
 * The football matches of the feed, as the board pipeline takes them, each priced as of `oddsAt`.
 * A match is `expired` once its kickoff has passed (mr-r drops it then). One whose teams or league
 * mr-r has no name for yet is left out (counted in `unnamed`).
 */
export function meribetsMatches(
  state: MrrTopState,
  now: Date,
): { matches: BoardMatch[]; unnamed: number } {
  const matches: BoardMatch[] = [];
  let unnamed = 0;
  for (const m of state.matches.values()) {
    if (m.home === null || m.away === null || m.home === m.away || m.league === null) {
      unnamed += 1;
      continue;
    }
    const { markets, dropped } = meribetsMarkets(m.markets, m.home, m.away);
    matches.push({
      id: m.id,
      home: m.home,
      away: m.away,
      kickoff: m.kickoff,
      leagueKey: `mb-${m.leagueId}`,
      leagueName: m.league,
      leagueGroup: m.country,
      sportTypeId: MERIBETS_FOOTBALL,
      expired: m.kickoff.getTime() <= now.getTime(),
      markets,
      dropped,
      pricesAt: m.oddsAt,
    });
  }
  return { matches, unnamed };
}
