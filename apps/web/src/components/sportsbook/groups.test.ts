import type { EventSummary } from '@vamos/contracts';
import { describe, expect, it } from 'vitest';
import { groupByCompetition, orderTopLeaguesFirst, startsNewRound } from './groups';

const event = (id: string, slug: string): EventSummary =>
  ({
    id,
    competition: { slug, name: { en: slug }, category: { en: 'Country' } },
  }) as EventSummary;

describe('groupByCompetition', () => {
  it('returns no groups for no events', () => {
    expect(groupByCompetition([])).toEqual([]);
  });

  it('groups consecutive events of a competition and keeps order', () => {
    const groups = groupByCompetition([
      event('1', 'a'),
      event('2', 'a'),
      event('3', 'b'),
      event('4', 'a'),
    ]);
    expect(groups.map((g) => [g.slug, g.events.map((e) => e.id)])).toEqual([
      ['a', ['1', '2']],
      ['b', ['3']],
      ['a', ['4']],
    ]);
    expect(groups[0]?.name).toEqual({ en: 'a' });
    expect(groups[0]?.category).toEqual({ en: 'Country' });
  });
});

describe('startsNewRound (a gap between matchweeks)', () => {
  const at = (id: string, slug: string, startTime: string): EventSummary => ({
    ...event(id, slug),
    startTime,
  });

  it('splits Serie A of 23 Nov: Monday 30/11 to Friday 04/12, not within the weekend', () => {
    const round = [
      at('a', 'serie-a', '2026-11-27T19:45:00Z'),
      at('b', 'serie-a', '2026-11-29T11:30:00Z'),
      at('c', 'serie-a', '2026-11-30T19:45:00Z'),
      at('d', 'serie-a', '2026-12-04T19:45:00Z'),
    ];
    expect(round.map((e, i) => startsNewRound(round[i - 1], e))).toEqual([
      false,
      false,
      false,
      true,
    ]);
  });

  it('never splits two competitions, and two days apart is a new round', () => {
    expect(
      startsNewRound(
        at('a', 'serie-a', '2026-11-30T19:45:00Z'),
        at('b', 'laliga', '2026-12-04T19:45:00Z'),
      ),
    ).toBe(false);
    expect(
      startsNewRound(
        at('a', 'epl', '2026-12-26T15:00:00Z'),
        at('b', 'epl', '2026-12-28T15:00:00Z'),
      ),
    ).toBe(true);
  });
});

describe('orderTopLeaguesFirst (owner, 2 Dec 2026)', () => {
  const at = (id: string, slug: string, startTime: string): EventSummary => ({
    ...event(id, slug),
    startTime,
  });
  const top = new Map([
    ['premier-league', 0],
    ['uefa-champions-league', 1],
  ]);
  const rankOf = (slug: string) => top.get(slug) ?? null;

  it('puts the top leagues first in their order, then the others by first kick-off, one run each', () => {
    const day = [
      at('egy1', 'egyptian-premier-league', '2026-12-02T18:00:00Z'),
      at('ucl', 'uefa-champions-league', '2026-12-02T17:45:00Z'),
      at('ita', 'serie-b', '2026-12-02T18:00:00Z'),
      at('egy2', 'egyptian-premier-league', '2026-12-02T18:30:00Z'),
      at('epl2', 'premier-league', '2026-12-02T20:15:00Z'),
      at('arm', 'armenia-first-league', '2026-12-02T10:00:00Z'),
      at('epl1', 'premier-league', '2026-12-02T19:30:00Z'),
    ];
    const ordered = orderTopLeaguesFirst(day, rankOf);
    expect(ordered.map((e) => e.id)).toEqual(['epl1', 'epl2', 'ucl', 'arm', 'egy1', 'egy2', 'ita']);
    // One card per league: Egypt is together, not split by Serie B.
    expect(groupByCompetition(ordered).map((g) => g.slug)).toEqual([
      'premier-league',
      'uefa-champions-league',
      'armenia-first-league',
      'egyptian-premier-league',
      'serie-b',
    ]);
    expect(orderTopLeaguesFirst([], rankOf)).toEqual([]);
  });

  it('keeps every event exactly once, whatever the order it came in', () => {
    const day = Array.from({ length: 30 }, (_, i) =>
      at(
        `e${i}`,
        ['premier-league', 'a', 'b', 'uefa-champions-league'][i % 4]!,
        `2026-12-02T${String(10 + (i % 12)).padStart(2, '0')}:00:00Z`,
      ),
    );
    const forward = orderTopLeaguesFirst(day, rankOf);
    const backward = orderTopLeaguesFirst([...day].reverse(), rankOf);
    expect(forward.map((e) => e.id)).toEqual(backward.map((e) => e.id));
    expect(new Set(forward.map((e) => e.id)).size).toBe(30);
  });
});
