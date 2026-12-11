import { describe, expect, it } from 'vitest';
import { handicapSignsAgree, type BoardMarket } from './board';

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
