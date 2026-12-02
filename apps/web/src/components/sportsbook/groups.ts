import type { EventSummary } from '@vamos/contracts';

export interface CompetitionGroup {
  slug: string;
  name: EventSummary['competition']['name'];
  category: EventSummary['competition']['category'];
  events: EventSummary[];
}

/**
 * Groups consecutive events of the same competition (the list is ordered by
 * start time, so a competition can appear again further down; each run gets
 * its own header and the page order is kept).
 */
export function groupByCompetition(events: readonly EventSummary[]): CompetitionGroup[] {
  const groups: CompetitionGroup[] = [];
  for (const event of events) {
    const last = groups.at(-1);
    if (last !== undefined && last.slug === event.competition.slug) {
      last.events.push(event);
    } else {
      groups.push({
        slug: event.competition.slug,
        name: event.competition.name,
        category: event.competition.category,
        events: [event],
      });
    }
  }
  return groups;
}

/** Kick-offs at least this far apart in one competition start a new matchweek (startsNewRound). */
export const ROUND_BREAK_MS = 48 * 60 * 60_000;

/**
 * Whether `next` opens a new matchweek after `prev` (owner, 24 Nov 2026: a little space between
 * one league week and the next). Events carry no round number, so two consecutive matches of the
 * same competition at least two days apart mark it: a weekend round runs Friday to Monday (about
 * 40 hours at most between its kick-offs), a midweek round Tuesday to Thursday.
 */
export function startsNewRound(prev: EventSummary | undefined, next: EventSummary): boolean {
  return (
    prev !== undefined &&
    prev.competition.slug === next.competition.slug &&
    Date.parse(next.startTime) - Date.parse(prev.startTime) >= ROUND_BREAK_MS
  );
}

/**
 * A list as one run per league (owner, 2 Dec 2026: "bring the day's matches of one league
 * together" and "start from the top leagues"): the Top leagues first, in their order (`rankOf`
 * gives a top league's place, null for any other), then the other leagues by their first kick-off
 * (then slug); each league's matches by start time (then id). Returns the events in that order, so
 * groupByCompetition gives exactly one card per league.
 */
export function orderTopLeaguesFirst(
  events: readonly EventSummary[],
  rankOf: (slug: string) => number | null,
): EventSummary[] {
  const leagues = new Map<string, EventSummary[]>();
  for (const event of events) {
    const list = leagues.get(event.competition.slug);
    if (list === undefined) leagues.set(event.competition.slug, [event]);
    else list.push(event);
  }
  const byStart = (a: EventSummary, b: EventSummary) =>
    Date.parse(a.startTime) - Date.parse(b.startTime) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const runs = [...leagues.entries()].map(([slug, list]) => {
    const sorted = [...list].sort(byStart);
    return { slug, rank: rankOf(slug), first: Date.parse(sorted[0]!.startTime), events: sorted };
  });
  runs.sort((a, b) => {
    if (a.rank !== null || b.rank !== null) {
      if (a.rank === null) return 1;
      if (b.rank === null) return -1;
      if (a.rank !== b.rank) return a.rank - b.rank;
    }
    return a.first - b.first || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
  });
  return runs.flatMap((run) => run.events);
}
