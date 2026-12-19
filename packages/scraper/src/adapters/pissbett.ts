import { type MarketTypeCode, parseHandicap, parseLine, selectionsFor } from '@vamos/core';
import { handicapSignsAgree, type BoardMarket, type BoardMatch } from './board';
import { decimalToMilli } from './odds-price';

/**
 * pissbett1's board as the owner's mr-p proxy serves it (owner, 10 Dec 2026: mr-p in place of mr-x;
 * docs/plans/mr-p-board.md). mr-p records what the site's page receives over its WebSocket
 * (`GET /api/ws/messages`): the menu (sports, countries, leagues), then a snapshot of each list of
 * matches the page subscribes to (the home page's top events; with mr-p's TARGET_THEN_PATHS also
 * today's football and the soonest upcoming matches) with their markets, then updates (names,
 * counts, flags: no prices). So the board here is the latest snapshot of each list, each match priced
 * as of the newest snapshot that carries it. Read as a price source only: the pricing step
 * removes pissbett1's margin and applies ours, and only while the back office switch
 * `pissbett_pricing` is on. Pure: no I/O.
 */

export const PISSBETT_BOARD = 'pissbett';
/** pissbett1's sport id for football (its menu's `sports`). */
export const PISSBETT_FOOTBALL = 50;
/** mr-p's messages endpoint (poll with the answer's `next` and `sessionId`). */
export const mrpMessagesPath = (since: number | null, session: number | null): string =>
  since === null || session === null
    ? '/api/ws/messages'
    : `/api/ws/messages?since=${since}&session=${session}`;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
const int = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
const idOf = (value: unknown): number | null => (isObject(value) ? int(value.id) : null);

/** One answer of mr-p's `/api/ws/messages`. */
export interface MrpPage {
  sessionId: number;
  /** The session page was rebuilt: what was built before is dropped. */
  reset: boolean;
  /** Messages were dropped to fit mr-p's buffer: what follows may be incomplete. */
  gap: boolean;
  /** More messages wait: ask again with `next`. */
  more: boolean;
  next: number;
  messages: Array<{ seq: number; at: string; data: unknown; event: string | null }>;
}

/** mr-p's answer, or null when the document is not one. */
export function parseMrpPage(body: string): MrpPage | null {
  let doc: unknown;
  try {
    doc = JSON.parse(body) as unknown;
  } catch {
    return null;
  }
  if (!isObject(doc) || !Array.isArray(doc.messages)) return null;
  const sessionId = int(doc.sessionId);
  const next = int(doc.next);
  if (sessionId === null || next === null) return null;
  const messages: MrpPage['messages'] = [];
  for (const m of doc.messages) {
    if (!isObject(m) || int(m.seq) === null) continue;
    messages.push({
      seq: m.seq as number,
      at: typeof m.at === 'string' ? m.at : '',
      data: m.data,
      event: text(m.event),
    });
  }
  return {
    sessionId,
    reset: doc.reset === true,
    gap: doc.gap === true,
    more: doc.more === true,
    next,
    messages,
  };
}

/**
 * The site's lists of matches, by the action that answers a page's subscription: the top events
 * (home page), the matches of a sport between two times (`/en/sport/pre-match/today/50`) and the
 * soonest upcoming ones (`/en/sport/pre-match/upcoming`, 100 at most). Their events are alike.
 */
const LISTS: Readonly<Record<string, string>> = {
  subscribeToTopEvents: 'top',
  subscribeToSports: 'sports',
  subscribeToUpcomingEvents: 'upcoming',
};

/** One event as a list's snapshot carried it (flags updated by later messages). */
interface RawEvent {
  id: number;
  /** When the site sent the snapshot that carried it (its prices are as of then). */
  pricesAt: Date | null;
  startDate: number | null;
  isLive: boolean;
  blocked: boolean;
  sportId: number | null;
  countryId: number | null;
  leagueId: number | null;
  team1: number | null;
  team2: number | null;
  markets: unknown[];
}

/** What the reads so far built: names, and the latest snapshot of each list of matches. */
export interface MrpState {
  /** mr-p's session the cursor belongs to, and the cursor (`since`). */
  sessionId: number | null;
  next: number | null;
  leagues: Map<number, { name: string; countryId: number | null; sportId: number | null }>;
  countries: Map<number, string>;
  teams: Map<number, string>;
  /** Each list's latest snapshot (LISTS), by event id. */
  lists: Map<string, Map<number, RawEvent>>;
  /** Every list's events in one: of an event in several, the copy of the newest snapshot. */
  events: Map<number, RawEvent>;
  /** When the site sent the newest snapshot; null: no snapshot yet. */
  snapshotAt: Date | null;
  /** The last answer reported dropped messages (cleared by the next snapshot). */
  gap: boolean;
}

export const newMrpState = (): MrpState => ({
  sessionId: null,
  next: null,
  leagues: new Map(),
  countries: new Map(),
  teams: new Map(),
  lists: new Map(),
  events: new Map(),
  snapshotAt: null,
  gap: false,
});

function rawEvent(e: Json, pricesAt: Date | null): RawEvent | null {
  const id = int(e.id);
  if (id === null) return null;
  return {
    id,
    pricesAt,
    startDate: int(e.startDate),
    isLive: e.isLive === 1 || e.isLive === true,
    blocked: e.blocked === 1 || e.blocked === true,
    sportId: idOf(e.sport),
    countryId: idOf(e.country),
    leagueId: idOf(e.league),
    team1: idOf(e.team1),
    team2: idOf(e.team2),
    markets: Array.isArray(e.markets) ? e.markets : [],
  };
}

function mergeNames(state: MrpState, d: Json): void {
  for (const l of Array.isArray(d.leagues) ? d.leagues : []) {
    if (!isObject(l)) continue;
    const id = int(l.id);
    const name = text(l.name);
    if (id === null) continue;
    const held = state.leagues.get(id);
    state.leagues.set(id, {
      name: name ?? held?.name ?? '',
      countryId: idOf(l.country) ?? held?.countryId ?? null,
      sportId: idOf(l.sport) ?? held?.sportId ?? null,
    });
  }
  for (const c of Array.isArray(d.countries) ? d.countries : []) {
    if (!isObject(c) || int(c.id) === null || text(c.name) === null) continue;
    state.countries.set(c.id as number, text(c.name)!);
  }
  for (const t of Array.isArray(d.teams) ? d.teams : []) {
    if (!isObject(t) || int(t.id) === null || text(t.name) === null) continue;
    state.teams.set(t.id as number, text(t.name)!);
  }
}

/**
 * Folds one answer into the state. A rebuilt session page (`reset`, or another session than the
 * cursor's) starts again from its messages; a menu replaces the names; a list's snapshot replaces
 * that list's events (its `serverSentAt` is when its prices held); the answer to leaving a page (the
 * same action, its events `{ id, r: 1 }` without markets) is not a snapshot: the list keeps its last
 * one, which ages out by its time; updates merge names, event flags (live, blocked) and a moved
 * kickoff (`startDate`); counts and pings are ignored. The cursor moves to the answer's `next`.
 */
export function foldMrpPage(state: MrpState, page: MrpPage): MrpState {
  const s: MrpState =
    page.reset || (state.sessionId !== null && state.sessionId !== page.sessionId)
      ? newMrpState()
      : state;
  s.sessionId = page.sessionId;
  s.next = page.next;
  if (page.gap) s.gap = true;
  for (const m of page.messages) {
    const d = m.data;
    if (!isObject(d)) continue;
    // The menu is the socket's first message, without an action; updates carry `menu` too (counts
    // only, with a few leagues): those merge, or every league would lose its name.
    if (d.menu !== undefined && d.action === undefined) {
      s.leagues = new Map();
      s.countries = new Map();
      mergeNames(s, d);
    } else if (typeof d.action === 'string' && Object.hasOwn(LISTS, d.action)) {
      mergeNames(s, d);
      const raws = (Array.isArray(d.events) ? d.events : []).filter(isObject);
      if (!raws.some((e) => Array.isArray(e.markets))) continue; // leaving a page: not a snapshot
      const sent = int(d.serverSentAt);
      const at = sent !== null ? new Date(sent) : new Date(m.at);
      const pricesAt = Number.isNaN(at.getTime()) ? null : at;
      const events = new Map<number, RawEvent>();
      for (const e of raws) {
        const raw = rawEvent(e, pricesAt);
        if (raw !== null) events.set(raw.id, raw);
      }
      s.lists.set(LISTS[d.action]!, events);
      s.events = newestOf(s.lists);
      if (pricesAt !== null && (s.snapshotAt === null || pricesAt > s.snapshotAt)) {
        s.snapshotAt = pricesAt;
      }
      s.gap = false;
    } else if (d.action === 'update') {
      mergeNames(s, d);
      for (const e of Array.isArray(d.events) ? d.events : []) {
        if (!isObject(e)) continue;
        const id = int(e.id) ?? -1;
        for (const list of s.lists.values()) {
          const held = list.get(id);
          if (held === undefined) continue;
          if (e.isLive !== undefined) held.isLive = e.isLive === 1 || e.isLive === true;
          if (e.blocked !== undefined) held.blocked = e.blocked === 1 || e.blocked === true;
          // M1 (19 Dec 2026): a kickoff the site moves after the snapshot is taken at once, not
          // only with the list's next snapshot.
          const start = int(e.startDate);
          if (start !== null) held.startDate = start;
        }
      }
    }
  }
  return s;
}

/** Every list's events in one map: of an event in several lists, the copy of the newest snapshot. */
function newestOf(lists: Map<string, Map<number, RawEvent>>): Map<number, RawEvent> {
  const out = new Map<number, RawEvent>();
  for (const list of lists.values()) {
    for (const e of list.values()) {
      const held = out.get(e.id);
      if (held === undefined || (e.pricesAt?.getTime() ?? 0) > (held.pricesAt?.getTime() ?? 0)) {
        out.set(e.id, e);
      }
    }
  }
  return out;
}

/** pissbett1's market code to the Vamos type, its selection codes and the kind of line. */
const MARKETS: Readonly<
  Record<
    string,
    {
      type: MarketTypeCode;
      codes: Readonly<Record<string, string>>;
      line: 'none' | 'total' | 'handicap';
    }
  >
> = {
  '1x2': { type: '1x2', codes: { '1': '1', X: 'X', '2': '2' }, line: 'none' },
  DC: { type: 'dc', codes: { '1X': '1X', '12': '12', X2: 'X2' }, line: 'none' },
  BTS: { type: 'btts', codes: { Yes: 'yes', No: 'no' }, line: 'none' },
  OU: { type: 'ou', codes: { Over: 'over', Under: 'under' }, line: 'total' },
  // The line is the home team's (AH|-2.5| prices the home side at -2.5).
  AH: { type: 'ah', codes: { '1': '1', '2': '2' }, line: 'handicap' },
};

const DECIMAL = /^[+-]?\d{1,2}(\.\d{1,4})?$/;

/** The Vamos line ('' without one), or null when it cannot be offered (quarter or whole totals...). */
function lineOf(
  kind: 'none' | 'total' | 'handicap',
  handicap: unknown,
  type: MarketTypeCode,
): string | null {
  const raw = typeof handicap === 'string' ? handicap.trim() : '';
  if (kind === 'none') return raw === '' ? '' : null;
  if (!DECIMAL.test(raw)) return null;
  try {
    if (kind === 'total') return String(parseLine(String(Number(raw))));
    return String(parseHandicap(String(Number(raw) + 0), { wholeOnly: type === 'eh' }));
  } catch {
    return null;
  }
}

/**
 * The markets Vamos can settle: complete books only (every selection of the type, none blocked, a
 * valid price), a market met twice trusted in neither copy, and the handicaps only when their sign
 * agrees with the 1X2 (handicapSignsAgree). Others of a supported kind count as dropped.
 */
export function pissbettMarkets(markets: readonly unknown[]): {
  markets: BoardMarket[];
  dropped: number;
} {
  const kept: BoardMarket[] = [];
  const seen = new Set<string>();
  const twice = new Set<string>();
  let dropped = 0;
  for (const raw of markets) {
    if (!isObject(raw)) continue;
    const spec = MARKETS[typeof raw.code === 'string' ? raw.code : ''];
    if (spec === undefined) continue;
    const line = raw.blocked ? null : lineOf(spec.line, raw.handicap, spec.type);
    const order = selectionsFor(spec.type);
    const found = new Map<string, number>();
    let ok = line !== null && Array.isArray(raw.prices);
    for (const p of ok ? (raw.prices as unknown[]) : []) {
      const code = isObject(p) && typeof p.code === 'string' ? spec.codes[p.code] : undefined;
      const price = isObject(p) ? decimalToMilli(p.rate) : null;
      if (
        code === undefined ||
        !isObject(p) ||
        p.blocked ||
        price === null ||
        !price.ok ||
        found.has(code)
      ) {
        ok = false;
        break;
      }
      found.set(code, price.milli);
    }
    if (!ok || found.size !== order.length) {
      dropped += 1;
      continue;
    }
    const key = `${spec.type}:${line}`;
    if (seen.has(key)) twice.add(key);
    seen.add(key);
    kept.push({
      type: spec.type,
      line: line === '' ? null : line,
      prices: order.map((code) => ({ code, priceMilli: found.get(code)! })),
    });
  }
  let out = kept.filter((m) => !twice.has(`${m.type}:${m.line ?? ''}`));
  dropped += kept.length - out.length;
  if (out.some((m) => m.type === 'ah') && !handicapSignsAgree(out)) {
    const plain = out.filter((m) => m.type !== 'ah');
    dropped += out.length - plain.length;
    out = plain;
  }
  return { markets: out, dropped };
}

/**
 * The football matches of the latest snapshots, as the board pipeline takes them: names from the
 * menu and the snapshots' teams, kickoff from `startDate`, each priced as of its snapshot. A match is
 * `expired` once it is live, blocked or past its kickoff. One whose teams or league cannot be named
 * is left out (counted in `unnamed`).
 */
export function pissbettMatches(
  state: MrpState,
  now: Date,
): { matches: BoardMatch[]; unnamed: number } {
  const matches: BoardMatch[] = [];
  let unnamed = 0;
  for (const e of state.events.values()) {
    if (e.sportId !== PISSBETT_FOOTBALL) continue;
    const home = e.team1 === null ? undefined : state.teams.get(e.team1);
    const away = e.team2 === null ? undefined : state.teams.get(e.team2);
    const league = e.leagueId === null ? undefined : state.leagues.get(e.leagueId);
    if (!home || !away || home === away || !league?.name || e.startDate === null) {
      unnamed += 1;
      continue;
    }
    const kickoff = new Date(e.startDate * 1000);
    const countryId = league.countryId ?? e.countryId;
    const { markets, dropped } = pissbettMarkets(e.markets);
    matches.push({
      id: String(e.id),
      home,
      away,
      kickoff,
      leagueKey: `pb-${e.leagueId}`,
      leagueName: league.name,
      leagueGroup: countryId === null ? null : (state.countries.get(countryId) ?? null),
      sportTypeId: PISSBETT_FOOTBALL,
      expired: e.isLive || e.blocked || kickoff.getTime() <= now.getTime(),
      markets,
      dropped,
      pricesAt: e.pricesAt,
    });
  }
  return { matches, unnamed };
}
