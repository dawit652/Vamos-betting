import type { ShopFixtureMatch } from '@vamos/contracts';
import { describe, expect, it } from 'vitest';
import {
  dayWithWeekday,
  FIXTURE_DAYS,
  fixtureDays,
  fixtureLeagues,
  fixturePath,
  kickoffTime,
  oddsRows,
} from './fixture';

const PICKS = ['1', 'X', '2', 'OV25', 'UN25', 'GG', 'NG'];

function match(gameId: string, slug: string, odds: (number | null)[] = []): ShopFixtureMatch {
  return {
    gameId,
    startTime: '2026-12-06T12:00:00.000Z',
    competitionSlug: slug,
    competition: { en: 'Premier League' },
    category: { en: slug === 'epl' ? 'England' : 'Ethiopia' },
    home: { en: 'Home' },
    away: { en: 'Away' },
    odds,
  };
}

describe('fixtureDays', () => {
  it('offers today and the six days after it, by the Addis Ababa calendar', () => {
    // 22:30 UTC on 5 Dec is already 6 Dec in Addis Ababa (UTC+3).
    const days = fixtureDays(new Date('2026-12-05T22:30:00Z'));
    expect(days).toHaveLength(FIXTURE_DAYS);
    expect(days[0]).toBe('2026-12-06');
    expect(days[6]).toBe('2026-12-12');
  });

  it('crosses a month and a year end', () => {
    expect(fixtureDays(new Date('2026-12-28T09:00:00Z')).slice(3, 5)).toEqual([
      '2026-12-31',
      '2027-01-01',
    ]);
  });
});

describe('fixturePath, dayWithWeekday, kickoffTime', () => {
  it('asks the API for the day', () => {
    expect(fixturePath('2026-12-06')).toBe('/shop/desk/fixture?day=2026-12-06');
  });

  it('names the weekday of the date', () => {
    expect(dayWithWeekday('2026-12-06')).toBe('Sun 2026-12-06');
    expect(dayWithWeekday('2026-12-05')).toBe('Sat 2026-12-05');
  });

  it('shows a dash for an unreadable time', () => {
    expect(kickoffTime('not a time')).toBe('–');
    expect(kickoffTime('2026-12-06T12:05:00.000Z')).toMatch(/^\d{2}:05$/);
  });
});

describe('fixtureLeagues', () => {
  it('groups by league in the order of each league first match, keeping the order inside', () => {
    const leagues = fixtureLeagues([
      match('1', 'eth'),
      match('2', 'epl'),
      match('3', 'eth'),
      match('4', 'epl'),
    ]);
    expect(leagues.map((l) => [l.slug, l.title, l.matches.map((m) => m.gameId)])).toEqual([
      ['eth', 'Ethiopia · Premier League', ['1', '3']],
      ['epl', 'England · Premier League', ['2', '4']],
    ]);
  });

  it('keeps two leagues of the same name apart by their slug', () => {
    expect(fixtureLeagues([match('1', 'eth'), match('2', 'epl')])).toHaveLength(2);
    expect(fixtureLeagues([])).toEqual([]);
  });
});

describe('oddsRows', () => {
  it('prints 1 X 2 on one row and the other picks on the next', () => {
    const rows = oddsRows(PICKS, [2100, 3400, 3200, 1850, 1950, 1700, 2050]);
    expect(rows.map((row) => row.map((p) => p.pick))).toEqual([
      ['1', 'X', '2'],
      ['OV25', 'UN25', 'GG', 'NG'],
    ]);
    expect(rows[1]?.[0]).toEqual({ pick: 'OV25', oddsMilli: 1850 });
  });

  it('leaves out a row with nothing on sale, and keeps a dash for a missing pick in a row', () => {
    expect(oddsRows(PICKS, [2100, null, 3200, null, null, null, null])).toEqual([
      [
        { pick: '1', oddsMilli: 2100 },
        { pick: 'X', oddsMilli: null },
        { pick: '2', oddsMilli: 3200 },
      ],
    ]);
    expect(oddsRows(PICKS, [null, null, null, null, null, 1700, null])).toEqual([
      [
        { pick: 'OV25', oddsMilli: null },
        { pick: 'UN25', oddsMilli: null },
        { pick: 'GG', oddsMilli: 1700 },
        { pick: 'NG', oddsMilli: null },
      ],
    ]);
  });

  it('reads a short odds list as missing prices', () => {
    expect(oddsRows(PICKS, [1500])).toEqual([
      [
        { pick: '1', oddsMilli: 1500 },
        { pick: 'X', oddsMilli: null },
        { pick: '2', oddsMilli: null },
      ],
    ]);
  });
});
