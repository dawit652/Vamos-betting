import { sameTeamName } from '../adapters/apifootball-results';
import { nameSimilarity } from '../normalize/alias';
import { STRONG_FIXTURE_SIMILARITY } from '../normalize/fixture-context';
import { variantConflict } from '../normalize/variant';

/**
 * A board match linked to our event by ONE team (owner, 13 Dec 2026: "why linked to nahubet matches are
 * small, fix gaps"). Pure: no I/O.
 *
 * The board readers (mr-p, mr-r) linked a match only when both its names resolved (aliases, catalogue
 * names, rule N2) and our event had those two teams. A name of one side that resolves to nothing left
 * the match unlinked for good: on 13 Dec 2026, 94 of mr-p's 462 upcoming matches linked to nothing,
 * about 40 of them over one name, e.g. "AC Milan v Como Calcio" (ours: "AC Milan v Como 1907"),
 * "SV Elversberg 07 v Hamburger SV" ("SV 07 Elversberg"), "Benfica v Sporting Braga" ("Braga"),
 * "Excelsior Rotterdam v AZ Alkmaar" ("Excelsior"), "Lyon v Olympique Marseille" - each at our kickoff.
 *
 * A team does not play twice within hours: when ONE side resolved to our team and the other did not
 * resolve at all, the match is ours when exactly one of our events has that team on the same side
 * within ONE_TEAM_LINK_WINDOW_MS of the kickoff, and the board's other name is that event's other
 * team: the same team by sameTeamName (as the results use) or N3 similarity of at least
 * STRONG_FIXTURE_SIMILARITY, and no reserve, youth, women's or national mark on one side only
 * (variantConflict). Never home against away (a swapped match would read its prices the wrong way
 * round), never when the other side resolved to another team, never with two candidate events:
 * all of it fails closed (the match stays unlinked, as before).
 */
export const ONE_TEAM_LINK_WINDOW_MS = 3 * 60 * 60_000;

/** One of our events with the board match's resolved team on the same side. */
export interface OneTeamCandidate {
  eventId: string;
  homeTeamId: string;
  awayTeamId: string;
  kickoff: Date;
  /** The catalogue names of our two teams (names, short names and aliases). */
  homeNames: readonly string[];
  awayNames: readonly string[];
}

export interface OneTeamBoardMatch {
  home: string;
  away: string;
  kickoff: Date;
  /** What the board's names resolved to (null: no team). */
  homeTeamId: string | null;
  awayTeamId: string | null;
}

export interface OneTeamLink {
  eventId: string;
  /** Our event's teams: the board match's teams from now on. */
  homeTeamId: string;
  awayTeamId: string;
  /** The side that resolved. */
  via: 'home' | 'away';
}

/**
 * Whether a board's name is our team of `ourNames`: the same team by sameTeamName or N3 similarity, and
 * no variant mark (U21, women, reserves, national) on one side only.
 */
export function sameTeamSide(boardName: string, ourNames: readonly string[]): boolean {
  const names = ourNames.filter((n) => n.trim() !== '');
  if (names.length === 0 || boardName.trim() === '') return false;
  // Our team is a variant the board's name does not say (ours "Crystal Palace U21", the board's "Crystal Palace").
  if (variantConflict(boardName, names) !== null) return false;
  // The board's name says a variant none of our names says (the board's "Arsenal W", ours "Arsenal").
  if (names.every((n) => variantConflict(n, [boardName]) !== null)) return false;
  if (names.some((n) => sameTeamName(boardName, n))) return true;
  return nameSimilarity(boardName, names).score / 1000 >= STRONG_FIXTURE_SIMILARITY;
}

/** Our event of a board match one of whose names resolved and the other did not; null when not exactly one fits. */
export function oneTeamLink(
  board: OneTeamBoardMatch,
  candidates: readonly OneTeamCandidate[],
  windowMs: number = ONE_TEAM_LINK_WINDOW_MS,
): OneTeamLink | null {
  // Exactly one side resolved: both is the two-team link's case, neither has nothing to go by.
  if ((board.homeTeamId === null) === (board.awayTeamId === null)) return null;
  const via = board.homeTeamId !== null ? 'home' : 'away';
  const fits = candidates.filter((c) => {
    if (Math.abs(c.kickoff.getTime() - board.kickoff.getTime()) > windowMs) return false;
    if (c.homeTeamId === c.awayTeamId) return false;
    return via === 'home'
      ? c.homeTeamId === board.homeTeamId && sameTeamSide(board.away, c.awayNames)
      : c.awayTeamId === board.awayTeamId && sameTeamSide(board.home, c.homeNames);
  });
  const events = new Set(fits.map((c) => c.eventId));
  if (events.size !== 1) return null;
  const c = fits[0]!;
  return { eventId: c.eventId, homeTeamId: c.homeTeamId, awayTeamId: c.awayTeamId, via };
}
