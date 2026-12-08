import type { ShopFixtureMatch } from '@vamos/contracts';
import { addBusinessDays, businessDateOf } from '@vamos/core';

/**
 * The Fixture page (owner, 5 Dec 2026, from a competitor's shop app: "Download fixture"): the day's
 * matches with their Game ID and the odds of each pick code, printed for customers, who write
 * "Game ID pick" on a slip for the Sell page's box. Pure helpers; the page is covered by e2e.
 */

/** The days the page offers: today and the six after it (Addis Ababa calendar). */
export const FIXTURE_DAYS = 7;

export function fixtureDays(now: Date): string[] {
  const today = businessDateOf(now);
  return Array.from({ length: FIXTURE_DAYS }, (_, index) => addBusinessDays(today, index));
}

export function fixturePath(day: string): string {
  return `/shop/desk/fixture?${new URLSearchParams({ day }).toString()}`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** "2026-12-06" → "Sat 2026-12-06" (the weekday of that calendar date). */
export function dayWithWeekday(day: string): string {
  const weekday = WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()];
  return weekday === undefined ? day : `${weekday} ${day}`;
}

/** "2026-12-06T15:00:00Z" → "18:00" in the browser's time zone; "–" when unreadable. */
export function kickoffTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '–';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export interface FixtureLeague {
  slug: string;
  /** "England · Premier League". */
  title: string;
  matches: ShopFixtureMatch[];
}

/**
 * The matches by league, each league once, in the order of its first match (the API lists the
 * soonest first, and that order is kept inside a league).
 */
export function fixtureLeagues(matches: readonly ShopFixtureMatch[]): FixtureLeague[] {
  const leagues = new Map<string, FixtureLeague>();
  for (const match of matches) {
    let league = leagues.get(match.competitionSlug);
    if (league === undefined) {
      league = {
        slug: match.competitionSlug,
        title: `${match.category.en} · ${match.competition.en}`,
        matches: [],
      };
      leagues.set(match.competitionSlug, league);
    }
    league.matches.push(match);
  }
  return [...leagues.values()];
}

export interface PickOdds {
  pick: string;
  /** Odds in milli; null: not on sale. */
  oddsMilli: number | null;
}

/**
 * A match's odds in the printed rows of the receipt roll: the result (1 X 2) first, then the
 * other picks. A row with nothing on sale is left out, so a match with only 1 X 2 takes one line.
 */
export function oddsRows(picks: readonly string[], odds: readonly (number | null)[]): PickOdds[][] {
  const all = picks.map((pick, index) => ({ pick, oddsMilli: odds[index] ?? null }));
  const result = all.filter((p) => p.pick === '1' || p.pick === 'X' || p.pick === '2');
  const others = all.filter((p) => !result.includes(p));
  return [result, others].filter((row) => row.some((p) => p.oddsMilli !== null));
}
