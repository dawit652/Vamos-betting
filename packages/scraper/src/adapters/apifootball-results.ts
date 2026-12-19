import { countryCodeOfName } from '@vamos/core';
import { legalFormStripped, normalizeName } from '../normalize';
import {
  leagueMarks,
  nameSide,
  sameMatchTeams,
  sameSide,
  sameSideBySound,
} from '../normalize/fixture-teams';

/**
 * Final scores from API-Football (API-Sports v3) for the Hulusport-only matches (owner's decision of
 * 14 Nov 2026, docs/plans/hulusport-feed.md). Pure: no network, no clock. One request per day
 * (`GET /fixtures?date=YYYY-MM-DD`, UTC) lists every fixture of that day worldwide; a board match is
 * matched to one of them by kickoff and both team names, and only a single confident candidate counts.
 *
 * `score.fulltime` is the score after 90 minutes (extra time and penalties are separate fields), the
 * score every football market settles on.
 */

export const API_FOOTBALL_HOST = 'v3.football.api-sports.io';
export const API_FOOTBALL_KEY_HEADER = 'x-apisports-key';
export const API_FOOTBALL_SECRET = 'SCRAPER_SECRET_API_FOOTBALL';
export const apiFootballFixturesUrl = (date: string): string =>
  `https://${API_FOOTBALL_HOST}/fixtures?date=${date}`;

/** Statuses whose `score.fulltime` is final: ended in 90 minutes, after extra time, on penalties. */
export const API_FOOTBALL_FINISHED = ['FT', 'AET', 'PEN'] as const;
/** Kickoffs further apart than this are different matches. */
export const RESULT_MATCH_KICKOFF_MS = 15 * 60_000;

export interface Score {
  home: number;
  away: number;
}

export interface ApiFootballFixture {
  id: number;
  kickoff: Date;
  home: string;
  away: string;
  /** API-Football's team ids (the team logos are media.api-sports.io/football/teams/<id>.png). */
  homeId: number | null;
  awayId: number | null;
  league: string | null;
  country: string | null;
  /** fixture.status.short: NS, 1H, HT, FT, AET, PEN, PST, CANC, ABD, AWD, WO, ... */
  status: string;
  /** The score after 90 minutes; null when not given. */
  fullTime: Score | null;
  halfTime: Score | null;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
const goals = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 99 ? value : null;

function scoreOf(value: unknown): Score | null {
  if (!isObject(value)) return null;
  const home = goals(value.home);
  const away = goals(value.away);
  return home === null || away === null ? null : { home, away };
}

/**
 * The fixtures of a `/fixtures` response, or null when the document is not one. API-Football reports
 * problems (a missing or wrong key, the daily limit) in `errors` with an empty `response`; they are
 * returned so the caller can log them.
 */
export function parseApiFootballFixtures(
  body: string,
): { fixtures: ApiFootballFixture[]; errors: string[] } | null {
  let doc: unknown;
  try {
    doc = JSON.parse(body) as unknown;
  } catch {
    return null;
  }
  if (!isObject(doc) || !Array.isArray(doc.response)) return null;
  const errors = Array.isArray(doc.errors)
    ? doc.errors.map(String)
    : isObject(doc.errors)
      ? Object.entries(doc.errors).map(([k, v]) => `${k}: ${String(v)}`)
      : [];
  const fixtures: ApiFootballFixture[] = [];
  for (const row of doc.response as unknown[]) {
    if (!isObject(row) || !isObject(row.fixture) || !isObject(row.teams)) continue;
    const id = row.fixture.id;
    const date = text(row.fixture.date);
    const kickoff = date === null ? null : new Date(date);
    const home = isObject(row.teams.home) ? text(row.teams.home.name) : null;
    const away = isObject(row.teams.away) ? text(row.teams.away.name) : null;
    const status = isObject(row.fixture.status) ? text(row.fixture.status.short) : null;
    if (
      typeof id !== 'number' ||
      !Number.isSafeInteger(id) ||
      kickoff === null ||
      Number.isNaN(kickoff.getTime()) ||
      home === null ||
      away === null ||
      status === null
    ) {
      continue;
    }
    const score = isObject(row.score) ? row.score : {};
    const league = isObject(row.league) ? row.league : {};
    const teamId = (team: unknown) =>
      isObject(team) && typeof team.id === 'number' && Number.isSafeInteger(team.id) && team.id > 0
        ? team.id
        : null;
    fixtures.push({
      id,
      kickoff,
      home,
      away,
      homeId: teamId(row.teams.home),
      awayId: teamId(row.teams.away),
      league: text(league.name),
      country: text(league.country),
      status,
      fullTime: scoreOf(score.fulltime),
      halfTime: scoreOf(score.halftime),
    });
  }
  return { fixtures, errors };
}

/** Abbreviations the two sites write differently, as one token. */
const ABBREVIATIONS: Readonly<Record<string, string>> = { utd: 'united', untd: 'united' };

/** Name tokens without accents, punctuation or legal forms ("FK", "FC", "SC", ...). */
function tokens(name: string): string[] {
  const norm = normalizeName(name);
  const stripped = legalFormStripped(norm);
  return (stripped === '' ? norm : stripped)
    .split(' ')
    .filter((t) => t !== '')
    .map((t) => ABBREVIATIONS[t] ?? t);
}

/**
 * Two spellings of one team: the same tokens, or every token of the shorter name in the longer one
 * ("Mlada Boleslav" and "FK Mlada Boleslav"), or at least two thirds of all tokens shared.
 */
export function sameTeamName(a: string, b: string): boolean {
  const x = tokens(a);
  const y = tokens(b);
  if (x.length === 0 || y.length === 0) return false;
  const setX = new Set(x);
  const setY = new Set(y);
  const shared = [...setX].filter((t) => setY.has(t)).length;
  if (shared === 0) return false;
  if (shared === Math.min(setX.size, setY.size)) return true;
  return shared * 3 >= (setX.size + setY.size - shared) * 2;
}

/** A board match as matchApiFootballFixture reads it. */
export interface FixtureQuery {
  home: string;
  away: string;
  kickoff: Date;
  /** The board's league name: its side marks ("League 2 Women", "U21 Premier League 2") count. */
  league?: string | null;
  /** The board league's country (countryCodeOfName's code), or null when not known. */
  country?: string | null;
}

/** API-Football's country ("Hong-Kong", "Saudi-Arabia") as countryCodeOfName's code, or null. */
export function fixtureCountryCode(fixture: ApiFootballFixture): string | null {
  return fixture.country === null ? null : countryCodeOfName(fixture.country.replace(/-/g, ' '));
}

/**
 * The API-Football fixture of a board match (owner, 14 Dec 2026: board matches settled late because
 * API-Football's names were not recognised): kickoff within RESULT_MATCH_KICKOFF_MS, not in another
 * country when both are known, home as home, and
 *  1. both teams the same (`sameMatchTeams` 'both': side marks of the names and leagues alike,
 *     "Real Betis B" / "Real Betis II", "HK Rangers FC U22" / "Hong Kong Rangers U22"); or, when no
 *     fixture is,
 *  2. one team the same and the other alike ('one': "Polissya Zhytomyr" / "Polessya" against
 *     "Chornomorets"; a team does not play twice at once).
 * Exactly one candidate at the first step that has any, or none (nothing is guessed).
 *
 * `sameDay` (R27, owner 19 Dec 2026: a board's kickoff is sometimes wrong - Maceratese v Termoli 30
 * minutes, Erbil v Naft 90 minutes later than API-Football's): when nothing is found near the
 * kickoff, the one fixture of the same UTC day whose two teams are both the same ('both'), at
 * whatever time; two or more: none.
 */
export function matchApiFootballFixture(
  match: FixtureQuery,
  fixtures: readonly ApiFootballFixture[],
  options: { sameDay?: boolean } = {},
): ApiFootballFixture | null {
  const near = fixtures.filter((f) => {
    if (Math.abs(f.kickoff.getTime() - match.kickoff.getTime()) > RESULT_MATCH_KICKOFF_MS) {
      return false;
    }
    const country = fixtureCountryCode(f);
    return !match.country || country === null || country === match.country;
  });
  const verdicts = near.map((f) => ({
    fixture: f,
    verdict: sameMatchTeams(match, { home: f.home, away: f.away, league: f.league }),
  }));
  for (const step of ['both', 'one'] as const) {
    const candidates = verdicts.filter((v) => v.verdict === step);
    if (candidates.length > 0) return candidates.length === 1 ? candidates[0]!.fixture : null;
  }
  // Last: the same kickoff to the minute and each team the same or the same by sound (Arabic
  // spellings): "Al Wej" / "Al-Wajj". Exactly one candidate, or none.
  const sound = near.filter((f) => {
    if (f.kickoff.getTime() !== match.kickoff.getTime()) return false;
    const marks = leagueMarks(f.league);
    const pairs = [
      [nameSide(match.home), nameSide(f.home, marks)],
      [nameSide(match.away), nameSide(f.away, marks)],
    ] as const;
    return pairs.every(([a, b]) => sameSide(a, b) || sameSideBySound(a, b));
  });
  if (sound.length === 1) return sound[0]!;
  if (sound.length > 1 || options.sameDay !== true) return null;
  const day = match.kickoff.toISOString().slice(0, 10);
  const sameDay = fixtures.filter((f) => {
    if (f.kickoff.toISOString().slice(0, 10) !== day) return false;
    if (Math.abs(f.kickoff.getTime() - match.kickoff.getTime()) <= RESULT_MATCH_KICKOFF_MS) {
      return false;
    }
    const country = fixtureCountryCode(f);
    if (match.country && country !== null && country !== match.country) return false;
    return sameMatchTeams(match, { home: f.home, away: f.away, league: f.league }) === 'both';
  });
  return sameDay.length === 1 ? sameDay[0]! : null;
}

/** At most this many fixture ids per `/fixtures?ids=` request (API-Football's limit). */
export const API_FOOTBALL_MAX_IDS = 20;

/** `/fixtures?ids=a-b-c`: the fixtures with these ids (1..API_FOOTBALL_MAX_IDS of them). */
export function apiFootballFixturesByIdsUrl(ids: readonly number[]): string {
  if (ids.length === 0 || ids.length > API_FOOTBALL_MAX_IDS) {
    throw new RangeError(`between 1 and ${API_FOOTBALL_MAX_IDS} fixture ids per request`);
  }
  if (!ids.every((id) => Number.isSafeInteger(id) && id > 0)) {
    throw new RangeError('fixture ids must be positive integers');
  }
  return `https://${API_FOOTBALL_HOST}/fixtures?ids=${ids.join('-')}`;
}

/** What mr-z stored about a finished match (its own copy of Narobet's result). */
export interface MrzResult {
  /** mr-z's status_short (FT, AET, PEN, ...), when given. */
  status: string | null;
  home: number | null;
  away: number | null;
  /** mr-z's result_confirmed. */
  confirmed: boolean;
}

/**
 * A real kickoff this much before our betting closed means bets may have been taken after the
 * start: the result is left to a person, who voids the late bets.
 */
export const LATE_KICKOFF_TOLERANCE_MS = 5 * 60_000;

export type NarobetResultDecision =
  /** Not finished, or no 90-minute score yet. */
  | { kind: 'wait' }
  /** Started before our betting closed (by more than LATE_KICKOFF_TOLERANCE_MS): a person. */
  | { kind: 'late_kickoff' }
  /** mr-z's confirmed 90-minute score differs from API-Football's: a person. */
  | { kind: 'disagrees' }
  | { kind: 'apply'; score: Score; halfTime: Score | null };

/**
 * The result of a Narobet-only match (docs/plans/narobet-events.md), found by its API-Football
 * fixture id: API-Football decides; mr-z's stored result is a check against errors (not an
 * independent source: Narobet's data comes from API-Football). Pure: no I/O.
 *
 * - not finished (FT, AET, PEN) or no 90-minute score: wait;
 * - API-Football's kickoff more than LATE_KICKOFF_TOLERANCE_MS before our betting closed
 *   (`startTime - closeLeadMs`): a person (bets may have been taken after the start);
 * - ended in 90 minutes (FT) and mr-z confirmed another score: a person. After extra time or
 *   penalties mr-z's score may include extra time, so it is not compared;
 * - else apply the 90-minute and half-time scores.
 */
export function decideNarobetResult(input: {
  startTime: Date;
  closeLeadMs: number;
  fixture: ApiFootballFixture;
  mrz: MrzResult | null;
}): NarobetResultDecision {
  const { fixture, mrz } = input;
  if (
    !(API_FOOTBALL_FINISHED as readonly string[]).includes(fixture.status) ||
    fixture.fullTime === null
  ) {
    return { kind: 'wait' };
  }
  const closesAt = input.startTime.getTime() - input.closeLeadMs;
  if (fixture.kickoff.getTime() < closesAt - LATE_KICKOFF_TOLERANCE_MS) {
    return { kind: 'late_kickoff' };
  }
  if (
    fixture.status === 'FT' &&
    mrz !== null &&
    mrz.confirmed &&
    mrz.home !== null &&
    mrz.away !== null &&
    (mrz.home !== fixture.fullTime.home || mrz.away !== fixture.fullTime.away)
  ) {
    return { kind: 'disagrees' };
  }
  return { kind: 'apply', score: fixture.fullTime, halfTime: fixture.halfTime };
}
