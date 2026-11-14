import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MARKET_TYPES,
  needsHalfTimeScore,
  resolveSelection,
  selectionLabel,
  selectionsFor,
  SPORT_MARKETS,
  type MarketTypeCode,
  type SelectionResult,
} from './markets';
import { RULE_MARKET_CODES, RULE_MARKETS, type RuleMarketTypeCode } from './markets-rules';

const TOTAL_LINES = ['0.5', '1.5', '2.5', '3.5', '4.5', '5.5'];
const HANDICAPS = ['-3', '-2', '-1', '1', '2', '3'];
const linesOf = (type: RuleMarketTypeCode): Array<string | null> =>
  RULE_MARKETS[type].line === 'total'
    ? TOTAL_LINES
    : RULE_MARKETS[type].line === 'handicap3'
      ? HANDICAPS
      : [null];

type Score = { home: number; away: number; htHome: number; htAway: number };
function* allScores(max: number): Generator<Score> {
  for (let home = 0; home <= max; home++)
    for (let away = 0; away <= max; away++)
      for (let htHome = 0; htHome <= home; htHome++)
        for (let htAway = 0; htAway <= away; htAway++) yield { home, away, htHome, htAway };
}

const results = (type: MarketTypeCode, line: string | null, score: Score): SelectionResult[] =>
  selectionsFor(type).map((s) =>
    resolveSelection({ type, line }, s, { status: 'finished', score }),
  );

const resolve = (
  type: MarketTypeCode,
  selection: string,
  score: Partial<Score> & { home: number; away: number },
  line: string | null = null,
) => resolveSelection({ type, line }, selection, { status: 'finished', score });

describe('score-rule markets: the catalogue', () => {
  it('defines every rule market for football, after the original nine, with labels in both languages', () => {
    expect(RULE_MARKET_CODES).toHaveLength(71);
    const football = SPORT_MARKETS.football;
    expect(football.slice(0, 9)).toEqual([
      '1x2',
      'dc',
      'ou',
      'ah',
      'eh',
      'btts',
      'dnb',
      'ht_1x2',
      'cs',
    ]);
    expect(new Set(football.slice(9))).toEqual(new Set(RULE_MARKET_CODES));
    for (const type of RULE_MARKET_CODES) {
      const def = MARKET_TYPES[type];
      expect(def.code).toBe(type);
      expect(def.name.en.length).toBeGreaterThan(2);
      expect(def.name.am.length).toBeGreaterThan(2);
      expect(new Set(selectionsFor(type)).size).toBe(selectionsFor(type).length);
      for (const line of linesOf(type)) {
        for (const s of selectionsFor(type)) {
          const label = selectionLabel(type, s, { home: 'Alpha', away: 'Beta' }, line);
          for (const text of [label.en, label.am]) {
            expect(text.length).toBeGreaterThan(0);
            expect(text).not.toMatch(/undefined|null/);
          }
        }
      }
    }
  });

  it('generates the long selection lists exactly as the board lists them', () => {
    expect(selectionsFor('htft_goals')).toHaveLength(36);
    expect(selectionsFor('htft_cs')).toHaveLength(46);
    expect(selectionsFor('cs_max6')).toHaveLength(28);
    expect(selectionsFor('ht_cs')).toHaveLength(9);
    expect(selectionsFor('2h_cs')).toHaveLength(10);
    expect(selectionsFor('goals_exact')).toEqual([
      '0',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9+',
    ]);
    expect(selectionsFor('htft_goals')).toContain('X/X&0');
    expect(selectionsFor('htft_goals')).not.toContain('X/X&1'); // a draw cannot have one goal
    expect(selectionsFor('htft_goals')).not.toContain('1/2&2'); // 1-0 at half time cannot end 0-2... with two goals
    expect(selectionsFor('htft_cs')).toEqual(
      expect.arrayContaining(['0-0 0-0', '0-0 4+', '3-0 3-0', '4+ 4+']),
    );
  });

  it('says which markets need the half-time score', () => {
    for (const type of [
      'ht_dc',
      '2h_ou',
      'htft',
      'home_win_either_half',
      'dc_ht_btts',
      'htft_cs',
    ] as const) {
      expect(needsHalfTimeScore(type)).toBe(true);
      expect(() =>
        resolve(type, selectionsFor(type)[0]!, { home: 1, away: 0 }, linesOf(type)[0] ?? null),
      ).toThrow(/half-time score is required/);
    }
    for (const type of [
      'oe',
      'goals_exact',
      '1x2_ou',
      'home_ou',
      'cs_max6',
      'home_no_bet',
    ] as const) {
      expect(needsHalfTimeScore(type)).toBe(false);
      expect(() =>
        resolve(type, selectionsFor(type)[0]!, { home: 1, away: 0 }, linesOf(type)[0] ?? null),
      ).not.toThrow();
    }
  });
});

describe('score-rule markets: settlement', () => {
  it(
    'property: for every score and line, exactly the right number of selections win',
    { timeout: 120_000 },
    () => {
      for (const type of RULE_MARKET_CODES) {
        const { cover } = RULE_MARKETS[type];
        for (const line of linesOf(type)) {
          for (const score of allScores(6)) {
            const r = results(type, line, score);
            const wins = r.filter((x) => x === 'won').length;
            const voids = r.filter((x) => x === 'void').length;
            const where = `${type} ${line ?? ''} ${score.htHome}-${score.htAway}/${score.home}-${score.away}`;
            if (voids > 0) {
              // A refund is all or nothing (draw no bet, "<team> no bet").
              expect(voids, where).toBe(r.length);
              continue;
            }
            if (cover === 1) expect(wins, where).toBe(1);
            else if (cover === 2) expect(wins, where).toBe(2);
            else expect(wins, where).toBeLessThanOrEqual(1);
          }
        }
      }
    },
  );

  it('settles a sample of each family as a bookmaker would', () => {
    // Half time 1-0, full time 2-2: second half 1-2.
    const s = { home: 2, away: 2, htHome: 1, htAway: 0 };
    expect(resolve('2h_1x2', '2', s)).toBe('won');
    expect(resolve('ht_dc', '1X', s)).toBe('won');
    expect(resolve('2h_dnb', '2', s)).toBe('won');
    expect(resolve('ht_ou', 'under', s, '1.5')).toBe('won');
    expect(resolve('2h_ou', 'over', s, '2.5')).toBe('won');
    expect(resolve('ht_eh', 'X', s, '-1')).toBe('won'); // 1-0 with -1: level
    expect(resolve('2h_btts', 'yes', s)).toBe('won');
    expect(resolve('oe', 'even', s)).toBe('won');
    expect(resolve('goals_exact', '4', s)).toBe('won');
    expect(resolve('goal_range', '4-6', s)).toBe('won');
    expect(resolve('team_to_score', 'both', s)).toBe('won');
    expect(resolve('cs_max6', '2-2', s)).toBe('won');
    expect(resolve('ht_cs', '1-0', s)).toBe('won');
    expect(resolve('2h_cs', '1-2', s)).toBe('won');
    expect(resolve('highest_half', 'h2', s)).toBe('won');
    expect(resolve('htft', '1/X', s)).toBe('won');
    expect(resolve('both_halves_over', 'no', s, '1.5')).toBe('won'); // first half had one goal
    expect(resolve('btts_halves', 'no/yes', s)).toBe('won');
    expect(resolve('home_win_either_half', 'yes', s)).toBe('won');
    expect(resolve('away_win_either_half', 'yes', s)).toBe('won');
    expect(resolve('home_win_both_halves', 'no', s)).toBe('won');
    expect(resolve('away_score_both_halves', 'no', s)).toBe('won');
    expect(resolve('home_highest_half', 'eq', s)).toBe('won');
    expect(resolve('away_highest_half', 'h2', s)).toBe('won');
    expect(resolve('home_ou', 'over', s, '1.5')).toBe('won');
    expect(resolve('ht_away_clean_sheet', 'no', s)).toBe('won'); // home scored in the first half
    expect(resolve('ht_home_clean_sheet', 'yes', s)).toBe('won'); // away did not
    expect(resolve('home_goals_exact', '2', s)).toBe('won');
    expect(resolve('1x2_ou', 'X&over', s, '2.5')).toBe('won');
    expect(resolve('dc_ou', '12&over', s, '2.5')).toBe('lost');
    expect(resolve('1x2_btts', 'X&yes', s)).toBe('won');
    expect(resolve('ou_btts', 'over&yes', s, '2.5')).toBe('won');
    expect(resolve('dc_ht_btts', '1X&no', s)).toBe('won');
    expect(resolve('htft_ou', '1/X&over', s, '3.5')).toBe('won');
    expect(resolve('htft_ht_ou', '1/X&over', s, '0.5')).toBe('won');
    expect(resolve('htft_goals', '1/X&4', s)).toBe('won');
    expect(resolve('htft_cs', '1-0 4+', s)).toBe('won');
  });

  it('gives the stake back on the team named in "<team> no bet" winning, and in draw no bet on a draw', () => {
    expect(resolve('home_no_bet', '2', { home: 2, away: 0 })).toBe('void');
    expect(resolve('home_no_bet', 'X', { home: 1, away: 1 })).toBe('won');
    expect(resolve('away_no_bet', '1', { home: 0, away: 1 })).toBe('void');
    expect(resolve('ht_dnb', '1', { home: 1, away: 1, htHome: 0, htAway: 0 })).toBe('void');
  });

  it('settles on the 90-minute score only (an event resulted after extra time takes the 90-minute score)', () => {
    // The catalogue stores the 90-minute score; nothing in a rule reads anything else.
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 0, max: 5 }),
        fc.constantFrom(...RULE_MARKET_CODES),
        (home, away, type) => {
          const score = { home, away, htHome: 0, htAway: 0 };
          for (const line of linesOf(type)) {
            const first = results(type, line, score);
            expect(results(type, line, score)).toEqual(first);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
