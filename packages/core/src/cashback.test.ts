import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CASHBACK_TIERS, type CashbackLeg, cashbackFor } from './cashback';
import { birr } from './money';

const won = (oddsMilli: number): CashbackLeg => ({ oddsMilli, state: 'won' });
const lost = (oddsMilli = 2000): CashbackLeg => ({ oddsMilli, state: 'lost' });
const voided = (oddsMilli = 1850): CashbackLeg => ({ oddsMilli, state: 'void' });
const open = (oddsMilli = 1850): CashbackLeg => ({ oddsMilli, state: 'open' });

/** Four won legs whose odds multiply to exactly `x` × 8 (2.000 × 2.000 × 2.000 × x). */
const fourWon = (xMilli: number) => [won(2000), won(2000), won(2000), won(xMilli)];
/** Eight won legs whose odds multiply to exactly `x` × 31.25 (2.000⁴ × 1.250³ × x). */
const eightWon = (xMilli: number) => [
  won(2000),
  won(2000),
  won(2000),
  won(2000),
  won(1250),
  won(1250),
  won(1250),
  won(xMilli),
];

describe('cashbackFor: the owner’s document', () => {
  it('the document’s example: total odds 84, the lost match at 2.40, stake ETB 20 → 1 × the stake', () => {
    // 2.5 × 2 × 3.5 × 2 = 35 won; 35 × 2.4 = 84 in total.
    const legs = [won(2500), won(2000), won(3500), won(2000), lost(2400)];
    expect(cashbackFor({ stake: birr(20), legs })).toEqual({
      amount: birr(20),
      multiplier: 1,
      winOddsMilli: 35_000n,
      lostLegs: 1,
      countedLegs: 5,
      capped: false,
    });
  });

  it.each([
    // [x milli, win odds = 8x, multiplier or null]
    [2249, null], // 17.992: below 18
    [2250, 1], // 18
    [5249, 1], // 41.992
    [5250, 2], // 42
    [9999, 2], // 79.992
    [10_000, 3], // 80
    [12_499, 3], // 99.992
    [12_500, 4], // 100
    [24_999, 4], // 199.992
    [25_000, 5], // 200
    [49_999, 5], // 399.992
    [50_000, 10], // 400
    [500_000, 10], // 4000
  ])('lost by one match: win odds 8 × %i milli → %s × the stake', (x, multiplier) => {
    const result = cashbackFor({ stake: birr(10), legs: [...fourWon(x), lost()] });
    expect(result?.multiplier ?? null).toBe(multiplier);
    if (multiplier !== null) expect(result?.amount).toBe(birr(10) * BigInt(multiplier));
  });

  it.each([
    // [x milli, win odds = 31.25x, multiplier or null]
    [2559, null], // 79.97
    [2560, 1], // 80
    [5119, 1], // 159.97
    [5120, 2], // 160
    [10_239, 2], // 319.97
    [10_240, 3], // 320
    [19_199, 3], // 599.97
    [19_200, 4], // 600
    [38_399, 4], // 1199.97
    [38_400, 5], // 1200
    [79_999, 5], // 2499.97
    [80_000, 10], // 2500
  ])('lost by two matches: win odds 31.25 × %i milli → %s × the stake', (x, multiplier) => {
    const result = cashbackFor({ stake: birr(10), legs: [...eightWon(x), lost(), lost()] });
    expect(result?.multiplier ?? null).toBe(multiplier);
    if (multiplier !== null) {
      expect(result).toMatchObject({ lostLegs: 2, countedLegs: 10 });
      expect(result?.amount).toBe(birr(10) * BigInt(multiplier));
    }
  });

  it('caps the refund at ETB 3,000 (one lost) and ETB 5,000 (two lost)', () => {
    // One lost, win odds 100 (4 ×): ETB 1,000 × 4 = 4,000 → 3,000.
    expect(cashbackFor({ stake: birr(1_000), legs: [...fourWon(12_500), lost()] })).toMatchObject({
      amount: birr(3_000),
      multiplier: 4,
      capped: true,
    });
    // Exactly at the cap is not "capped".
    expect(cashbackFor({ stake: birr(750), legs: [...fourWon(12_500), lost()] })).toMatchObject({
      amount: birr(3_000),
      capped: false,
    });
    // Two lost, win odds 2,500 (10 ×): ETB 1,000 × 10 = 10,000 → 5,000.
    expect(
      cashbackFor({ stake: birr(1_000), legs: [...eightWon(80_000), lost(), lost()] }),
    ).toMatchObject({ amount: birr(5_000), multiplier: 10, capped: true });
  });

  it('a void leg is neither won nor lost: it does not count toward the 5 or 10 matches', () => {
    const legs = [won(2500), won(2000), won(3500), won(2000), lost(2400)];
    expect(cashbackFor({ stake: birr(20), legs: [...legs, voided()] })).toMatchObject({
      amount: birr(20),
      countedLegs: 5,
      winOddsMilli: 35_000n,
    });
    // Three won, one lost and two void: four matches count, so nothing.
    expect(
      cashbackFor({
        stake: birr(20),
        legs: [won(5000), won(4000), won(3500), lost(), voided(), voided()],
      }),
    ).toBeNull();
  });

  it('four matches (one lost) or nine (two lost) get nothing, whatever the odds', () => {
    expect(
      cashbackFor({ stake: birr(20), legs: [won(50_000), won(50_000), won(50_000), lost()] }),
    ).toBeNull();
    expect(
      cashbackFor({
        stake: birr(20),
        legs: [...eightWon(80_000).slice(1), lost(), lost()],
      }),
    ).toBeNull();
  });

  it('three or more lost, a won bet, a void bet, a single or a leg still open get nothing', () => {
    expect(
      cashbackFor({ stake: birr(20), legs: [...eightWon(80_000), lost(), lost(), lost()] }),
    ).toBeNull();
    expect(cashbackFor({ stake: birr(20), legs: [...fourWon(50_000), won(2000)] })).toBeNull();
    expect(cashbackFor({ stake: birr(20), legs: [voided(), voided()] })).toBeNull();
    expect(cashbackFor({ stake: birr(20), legs: [lost(2400)] })).toBeNull();
    expect(cashbackFor({ stake: birr(20), legs: [...fourWon(50_000), lost(), open()] })).toBeNull();
  });

  it('refuses a stake that is not positive, odds below 1.000 and unknown leg states', () => {
    expect(() => cashbackFor({ stake: 0n, legs: [] })).toThrow(RangeError);
    expect(() => cashbackFor({ stake: birr(1), legs: [won(999)] })).toThrow(RangeError);
    expect(() =>
      cashbackFor({ stake: birr(1), legs: [{ oddsMilli: 2000, state: 'half' as never }] }),
    ).toThrow(RangeError);
  });
});

describe('cashbackFor: properties', () => {
  const odds = fc.integer({ min: 1010, max: 30_000 });
  const leg = fc.record({
    oddsMilli: odds,
    state: fc.constantFrom<CashbackLeg['state']>('won', 'won', 'won', 'lost', 'void'),
  });
  const legs = fc.array(leg, { minLength: 1, maxLength: 20 });
  const stake = fc.bigInt({ min: 1n, max: birr(200_000) });

  it('never more than the cap, and always a whole number of stakes or the cap', () => {
    fc.assert(
      fc.property(stake, legs, (s, l) => {
        const result = cashbackFor({ stake: s, legs: l });
        if (result === null) return;
        const tier = CASHBACK_TIERS.find((t) => t.lostLegs === result.lostLegs)!;
        expect(result.amount).toBeLessThanOrEqual(tier.cap);
        expect(result.amount > 0n).toBe(true);
        expect(
          result.amount === s * BigInt(result.multiplier) ||
            (result.capped && result.amount === tier.cap),
        ).toBe(true);
      }),
    );
  });

  it('more win odds never give less back', () => {
    fc.assert(
      fc.property(stake, legs, fc.nat(), fc.integer({ min: 1, max: 50_000 }), (s, l, i, bump) => {
        const wonAt = l.map((x, k) => (x.state === 'won' ? k : -1)).filter((k) => k >= 0);
        if (wonAt.length === 0) return;
        const k = wonAt[i % wonAt.length]!;
        const higher = l.map((x, j) => (j === k ? { ...x, oddsMilli: x.oddsMilli + bump } : x));
        const before = cashbackFor({ stake: s, legs: l })?.amount ?? 0n;
        const after = cashbackFor({ stake: s, legs: higher })?.amount ?? 0n;
        expect(after >= before).toBe(true);
      }),
    );
  });

  it('the order of the legs and an added void leg change nothing', () => {
    fc.assert(
      fc.property(stake, legs, odds, (s, l, voidOdds) => {
        const result = cashbackFor({ stake: s, legs: l });
        expect(cashbackFor({ stake: s, legs: [...l].reverse() })).toEqual(result);
        expect(
          cashbackFor({ stake: s, legs: [...l, { oddsMilli: voidOdds, state: 'void' }] }),
        ).toEqual(result);
      }),
    );
  });
});
