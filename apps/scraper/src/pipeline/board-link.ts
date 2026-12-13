import { eventsWithTeamOnSide, listCompetitionPolicies } from '@vamos/db';
import {
  ONE_TEAM_LINK_WINDOW_MS,
  oneTeamLink,
  resolveCompetition,
  teamCatalogueNames,
  type AliasIndex,
  type OneTeamCandidate,
  type OneTeamLink,
} from '@vamos/scraper';
import type { ScraperContext } from '../context';

/**
 * The boards' groups of competitions that are not one country's: a competition named there ("UEFA
 * Champions League") is one competition worldwide, where a country's league name is not ("Premier
 * League" is England's, Ethiopia's, Egypt's...).
 */
const INTERNATIONAL_GROUP =
  /^(europe|world|international|asia|africa|oceania|south america|north america|north & central america|concacaf|conmebol)$/i;

/**
 * Our competition of a board league in an international group (owner, 14 Dec 2026: "it should also
 * read conference, europa and champions league"): the board names it "Europe - UEFA Champions
 * League", which resolves to nothing, and with API-Football gone no match of ours links its league
 * to ours. Its bare name ("UEFA Champions League") resolves as any name does (N2: aliases and
 * catalogue names, never relaxed), and counts only when that competition of ours is enabled - so a
 * competition we keep switched off (the women's Champions League) stays the boards' own. Null for a
 * country's league, or no such competition.
 */
export function internationalCompetition(
  index: AliasIndex,
  sourceId: string,
  league: { leagueGroup: string | null; leagueName: string },
  enabled: ReadonlySet<string>,
): string | null {
  if (league.leagueGroup === null || !INTERNATIONAL_GROUP.test(league.leagueGroup.trim())) {
    return null;
  }
  const found = resolveCompetition(index, {
    sportId: 'football',
    sourceId,
    raw: league.leagueName,
  });
  return found.status === 'resolved' && enabled.has(found.id) ? found.id : null;
}

/** Our football competitions whose policy is enabled. */
export async function enabledCompetitionIds(ctx: Pick<ScraperContext, 'db'>): Promise<Set<string>> {
  const rows = await listCompetitionPolicies(ctx.db, { sportId: 'football' });
  return new Set(rows.filter((r) => r.configured && r.enabled).map((r) => r.competitionId));
}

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
