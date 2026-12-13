import { describe, expect, it } from 'vitest';
import {
  ONE_TEAM_LINK_WINDOW_MS,
  oneTeamLink,
  sameTeamSide,
  type OneTeamCandidate,
} from './one-team-link';

const kickoff = new Date('2026-12-19T17:00:00Z');

/** Our event: two teams with their catalogue names. */
const ours = (
  eventId: string,
  home: [string, string[]],
  away: [string, string[]],
  at: Date = kickoff,
): OneTeamCandidate => ({
  eventId,
  homeTeamId: home[0],
  awayTeamId: away[0],
  kickoff: at,
  homeNames: home[1],
  awayNames: away[1],
});

describe('oneTeamLink', () => {
  // mr-p's names on 13 Dec 2026 against ours, each at our kickoff.
  it('links a match by its one resolved team when the other name is our event’s other team', () => {
    const milan = ours(
      'ev-milan-como',
      ['t-milan', ['AC Milan', 'Milan']],
      ['t-como', ['Como 1907', 'Como']],
    );
    const link = oneTeamLink(
      { home: 'AC Milan', away: 'Como Calcio', kickoff, homeTeamId: 't-milan', awayTeamId: null },
      [milan],
    );
    expect(link).toEqual({
      eventId: 'ev-milan-como',
      homeTeamId: 't-milan',
      awayTeamId: 't-como',
      via: 'home',
    });

    const elversberg = ours(
      'ev-sve-hsv',
      ['t-sve', ['SV 07 Elversberg']],
      ['t-hsv', ['Hamburger SV']],
    );
    expect(
      oneTeamLink(
        {
          home: 'SV Elversberg 07',
          away: 'Hamburger SV',
          kickoff,
          homeTeamId: null,
          awayTeamId: 't-hsv',
        },
        [elversberg],
      ),
    ).toEqual({ eventId: 'ev-sve-hsv', homeTeamId: 't-sve', awayTeamId: 't-hsv', via: 'away' });

    const braga = ours('ev-slb-sc', ['t-slb', ['Benfica']], ['t-braga', ['Braga', 'SC Braga']]);
    expect(
      oneTeamLink(
        { home: 'Benfica', away: 'Sporting Braga', kickoff, homeTeamId: 't-slb', awayTeamId: null },
        [braga],
      )?.eventId,
    ).toBe('ev-slb-sc');
  });

  it('never links home against away, two candidates, a kickoff out of the window, or nothing resolved', () => {
    const event = ours(
      'ev-1',
      ['t-lyon', ['Lyon']],
      ['t-om', ['Marseille', 'Olympique de Marseille']],
    );
    const board = {
      home: 'Lyon',
      away: 'Olympique Marseille',
      kickoff,
      homeTeamId: 't-lyon',
      awayTeamId: null,
    };
    expect(oneTeamLink(board, [event])?.eventId).toBe('ev-1');
    // Our event the other way round: the board's prices would read the wrong way.
    const swapped = ours('ev-2', ['t-om', ['Marseille']], ['t-lyon', ['Lyon']]);
    expect(oneTeamLink(board, [swapped])).toBeNull();
    // Two of our events fit (a duplicate on our side): nothing is guessed.
    expect(oneTeamLink(board, [event, { ...event, eventId: 'ev-3' }])).toBeNull();
    // The same event twice (two queries) is one.
    expect(oneTeamLink(board, [event, event])?.eventId).toBe('ev-1');
    const late = new Date(kickoff.getTime() + ONE_TEAM_LINK_WINDOW_MS + 60_000);
    expect(oneTeamLink(board, [{ ...event, kickoff: late }])).toBeNull();
    expect(oneTeamLink({ ...board, homeTeamId: null }, [event])).toBeNull();
    // Both resolved is the two-team link's case: not this one's.
    expect(oneTeamLink({ ...board, awayTeamId: 't-om' }, [event])).toBeNull();
  });

  it('never links when the other name is another club, or another variant of the club', () => {
    const city = ours('ev-city', ['t-mci', ['Manchester City']], ['t-ars', ['Arsenal']]);
    expect(
      oneTeamLink(
        {
          home: 'Manchester United',
          away: 'Arsenal',
          kickoff,
          homeTeamId: null,
          awayTeamId: 't-ars',
        },
        [city],
      ),
    ).toBeNull();
    const u21 = ours('ev-u21', ['t-cp21', ['Crystal Palace U21']], ['t-bur21', ['Burnley U21']]);
    expect(
      oneTeamLink(
        {
          home: 'Crystal Palace',
          away: 'Burnley U21',
          kickoff,
          homeTeamId: null,
          awayTeamId: 't-bur21',
        },
        [u21],
      ),
    ).toBeNull();
  });
});

describe('sameTeamSide', () => {
  it('takes spellings of one club (legal forms, city added, words in another order)', () => {
    for (const [board, names] of [
      ['Olympique Marseille', ['Marseille']],
      ['Excelsior Rotterdam', ['Excelsior']],
      ['Rangers (SCO)', ['Rangers']],
      ['West Bromwich', ['West Bromwich Albion']],
      ['Wolverhampton', ['Wolverhampton Wanderers']],
      ['FC Union Berlin', ['Union Berlin']],
      ['Sporting Braga', ['Braga']],
    ] as const) {
      expect(sameTeamSide(board, names), `${board} / ${names.join(', ')}`).toBe(true);
    }
  });

  it('refuses other clubs and variants', () => {
    for (const [board, names] of [
      ['Manchester United', ['Manchester City']],
      ['Real Madrid', ['Real Sociedad']],
      ['Hapoel Haifa', ['Maccabi Haifa']],
      ['Crystal Palace', ['Crystal Palace U21']],
      ['Arsenal W', ['Arsenal']],
      ['FC Copenhagen', ['Brondby']],
      ['', ['Arsenal']],
      ['Arsenal', []],
    ] as const) {
      expect(sameTeamSide(board, names), `${board} / ${names.join(', ')}`).toBe(false);
    }
  });
});
