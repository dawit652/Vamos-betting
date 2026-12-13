import { eventsWithTeamOnSide } from '@vamos/db';
import {
  ONE_TEAM_LINK_WINDOW_MS,
  oneTeamLink,
  teamCatalogueNames,
  type AliasIndex,
  type OneTeamCandidate,
  type OneTeamLink,
} from '@vamos/scraper';
import type { ScraperContext } from '../context';

/**
 * A board match (mr-p, mr-r) one of whose names resolved and the other did not: our event by its one
 * team (oneTeamLink in @vamos/scraper - the same team on the same side within
 * ONE_TEAM_LINK_WINDOW_MS, exactly one such event, and the other name that event's other team), or
 * null. The match then takes our event's two teams.
 */
export async function linkByOneTeam(
  ctx: Pick<ScraperContext, 'db'>,
  index: AliasIndex,
  match: { home: string; away: string; kickoff: Date },
  ids: { homeTeamId: string | null; awayTeamId: string | null },
): Promise<OneTeamLink | null> {
  if ((ids.homeTeamId === null) === (ids.awayTeamId === null)) return null;
  const side = ids.homeTeamId !== null ? 'home' : 'away';
  const teamId = (ids.homeTeamId ?? ids.awayTeamId)!;
  const rows = await eventsWithTeamOnSide(
    ctx.db,
    { teamId, side, kickoff: match.kickoff },
    ONE_TEAM_LINK_WINDOW_MS,
  );
  const candidates: OneTeamCandidate[] = [];
  for (const row of rows) {
    if (row.homeTeamId === null || row.awayTeamId === null) continue;
    candidates.push({
      eventId: row.id,
      homeTeamId: row.homeTeamId,
      awayTeamId: row.awayTeamId,
      kickoff: row.startTime,
      homeNames: teamCatalogueNames(index, 'football', row.homeTeamId),
      awayNames: teamCatalogueNames(index, 'football', row.awayTeamId),
    });
  }
  return oneTeamLink({ ...match, ...ids }, candidates);
}
