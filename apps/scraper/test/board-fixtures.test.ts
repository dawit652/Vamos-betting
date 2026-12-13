import type { BoardMatch } from '@vamos/scraper';
import { describe, expect, it } from 'vitest';
import type { BoardEntry } from '../src/pipeline/board-events';
import { ourBoardFixtures, type OurEvents } from '../src/tasks/board-fixtures';

/** The boards' matches of our leagues as fixtures (F8). Pure: no database. */

const NOW = new Date('2026-12-13T20:00:00Z');
const DAY = 24 * 60 * 60_000;

const match = (id: string, over: Partial<BoardMatch> = {}): BoardMatch => ({
  id,
  home: `Home ${id}`,
  away: `Away ${id}`,
  kickoff: new Date(NOW.getTime() + DAY),
  leagueKey: 'pissbett:52',
  leagueName: 'EFL Cup',
  leagueGroup: 'England',
  sportTypeId: 50,
  expired: false,
  markets: [],
  dropped: 0,
  pricesAt: new Date(NOW.getTime() - 60_000),
  ...over,
});

const entry = (m: BoardMatch, over: Partial<BoardEntry> = {}): BoardEntry => ({
  match: m,
  competitionId: null,
  homeTeamId: `t-home-${m.id}`,
  awayTeamId: `t-away-${m.id}`,
  eventId: null,
  ...over,
});

const ours: OurEvents = new Map([
  ['ev-1', { competitionId: 'c-efl-cup', homeTeamId: 't-liv', awayTeamId: 't-bou' }],
  ['ev-2', { competitionId: 'c-premier', homeTeamId: 't-ars', awayTeamId: 't-che' }],
]);
const fresh = () => true;
const pick = (entries: BoardEntry[], boardCompetitions: string[] = []) =>
  ourBoardFixtures(entries, ours, new Set(boardCompetitions), fresh, NOW).map((f) => ({
    id: f.entry.match.id,
    competitionId: f.competitionId,
    homeTeamId: f.homeTeamId,
    awayTeamId: f.awayTeamId,
    linked: f.linked,
  }));

describe('ourBoardFixtures', () => {
  it("takes a linked match as our event's, and an unlinked one into the competition of its league's linked matches", () => {
    expect(
      pick([
        entry(match('1'), { eventId: 'ev-1', homeTeamId: 'other', awayTeamId: null }),
        entry(match('2')),
      ]),
    ).toEqual([
      // The event's competition and teams, whatever the names resolved to.
      {
        id: '1',
        competitionId: 'c-efl-cup',
        homeTeamId: 't-liv',
        awayTeamId: 't-bou',
        linked: true,
      },
      {
        id: '2',
        competitionId: 'c-efl-cup',
        homeTeamId: 't-home-2',
        awayTeamId: 't-away-2',
        linked: false,
      },
    ]);
  });

  it('takes the competition the league name resolves to, unless it is a board competition', () => {
    expect(
      pick([entry(match('3', { leagueKey: 'pissbett:9' }), { competitionId: 'c-cup' })]),
    ).toEqual([
      {
        id: '3',
        competitionId: 'c-cup',
        homeTeamId: 't-home-3',
        awayTeamId: 't-away-3',
        linked: false,
      },
    ]);
    expect(
      pick(
        [entry(match('3', { leagueKey: 'pissbett:9' }), { competitionId: 'c-board' })],
        ['c-board'],
      ),
    ).toEqual([]);
  });

  it('never guesses: two competitions for one league, a name and the league disagreeing, a name that does not resolve', () => {
    const league = { leagueKey: 'pissbett:77' };
    // The league's linked matches are in two of our competitions.
    expect(
      pick([
        entry(match('a', league), { eventId: 'ev-1' }),
        entry(match('b', league), { eventId: 'ev-2' }),
        entry(match('c', league)),
      ]).map((f) => f.id),
    ).toEqual(['a', 'b']);
    // Its name resolves to one competition, its linked match is in another.
    expect(
      pick([
        entry(match('d'), { eventId: 'ev-1' }),
        entry(match('e'), { competitionId: 'c-other' }),
      ]).map((f) => f.id),
    ).toEqual(['d']);
    // A team that does not resolve, or both sides the same team.
    expect(
      pick([
        entry(match('f'), { eventId: 'ev-1' }),
        entry(match('g'), { awayTeamId: null }),
        entry(match('h'), { homeTeamId: 't-x', awayTeamId: 't-x' }),
      ]).map((f) => f.id),
    ).toEqual(['f']);
    // A league none of whose matches we list, and whose name resolves to nothing: not ours.
    expect(pick([entry(match('i', { leagueKey: 'pissbett:1' }))])).toEqual([]);
  });

  it('states nothing of a friendly, a match listed twice, a started or past one, or one whose prices are not fresh', () => {
    const linked = (m: BoardMatch) => entry(m, { eventId: 'ev-1' });
    const entries = [
      linked(match('ok')),
      linked(match('friendly', { leagueName: 'Club Friendlies' })),
      linked(match('twice')),
      linked(match('twice')),
      linked(match('started', { expired: true })),
      linked(match('past', { kickoff: new Date(NOW.getTime() - 60_000) })),
      linked(match('stale')),
    ];
    const fixtures = ourBoardFixtures(entries, ours, new Set(), (e) => e.match.id !== 'stale', NOW);
    expect(fixtures.map((f) => f.entry.match.id)).toEqual(['ok']);
  });

  it('never makes ours a match a board already lists as its own event (one match, one event)', () => {
    const asked: string[] = [];
    const fixtures = ourBoardFixtures(
      [entry(match('1'), { eventId: 'ev-1' }), entry(match('2')), entry(match('3'))],
      ours,
      new Set(),
      fresh,
      NOW,
      (e, home, away) => {
        asked.push(`${e.match.id}:${home}:${away}`);
        return e.match.id === '3';
      },
    );
    expect(fixtures.map((f) => f.entry.match.id)).toEqual(['1', '2']);
    // Only a match that could become ours is asked about, with the teams it would have.
    expect(asked).toEqual(['2:t-home-2:t-away-2', '3:t-home-3:t-away-3']);
  });
});
