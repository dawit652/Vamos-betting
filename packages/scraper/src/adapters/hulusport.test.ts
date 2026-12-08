import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseEventList, parseMatch } from '../hulu/normalize';
import type { Market, Match } from '../hulu/types';
import {
  handicapSignsAgree,
  hulusportBoardMatch,
  hulusportLeagueKey,
  hulusportLeagueName,
  hulusportMarkets,
  hulusportRef,
  isLegacyHulusportKey,
  type BoardMarket,
} from './hulusport';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../hulu/__fixtures__/${name}`, import.meta.url), 'utf8'));

/** The saved match (Venezia - Sassuolo, Italy Serie A, 7 Dec 2026), parsed by the client. */
const match = (): Match =>
  parseMatch(fixture('match-82451.json'), 'match', { onWarning: () => {} });
const READ_AT = new Date('2026-12-07T12:10:55Z');

const byKey = (markets: readonly BoardMarket[]) =>
  new Map(markets.map((m) => [`${m.type}:${m.line ?? ''}`, m.prices]));

const marketOf = (m: Match, externalMarketId: string, hcp?: string): Market => {
  const found = m.markets.find(
    (x) =>
      x.externalMarketId === externalMarketId && (hcp === undefined || x.specifiers.hcp === hcp),
  );
  if (found === undefined) throw new Error(`no market ${externalMarketId} ${hcp ?? ''}`);
  return found;
};

describe('hulusportBoardMatch on the saved match', () => {
  const board = hulusportBoardMatch(match(), { categoryName: 'Italy', pricesAt: READ_AT });

  it('names the match, its league and its group like the board pipeline expects', () => {
    expect(board).toMatchObject({
      id: 'e82451',
      home: 'Venezia',
      away: 'Sassuolo',
      leagueKey: 't69',
      leagueName: 'Serie A',
      leagueGroup: 'Italy',
      sportTypeId: 2,
      expired: false,
      pricesAt: READ_AT,
    });
    expect(board.kickoff.toISOString()).toBe('2026-12-07T17:30:00.000Z');
  });

  it('keeps every market kind of the Narobet board plus both handicaps, at their prices', () => {
    const markets = byKey(board.markets);
    expect(markets.get('1x2:')).toEqual([
      { code: '1', priceMilli: 2300 },
      { code: 'X', priceMilli: 3400 },
      { code: '2', priceMilli: 3200 },
    ]);
    expect(markets.get('ht_1x2:')).toEqual([
      { code: '1', priceMilli: 2900 },
      { code: 'X', priceMilli: 2330 },
      { code: '2', priceMilli: 3500 },
    ]);
    expect(markets.get('dc:')).toEqual([
      { code: '1X', priceMilli: 1380 },
      { code: '12', priceMilli: 1350 },
      { code: 'X2', priceMilli: 1620 },
    ]);
    expect(markets.get('btts:')).toEqual([
      { code: 'yes', priceMilli: 1700 },
      { code: 'no', priceMilli: 2150 },
    ]);
    expect(markets.get('dnb:')).toEqual([
      { code: '1', priceMilli: 1670 },
      { code: '2', priceMilli: 2250 },
    ]);
    expect(markets.get('ou:2.5')).toEqual([
      { code: 'over', priceMilli: 1880 },
      { code: 'under', priceMilli: 1960 },
    ]);
    // hcp "-1.0" is home +1: the home side at 1.40, next to its 1X at 1.38.
    expect(markets.get('eh:1')).toEqual([
      { code: '1', priceMilli: 1400 },
      { code: 'X', priceMilli: 5250 },
      { code: '2', priceMilli: 7250 },
    ]);
    expect(markets.get('ah:0.5')).toEqual([
      { code: '1', priceMilli: 1400 },
      { code: '2', priceMilli: 3100 },
    ]);
  });

  it('offers only half-point totals and half or whole handicaps', () => {
    const keys = board.markets.map((m) => `${m.type}:${m.line ?? ''}`).sort();
    expect(keys).toEqual(
      [
        '1x2:',
        'ah:-0.5',
        'ah:-1',
        'ah:-1.5',
        'ah:0.5',
        'ah:1',
        'ah:1.5',
        'btts:',
        'dc:',
        'dnb:',
        'eh:-1',
        'eh:-2',
        'eh:1',
        'ht_1x2:',
        'ou:1.5',
        'ou:2.5',
        'ou:3.5',
      ].sort(),
    );
    // 10 whole or quarter totals and 7 quarter (or suspended) Asian lines.
    expect(board.dropped).toBe(17);
  });
});

describe('hulusportMarkets', () => {
  it('drops a suspended market, an inactive selection and an unknown selection', () => {
    const m = match();
    const ou = marketOf(m, '259', '2.5');
    const btts = marketOf(m, '7079');
    const dnb = marketOf(m, '122');
    const suspended: Market = { ...ou, status: 'suspended' };
    const inactive: Market = {
      ...btts,
      outcomes: btts.outcomes.map((o, i) => (i === 0 ? { ...o, active: false } : o)),
    };
    const unknown: Market = {
      ...dnb,
      outcomes: [...dnb.outcomes, { ...dnb.outcomes[0]!, templateName: '{draw}' }],
    };
    const read = hulusportMarkets([suspended, inactive, unknown]);
    expect(read).toEqual({ markets: [], dropped: 3 });
  });

  it('maps by the feed id only when the name agrees, and needs no specifiers on plain markets', () => {
    const m = match();
    const dc = marketOf(m, '7202');
    const renamed: Market = { ...marketOf(m, '7076', undefined), externalMarketId: '259' };
    const withSpecifier: Market = { ...dc, specifiers: { hcp: '0.5' } };
    expect(hulusportMarkets([renamed, withSpecifier])).toEqual({ markets: [], dropped: 2 });
    expect(hulusportMarkets([dc]).markets).toHaveLength(1);
  });

  it('trusts neither of two books for one market', () => {
    const m = match();
    const btts = marketOf(m, '7079');
    expect(hulusportMarkets([btts, { ...btts, id: btts.id + 1 }])).toEqual({
      markets: [],
      dropped: 2,
    });
  });

  it('leaves out every handicap when one is the wrong way round against the 1X2', () => {
    const m = match();
    const flipped = m.markets.map((x) =>
      x.externalMarketId === '82' && x.specifiers.hcp === '1.0'
        ? { ...x, specifiers: { hcp: '-1.0' }, id: x.id + 1_000_000 }
        : x.externalMarketId === '82' && x.specifiers.hcp === '-1.0'
          ? { ...x, specifiers: { hcp: '1.0' }, id: x.id + 1_000_000 }
          : x,
    );
    const read = hulusportMarkets(flipped);
    expect(read.markets.some((x) => x.type === 'ah' || x.type === 'eh')).toBe(false);
    expect(read.markets.some((x) => x.type === '1x2')).toBe(true);
  });

  it('leaves out handicaps without a 1X2 to check them against', () => {
    const m = match();
    const read = hulusportMarkets(m.markets.filter((x) => x.externalMarketId !== '2'));
    expect(read.markets.some((x) => x.type === 'ah' || x.type === 'eh')).toBe(false);
    expect(read.markets.some((x) => x.type === 'dc')).toBe(true);
  });
});

describe('handicapSignsAgree', () => {
  const threeWay: BoardMarket = {
    type: '1x2',
    line: null,
    prices: [
      { code: '1', priceMilli: 2300 },
      { code: 'X', priceMilli: 3400 },
      { code: '2', priceMilli: 3200 },
    ],
  };
  const ah = (line: string, home: number): BoardMarket => ({
    type: 'ah',
    line,
    prices: [
      { code: '1', priceMilli: home },
      { code: '2', priceMilli: 2000 },
    ],
  });

  it('checks lines of at least a goal either way, and needs one of them', () => {
    expect(handicapSignsAgree([threeWay, ah('1', 1150), ah('-1', 3600)])).toBe(true);
    expect(handicapSignsAgree([threeWay, ah('1', 3600)])).toBe(false);
    expect(handicapSignsAgree([threeWay, ah('-1', 1150)])).toBe(false);
    expect(handicapSignsAgree([threeWay, ah('-1', 2300)])).toBe(false);
    expect(handicapSignsAgree([threeWay, ah('0.5', 1400), ah('-0.5', 2250)])).toBe(false);
    expect(handicapSignsAgree([ah('1', 1150)])).toBe(false);
  });
});

describe('names and keys', () => {
  it('takes the country off the league name only when it leads it', () => {
    expect(hulusportLeagueName('Italy Serie A', 'Italy')).toBe('Serie A');
    expect(hulusportLeagueName('england premier league', 'England')).toBe('premier league');
    expect(hulusportLeagueName('UEFA Champions League', 'Europe')).toBe('UEFA Champions League');
    expect(hulusportLeagueName('Italy', 'Italy')).toBe('Italy');
    expect(hulusportLeagueName(' Serie A ', null)).toBe('Serie A');
  });

  it('writes refs and league keys apart from the numbers of the retired board', () => {
    expect(hulusportRef(82451)).toBe('e82451');
    expect(hulusportLeagueKey(69)).toBe('t69');
    expect(isLegacyHulusportKey('82451')).toBe(true);
    expect(isLegacyHulusportKey('e82451')).toBe(false);
    expect(isLegacyHulusportKey('t69')).toBe(false);
  });

  it('turns a listed match into a board match without markets or a read time', () => {
    const [listed] = parseEventList(fixture('prematch.json'), 'list', { onWarning: () => {} });
    const board = hulusportBoardMatch(listed!, { categoryName: null, pricesAt: READ_AT });
    expect(board).toMatchObject({ markets: [], dropped: 0, pricesAt: null, leagueGroup: null });
    expect(board.id).toBe(`e${listed!.id}`);
    const live = hulusportBoardMatch(
      { ...listed!, isLive: true },
      {
        categoryName: 'Indonesia',
        pricesAt: null,
      },
    );
    expect(live.expired).toBe(true);
  });
});
