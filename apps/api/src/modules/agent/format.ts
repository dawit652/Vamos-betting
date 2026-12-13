import { formatOdds } from '@vamos/core';
import type { EventSummary, MarketView } from '@vamos/contracts';

/**
 * How the agent MCP's tools write what they return: money in birr (ETB) as decimal strings, odds
 * as decimals, times in UTC with the Addis Ababa time beside them, and nothing private (a URL, a
 * board's real name) left in any text.
 */

/** "1250.00" from santim (bigint or the API's integer string). */
export function etb(santim: bigint | string | number): string {
  const value = typeof santim === 'bigint' ? santim : BigInt(santim);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  return `${negative ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

/**
 * Every santim string of a view whose only all-digit strings are money (the owner report's
 * figures, the dashboard) turned into birr. Never used on a view with digit-only codes or ids.
 */
export function etbDeep(value: unknown): unknown {
  if (typeof value === 'string') return /^-?\d+$/.test(value) ? etb(value) : value;
  if (Array.isArray(value)) return value.map(etbDeep);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, etbDeep(item)]));
  }
  return value;
}

const ADDIS_OFFSET_MS = 3 * 3_600_000;

/** "2026-12-01 18:00" in Addis Ababa (UTC+3, no daylight saving). */
export function addisTime(instant: Date | string): string {
  const at = typeof instant === 'string' ? new Date(instant) : instant;
  return new Date(at.getTime() + ADDIS_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ');
}

const URL_RE = /\bhttps?:\/\/[^\s"'<>]+/gi;
/** An email address, anywhere in a text. */
const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/** An Ethiopian phone number (09…, 251 9…, +251 9…), not part of a longer number or an amount. */
const PHONE_RE = /(?<![\d.])(?:\+?251[\s-]?|0)?9(?:[\s-]?\d){8}(?![\d.])/g;
const BOARD_NAMES: ReadonlyArray<readonly [RegExp, string]> = [
  [/hulusport/gi, 'mr-x'],
  [/narobet/gi, 'mr-z'],
  [/pissbett1?/gi, 'mr-p'],
  [/meribets/gi, 'mr-r'],
];

/**
 * A UUID (a row id, never personal data). Its digit groups can look like a phone number
 * ("…-0911-2233-4…"), so ids are set aside before the filters run and put back whole: an agent
 * passes them back to the tools.
 */
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

function cleanPart(text: string): string {
  let out = text.replace(URL_RE, '[url]').replace(EMAIL_RE, '[email]').replace(PHONE_RE, '[phone]');
  for (const [name, alias] of BOARD_NAMES) out = out.replace(name, alias);
  return out;
}

function cleanText(text: string): string {
  let out = '';
  let from = 0;
  for (const id of text.matchAll(UUID_RE)) {
    out += cleanPart(text.slice(from, id.index)) + id[0];
    from = id.index + id[0].length;
  }
  return out + cleanPart(text.slice(from));
}

/**
 * The whole answer of a tool with every URL, email address and phone number replaced ("[url]",
 * "[email]", "[phone]") and the boards named mr-p and mr-r (mr-z, mr-x for the retired Hulusport; owner, 30 Nov 2026), in keys and
 * values alike: a last guard behind each tool's own choice of fields.
 */
export function sanitize(value: unknown): unknown {
  if (typeof value === 'string') return cleanText(value);
  if (Array.isArray(value)) return value.map(sanitize);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [cleanText(key), sanitize(item)]),
    );
  }
  return value;
}

export function marketOut(market: MarketView) {
  return {
    type: market.type,
    line: market.line,
    name: market.name.en,
    status: market.status,
    selections: market.selections.map((s) => ({
      code: s.code,
      label: s.label.en,
      odds: formatOdds(s.oddsMilli),
      open: s.open,
    })),
  };
}

export function eventOut(event: EventSummary) {
  return {
    id: event.id,
    gameId: event.gameId,
    sport: event.sport,
    competition: event.competition.name.en,
    country: event.competition.category.en,
    home: event.home.name.en,
    away: event.away.name.en,
    kickoff: event.startTime,
    kickoffAddis: addisTime(event.startTime),
    status: event.status,
    liveMinute: event.liveMinute,
    score: event.score,
    main: event.mainMarket === null ? null : marketOut(event.mainMarket),
    otherMarkets: event.marketCount,
  };
}
