import type { MergeTeamsResponse } from '@vamos/contracts';
import { ApiClientError } from './errors';

/**
 * Pure helpers for merging duplicate teams (Fix E): the preview as plain lines, short text for the
 * merge refusals, and the candidates of a refused "add as a new club".
 */

export interface SimilarTeam {
  id: string;
  name: string;
  shortName: string;
  countryCode: string | null;
}

export interface MergePreview {
  lines: string[];
  warnings: string[];
}

/** What the merge (or its dry run) did, one line per effect; skipped names are a warning. */
export function mergePreview(r: MergeTeamsResponse): MergePreview {
  const lines: string[] = [`${r.eventsMoved} events moved to ${r.keep.name}`];
  for (const t of r.twins) {
    lines.push(`game ${t.cancelledGameId} cancelled (same match as game ${t.keptGameId})`);
  }
  if (r.boardEventsLeft > 0) {
    lines.push(`${r.boardEventsLeft} board events stay on the duplicate`);
  }
  lines.push(`${r.observationsMoved + r.marketOddsMoved} source listings moved`);
  lines.push(`${r.aliasesMoved} aliases moved`);
  lines.push(
    r.aliasesAdded.length === 0
      ? 'no names added as aliases'
      : `names added as aliases: ${r.aliasesAdded.join(', ')}`,
  );
  lines.push(`ratings copied: ${r.ratingsCopied ? 'yes' : 'no'}`);
  lines.push(`logo moved: ${r.logoMoved ? 'yes' : 'no'}`);
  lines.push(
    r.dropDeleted
      ? 'the duplicate is deleted'
      : 'the duplicate stays (board team) for its board matches',
  );
  const warnings =
    r.aliasesSkipped.length === 0
      ? []
      : [`already mapped to another team: check them (${r.aliasesSkipped.join(', ')})`];
  return { lines, warnings };
}

const MERGE_REFUSALS: Record<string, string> = {
  merge_keep_board: 'Keep the catalogue team: a board team is kept only over another board team.',
  merge_teams_met: 'These two teams played each other, so they are two different clubs.',
  merge_twin_has_bets: 'Both copies of a match have bets: a person has to decide that one.',
  merge_twin_live: 'A match of these teams is live: merge after it ends.',
  merge_same_team: 'Pick two different teams.',
  merge_other_sport: 'The two teams are not in the same sport.',
};

/** Short text for a merge refusal, or null for any other error. */
export function mergeRefusalText(error: unknown): string | null {
  if (!(error instanceof ApiClientError)) return null;
  if (error.code === 'team' || (error.status === 404 && error.code.includes('not_found'))) {
    return 'One of the teams no longer exists.';
  }
  return MERGE_REFUSALS[error.code] ?? null;
}

/** Client-side check before any request; null when the pair can be previewed. */
export function pairProblem(keepId: string, dropId: string): string | null {
  if (keepId === '' || dropId === '') return 'Pick both teams.';
  if (keepId === dropId) return 'Pick two different teams: a team cannot be merged into itself.';
  return null;
}

/** The candidates of a `team_similar` refusal, or null when the error is something else. */
export function similarTeamCandidates(error: unknown): SimilarTeam[] | null {
  if (!(error instanceof ApiClientError) || error.code !== 'team_similar') return null;
  const details = error.details;
  if (details === null || typeof details !== 'object') return [];
  const list = (details as { candidates?: unknown }).candidates;
  if (!Array.isArray(list)) return [];
  const out: SimilarTeam[] = [];
  for (const c of list) {
    if (c === null || typeof c !== 'object') continue;
    const { id, name, shortName, countryCode } = c as Record<string, unknown>;
    if (typeof id !== 'string' || typeof name !== 'string') continue;
    out.push({
      id,
      name,
      shortName: typeof shortName === 'string' ? shortName : name,
      countryCode: typeof countryCode === 'string' ? countryCode : null,
    });
  }
  return out;
}
