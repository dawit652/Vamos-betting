import {
  canonicalLine,
  isRuleMarketType,
  type MarketTypeCode,
  MARKET_TYPES,
  RULE_MARKETS,
  selectionsFor,
} from '@vamos/core';
import type { FeedMarket } from '../types';
import { buildMarket, defaultMarginBps } from './book';

/**
 * A competitor's markets with OUR margin (docs/plans/hulusport-feed.md).
 *
 * A board quotes prices with its own margin. For each market the implied probabilities (1/price)
 * are scaled to the market's fair total, which removes the board's margin proportionally, and the
 * book is priced again with our margin (buildMarket, defaultMarginBps): our prices follow the
 * board's view of the match, never its margin. The fair total is 1 for markets whose selections
 * exclude each other, and 2 for double chance (each outcome of the match is in two selections).
 *
 * A market is left out when it is not a complete book of its type (a selection missing, extra or
 * twice), its line is not valid for the type, a price is outside 1.01 to 1000, its overround is
 * below the fair total (the board would be paying out more than it takes) or above 1.5 times it
 * (more likely a mapping error than a price), or buildMarket cannot price it.
 */

export interface BoardMarketInput {
  type: MarketTypeCode;
  line: string | null;
  prices: ReadonlyArray<{ code: string; priceMilli: number }>;
}

const MIN_PRICE_MILLI = 1010;
const MAX_PRICE_MILLI = 1_000_000;
/** The largest board overround accepted, as a multiple of the fair total. */
export const MAX_BOARD_OVERROUND = 1.5;

const fairTotal = (type: MarketTypeCode): number => (type === 'dc' ? 2 : 1);

/** One board market with our margin, or null when it cannot be used (see the module notes). */
export function priceBoardMarket(
  market: BoardMarketInput,
  marginBps: number = defaultMarginBps(market.type, false),
): FeedMarket | null {
  if (!Object.hasOwn(MARKET_TYPES, market.type)) return null;
  let line: string | null;
  try {
    line = canonicalLine(market.type, market.line);
  } catch {
    return null;
  }
  const codes = selectionsFor(market.type);
  if (market.prices.length !== codes.length) return null;
  const implied = new Map<string, number>();
  for (const { code, priceMilli } of market.prices) {
    if (!codes.includes(code) || implied.has(code)) return null;
    if (
      !Number.isInteger(priceMilli) ||
      priceMilli < MIN_PRICE_MILLI ||
      priceMilli > MAX_PRICE_MILLI
    ) {
      return null;
    }
    implied.set(code, 1000 / priceMilli);
  }
  const overround = [...implied.values()].reduce((sum, p) => sum + p, 0);
  if (isRuleMarketType(market.type))
    return priceRuleMarket(market, line, implied, overround, marginBps);
  const total = fairTotal(market.type);
  if (!(overround >= total && overround <= total * MAX_BOARD_OVERROUND)) return null;
  const probabilities: Record<string, number> = {};
  for (const [code, p] of implied) probabilities[code] = (p * total) / overround;
  return buildMarket(market.type, line, probabilities, marginBps);
}

/**
 * A score-rule market of the board (combinations, halves, exact goals, correct scores: owner's
 * decision of 14 Nov 2026), never more generous than the board itself:
 * - a market that lists every outcome is priced again with our margin or the board's, whichever is
 *   higher, and each price is then capped at the board's own price for that selection;
 * - a market that does not list every outcome (a correct score without "any other score") cannot be
 *   re-margined: it keeps the board's prices.
 * The board's overround must lie between the market's cover and its maxOverround (RULE_MARKETS).
 */
function priceRuleMarket(
  market: BoardMarketInput,
  line: string | null,
  implied: ReadonlyMap<string, number>,
  overround: number,
  marginBps: number,
): FeedMarket | null {
  const spec = RULE_MARKETS[market.type as keyof typeof RULE_MARKETS];
  const boardPrice = new Map(market.prices.map((p) => [p.code, p.priceMilli]));
  const codes = selectionsFor(market.type);
  if (spec.cover === null) {
    if (!(overround <= spec.maxOverround)) return null;
    return {
      type: market.type,
      line,
      selections: codes.map((code) => ({ code, oddsMilli: boardPrice.get(code)! })),
    };
  }
  const total = spec.cover;
  if (!(overround >= total && overround <= total * spec.maxOverround)) return null;
  const probabilities: Record<string, number> = {};
  for (const [code, p] of implied) probabilities[code] = (p * total) / overround;
  const boardMarginBps = Math.ceil((overround / total - 1) * 10_000);
  const built = buildMarket(market.type, line, probabilities, Math.max(marginBps, boardMarginBps));
  if (built === null) return null;
  return {
    ...built,
    selections: built.selections.map((s) => ({
      code: s.code,
      oddsMilli: Math.min(s.oddsMilli, boardPrice.get(s.code)!),
    })),
  };
}

/** Every usable board market with our margin, in the order given. */
export function priceBoardMarkets(markets: readonly BoardMarketInput[]): FeedMarket[] {
  return markets.flatMap((market) => {
    const priced = priceBoardMarket(market);
    return priced === null ? [] : [priced];
  });
}
