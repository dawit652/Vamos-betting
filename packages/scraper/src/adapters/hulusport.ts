import { type MarketTypeCode, parseHandicap, parseLine, selectionsFor } from '@vamos/core';
import type { ListedMatch, Market, Match } from '../hulu/types';
import { decimalToMilli } from './odds-price';

/**
 * Hulusport, a competitor's sportsbook, read as a price source (owner's decision of 14 Nov 2026,
 * docs/plans/hulusport-feed.md). Pure: no network, no clock.
 *
 * The scraper reads Hulusport's public sport API (https://api.hulusport.com) itself, with the
 * vendored mr-hulu client (../hulu, owner's decision of 8 Dec 2026: it replaces the mr-x service):
 * the prematch list for the matches, then each match's own document for its markets
 * (apps/scraper tasks/hulusport.ts). This module turns such a match into a board match.
 *
 * Only the markets Vamos can settle are kept, mapped onto its market types by the feed's market id
 * and checked by the market's name and every selection's template name: 3 way (1x2), Half-time
 * result (ht_1x2), Double chance (dc), Total goals over/under on half-point lines (ou), Both teams
 * to score (btts), Draw no bet (dnb), Handicap with tie on a non-zero whole line (eh) and Asian
 * handicap on a half or whole line (ah). The same six kinds as the Narobet board, plus the two
 * handicaps. A market is kept only when it is active, every one of its selections is listed,
 * active and priced, and nothing else is listed: a partial book cannot be re-margined. Quarter
 * lines, whole goal lines and correct scores are left out (the market factory prices its own).
 *
 * Handicaps: the API's `hcp` is the away side's handicap, so the home line is -hcp (on 7 Dec 2026
 * hcp "-1.0" priced the home side at 1.40, next to its 1X at 1.38). Every handicap of a match is
 * checked against its 1X2 (handicapSignsAgree); when one disagrees, or none can be checked, all of
 * the match's handicaps are left out rather than offered the wrong way round.
 *
 * The prices are Hulusport's, margin included. They are never shown as they are: the pricing step
 * (@vamos/feed priceBoardMarkets) removes the margin and applies ours.
 */

export const HULUSPORT_SOURCE_ID = 'hulusport';

/**
 * The board's ref of a match: 'e<match id>', also the feed ref of the event Nahubet lists for it
 * and the suffix of its board key ('hulusport:e<id>'). The letter keeps the API's ids apart from the
 * plain numbers of the retired mr-x board, whose ids came from another numbering.
 */
export const hulusportRef = (matchId: number): string => `e${matchId}`;

/** The board's key of a league: 't<tournament id>' (the same reason as hulusportRef). */
export const hulusportLeagueKey = (tournamentId: number): string => `t${tournamentId}`;

/** True for a ref or league key of the retired mr-x board (a plain number). */
export const isLegacyHulusportKey = (key: string): boolean => /^\d+$/.test(key);

/** One market of a board: the board's own prices (margin included) under Vamos selection codes. */
export interface BoardMarket {
  type: MarketTypeCode;
  /** The canonical line ('2.5', '-1') for 'ou', 'ah' and 'eh', else null. */
  line: string | null;
  /** Every selection of the market type, in display order. */
  prices: Array<{ code: string; priceMilli: number }>;
}

/** A Hulusport match as the board pipeline sees it (apps/scraper pipeline/board-events.ts). */
export interface BoardMatch {
  /** The board's ref of the match (hulusportRef). */
  id: string;
  home: string;
  away: string;
  kickoff: Date;
  /** The league's key (hulusportLeagueKey). */
  leagueKey: string;
  /** The league's name without its country ("Serie A"). */
  leagueName: string;
  /** The league's country or region (the API's category), when known. */
  leagueGroup: string | null;
  sportTypeId: number;
  /** True once the match is not an upcoming prematch match any more (started, over, called off). */
  expired: boolean;
  markets: BoardMarket[];
  /** Markets of a supported kind that were dropped (incomplete, suspended, a bad price or line). */
  dropped: number;
  /** When its markets were read; null when only the list was read (no markets). */
  pricesAt: Date | null;
}

type LineKind = 'none' | 'total' | 'handicap';

interface MarketSpec {
  type: MarketTypeCode;
  /** The market's English name, lower case (the API's template name). */
  name: string;
  /** Selection template name, lower case, to Vamos code. */
  codes: Readonly<Record<string, string>>;
  line: LineKind;
}

const THREE_WAY = { '{home}': '1', '{draw}': 'X', '{away}': '2' } as const;

/** The supported markets by the feed's market id. */
const MARKETS: Readonly<Record<string, MarketSpec>> = {
  '2': { type: '1x2', name: '3 way', codes: THREE_WAY, line: 'none' },
  '6832': { type: 'ht_1x2', name: 'half-time result', codes: THREE_WAY, line: 'none' },
  '7202': {
    type: 'dc',
    name: 'double chance',
    codes: { '{home} or {draw}': '1X', '{home} or {away}': '12', '{draw} or {away}': 'X2' },
    line: 'none',
  },
  '259': {
    type: 'ou',
    name: 'total goals over / under',
    codes: { 'over {hcp}': 'over', 'under {hcp}': 'under' },
    line: 'total',
  },
  '7079': {
    type: 'btts',
    name: 'both teams to score',
    codes: { yes: 'yes', no: 'no' },
    line: 'none',
  },
  '122': {
    type: 'dnb',
    name: 'draw no bet',
    codes: { '{home}': '1', '{away}': '2' },
    line: 'none',
  },
  '105': {
    type: 'eh',
    name: 'handicap with tie ({hcp_home})',
    codes: { '{home}': '1', 'handicap {draw}': 'X', '{away}': '2' },
    line: 'handicap',
  },
  '82': {
    type: 'ah',
    name: 'asian handicap ({hcp_home})',
    codes: { '{home}': '1', '{away}': '2' },
    line: 'handicap',
  },
};

const DECIMAL = /^[+-]?\d{1,2}(\.\d{1,4})?$/;

/** The Vamos line of a market, '' for a market without lines, null when it cannot be offered. */
function lineOf(spec: MarketSpec, specifiers: Readonly<Record<string, string>>): string | null {
  const keys = Object.keys(specifiers);
  if (spec.line === 'none') return keys.length === 0 ? '' : null;
  const hcp = specifiers.hcp;
  if (keys.length !== 1 || hcp === undefined || !DECIMAL.test(hcp)) return null;
  try {
    if (spec.line === 'total') return String(parseLine(String(Number(hcp))));
    // The home line is -hcp (see the module notes); + 0 turns -0 into 0.
    const home = String(-Number(hcp) + 0);
    return String(parseHandicap(home, { wholeOnly: spec.type === 'eh' }));
  } catch {
    return null; // whole or quarter totals, quarter handicaps, a level three-way handicap
  }
}

/** The board market of one API market, or null when it cannot be offered. */
function boardMarketOf(spec: MarketSpec, market: Market): BoardMarket | null {
  if (market.status !== 'active' || market.inPlay) return null;
  if (market.name.trim().toLowerCase() !== spec.name) return null;
  const line = lineOf(spec, market.specifiers);
  if (line === null) return null;
  const order = selectionsFor(spec.type);
  const found = new Map<string, number>();
  for (const outcome of market.outcomes) {
    const code = spec.codes[outcome.templateName.trim().toLowerCase()];
    const price = decimalToMilli(outcome.oddsRaw);
    if (code === undefined || !outcome.active || !price.ok || found.has(code)) return null;
    found.set(code, price.milli);
  }
  if (found.size !== order.length) return null;
  return {
    type: spec.type,
    line: line === '' ? null : line,
    prices: order.map((code) => ({ code, priceMilli: found.get(code)! })),
  };
}

const priceOf = (market: BoardMarket, code: string): number | undefined =>
  market.prices.find((p) => p.code === code)?.priceMilli;

/**
 * True when every handicap of a match agrees with its 1X2 (see the module notes): a home line of
 * at least +1 must price the home side shorter than its 1X2 win, one of -1 or below longer. Lines
 * nearer level are not checked (-0.5 is the home win itself). False without a 1X2 or without one
 * line that can be checked.
 */
export function handicapSignsAgree(markets: readonly BoardMarket[]): boolean {
  const threeWay = markets.find((m) => m.type === '1x2');
  const homeWin = threeWay === undefined ? undefined : priceOf(threeWay, '1');
  if (homeWin === undefined) return false;
  let checked = 0;
  for (const m of markets) {
    if ((m.type !== 'ah' && m.type !== 'eh') || m.line === null) continue;
    const line = Number(m.line);
    const home = priceOf(m, '1');
    if (Math.abs(line) < 1 || home === undefined) continue;
    if (home === homeWin || line > 0 !== home < homeWin) return false;
    checked += 1;
  }
  return checked > 0;
}

/** The markets Vamos can settle, mapped (see the module notes), and how many were dropped. */
export function hulusportMarkets(markets: readonly Market[]): {
  markets: BoardMarket[];
  dropped: number;
} {
  const kept: BoardMarket[] = [];
  const seen = new Set<string>();
  const twice = new Set<string>();
  let dropped = 0;
  for (const market of markets) {
    const spec = MARKETS[market.externalMarketId];
    if (spec === undefined) continue;
    const board = boardMarketOf(spec, market);
    if (board === null) {
      dropped += 1;
      continue;
    }
    const key = `${board.type}:${board.line ?? ''}`;
    if (seen.has(key)) twice.add(key);
    seen.add(key);
    kept.push(board);
  }
  // Two books for one market: neither is trusted.
  let out = kept.filter((m) => !twice.has(`${m.type}:${m.line ?? ''}`));
  dropped += kept.length - out.length;
  if (out.some((m) => m.type === 'ah' || m.type === 'eh') && !handicapSignsAgree(out)) {
    const plain = out.filter((m) => m.type !== 'ah' && m.type !== 'eh');
    dropped += out.length - plain.length;
    out = plain;
  }
  return { markets: out, dropped };
}

/**
 * The league's name without its country: the API names tournaments "Italy Serie A" in the category
 * "Italy"; the board league is "Serie A" in the group "Italy", as the mr-x board named them.
 */
export function hulusportLeagueName(tournament: string, category: string | null): string {
  const name = tournament.trim();
  if (category === null) return name;
  const prefix = `${category.trim()} `;
  if (prefix.length > 1 && name.toLowerCase().startsWith(prefix.toLowerCase())) {
    const rest = name.slice(prefix.length).trim();
    if (rest !== '') return rest;
  }
  return name;
}

/**
 * A match of the API as a board match: from its own document (`Match`: markets read at `pricesAt`)
 * or from the list (`ListedMatch`: no markets, `pricesAt` null).
 */
export function hulusportBoardMatch(
  match: Match | ListedMatch,
  input: { categoryName: string | null; pricesAt: Date | null },
): BoardMatch {
  const read = 'markets' in match ? hulusportMarkets(match.markets) : { markets: [], dropped: 0 };
  return {
    id: hulusportRef(match.id),
    home: match.home.name.trim(),
    away: match.away.name.trim(),
    kickoff: match.kickoff,
    leagueKey: hulusportLeagueKey(match.tournament.id),
    leagueName: hulusportLeagueName(match.tournament.name, input.categoryName),
    leagueGroup: input.categoryName?.trim() || null,
    sportTypeId: match.sportTypeId,
    expired: match.status !== 'not_started' || match.isLive,
    markets: read.markets,
    dropped: read.dropped,
    pricesAt: 'markets' in match ? input.pricesAt : null,
  };
}
