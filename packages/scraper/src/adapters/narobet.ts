import { type MarketTypeCode, parseLine } from '@vamos/core';
import type { MrzResult } from './apifootball-results';
import type { BoardMarket } from './board';
import { decimalToMilli } from './odds-price';

/**
 * Narobet's board as the owner's mr-z1 proxy serves it (owner, 10 Dec 2026, in place of mr-z;
 * docs/plans/narobet-feed.md): Narobet's own JSON, passed through (see "the Narobet proxy" below).
 * Narobet's own data comes from API-Football. Read as a price source only, like Hulusport's board:
 * the pricing step removes Narobet's margin and applies ours, and only while the back office switch
 * `narobet_pricing` is on. Pure: no I/O.
 */

export const NAROBET_BOARD = 'narobet';

export interface NarobetMatch {
  /** Narobet's id of the match (stable). */
  id: string;
  /** API-Football's fixture id, which Narobet's data carries, or null. */
  apiId: number | null;
  /** API-Football's league id, or null. */
  leagueApiId: number | null;
  league: string | null;
  country: string | null;
  home: string;
  away: string;
  kickoff: Date;
  /** When the match's markets were last read from its detail; null: never. */
  pricesAt: Date | null;
  /** Narobet still lists the match as scheduled although its kickoff has passed. */
  pastKickoff: boolean;
  markets: BoardMarket[];
  /** Markets of a supported kind that were dropped (incomplete, a bad price or a bad line). */
  dropped: number;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
const int = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : null;

/** An ISO time (mr-z writes UTC with Z), or null. */
function timeOf(value: unknown): Date | null {
  const s = text(value);
  if (s === null || !/^\d{4}-\d{2}-\d{2}T/.test(s)) return null;
  const at = new Date(s);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** Narobet market name to Vamos type, and Narobet selection name to Vamos code, display order. */
const SIMPLE: Readonly<
  Record<string, { type: MarketTypeCode; codes: ReadonlyArray<readonly [string, string]> }>
> = {
  '1X2': {
    type: '1x2',
    codes: [
      ['HOME', '1'],
      ['DRAW', 'X'],
      ['AWAY', '2'],
    ],
  },
  FIRST_HALF_WINNER: {
    type: 'ht_1x2',
    codes: [
      ['HOME', '1'],
      ['DRAW', 'X'],
      ['AWAY', '2'],
    ],
  },
  DOUBLE_CHANCE: {
    type: 'dc',
    codes: [
      ['HOME_DRAW', '1X'],
      ['HOME_AWAY', '12'],
      ['DRAW_AWAY', 'X2'],
    ],
  },
  BTTS: {
    type: 'btts',
    codes: [
      ['YES', 'yes'],
      ['NO', 'no'],
    ],
  },
  DRAW_NO_BET: {
    type: 'dnb',
    codes: [
      ['HOME', '1'],
      ['AWAY', '2'],
    ],
  },
};

const OU_SELECTION = /^(OVER|UNDER)_(\d+(?:\.\d+)?)$/;

/** A decimal price as milli, or null when it is not a valid price. */
function milliOf(value: unknown): number | null {
  const price = decimalToMilli(value);
  return price.ok ? price.milli : null;
}

/**
 * The supported markets of one match: complete books only (every selection of the type with a valid
 * price); anything else is counted in `dropped` and left out. Narobet's other markets (handicaps,
 * correct score, half-time totals, combinations...) are not read.
 */
function marketsOf(raw: unknown): { markets: BoardMarket[]; dropped: number } {
  const markets: BoardMarket[] = [];
  let dropped = 0;
  if (!isObject(raw)) return { markets, dropped };
  for (const [name, spec] of Object.entries(SIMPLE)) {
    const book = raw[name];
    if (book === undefined) continue;
    if (!isObject(book)) {
      dropped += 1;
      continue;
    }
    const prices: BoardMarket['prices'] = [];
    for (const [selection, code] of spec.codes) {
      const milli = milliOf(book[selection]);
      if (milli === null) break;
      prices.push({ code, priceMilli: milli });
    }
    if (prices.length === spec.codes.length) {
      markets.push({ type: spec.type, line: null, prices });
    } else {
      dropped += 1;
    }
  }
  const totals = raw.OVER_UNDER;
  if (totals !== undefined) {
    if (!isObject(totals)) {
      dropped += 1;
    } else {
      // One market per line: OVER_2.5 and UNDER_2.5 make the 2.5 book.
      const lines = new Map<string, { over: number | null; under: number | null }>();
      for (const [selection, value] of Object.entries(totals)) {
        const m = OU_SELECTION.exec(selection);
        if (m === null) continue;
        let line: string;
        try {
          line = String(parseLine(m[2]!));
        } catch {
          dropped += 1;
          continue;
        }
        const entry = lines.get(line) ?? { over: null, under: null };
        entry[m[1] === 'OVER' ? 'over' : 'under'] = milliOf(value);
        lines.set(line, entry);
      }
      for (const [line, { over, under }] of [...lines.entries()].sort(
        ([a], [b]) => Number(a) - Number(b),
      )) {
        if (over === null || under === null) {
          dropped += 1;
          continue;
        }
        markets.push({
          type: 'ou',
          line,
          prices: [
            { code: 'over', priceMilli: over },
            { code: 'under', priceMilli: under },
          ],
        });
      }
    }
  }
  return { markets, dropped };
}

// ---------------------------------------------------------------- the Narobet proxy (mr-z1)

/**
 * The proxy passes Narobet's JSON through as it is (`GET /api/fetch?endpoint=<path>`, the endpoint
 * URL-encoded: unencoded, everything after the first `&` is read as the proxy's own parameter).
 * Nahubet reads two endpoints of it:
 *   - the day's list: `/api/sports/fixtures?status=SCHEDULED|FINISHED&limit=500&date=D&sportSlug=football`
 *     answers `{ fixtures, pagination }`; a fixture carries its teams, league, status, kickoff,
 *     scores and the three main books (1X2, double chance, the 2.5 line) as a flat `odds` list;
 *   - one match's detail: `/api/sports/fixtures/<id>` answers `{ fixture }`, with every market,
 *     API-Football's fixture id (`apiId`), the league's (`league.apiId`) and the result's own status
 *     (`result.statusShort`). Only the detail names the API-Football fixture, which a Narobet-only
 *     match needs for its result.
 */

export const NAROBET_LIST_LIMIT = 500;
/** The most pages of one day read (a wrong `totalPages` cannot loop past it). */
export const NAROBET_MAX_PAGES = 5;

/** The proxy's path for a Narobet endpoint (path and query, starting with `/`). */
export const narobetProxyPath = (endpoint: string): string =>
  `/api/fetch?endpoint=${encodeURIComponent(endpoint)}`;

/** Narobet's fixtures list of one calendar day (`YYYY-MM-DD`, UTC) and status. */
export function narobetListEndpoint(
  status: 'SCHEDULED' | 'FINISHED',
  date: string,
  page = 1,
): string {
  const paging = page > 1 ? `&page=${page}` : '';
  return `/api/sports/fixtures?status=${status}&limit=${NAROBET_LIST_LIMIT}${paging}&date=${date}&sportSlug=football`;
}

/** Narobet's detail of one fixture, by Narobet's own id. */
export const narobetDetailEndpoint = (id: string): string =>
  `/api/sports/fixtures/${encodeURIComponent(id)}`;

/** A price is a decimal odd above 1 (Narobet's lowest is 1.01); anything else is left out. */
const isPrice = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 1;

/** Market name to selection name to price; no prototype, so a hostile name stays a plain key. */
type RawMarkets = Record<string, Record<string, number>>;

function marketsFromList(odds: unknown): RawMarkets {
  const out: RawMarkets = Object.create(null) as RawMarkets;
  if (!Array.isArray(odds)) return out;
  for (const o of odds) {
    if (!isObject(o)) continue;
    const market = text(o.marketType);
    const selection = text(o.selection);
    if (market === null || selection === null || !isPrice(o.odds)) continue;
    (out[market] ??= Object.create(null) as Record<string, number>)[selection] = o.odds;
  }
  return out;
}

function marketsFromDetail(markets: unknown): RawMarkets {
  const out: RawMarkets = Object.create(null) as RawMarkets;
  if (!isObject(markets)) return out;
  for (const [market, selections] of Object.entries(markets)) {
    if (!Array.isArray(selections)) continue;
    const book: Record<string, number> = Object.create(null) as Record<string, number>;
    for (const s of selections) {
      if (!isObject(s)) continue;
      const selection = text(s.selection);
      if (selection !== null && isPrice(s.odds)) book[selection] = s.odds;
    }
    out[market] = book;
  }
  return out;
}

/** One fixture of a day's list. */
export interface NarobetListFixture {
  /** Narobet's id of the match. */
  id: string;
  home: string;
  away: string;
  kickoff: Date;
  status: string | null;
  league: string | null;
  country: string | null;
  homeScore: number | null;
  awayScore: number | null;
  /** The books the list carries (1X2, double chance, the 2.5 line). */
  markets: RawMarkets;
}

export interface NarobetList {
  fixtures: NarobetListFixture[];
  /** Entries that could not be read as a fixture. */
  rejected: number;
  totalPages: number;
}

/** A day's list; null when the document is not `{ fixtures: [...] }`. */
export function parseNarobetList(body: string): NarobetList | null {
  let doc: unknown;
  try {
    doc = JSON.parse(body) as unknown;
  } catch {
    return null;
  }
  if (!isObject(doc) || !Array.isArray(doc.fixtures)) return null;
  const fixtures: NarobetListFixture[] = [];
  let rejected = 0;
  for (const raw of doc.fixtures) {
    if (!isObject(raw)) {
      rejected += 1;
      continue;
    }
    const id = text(raw.id);
    const home = isObject(raw.homeTeam) ? text(raw.homeTeam.name) : null;
    const away = isObject(raw.awayTeam) ? text(raw.awayTeam.name) : null;
    const kickoff = timeOf(raw.kickoffAt);
    if (id === null || home === null || away === null || kickoff === null || home === away) {
      rejected += 1;
      continue;
    }
    const league = isObject(raw.league) ? raw.league : null;
    fixtures.push({
      id,
      home,
      away,
      kickoff,
      status: text(raw.status),
      league: league === null ? null : text(league.name),
      country: league === null ? null : text(league.country),
      homeScore: score(raw.homeScore),
      awayScore: score(raw.awayScore),
      markets: marketsFromList(raw.odds),
    });
  }
  const pagination = isObject(doc.pagination) ? int(doc.pagination.totalPages) : null;
  return { fixtures, rejected, totalPages: pagination !== null && pagination > 0 ? pagination : 1 };
}

/** One fixture's detail. */
export interface NarobetDetail {
  id: string;
  /** API-Football's fixture id, or null. */
  apiId: number | null;
  /** API-Football's league id, or null. */
  leagueApiId: number | null;
  kickoff: Date | null;
  status: string | null;
  /** The result's own status (FT, AET, PEN, NS ...). */
  statusShort: string | null;
  homeScore: number | null;
  awayScore: number | null;
  /** Narobet's staff entered the result by hand: never confirmed. */
  manualResult: boolean;
  markets: RawMarkets;
}

/**
 * A fixture's detail. 'gone' when the answer has no fixture (Narobet dropped it); null when the
 * document is not an answer of the detail endpoint at all.
 */
export function parseNarobetDetail(body: string): NarobetDetail | 'gone' | null {
  let doc: unknown;
  try {
    doc = JSON.parse(body) as unknown;
  } catch {
    return null;
  }
  if (!isObject(doc)) return null;
  const fixture = doc.fixture;
  if (fixture === undefined || fixture === null) return 'gone';
  if (!isObject(fixture)) return null;
  const id = text(fixture.id);
  if (id === null) return null;
  const league = isObject(fixture.league) ? fixture.league : null;
  const result = isObject(fixture.result) ? fixture.result : null;
  return {
    id,
    apiId: int(fixture.apiId),
    leagueApiId: league === null ? null : int(league.apiId),
    kickoff: timeOf(fixture.kickoffAt),
    status: text(fixture.status),
    statusShort: result === null ? null : text(result.statusShort),
    homeScore: score(fixture.homeScore),
    awayScore: score(fixture.awayScore),
    manualResult: result !== null && result.manualResult === true,
    markets: marketsFromDetail(fixture.markets),
  };
}

/** What the reads of one match brought: its day list (with the list's books) and its detail. */
export interface NarobetMatchReads {
  /** When the day's list carrying the fixture was read; null: the list's books are not used. */
  listAt: Date | null;
  /** The match's detail and when it was read, or null. */
  detail: { detail: NarobetDetail; readAt: Date } | null;
  /**
   * The detail's books are used while it is at most this old (its ids always): older, and the
   * pricing step would find the match's prices too old before the next read.
   */
  detailMaxAgeMs: number;
}

const NO_MARKETS: RawMarkets = Object.freeze(Object.create(null) as RawMarkets);

/**
 * `over` laid on `base`: each book of `over` replaces the same book of `base`, each over/under line
 * on its own (a line is its OVER and UNDER), so the detail's other lines stay beside the list's 2.5.
 */
function overlay(base: RawMarkets, over: RawMarkets): RawMarkets {
  const out = Object.assign(Object.create(null) as RawMarkets, base);
  const lineOf = (selection: string) => OU_SELECTION.exec(selection)?.[2];
  for (const [name, book] of Object.entries(over)) {
    const under = out[name];
    if (name !== 'OVER_UNDER' || under === undefined) {
      out[name] = book;
      continue;
    }
    const lines = new Set(Object.keys(book).map(lineOf));
    const merged = Object.create(null) as Record<string, number>;
    for (const [selection, price] of Object.entries(under)) {
      if (!lines.has(lineOf(selection))) merged[selection] = price;
    }
    out[name] = Object.assign(merged, book);
  }
  return out;
}

/**
 * The match as the pricing and event steps take it. Narobet's day list carries the three main books
 * (1X2, double chance, the 2.5 line) of every match and is read every few minutes, so every match is
 * priced from it; a detail adds Narobet's other books while it is fresh enough (`detailMaxAgeMs`).
 * Of the two, the newer read wins each book it has, and the kickoff. `pricesAt` is when the older
 * of the reads used was made, so every book is at least as fresh as the pricing step requires.
 * With neither, `pricesAt` is null and the match is not priced.
 */
export function narobetMatch(
  fixture: NarobetListFixture,
  reads: NarobetMatchReads,
  now: Date,
): NarobetMatch {
  const { listAt, detail } = reads;
  const listBooks = listAt === null ? NO_MARKETS : fixture.markets;
  const hasList = listAt !== null && Object.keys(listBooks).length > 0;
  const detailBooks = detail === null ? NO_MARKETS : detail.detail.markets;
  const detailFresh =
    detail !== null &&
    Object.keys(detailBooks).length > 0 &&
    now.getTime() - detail.readAt.getTime() <= reads.detailMaxAgeMs;
  const detailNewer =
    detail !== null && (listAt === null || detail.readAt.getTime() > listAt.getTime());
  let books = NO_MARKETS;
  let pricesAt: Date | null = null;
  if (detailFresh && hasList) {
    books = detailNewer ? overlay(listBooks, detailBooks) : overlay(detailBooks, listBooks);
    pricesAt = detailNewer ? listAt : detail.readAt;
  } else if (detailFresh) {
    books = detailBooks;
    pricesAt = detail.readAt;
  } else if (hasList) {
    books = listBooks;
    pricesAt = listAt;
  }
  const { markets, dropped } = marketsOf(books);
  return {
    id: fixture.id,
    apiId: detail?.detail.apiId ?? null,
    leagueApiId: detail?.detail.leagueApiId ?? null,
    league: fixture.league,
    country: fixture.country,
    home: fixture.home,
    away: fixture.away,
    kickoff: (detailNewer ? detail.detail.kickoff : null) ?? fixture.kickoff,
    pricesAt,
    pastKickoff: fixture.status === 'SCHEDULED' && fixture.kickoff.getTime() <= now.getTime(),
    markets,
    dropped,
  };
}

const score = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 99 ? value : null;

/**
 * What Narobet's detail says about a finished match, for the cross-check of its result
 * (docs/plans/narobet-events.md). Confirmed only when the match is FINISHED, ended in FT, AET or
 * PEN, was not entered by hand, has started and has a score for both teams.
 */
export function narobetResult(detail: NarobetDetail, now: Date): MrzResult {
  const confirmed =
    detail.status === 'FINISHED' &&
    detail.statusShort !== null &&
    ['FT', 'AET', 'PEN'].includes(detail.statusShort) &&
    !detail.manualResult &&
    detail.kickoff !== null &&
    detail.kickoff.getTime() <= now.getTime() &&
    detail.homeScore !== null &&
    detail.awayScore !== null;
  return {
    status: detail.statusShort,
    home: detail.homeScore,
    away: detail.awayScore,
    confirmed,
  };
}
