import { type Santim, birr } from './money';
import type { OddsMilli } from './odds';
import type { LegState } from './settlement';

/**
 * Cashback on a lost multi: the owner's document "$ Cash Back $ / ተመላሽ" (18 Dec 2026, translated in
 * docs/plans/cashback-postponed-shop-2026-12-18.md, C1). A multi lost by ONE match (at least 5
 * matches) or by TWO (at least 10), at any odds, gets a multiple of its stake back by its **win
 * odds**: the product of the odds of the matches that won, which is the ticket's total odds divided
 * by the odds of the lost ones (the document's example: total 84, the lost match at 2.40,
 * 84 ÷ 2.4 = 35, so 1 × the stake). Three or more lost matches get nothing.
 *
 * Defaults (docs/compliance.md, "Cashback"): a void leg (cancelled, postponed: odds 1.00) is
 * neither won nor lost and does not count toward the 5 or 10 matches; a band runs from its number
 * up to, not including, the next band's (the document writes whole numbers: 18–41, 42–79, …), so
 * 41.50 is still 1 ×; the bands compare the exact product of the integer milli odds (never a
 * float); the refund is a whole number of stakes, at most the tier's cap. Pure: no I/O.
 */

/** A band of win odds and what it gives back: from `fromMilli` (inclusive) to the next band. */
export interface CashbackBand {
  readonly fromMilli: bigint;
  readonly multiplier: number;
}

/** The terms for a multi lost by `lostLegs` matches. */
export interface CashbackTier {
  readonly lostLegs: 1 | 2;
  /** Matches that must count (won + lost; void legs do not). */
  readonly minMatches: number;
  /** The most one bet gets back, santim. */
  readonly cap: Santim;
  /** Ascending by `fromMilli`. */
  readonly bands: readonly CashbackBand[];
}

const bands = (froms: readonly number[], multipliers: readonly number[]): CashbackBand[] =>
  froms.map((from, i) => ({ fromMilli: BigInt(from) * 1000n, multiplier: multipliers[i]! }));

const MULTIPLIERS = [1, 2, 3, 4, 5, 10] as const;

/** The owner's table (18 Dec 2026). */
export const CASHBACK_TIERS: readonly CashbackTier[] = [
  {
    lostLegs: 1,
    minMatches: 5,
    cap: birr(3_000),
    bands: bands([18, 42, 80, 100, 200, 400], MULTIPLIERS),
  },
  {
    lostLegs: 2,
    minMatches: 10,
    cap: birr(5_000),
    bands: bands([80, 160, 320, 600, 1_200, 2_500], MULTIPLIERS),
  },
];

export interface CashbackLeg {
  readonly oddsMilli: OddsMilli;
  readonly state: LegState;
}

export interface Cashback {
  /** What the bet gets back, santim: `multiplier` × the stake, at most the tier's cap. */
  amount: Santim;
  multiplier: number;
  /** The product of the won legs' odds in milli, rounded down (the bands compare it exactly). */
  winOddsMilli: bigint;
  lostLegs: 1 | 2;
  /** The matches that counted: won + lost (void legs do not). */
  countedLegs: number;
  /** True when the cap cut the refund. */
  capped: boolean;
}

const KNOWN_STATES: ReadonlySet<string> = new Set<LegState>(['open', 'won', 'lost', 'void']);

/**
 * The cashback a bet gets once every leg is decided, or null when it gets none: a leg still open,
 * no lost leg (won or void bets), three or more lost legs, too few counted matches (so never a
 * single), or win odds below the tier's first band. Call it for a bet whose settlement is `lost`
 * (never a cashed-out, void, rejected or cancelled one). Throws `RangeError` for a stake that is
 * not positive, a leg of unknown state or odds below 1.000.
 */
export function cashbackFor(input: {
  stake: Santim;
  legs: readonly CashbackLeg[];
}): Cashback | null {
  const { stake, legs } = input;
  if (stake <= 0n) throw new RangeError(`cashback: the stake must be positive (got ${stake})`);
  for (const leg of legs) {
    if (!KNOWN_STATES.has(leg.state)) {
      throw new RangeError(`cashback: unknown leg state ${String(leg.state)}`);
    }
    if (!Number.isSafeInteger(leg.oddsMilli) || leg.oddsMilli < 1000) {
      throw new RangeError(`cashback: odds must be at least 1.000 in milli (got ${leg.oddsMilli})`);
    }
  }
  if (legs.some((leg) => leg.state === 'open')) return null;
  const lost = legs.filter((leg) => leg.state === 'lost').length;
  const won = legs.filter((leg) => leg.state === 'won');
  const tier = CASHBACK_TIERS.find((t) => t.lostLegs === lost);
  if (tier === undefined) return null;
  const countedLegs = lost + won.length;
  if (countedLegs < tier.minMatches) return null;

  // Win odds = Π(won odds milli) / 1000^n, compared exactly: W ≥ from/1000 ⇔ Π · 1000 ≥ from · 1000^n.
  const product = won.reduce((acc, leg) => acc * BigInt(leg.oddsMilli), 1n);
  const scale = 1000n ** BigInt(won.length);
  const scaled = product * 1000n;
  let band: CashbackBand | undefined;
  for (const candidate of tier.bands) {
    if (scaled >= candidate.fromMilli * scale) band = candidate;
  }
  if (band === undefined) return null;

  const full = stake * BigInt(band.multiplier);
  const capped = full > tier.cap;
  return {
    amount: capped ? tier.cap : full,
    multiplier: band.multiplier,
    winOddsMilli: scaled / scale,
    lostLegs: tier.lostLegs,
    countedLegs,
    capped,
  };
}
