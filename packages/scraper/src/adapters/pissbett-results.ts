import {
  API_FOOTBALL_FINISHED,
  LATE_KICKOFF_TOLERANCE_MS,
  sameTeamName,
} from './apifootball-results';
import type { ApiFootballFixture, Score } from './apifootball-results';
import { PISSBETT_FOOTBALL } from './pissbett';

/**
 * pissbett1's finished football matches as the owner's mr-p proxy serves them (owner, 12 Dec 2026:
 * "use mr-p as a result source"; docs/scraper.md R16). Pure: no network, no clock.
 *
 * `GET /api/sportsbook/finished-events?sportId=50&from=&to=&limit=&offset=` (through mr-p's
 * `/api/fetch`) lists the matches whose kickoff (`unix`, seconds) lies between `from` and `to`, at
 * most PISSBETT_FINISHED_PAGE a page, with `count` for the whole range. Each has its own id (the
 * `feed_ref` of an mr-p-only event), `data.score.FT` and `HT` (`[home, away]`), the goal minutes
 * `M1`/`M2` (`"45+1"`; often empty), `data.ongoing` and `data.finalize` (1: pissbett1 confirmed it).
 *
 * Measured 12 Dec 2026 (525 matches over 48 hours): about 1 in 15 is not confirmed (`finalize` 0),
 * often a second copy of a match that pissbett1 lists again under another id with one team renamed
 * (`FC Korat` / `Korat City`), the copy confirmed with the same score; the only scores whose goal
 * minutes did not add up were unconfirmed ones.
 */

/** Matches per page at most (pissbett1 answers 100 for any larger `limit`). */
export const PISSBETT_FINISHED_PAGE = 100;

/** The finished-events endpoint for kickoffs between two instants (Unix seconds), one page. */
export function pissbettFinishedEndpoint(fromS: number, toS: number, offset = 0): string {
  return `/api/sportsbook/finished-events?sportId=${PISSBETT_FOOTBALL}&from=${Math.floor(fromS)}&to=${Math.ceil(toS)}&limit=${PISSBETT_FINISHED_PAGE}&offset=${offset}`;
}

/** mr-p's path for an upstream endpoint (`/api/fetch?endpoint=`, like mr-z1's). */
export const mrpFetchPath = (endpoint: string): string =>
  `/api/fetch?endpoint=${encodeURIComponent(endpoint)}`;

export interface PissbettFinished {
  /** pissbett1's match id (an mr-p-only event's feed_ref). */
  id: string;
  kickoff: Date;
  leagueId: number | null;
  league: string | null;
  team1Id: number | null;
  team2Id: number | null;
  /** The teams as the board names them (to find another board's score of the same match). */
  home?: string | null;
  away?: string | null;
  fullTime: Score;
  /** Null when not given or not possible (more goals at half time than at the end). */
  halfTime: Score | null;
  /** Goal minutes as listed (`"45+1"`), per side; empty when pissbett1 lists none. */
  minutes: { home: readonly string[]; away: readonly string[] };
  /** pissbett1 confirmed the score (`finalize` 1) and the match is not going on. */
  confirmed: boolean;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const int = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
const goals = (value: unknown): number | null => {
  const n = int(value);
  return n !== null && n >= 0 && n <= 99 ? n : null;
};
const pair = (value: unknown): Score | null => {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const home = goals(value[0]);
  const away = goals(value[1]);
  return home === null || away === null ? null : { home, away };
};
const minuteList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap((m) => (typeof m === 'string' || typeof m === 'number' ? [String(m)] : []))
    : [];

function finishedOf(value: unknown): PissbettFinished | null {
  if (!isObject(value) || !isObject(value.data) || !isObject(value.data.score)) return null;
  const id = int(value.id);
  const unix = int(value.unix);
  const fullTime = pair(value.data.score.FT);
  if (id === null || unix === null || fullTime === null) return null;
  const sport = isObject(value.sport) ? int(value.sport.id) : null;
  if (sport !== null && sport !== PISSBETT_FOOTBALL) return null;
  const half = pair(value.data.score.HT);
  const league = isObject(value.league) ? value.league : null;
  return {
    id: String(id),
    kickoff: new Date(unix * 1000),
    leagueId: league === null ? null : int(league.id),
    league: league !== null && typeof league.name === 'string' ? league.name.trim() : null,
    team1Id: isObject(value.team1) ? int(value.team1.id) : null,
    team2Id: isObject(value.team2) ? int(value.team2.id) : null,
    home:
      isObject(value.team1) && typeof value.team1.name === 'string'
        ? value.team1.name.trim()
        : null,
    away:
      isObject(value.team2) && typeof value.team2.name === 'string'
        ? value.team2.name.trim()
        : null,
    fullTime,
    halfTime:
      half !== null && half.home <= fullTime.home && half.away <= fullTime.away ? half : null,
    minutes: { home: minuteList(value.data.score.M1), away: minuteList(value.data.score.M2) },
    confirmed: value.data.finalize === 1 && value.data.ongoing !== true,
  };
}

/** One page of finished-events; null when the answer is not one. Unreadable matches are skipped. */
export function parsePissbettFinished(
  body: string,
): { events: PissbettFinished[]; count: number } | null {
  let doc: unknown;
  try {
    doc = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isObject(doc) || !Array.isArray(doc.events)) return null;
  const events = doc.events.flatMap((e) => {
    const parsed = finishedOf(e);
    return parsed === null ? [] : [parsed];
  });
  return { events, count: int(doc.count) ?? events.length };
}

const sameScore = (a: Score | null, b: Score | null): boolean =>
  a !== null && b !== null && a.home === b.home && a.away === b.away;

/** Kickoffs at most this far apart can be one match that pissbett1 lists twice. */
const COPY_KICKOFF_MS = 5 * 60_000;

/** One side of two entries is the same team: the same pissbett1 team id, or the same name. */
const sameSide = (
  idA: number | null,
  nameA: string | null | undefined,
  idB: number | null,
  nameB: string | null | undefined,
): boolean =>
  (idA !== null && idA === idB) ||
  (typeof nameA === 'string' && typeof nameB === 'string' && sameTeamName(nameA, nameB));

/**
 * How `copy` lists `own`'s match (13 Dec 2026: pissbett1 lists some matches twice, under another
 * league name, a team renamed, or home and away the other way round): the same way round, swapped,
 * or not the same match (another kickoff, or a team that is neither of ours).
 */
function copyOrientation(own: PissbettFinished, copy: PissbettFinished): 'same' | 'swapped' | null {
  if (copy.id === own.id) return null;
  if (Math.abs(copy.kickoff.getTime() - own.kickoff.getTime()) > COPY_KICKOFF_MS) return null;
  const homeSame = sameSide(own.team1Id, own.home, copy.team1Id, copy.home);
  const awaySame = sameSide(own.team2Id, own.away, copy.team2Id, copy.away);
  if (homeSame && awaySame) return 'same';
  // One team renamed in the same league (FC Korat / Korat City): a team cannot play twice at once.
  if ((homeSame || awaySame) && own.leagueId !== null && own.leagueId === copy.leagueId) {
    return 'same';
  }
  if (
    sameSide(own.team1Id, own.home, copy.team2Id, copy.away) &&
    sameSide(own.team2Id, own.away, copy.team1Id, copy.home)
  ) {
    return 'swapped';
  }
  return null;
}

const swap = (s: Score | null): Score | null =>
  s === null ? null : { home: s.away, away: s.home };

/** `copy`'s scores and goal minutes turned to `own`'s home and away. */
function oriented(
  copy: PissbettFinished,
  orientation: 'same' | 'swapped',
): Pick<PissbettFinished, 'fullTime' | 'halfTime' | 'minutes'> {
  if (orientation === 'same') {
    return { fullTime: copy.fullTime, halfTime: copy.halfTime, minutes: copy.minutes };
  }
  return {
    fullTime: swap(copy.fullTime)!,
    halfTime: swap(copy.halfTime),
    minutes: { home: copy.minutes.away, away: copy.minutes.home },
  };
}

/** The other entries of `own`'s match, turned to its home and away. */
function copiesOf(
  own: PissbettFinished,
  finished: readonly PissbettFinished[],
): Array<Pick<PissbettFinished, 'fullTime' | 'halfTime' | 'minutes' | 'confirmed'>> {
  return finished.flatMap((f) => {
    const orientation = copyOrientation(own, f);
    return orientation === null ? [] : [{ ...oriented(f, orientation), confirmed: f.confirmed }];
  });
}

const listed = (f: Pick<PissbettFinished, 'minutes'>) =>
  f.minutes.home.length + f.minutes.away.length;

/**
 * The confirmed result of pissbett1's match `id` among `finished`: its own entry when confirmed, or
 * else a confirmed copy of the same match (kickoff within COPY_KICKOFF_MS, both teams the same by id
 * or name, either way round, whatever the league: copyOrientation), its score turned to our home and
 * away. A confirmed copy wins over the unconfirmed entry's own score (13 Dec 2026: Concord Rangers v
 * Cambridge City, unconfirmed 4-1 under "Isthmian League", confirmed 1-2 under "IPL Division One
 * North"). Null when there is none, or when confirmed copies disagree.
 */
export function pissbettResultFor(
  id: string,
  finished: readonly PissbettFinished[],
): PissbettFinished | null {
  const own = finished.find((f) => f.id === id);
  if (own === undefined) return null;
  if (own.confirmed) return own;
  const confirmed = copiesOf(own, finished).filter((c) => c.confirmed);
  const first = confirmed[0];
  if (first === undefined) return null;
  if (!confirmed.every((c) => sameScore(c.fullTime, first.fullTime))) return null;
  const sameAsOwn = sameScore(first.fullTime, own.fullTime);
  return {
    ...own,
    fullTime: first.fullTime,
    halfTime: first.halfTime ?? (sameAsOwn ? own.halfTime : null),
    // The copy's minutes belong to its score; the entry's own only when the scores are the same.
    minutes: listed(first) > 0 || !sameAsOwn ? first.minutes : own.minutes,
    confirmed: true,
  };
}

/**
 * pissbett1's unconfirmed score of its match `id` (`finalize` 0) when no confirmed copy exists, and
 * whether any other entry of the same match shows another score (`contested`: then it is never
 * taken alone). Null when the entry is confirmed, has a confirmed copy, or is not there.
 */
export function pissbettUnconfirmedFor(
  id: string,
  finished: readonly PissbettFinished[],
): { result: PissbettFinished; contested: boolean } | null {
  const own = finished.find((f) => f.id === id);
  if (own === undefined || own.confirmed) return null;
  if (pissbettResultFor(id, finished) !== null) return null;
  const contested = copiesOf(own, finished).some((c) => !sameScore(c.fullTime, own.fullTime));
  return { result: own, contested };
}

/** A cup (extra time and penalties possible): pissbett1's FT may then include extra time. */
const CUP = /\b(cup|copa|coupe|coppa|pokal|kupa|kupasi|beker|ta[cç]a|trophy|shield|playoffs?)\b/i;
/**
 * A goal after the 90th minute (`"105"`, `"120+1"`; `"90+4"` is stoppage time): extra time was
 * played. A minute in another form counts too (nothing is guessed).
 */
const afterNinety = (minute: string): boolean => {
  const m = /^(\d+)(?:\+\d+)?$/.exec(minute.trim());
  return m === null || Number(m[1]) > 90;
};

/**
 * Why pissbett1's score alone may not be the 90-minute score; null when nothing speaks against it.
 * - `minutes`: goal minutes listed for a side do not add up to its goals;
 * - `extra_time`: a goal after the 90th minute (not stoppage time);
 * - `cup`: a cup match whose goals are not all listed with their minutes (its FT may include extra
 *   time, which only the minutes would show).
 */
export function pissbettResultDoubt(
  result: PissbettFinished,
): 'minutes' | 'extra_time' | 'cup' | null {
  const { home, away } = result.minutes;
  if (
    (home.length > 0 && home.length !== result.fullTime.home) ||
    (away.length > 0 && away.length !== result.fullTime.away)
  ) {
    return 'minutes';
  }
  if ([...home, ...away].some(afterNinety)) return 'extra_time';
  const listed = home.length === result.fullTime.home && away.length === result.fullTime.away;
  if (result.league !== null && CUP.test(result.league) && !listed) return 'cup';
  return null;
}

/**
 * The half-time score of a board's confirmed result with the same full-time score as `score`, or
 * null (R21: API-Football has no half-time score for many lower leagues; a score at the break that
 * does not fit the full-time score is never taken).
 */
export function agreeingHalfTime(
  score: Score,
  results: ReadonlyArray<PissbettFinished | null>,
): Score | null {
  for (const r of results) {
    if (r === null || !r.confirmed || r.halfTime === null) continue;
    if (!sameScore(r.fullTime, score)) continue;
    if (r.halfTime.home > score.home || r.halfTime.away > score.away) continue;
    return r.halfTime;
  }
  return null;
}

/** API-Football's statuses of a match that did not end normally. */
const NOT_PLAYED = ['PST', 'CANC', 'ABD', 'AWD', 'WO', 'SUSP', 'INT'] as const;
/** API-Football's statuses before a kickoff (it has the fixture but follows no live data). */
const NOT_STARTED = ['NS', 'TBD'] as const;

export type BoardResultDecision =
  /** Nothing final to apply yet. */
  | { kind: 'wait' }
  /** pissbett1's kickoff was before our betting closed: a person (late bets are voided). */
  | { kind: 'late_kickoff' }
  /** API-Football and pissbett1 report different 90-minute scores, or one a match not played. */
  | { kind: 'disagrees' }
  /** pissbett1's score alone may not be the 90-minute score (pissbettResultDoubt). */
  | { kind: 'doubtful'; why: 'minutes' | 'extra_time' | 'cup' }
  | {
      kind: 'apply';
      /** Whose score is applied. */
      source: 'api-football' | 'mr-p' | 'mr-r';
      score: Score;
      halfTime: Score | null;
      /** How long the score must have stood before it settles. */
      confirmMs: number;
      /** mr-p's part: agrees, absent (no confirmed result), not compared (AET, PEN), alone. */
      mrp: 'agrees' | 'absent' | 'not compared' | 'alone' | 'unconfirmed';
    };

/**
 * The result of an mr-p-only match (docs/scraper.md R16). Pure: no I/O.
 *
 * `fixture`: API-Football's match (found by names and kickoff), null when its day list has none,
 * `unknown` when its day list was not read. `mrp`: pissbett1's confirmed result (pissbettResultFor),
 * null when it has none, `unknown` when mr-p was not read.
 *
 * - API-Football finished (FT, AET, PEN): its score, after `singleMs`; after `twoMs` when the match
 *   ended in 90 minutes (FT) and pissbett1 confirmed the same score; pissbett1 confirming another
 *   score: a person. After extra time or penalties pissbett1's score may include them: not compared.
 * - API-Football following the match (live) or not read: wait for it.
 * - API-Football reporting it not played (postponed, cancelled, abandoned, ...): a person when
 *   pissbett1 has a score, else wait.
 * - API-Football without the match, or only listing it as not started: pissbett1's confirmed score
 *   alone, after `singleMs`, unless its kickoff was before our betting closed (a person) or
 *   something speaks against it (pissbettResultDoubt: a person).
 */
export function decideBoardResult(input: {
  startTime: Date;
  closeLeadMs: number;
  fixture: ApiFootballFixture | null | 'unknown';
  /** The board's own result (pissbett1's for mr-p's matches, meribets' for mr-r's). */
  mrp: PissbettFinished | null | 'unknown';
  singleMs: number;
  twoMs: number;
  /** Whose own result it is (default mr-p). */
  board?: 'mr-p' | 'mr-r';
  /** True when the board's score is the 90-minute score by construction (mr-r's two halves). */
  scoreIs90?: boolean;
  /**
   * The other board's confirmed score of the same match (owner, 13 Dec 2026: "shared matches, compare
   * both results to speed up settlement"), weighed only where API-Football has no match: the two
   * agreeing settle after `twoMs`, disagreeing go to a person, and either alone after `singleMs`.
   */
  other?: { result: PissbettFinished; board: 'mr-p' | 'mr-r'; scoreIs90: boolean } | null;
  /**
   * The board's own UNCONFIRMED score when it has no confirmed one (pissbettUnconfirmedFor; owner,
   * 13 Dec 2026: "the system should handle it 100% by itself"): the other board's confirmed score
   * agreeing settles it after `twoMs`, another score holds it; alone and uncontested it settles once
   * it has stood `unconfirmedMs`; contested (another entry of the match shows another score), held.
   */
  unconfirmed?: { result: PissbettFinished; contested: boolean } | null;
  /** How long an unconfirmed score alone must stand (default 12 times `singleMs`). */
  unconfirmedMs?: number;
}): BoardResultDecision {
  const { fixture, singleMs, twoMs } = input;
  const mrp = input.mrp === 'unknown' ? null : input.mrp;
  if (fixture !== null && fixture !== 'unknown') {
    const finished =
      (API_FOOTBALL_FINISHED as readonly string[]).includes(fixture.status) &&
      fixture.fullTime !== null;
    if (finished) {
      const score = fixture.fullTime!;
      // Without API-Football's half-time score (lower leagues), a board's of the same score (R21).
      const halfTime =
        fixture.halfTime ?? agreeingHalfTime(score, [mrp, input.other?.result ?? null]);
      if (fixture.status !== 'FT') {
        return {
          kind: 'apply',
          source: 'api-football',
          score,
          halfTime,
          confirmMs: singleMs,
          mrp: mrp === null ? 'absent' : 'not compared',
        };
      }
      if (mrp === null) {
        return {
          kind: 'apply',
          source: 'api-football',
          score,
          halfTime,
          confirmMs: singleMs,
          mrp: 'absent',
        };
      }
      if (!sameScore(mrp.fullTime, score)) return { kind: 'disagrees' };
      return {
        kind: 'apply',
        source: 'api-football',
        score,
        halfTime,
        confirmMs: twoMs,
        mrp: 'agrees',
      };
    }
    if ((NOT_PLAYED as readonly string[]).includes(fixture.status)) {
      return mrp === null ? { kind: 'wait' } : { kind: 'disagrees' };
    }
    if (!(NOT_STARTED as readonly string[]).includes(fixture.status)) return { kind: 'wait' };
  }
  const other = input.other ?? null;
  const pending = mrp === null ? (input.unconfirmed ?? null) : null;
  if (fixture === 'unknown' || (mrp === null && other === null && pending === null)) {
    return { kind: 'wait' };
  }
  const closesAt = input.startTime.getTime() - input.closeLeadMs;
  const late = (r: PissbettFinished) => r.kickoff.getTime() < closesAt - LATE_KICKOFF_TOLERANCE_MS;
  if (pending !== null) {
    const u = pending.result;
    if (late(u)) return { kind: 'late_kickoff' };
    if (other !== null) {
      // An independent confirmed score: the two agreeing settle as two sources do.
      if (!sameScore(u.fullTime, other.result.fullTime)) return { kind: 'disagrees' };
      if (late(other.result)) return { kind: 'late_kickoff' };
      return {
        kind: 'apply',
        source: other.board,
        score: other.result.fullTime,
        halfTime: other.result.halfTime ?? u.halfTime,
        confirmMs: twoMs,
        mrp: 'agrees',
      };
    }
    // Another entry of the same match with another score: nobody knows which is right.
    if (pending.contested) return { kind: 'disagrees' };
    const why = input.scoreIs90 === true ? null : pissbettResultDoubt(u);
    if (why !== null) return { kind: 'doubtful', why };
    return {
      kind: 'apply',
      source: input.board ?? 'mr-p',
      score: u.fullTime,
      halfTime: u.halfTime,
      confirmMs: input.unconfirmedMs ?? 12 * singleMs,
      mrp: 'unconfirmed',
    };
  }
  if (mrp !== null && other !== null) {
    if (!sameScore(mrp.fullTime, other.result.fullTime)) return { kind: 'disagrees' };
    if (late(mrp) || late(other.result)) return { kind: 'late_kickoff' };
    return {
      kind: 'apply',
      source: input.board ?? 'mr-p',
      score: mrp.fullTime,
      halfTime: mrp.halfTime ?? other.result.halfTime,
      confirmMs: twoMs,
      mrp: 'agrees',
    };
  }
  const one = mrp ?? other!.result;
  const is90 = mrp !== null ? input.scoreIs90 === true : other!.scoreIs90;
  if (late(one)) return { kind: 'late_kickoff' };
  const why = is90 ? null : pissbettResultDoubt(one);
  if (why !== null) return { kind: 'doubtful', why };
  return {
    kind: 'apply',
    source: mrp !== null ? (input.board ?? 'mr-p') : other!.board,
    score: one.fullTime,
    halfTime: one.halfTime,
    confirmMs: singleMs,
    mrp: 'alone',
  };
}
