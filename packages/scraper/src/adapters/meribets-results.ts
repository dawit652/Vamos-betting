import type { PissbettFinished } from './pissbett-results';

/**
 * meribets' finished matches as the owner's mr-r proxy collects them (`GET /api/results`;
 * docs/plans/mr-r-board.md, phase 3; owner, 13 Dec 2026: "mr-r-only matches get their result from
 * its own"). meribets publishes no results: mr-r keeps each final score its session page's socket
 * brings (48 hours), so a match that ended while mr-r was not running has none. Polled with the
 * answer's `next` as `since`; `reset` starts over. Pure: no I/O.
 *
 * The 90-minute score is the first half plus the second half (`periods` `1H` and `2H`; on 52 real
 * football results of 12 Dec 2026 `score` was always their sum, and `PEN` counted penalty goals in
 * play, not a shoot-out), so extra time never counts; the half-time score is `1H`. A result without
 * both halves, or not marked `FT`, is not used.
 */

/** mr-r's results: every one it keeps (`since` null), else those that came or changed after `since`. */
export const mrrResultsPath = (since: number | null): string =>
  since === null
    ? '/api/results?sport=6046&limit=5000'
    : `/api/results?sport=6046&limit=5000&since=${since}`;

export interface MrrResult {
  id: string;
  kickoff: Date | null;
  league: string | null;
  home: string | null;
  away: string | null;
  /** `1H`, `2H`, ... as meribets sent them ("2:1"). */
  periods: Readonly<Record<string, string>>;
  /** `FT` once it ended. */
  period: string | null;
}

export interface MrrResultsPage {
  next: number;
  reset: boolean;
  more: boolean;
  results: MrrResult[];
}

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

/** An answer of `/api/results`, or null when the body is not one. */
export function parseMrrResultsPage(body: string): MrrResultsPage | null {
  let doc: unknown;
  try {
    doc = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isObject(doc) || !Array.isArray(doc.results)) return null;
  if (typeof doc.next !== 'number' || !Number.isSafeInteger(doc.next) || doc.next < 0) return null;
  const results: MrrResult[] = [];
  for (const raw of doc.results) {
    if (!isObject(raw)) continue;
    const id = idOf(raw.id);
    if (
      id === null ||
      (raw.sportId !== undefined && raw.sportId !== null && raw.sportId !== 6046)
    ) {
      continue;
    }
    const kickoff = typeof raw.kickoff === 'string' ? new Date(raw.kickoff) : null;
    const periods: Record<string, string> = {};
    if (isObject(raw.periods)) {
      for (const [key, value] of Object.entries(raw.periods)) {
        if (typeof value === 'string') periods[key] = value;
      }
    }
    results.push({
      id,
      kickoff: kickoff === null || Number.isNaN(kickoff.getTime()) ? null : kickoff,
      league: text(raw.league),
      home: text(raw.home),
      away: text(raw.away),
      periods,
      period: text(raw.period),
    });
  }
  return { next: doc.next, reset: doc.reset === true, more: doc.more === true, results };
}

const SCORE = /^(\d{1,2}):(\d{1,2})$/;
function scoreOf(value: string | undefined): { home: number; away: number } | null {
  const m = value === undefined ? null : SCORE.exec(value.trim());
  return m === null ? null : { home: Number(m[1]), away: Number(m[2]) };
}

/**
 * A result as the board results pass weighs a board's own score (the shape of pissbett1's), or null
 * when it cannot be used (no kickoff, a half missing). `confirmed` once marked `FT`. No goal
 * minutes: the score is the two halves' by construction, never one that may include extra time.
 */
export function meribetsFinished(result: MrrResult): PissbettFinished | null {
  const first = scoreOf(result.periods['1H']);
  const second = scoreOf(result.periods['2H']);
  if (result.kickoff === null || first === null || second === null) return null;
  return {
    id: result.id,
    kickoff: result.kickoff,
    leagueId: null,
    league: result.league,
    team1Id: null,
    team2Id: null,
    home: result.home,
    away: result.away,
    fullTime: { home: first.home + second.home, away: first.away + second.away },
    halfTime: first,
    minutes: { home: [], away: [] },
    confirmed: result.period === 'FT',
  };
}
