import type { MarketTypeCode } from '@vamos/core';

/**
 * What every competitor board (mr-z1's Narobet, mr-p's pissbett1) gives the board pipeline
 * (apps/scraper pipeline/board-events.ts). Pure: no network, no clock.
 *
 * The prices are the board's, margin included. They are never shown as they are: the pricing step
 * (@vamos/feed priceBoardMarkets) removes the margin and applies ours.
 */

/** One market of a board: the board's own prices (margin included) under Vamos selection codes. */
export interface BoardMarket {
  type: MarketTypeCode;
  /** The canonical line ('2.5', '-1') for 'ou', 'ah' and 'eh', else null. */
  line: string | null;
  /** Every selection of the market type, in display order. */
  prices: Array<{ code: string; priceMilli: number }>;
}

/** A board match as the board pipeline sees it. */
export interface BoardMatch {
  /** The board's ref of the match (its own id). */
  id: string;
  home: string;
  away: string;
  kickoff: Date;
  /** The league's key (the board's id with the board's prefix). */
  leagueKey: string;
  /** The league's name without its country ("Serie A"). */
  leagueName: string;
  /** The league's country or region, when known. */
  leagueGroup: string | null;
  sportTypeId: number;
  /** True once the match is not an upcoming prematch match any more (started, over, called off). */
  expired: boolean;
  markets: BoardMarket[];
  /** Markets of a supported kind that were dropped (incomplete, suspended, a bad price or line). */
  dropped: number;
  /** When its markets were read; null when only the list was read (no markets). */
  pricesAt: Date | null;
}

const priceOf = (market: BoardMarket, code: string): number | undefined =>
  market.prices.find((p) => p.code === code)?.priceMilli;

/**
 * True when every handicap of a match agrees with its 1X2: a home line of at least +1 must price
 * the home side shorter than its 1X2 win, one of -1 or below longer. Lines nearer level are not
 * checked (-0.5 is the home win itself). False without a 1X2 or without one line that can be
 * checked: a board's handicaps are then all left out rather than offered the wrong way round.
 */
export function handicapSignsAgree(markets: readonly BoardMarket[]): boolean {
  const threeWay = markets.find((m) => m.type === '1x2');
  const homeWin = threeWay === undefined ? undefined : priceOf(threeWay, '1');
  if (homeWin === undefined) return false;
  let checked = 0;
  for (const m of markets) {
    if ((m.type !== 'ah' && m.type !== 'eh') || m.line === null) continue;
    const line = Number(m.line);
    const home = priceOf(m, '1');
    if (Math.abs(line) < 1 || home === undefined) continue;
    if (home === homeWin || line > 0 !== home < homeWin) return false;
    checked += 1;
  }
  return checked > 0;
}
