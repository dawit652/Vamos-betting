import { type MarketTypeCode, parseHandicap, parseLine, selectionsFor } from '@vamos/core';
import { decimalToMilli } from './odds-price';

/**
 * Hulusport (api.hulusport.et), a competitor's sportsbook board, read as a price source (owner's
 * decision of 14 Nov 2026, docs/plans/hulusport-feed.md). Pure: no network, no clock.
 *
 * Nahubet does not call Hulusport itself: the owner's mr-x service polls it and serves the board
 * (`GET /api/board`, parseMrxBoard), each match in Hulusport's own shape. apps/scraper
 * (tasks/hulusport.ts) reads that board. Hulusport's own documents, which mr-x reads:
 * - `/sport-data/coredata/?ln=en`: sports (`sport_types`), leagues and league groups (countries);
 * - `/sport-data/matches/?ln=en`: every listed match, without its markets;
 * - `/sport-data/matches/<id>/`: one match with every market (`items`).
 *
 * Only the markets Vamos can settle are kept, mapped onto its market types: 3 Way (1x2), Double
 * chance (dc), Over/Under on half-point lines (ou), Handicap "a:b" on a non-zero whole line (eh),
 * Both teams to score (btts), Draw no bet (dnb) and 1st half 3 Way (ht_1x2). A market is kept only
 * when every one of its selections is listed, available and priced: a partial book cannot be
 * re-margined. Correct score is left out on purpose: Hulusport lists only scores up to six goals,
 * caps long shots at 101 and has no "other" selection, so its book cannot be completed. Asian
 * handicaps are not offered by Hulusport.
 *
 * The prices are Hulusport's, margin included. They are never shown as they are: the pricing step
 * (@vamos/feed priceBoardMarkets) removes the margin and applies ours.
 */

export const HULUSPORT_HOST = 'api.hulusport.et';
export const HULUSPORT_SOURCE_ID = 'hulusport';
export const HULUSPORT_COREDATA_PATH = '/sport-data/coredata/?ln=en';
export const HULUSPORT_MATCHES_PATH = '/sport-data/matches/?ln=en';
export const hulusportMatchPath = (id: number): string => `/sport-data/matches/${id}/`;

/** One market of a board: Hulusport's own prices (margin included) under Vamos selection codes. */
export interface BoardMarket {
  type: MarketTypeCode;
  /** The canonical line ('2.5', '-1') for 'ou' and 'eh', else null. */
  line: string | null;
  /** Every selection of the market type, in display order. */
  prices: Array<{ code: string; priceMilli: number }>;
}

export interface HulusportLeague {
  id: number;
  name: string;
  sportTypeId: number | null;
  /** The country or region (league group), when coredata names it. */
  group: string | null;
}

export interface HulusportCoredata {
  /** The id of football (a sport type named Soccer or Football), null when none is listed. */
  footballSportTypeId: number | null;
  leagues: Map<number, HulusportLeague>;
}

export interface HulusportListedMatch {
  id: number;
  home: string;
  away: string;
  kickoff: Date;
  leagueId: number | null;
}

export interface HulusportMatch extends HulusportListedMatch {
  sportTypeId: number | null;
  leagueName: string | null;
  /** True once Hulusport has taken the match off its board (it started or finished). */
  expired: boolean;
  markets: BoardMarket[];
  /** Markets of a supported kind that were dropped (incomplete, unavailable, a bad price or line). */
  dropped: number;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
const int = (value: unknown): number | null => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) ? n : null;
};
/** An id given as a number or as an object with an id ({ id: 79 } or 79). */
const idOf = (value: unknown): number | null => (isObject(value) ? int(value.id) : int(value));

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

/** The kickoff: an ISO time with an offset ('2026-11-13T22:45:00+03:00'); anything else is null. */
function kickoffOf(value: unknown): Date | null {
  const s = text(value);
  if (
    s === null ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s)
  ) {
    return null;
  }
  const at = new Date(s);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** The coredata document, or null when it is not one. */
export function parseHulusportCoredata(body: string): HulusportCoredata | null {
  const doc = parseJson(body);
  if (!isObject(doc) || !Array.isArray(doc.sport_types) || !Array.isArray(doc.leagues)) return null;
  const sportTypes: unknown[] = doc.sport_types;
  const football = sportTypes.find(
    (s) => isObject(s) && /^(soccer|football)$/i.test(text(s.name) ?? ''),
  );
  const groups = new Map<number, string>();
  if (Array.isArray(doc.league_groups)) {
    for (const g of doc.league_groups) {
      const id = isObject(g) ? int(g.id) : null;
      const name = isObject(g) ? text(g.name) : null;
      if (id !== null && name !== null) groups.set(id, name);
    }
  }
  const leagues = new Map<number, HulusportLeague>();
  for (const l of doc.leagues) {
    if (!isObject(l)) continue;
    const id = int(l.id);
    const name = text(l.name);
    if (id === null || name === null) continue;
    const groupId = idOf(l.league_group);
    leagues.set(id, {
      id,
      name,
      sportTypeId: idOf(l.sport_type),
      group: groupId === null ? null : (groups.get(groupId) ?? null),
    });
  }
  return { footballSportTypeId: isObject(football) ? int(football.id) : null, leagues };
}

function listedMatchOf(m: unknown): HulusportListedMatch | null {
  if (!isObject(m)) return null;
  const id = int(m.id);
  const home = text(m.hom);
  const away = text(m.awy);
  const kickoff = kickoffOf(m.schedule);
  if (id === null || home === null || away === null || kickoff === null || home === away) {
    return null;
  }
  return { id, home, away, kickoff, leagueId: idOf(m.league) };
}

/** The match list (an array, or a page with `results`); null when the document is not one. */
export function parseHulusportMatchList(body: string): HulusportListedMatch[] | null {
  const doc = parseJson(body);
  const list = Array.isArray(doc)
    ? doc
    : isObject(doc) && Array.isArray(doc.results)
      ? doc.results
      : null;
  if (list === null) return null;
  return list.flatMap((m) => {
    const match = listedMatchOf(m);
    return match === null ? [] : [match];
  });
}

/** The competitor placeholders Hulusport writes in names (lower case). */
const HOME = '{$competitor1}';
const AWAY = '{$competitor2}';

/** Reads one part of a Hulusport selection name (lower case) as part of a Vamos code, or null. */
type Part = (name: string) => string | null;

const lookup =
  (table: Readonly<Record<string, string>>): Part =>
  (name) =>
    table[name] ?? null;

/** Match result: home, draw, away. */
const RESULT = lookup({ [HOME]: '1', draw: 'X', [AWAY]: '2' });
/** Double chance written with "or" (double chance markets). */
const DC_OR = lookup({
  [`${HOME} or draw`]: '1X',
  [`${HOME} or ${AWAY}`]: '12',
  [`draw or ${AWAY}`]: 'X2',
});
/** Double chance written with "/" (double chance combinations: "home/draw & yes"). */
const DC_SLASH = lookup({
  [`${HOME}/draw`]: '1X',
  [`${HOME}/${AWAY}`]: '12',
  [`draw/${AWAY}`]: 'X2',
});
/** Half-time/full-time results ("home/draw" means home at half time, draw at full time). */
const HTFT: Part = (name) => {
  const [ht, ft, ...rest] = name.split('/');
  if (ht === undefined || ft === undefined || rest.length > 0) return null;
  const a = RESULT(ht);
  const b = RESULT(ft);
  return a === null || b === null ? null : `${a}/${b}`;
};
const OVER_UNDER = lookup({ 'over {total}': 'over', 'under {total}': 'under' });
const YES_NO = lookup({ yes: 'yes', no: 'no' });
const ODD_EVEN = lookup({ odd: 'odd', even: 'even' });
const HANDICAP = lookup({
  [`${HOME} ({hcp})`]: '1',
  'draw ({hcp})': 'X',
  [`${AWAY} ({hcp})`]: '2',
});
const HALF = lookup({ '1st half': 'h1', '2nd half': 'h2', equal: 'eq' });
const TEAM_TO_SCORE = lookup({
  [`only ${HOME}`]: 'home_only',
  [`only ${AWAY}`]: 'away_only',
  'both teams': 'both',
  none: 'none',
});
const BTTS_HALVES = lookup({
  'yes/yes': 'yes/yes',
  'yes/no': 'yes/no',
  'no/yes': 'no/yes',
  'no/no': 'no/no',
});
/** Goal counts and ranges as written ("0", "9+", "2-3", "7+"). */
const COUNT: Part = (name) => (/^\d{1,2}(\+|-\d{1,2})?$/.test(name) ? name : null);
/** Scores: "2:1" is "2-1"; "other" stays. */
const SCORE: Part = (name) =>
  /^\d{1,2}:\d{1,2}$/.test(name) ? name.replace(':', '-') : name === 'other' ? 'other' : null;
/** Half-time and full-time score: "1:0 2:1", "0:0 4+", "4+ 4+". */
const SCORE_PAIR: Part = (name) => {
  const m = /^(\d:\d|4\+) (\d:\d|4\+)$/.exec(name);
  return m === null ? null : `${m[1]!.replace(':', '-')} ${m[2]!.replace(':', '-')}`;
};

interface KindSpec {
  type: MarketTypeCode;
  line: 'none' | 'total' | 'hcp';
  /** The `variant` specifier the kind must have (exact goals and correct score lists). */
  variant?: string;
  /** How each part of a selection name ("a & b") is read. */
  parts: readonly Part[];
}

const kind = (
  type: MarketTypeCode,
  line: KindSpec['line'],
  parts: readonly Part[],
  variant?: string,
): KindSpec => (variant === undefined ? { type, line, parts } : { type, line, parts, variant });

/**
 * Hulusport market (bet group) names, lower case, to Vamos types: every market Hulusport offers
 * that settles from the half-time and full-time scores (docs/plans/hulusport-feed.md). A name may
 * have several variants (exact goals to 3+ or 2+): each is its own type.
 */
const KINDS: Readonly<Record<string, readonly KindSpec[]>> = {
  '3 way': [kind('1x2', 'none', [RESULT])],
  'double chance': [kind('dc', 'none', [DC_OR])],
  'over/under': [kind('ou', 'total', [OVER_UNDER])],
  'handicap {hcp}': [kind('eh', 'hcp', [HANDICAP])],
  'both teams to score': [kind('btts', 'none', [YES_NO])],
  'draw no bet': [kind('dnb', 'none', [RESULT])],
  '1st half - 3 way': [kind('ht_1x2', 'none', [RESULT])],
  '2nd half - 3 way': [kind('2h_1x2', 'none', [RESULT])],
  '1st half - double chance': [kind('ht_dc', 'none', [DC_OR])],
  '2nd half - double chance': [kind('2h_dc', 'none', [DC_OR])],
  '1st half - draw no bet': [kind('ht_dnb', 'none', [RESULT])],
  '2nd half - draw no bet': [kind('2h_dnb', 'none', [RESULT])],
  '1st half - over/under': [kind('ht_ou', 'total', [OVER_UNDER])],
  '2nd half - over/under': [kind('2h_ou', 'total', [OVER_UNDER])],
  '1st half - handicap {hcp}': [kind('ht_eh', 'hcp', [HANDICAP])],
  '2nd half - handicap {hcp}': [kind('2h_eh', 'hcp', [HANDICAP])],
  '1st half - both teams to score': [kind('ht_btts', 'none', [YES_NO])],
  '2nd half - both teams to score': [kind('2h_btts', 'none', [YES_NO])],
  'odd/even': [kind('oe', 'none', [ODD_EVEN])],
  '1st half - odd/even': [kind('ht_oe', 'none', [ODD_EVEN])],
  '2nd half - odd/even': [kind('2h_oe', 'none', [ODD_EVEN])],
  'exact goals': [kind('goals_exact', 'none', [COUNT], 'sr:exact_goals:9+')],
  '1st half - exact goals': [
    kind('ht_goals_exact3', 'none', [COUNT], 'sr:exact_goals:3+'),
    kind('ht_goals_exact2', 'none', [COUNT], 'sr:exact_goals:2+'),
  ],
  '2nd half - exact goals': [kind('2h_goals_exact2', 'none', [COUNT], 'sr:exact_goals:2+')],
  'goal range': [kind('goal_range', 'none', [COUNT], 'sr:goal_range:7+')],
  'which team to score': [kind('team_to_score', 'none', [TEAM_TO_SCORE])],
  'correct score': [kind('cs_max6', 'none', [SCORE], 'sr:correct_score:max:6')],
  '1st half - correct score': [kind('ht_cs', 'none', [SCORE])],
  '2nd half - correct score': [kind('2h_cs', 'none', [SCORE])],
  'highest scoring half': [kind('highest_half', 'none', [HALF])],
  'halftime/fulltime': [kind('htft', 'none', [HTFT])],
  'both halves over {total}': [kind('both_halves_over', 'total', [YES_NO])],
  'both halves under {total}': [kind('both_halves_under', 'total', [YES_NO])],
  '1st/2nd half both teams to score': [kind('btts_halves', 'none', [BTTS_HALVES])],
  [`${HOME} no bet`]: [kind('home_no_bet', 'none', [RESULT])],
  [`${AWAY} no bet`]: [kind('away_no_bet', 'none', [RESULT])],
  [`${HOME} over/under`]: [kind('home_ou', 'total', [OVER_UNDER])],
  [`${AWAY} total`]: [kind('away_ou', 'total', [OVER_UNDER])],
  [`1st half - ${HOME} over/under`]: [kind('ht_home_ou', 'total', [OVER_UNDER])],
  [`1st half - ${AWAY} over/under`]: [kind('ht_away_ou', 'total', [OVER_UNDER])],
  [`2nd half - ${HOME} over/under`]: [kind('2h_home_ou', 'total', [OVER_UNDER])],
  [`2nd half - ${AWAY} over/under`]: [kind('2h_away_ou', 'total', [OVER_UNDER])],
  [`${HOME} clean sheet`]: [kind('home_clean_sheet', 'none', [YES_NO])],
  [`${AWAY} clean sheet`]: [kind('away_clean_sheet', 'none', [YES_NO])],
  [`1st half - ${HOME} clean sheet`]: [kind('ht_home_clean_sheet', 'none', [YES_NO])],
  [`1st half - ${AWAY} clean sheet`]: [kind('ht_away_clean_sheet', 'none', [YES_NO])],
  [`2nd half - ${HOME} clean sheet`]: [kind('2h_home_clean_sheet', 'none', [YES_NO])],
  [`2nd half - ${AWAY} clean sheet`]: [kind('2h_away_clean_sheet', 'none', [YES_NO])],
  [`${HOME} exact goals`]: [kind('home_goals_exact', 'none', [COUNT], 'sr:exact_goals:3+')],
  [`${AWAY} exact goals`]: [kind('away_goals_exact', 'none', [COUNT], 'sr:exact_goals:3+')],
  [`${HOME} odd/even`]: [kind('home_oe', 'none', [ODD_EVEN])],
  [`${AWAY} odd/even`]: [kind('away_oe', 'none', [ODD_EVEN])],
  [`${HOME} to win either half`]: [kind('home_win_either_half', 'none', [YES_NO])],
  [`${AWAY} to win either half`]: [kind('away_win_either_half', 'none', [YES_NO])],
  [`${HOME} to win both halves`]: [kind('home_win_both_halves', 'none', [YES_NO])],
  [`${AWAY} to win both halves`]: [kind('away_win_both_halves', 'none', [YES_NO])],
  [`${HOME} to score in both halves`]: [kind('home_score_both_halves', 'none', [YES_NO])],
  [`${AWAY} to score in both halves`]: [kind('away_score_both_halves', 'none', [YES_NO])],
  [`${HOME} highest scoring half`]: [kind('home_highest_half', 'none', [HALF])],
  [`${AWAY} highest scoring half`]: [kind('away_highest_half', 'none', [HALF])],
  '3 way & over/under': [kind('1x2_ou', 'total', [RESULT, OVER_UNDER])],
  '3 way & both teams to score': [kind('1x2_btts', 'none', [RESULT, YES_NO])],
  'double chance & both teams to score': [kind('dc_btts', 'none', [DC_SLASH, YES_NO])],
  '1st half - 1x2 & over/under': [kind('ht_1x2_ou', 'total', [RESULT, OVER_UNDER])],
  '1st half - 1x2 & both teams to score': [kind('ht_1x2_btts', 'none', [RESULT, YES_NO])],
  '1st half - double chance & both teams to score': [
    kind('ht_dc_btts', 'none', [DC_SLASH, YES_NO]),
  ],
  '2nd half - 3 way & over/under': [kind('2h_1x2_ou', 'total', [RESULT, OVER_UNDER])],
  '2nd half - 3 way & both teams to score': [kind('2h_1x2_btts', 'none', [RESULT, YES_NO])],
  '2nd half - double chance & both teams to score': [
    kind('2h_dc_btts', 'none', [DC_SLASH, YES_NO]),
  ],
  'double chance & over/under': [kind('dc_ou', 'total', [DC_SLASH, OVER_UNDER])],
  'over/under & both teams to score': [kind('ou_btts', 'total', [OVER_UNDER, YES_NO])],
  'double chance (match) & 1st half both teams score': [
    kind('dc_ht_btts', 'none', [DC_SLASH, YES_NO]),
  ],
  'double chance (match) & 2nd half both teams score': [
    kind('dc_2h_btts', 'none', [DC_SLASH, YES_NO]),
  ],
  'halftime/fulltime & over/under': [kind('htft_ou', 'total', [HTFT, OVER_UNDER])],
  'halftime/fulltime & 1st half over/under': [kind('htft_ht_ou', 'total', [HTFT, OVER_UNDER])],
  'halftime/fulltime & exact goals': [kind('htft_goals', 'none', [HTFT, COUNT])],
  'halftime/fulltime correct score': [kind('htft_cs', 'none', [SCORE_PAIR])],
};

/** The Vamos line of a market, or null when it cannot be offered ('' for a market without lines). */
function lineOf(spec: KindSpec, specifier: unknown): string | null {
  const given = isObject(specifier) ? specifier : {};
  const variant = text(given.variant);
  if ((spec.variant ?? null) !== variant) return null;
  const others = Object.keys(given).filter((k) => k !== 'variant');
  if (spec.line === 'total') {
    const total =
      text(given.total) ?? (typeof given.total === 'number' ? String(given.total) : null);
    if (total === null || others.length !== 1) return null;
    try {
      return String(parseLine(total));
    } catch {
      return null; // whole and quarter totals cannot be settled without a push
    }
  }
  if (spec.line === 'hcp') {
    // "a:b": the home side starts with a goals, the away side with b, so the home line is a - b.
    const m = /^(\d{1,2}):(\d{1,2})$/.exec(text(given.hcp) ?? '');
    if (m === null || others.length !== 1) return null;
    const value = Number(m[1]) - Number(m[2]);
    try {
      parseHandicap(String(value), { wholeOnly: true });
    } catch {
      return null; // a level start (0:0) is the 1X2 itself, not a handicap
    }
    return String(value);
  }
  return others.length === 0 ? '' : null;
}

/** The Vamos code of a selection name, read part by part ("a & b"), or null. */
function codeOf(spec: KindSpec, name: string): string | null {
  const parts = name.split(' & ');
  if (parts.length !== spec.parts.length) return null;
  const codes = parts.map((part, i) => spec.parts[i]!(part.trim()));
  return codes.every((code) => code !== null) ? codes.join('&') : null;
}

function marketOf(item: unknown): { market: BoardMarket | null; supported: boolean } {
  if (!isObject(item) || !isObject(item.bet_group)) return { market: null, supported: false };
  const specs = KINDS[(text(item.bet_group.name) ?? '').toLowerCase()];
  if (specs === undefined) return { market: null, supported: false };
  // The variant (exact goals to 3+ or 2+) picks the type; an unknown variant is dropped.
  const matched = specs
    .map((spec) => ({ spec, line: lineOf(spec, item.specifier) }))
    .find((candidate) => candidate.line !== null);
  if (matched === undefined || !Array.isArray(item.odds)) return { market: null, supported: true };
  const { spec } = matched;
  const order = selectionsFor(spec.type);
  const found = new Map<string, number>();
  for (const odd of item.odds) {
    if (!isObject(odd) || !isObject(odd.bet_type)) continue;
    const code = codeOf(spec, (text(odd.bet_type.name) ?? '').toLowerCase());
    if (code === null || !order.includes(code)) return { market: null, supported: true };
    const price = decimalToMilli(odd.odd);
    if (odd.is_available !== true || !price.ok || found.has(code)) {
      return { market: null, supported: true };
    }
    found.set(code, price.milli);
  }
  if (found.size !== order.length) return { market: null, supported: true };
  return {
    market: {
      type: spec.type,
      line: matched.line === '' ? null : matched.line,
      prices: order.map((code) => ({ code, priceMilli: found.get(code)! })),
    },
    supported: true,
  };
}

/** One match with its markets, or null when the document is not a match. */
export function parseHulusportMatch(body: string): HulusportMatch | null {
  return readHulusportMatch(parseJson(body));
}

/** A match as the mr-x board serves it: Hulusport's match, plus when mr-x last read its odds. */
export interface BoardMatch extends HulusportMatch {
  /** When mr-x last read the match from Hulusport successfully; null: its odds were never read. */
  pricesAt: Date | null;
  /** The league's country or region, when known. */
  leagueGroup: string | null;
}

export interface MrxBoard {
  generatedAt: Date;
  /** When mr-x's poller last finished a cycle with at least one match read; null if never. */
  lastSuccessAt: Date | null;
  matches: BoardMatch[];
  /** Matches in the document that could not be read. */
  rejected: number;
}

/** An ISO time (any offset), or null. */
function timeOf(value: unknown): Date | null {
  const s = text(value);
  if (s === null) return null;
  const at = new Date(s);
  return /^\d{4}-\d{2}-\d{2}T/.test(s) && !Number.isNaN(at.getTime()) ? at : null;
}

/**
 * The board of the mr-x service (`GET /api/board`): `{ generated_at, worker, matches }`, each match
 * in Hulusport's shape with `odds_checked_at` and the league's name and group. Null when the
 * document is not a board; a match that cannot be read is counted in `rejected`.
 */
export function parseMrxBoard(body: string): MrxBoard | null {
  const doc = parseJson(body);
  if (!isObject(doc) || !Array.isArray(doc.matches)) return null;
  const generatedAt = timeOf(doc.generated_at);
  if (generatedAt === null) return null;
  const worker = isObject(doc.worker) ? doc.worker : null;
  const matches: BoardMatch[] = [];
  let rejected = 0;
  for (const raw of doc.matches) {
    const match = readHulusportMatch(raw);
    if (match === null || !isObject(raw)) {
      rejected += 1;
      continue;
    }
    const league = isObject(raw.league) ? raw.league : null;
    matches.push({
      ...match,
      pricesAt: timeOf(raw.odds_checked_at),
      leagueGroup: league === null ? null : text(league.group),
    });
  }
  return {
    generatedAt,
    lastSuccessAt: worker === null ? null : timeOf(worker.last_success_at),
    matches,
    rejected,
  };
}

function readHulusportMatch(doc: unknown): HulusportMatch | null {
  const listed = listedMatchOf(doc);
  if (listed === null || !isObject(doc) || !Array.isArray(doc.items)) return null;
  const league = isObject(doc.league) ? doc.league : null;
  const markets: BoardMarket[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const item of doc.items) {
    const { market, supported } = marketOf(item);
    if (market === null) {
      if (supported) dropped += 1;
      continue;
    }
    const key = `${market.type}:${market.line ?? ''}`;
    if (seen.has(key)) {
      // Two books for one market: neither is trusted.
      const at = markets.findIndex((m) => `${m.type}:${m.line ?? ''}` === key);
      if (at >= 0) markets.splice(at, 1);
      dropped += 2;
      continue;
    }
    seen.add(key);
    markets.push(market);
  }
  return {
    ...listed,
    sportTypeId: league === null ? null : idOf(league.sport_type),
    leagueName: league === null ? null : text(league.name),
    expired: doc.expired === true || doc.is_active === false,
    markets,
    dropped,
  };
}
