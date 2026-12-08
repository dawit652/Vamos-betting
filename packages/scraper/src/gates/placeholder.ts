import { KICKOFF_EVIDENCE_WINDOW_MS, KICKOFF_TOLERANCE_MS } from '../constants';
import type { FixtureObservation, ResolvedObservation } from '../types';
import { upstreamKey } from './confirmation';

/** A source lists at least this many fixtures of one competition at one instant (G4). */
export const PLACEHOLDER_MIN_FIXTURES = 5;
/** ...and another upstream lists at least this many of them, mostly at other times (G4). */
export const PLACEHOLDER_MIN_COMPARED = 3;

type FixtureObs = ResolvedObservation<FixtureObservation>;

/**
 * Rule F1p (G4, 4 Dec 2026): a source that lists a whole round at one instant has no times for it.
 * API-Football listed LaLiga's round 16 at Sunday 16:00 UTC (status NS) while football-data.org
 * gave the times announced, Friday to Monday. Every scheduled fixture of one source and one
 * competition at the same instant forms a group; a group of at least PLACEHOLDER_MIN_FIXTURES is a
 * placeholder when another upstream lists at least PLACEHOLDER_MIN_COMPARED of its pairings within
 * KICKOFF_EVIDENCE_WINDOW_MS of the instant and fewer than half of those at the instant (within
 * KICKOFF_TOLERANCE_MS). A real common kickoff (the EFL's Saturday 15:00) has the other upstream
 * agreeing, so it is never one. Returns the observations to read as time unknown: they neither
 * create, move nor confirm a kickoff. Pure; the order of the observations does not matter.
 */
export function placeholderKickoffs(observations: readonly FixtureObs[]): Set<FixtureObs> {
  const groups = new Map<string, FixtureObs[]>();
  for (const o of observations) {
    if (o.obs.status !== 'scheduled') continue;
    const key = `${o.obs.sourceId}\u0000${o.names.competitionId}\u0000${o.obs.kickoff.getTime()}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [o]);
    else group.push(o);
  }
  const placeholders = new Set<FixtureObs>();
  for (const group of groups.values()) {
    if (group.length < PLACEHOLDER_MIN_FIXTURES) continue;
    const first = group[0]!;
    const instant = first.obs.kickoff.getTime();
    const own = upstreamKey(first.upstream);
    let compared = 0;
    let agreeing = 0;
    for (const member of group) {
      const others = observations.filter(
        (o) =>
          upstreamKey(o.upstream) !== own &&
          o.obs.status === 'scheduled' &&
          o.names.competitionId === member.names.competitionId &&
          o.names.homeTeamId === member.names.homeTeamId &&
          o.names.awayTeamId === member.names.awayTeamId &&
          Math.abs(o.obs.kickoff.getTime() - instant) <= KICKOFF_EVIDENCE_WINDOW_MS,
      );
      if (others.length === 0) continue;
      compared += 1;
      if (others.some((o) => Math.abs(o.obs.kickoff.getTime() - instant) <= KICKOFF_TOLERANCE_MS)) {
        agreeing += 1;
      }
    }
    if (compared >= PLACEHOLDER_MIN_COMPARED && agreeing * 2 < compared) {
      for (const member of group) placeholders.add(member);
    }
  }
  return placeholders;
}
