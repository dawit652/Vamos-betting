import type { MergeTeamsResponse } from '@vamos/contracts';
import { describe, expect, it } from 'vitest';
import { ApiClientError } from './errors';
import { mergePreview, mergeRefusalText, pairProblem, similarTeamCandidates } from './feed-merge';

const base: MergeTeamsResponse = {
  dryRun: true,
  keep: { id: 'k', name: 'Arsenal', shortName: 'ARS' },
  drop: { id: 'd', name: 'Arsenal FC', shortName: 'ARS', board: false },
  eventsMoved: 4,
  boardEventsLeft: 0,
  twins: [],
  observationsMoved: 2,
  marketOddsMoved: 3,
  aliasesMoved: 1,
  aliasesAdded: [],
  aliasesSkipped: [],
  ratingsCopied: true,
  logoMoved: false,
  dropDeleted: true,
};

describe('mergePreview', () => {
  it('summarises a plain merge', () => {
    const p = mergePreview(base);
    expect(p.lines).toContain('4 events moved to Arsenal');
    expect(p.lines).toContain('5 source listings moved');
    expect(p.lines).toContain('ratings copied: yes');
    expect(p.lines).toContain('logo moved: no');
    expect(p.lines).toContain('the duplicate is deleted');
    expect(p.warnings).toEqual([]);
    expect(p.lines.some((l) => l.includes('board events'))).toBe(false);
  });

  it('lists twins, board events, added and skipped names', () => {
    const p = mergePreview({
      ...base,
      twins: [
        { cancelledEventId: 'e1', cancelledGameId: '11', keptEventId: 'e2', keptGameId: '12' },
      ],
      boardEventsLeft: 2,
      aliasesAdded: ['arsenal fc', 'gunners'],
      aliasesSkipped: ['the arsenal'],
      dropDeleted: false,
    });
    expect(p.lines).toContain('game 11 cancelled (same match as game 12)');
    expect(p.lines).toContain('2 board events stay on the duplicate');
    expect(p.lines).toContain('names added as aliases: arsenal fc, gunners');
    expect(p.lines).toContain('the duplicate stays (board team) for its board matches');
    expect(p.warnings[0]).toContain('the arsenal');
  });
});

describe('errors', () => {
  it('maps merge refusals', () => {
    const e = new ApiClientError(409, 'merge_teams_met', 'x');
    expect(mergeRefusalText(e)).toMatch(/played each other/);
    expect(mergeRefusalText(new ApiClientError(500, 'other', 'x'))).toBeNull();
    expect(mergeRefusalText(new Error('x'))).toBeNull();
  });

  it('reads team_similar candidates', () => {
    const e = new ApiClientError(409, 'team_similar', 'similar', {
      candidates: [
        { id: 'a', name: 'Arsenal', shortName: 'ARS', countryCode: 'GB-ENG' },
        { id: 'b', name: 'Bad' },
        { nope: 1 },
      ],
    });
    expect(similarTeamCandidates(e)).toEqual([
      { id: 'a', name: 'Arsenal', shortName: 'ARS', countryCode: 'GB-ENG' },
      { id: 'b', name: 'Bad', shortName: 'Bad', countryCode: null },
    ]);
    expect(similarTeamCandidates(new ApiClientError(409, 'team_similar', 'x'))).toEqual([]);
    expect(similarTeamCandidates(new ApiClientError(409, 'other', 'x'))).toBeNull();
  });

  it('checks the pair', () => {
    expect(pairProblem('', 'b')).not.toBeNull();
    expect(pairProblem('a', 'a')).toMatch(/different/);
    expect(pairProblem('a', 'b')).toBeNull();
  });
});
