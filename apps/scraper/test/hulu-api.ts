import { hulu, type BoardMarket } from '@vamos/scraper';
import type { ScraperContext } from '../src/context';
import {
  newHulusportReaderState,
  readHulusportBoard,
  type HulusportReaderState,
  type HulusportReadSummary,
} from '../src/tasks/hulusport';

/**
 * A fake of Hulusport's sport API for the reader's tests: the config, the prematch list and each
 * match's own document, built from plain match descriptions in the API's own shapes (as seen on
 * 7 and 8 Dec 2026, packages/scraper/src/hulu/__fixtures__). Nothing here reaches the network.
 */

export const FAKE_HULU_ORIGIN = 'https://hulu.test';

/** One market as a test writes it: our type, line and selection codes, decimal prices. */
export interface FakeMarket {
  type: BoardMarket['type'];
  line?: string;
  prices: Readonly<Record<string, number>>;
  status?: 'active' | 'suspended';
}

export interface FakeMatch {
  id: number;
  home: string;
  away: string;
  kickoff: Date;
  /** The league: its id, its name without the country, and the country (the API's category). */
  league: { id: number; name: string; country: string | null };
  /** `not_started` (default), `live`, `ended`, `cancelled`, `postponed`. */
  status?: string;
  /** The score the API gives (0-0 when not set). */
  score?: { home: number; away: number };
  markets: FakeMarket[];
}

/** Our type to the API's market (feed id, template name) and selection template names. */
const API_MARKETS: Readonly<
  Record<string, { id: string; template: number; name: string; outcomes: Record<string, string> }>
> = {
  '1x2': {
    id: '2',
    template: 42,
    name: '3 way',
    outcomes: { 1: '{home}', X: '{draw}', 2: '{away}' },
  },
  ht_1x2: {
    id: '6832',
    template: 107,
    name: 'Half-time Result',
    outcomes: { 1: '{home}', X: '{draw}', 2: '{away}' },
  },
  dc: {
    id: '7202',
    template: 66,
    name: 'Double Chance',
    outcomes: { '1X': '{home} or {draw}', '12': '{home} or {away}', X2: '{draw} or {away}' },
  },
  ou: {
    id: '259',
    template: 43,
    name: 'Total Goals Over / Under',
    outcomes: { over: 'Over {hcp}', under: 'Under {hcp}' },
  },
  btts: {
    id: '7079',
    template: 46,
    name: 'Both Teams To Score',
    outcomes: { yes: 'Yes', no: 'No' },
  },
  dnb: { id: '122', template: 41, name: 'Draw No Bet', outcomes: { 1: '{home}', 2: '{away}' } },
  eh: {
    id: '105',
    template: 103,
    name: 'Handicap With Tie ({hcp_home})',
    outcomes: { 1: '{home}', X: 'Handicap {draw}', 2: '{away}' },
  },
  ah: {
    id: '82',
    template: 44,
    name: 'Asian Handicap ({hcp_home})',
    outcomes: { 1: '{home}', 2: '{away}' },
  },
};

const competitor = (id: number, name: string) => ({
  id,
  name,
  abbreviation: '',
  country_code: '',
});

/** Gives each country a category id on first sight, kept for the fake's life (as the API's are). */
function registerCategories(ids: Map<string, number>, matches: readonly FakeMatch[]): void {
  for (const m of matches) {
    const country = m.league.country ?? 'International';
    if (!ids.has(country)) ids.set(country, 100 + ids.size);
  }
}

function header(m: FakeMatch, categories: Map<string, number>) {
  const country = m.league.country;
  return {
    id: m.id,
    external_event_id: String(14_000_000 + m.id),
    sport_type_id: 2,
    tournament: {
      id: m.league.id,
      name: country === null ? m.league.name : `${country} ${m.league.name}`,
      category_id: categories.get(country ?? 'International')!,
    },
    home_competitor: competitor(m.id * 10 + 1, m.home),
    away_competitor: competitor(m.id * 10 + 2, m.away),
    status: m.status ?? 'not_started',
    kickoff: m.kickoff.toISOString(),
    home_score: m.score?.home ?? 0,
    away_score: m.score?.away ?? 0,
    match_status: null,
    period_scores: [],
    live_statistics: {},
    match_results: [],
    reporting: null,
    is_live: m.status === 'live',
    market_count: m.markets.length,
    outcome_count: m.markets.reduce((n, x) => n + Object.keys(x.prices).length, 0),
  };
}

function marketInstance(m: FakeMatch, market: FakeMarket, index: number) {
  const api = API_MARKETS[market.type];
  if (api === undefined) throw new Error(`the fake has no market ${market.type}`);
  const hcp =
    market.line === undefined
      ? undefined
      : market.type === 'ou'
        ? market.line
        : // The API's hcp is the away side's handicap: the home line is -hcp.
          String(-Number(market.line) + 0);
  const id = m.id * 1000 + index;
  return {
    id,
    external_instance_id: `bg:mk:${id}`,
    market_template_id: api.template,
    external_market_id: api.id,
    market_template_name: api.name,
    specifiers: hcp === undefined ? {} : { hcp },
    status: market.status ?? 'active',
    is_in_play: false,
    expiry_utc: m.kickoff.toISOString(),
    cashout_available: false,
    outcome_instances: Object.entries(market.prices).map(([code, price], i) => {
      const name = api.outcomes[code];
      if (name === undefined)
        throw new Error(`the fake has no selection ${code} in ${market.type}`);
      return {
        id: id * 10 + i,
        external_instance_id: `bg:sel:${id * 10 + i}`,
        outcome_template_id: api.template * 10 + i,
        external_outcome_id: String(i + 1),
        name,
        odds: price.toFixed(4),
        active: true,
        outcome_template_name: name,
      };
    }),
  };
}

export interface FakeHuluApi {
  /** The fetch the client is given. */
  fetch: typeof fetch;
  /** Every path asked for, oldest first. */
  seen: string[];
  /** Replaces the matches the API serves. */
  setMatches(matches: FakeMatch[]): void;
  /** Answers this status for paths starting with `prefix` (null: serve normally again). */
  failWith(prefix: string, status: number | null): void;
}

export function fakeHuluApi(initial: FakeMatch[]): FakeHuluApi {
  let matches = initial;
  const categories = new Map<string, number>();
  const failures = new Map<string, number>();
  const seen: string[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const fetchImpl = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : 'url' in input ? input.url : input);
    if (url.origin !== FAKE_HULU_ORIGIN) throw new Error(`the fake refuses ${url.origin}`);
    seen.push(url.pathname);
    for (const [prefix, status] of failures) {
      if (url.pathname.startsWith(prefix)) return json({ detail: 'failing on purpose' }, status);
    }
    registerCategories(categories, matches);
    if (url.pathname === '/player/sport/config/') {
      return json({
        sport_types: [
          {
            id: 2,
            name: 'Football',
            is_active: true,
            order: 0,
            logo_url: null,
            tournament_count: 1,
            prematch_event_count: matches.length,
            live_event_count: 0,
          },
        ],
        categories: [...categories].map(([name, id]) => ({
          id,
          name,
          sport_type_id: 2,
          order: id,
          logo_url: null,
          tournament_count: 1,
          prematch_event_count: 1,
          live_event_count: 0,
        })),
        tournaments: [],
        market_groups: [],
        market_templates: [],
        outcome_templates: [],
        display: { league_label: 'league' },
      });
    }
    if (url.pathname === '/player/sport/events/prematch/') {
      return json(matches.map((m) => ({ ...header(m, categories), clock: {}, main_markets: [] })));
    }
    const one = /^\/player\/sport\/events\/(\d+)\/$/.exec(url.pathname);
    const m = one === null ? undefined : matches.find((x) => x.id === Number(one[1]));
    if (m === undefined) return json({ detail: 'Not found.' }, 404);
    return json({
      ...header(m, categories),
      clock: { phase: 'not_started', stopped: true, phase_kind: 'pre' },
      last_message_timestamp: m.kickoff.getTime() - 3_600_000,
      market_instances: m.markets.map((x, i) => marketInstance(m, x, i)),
    });
  };
  return {
    fetch: fetchImpl,
    seen,
    setMatches: (next) => {
      matches = next;
    },
    failWith: (prefix, status) => {
      if (status === null) failures.delete(prefix);
      else failures.set(prefix, status);
    },
  };
}

/** A client of the fake: no pacing, no retries, its own limiter and a breaker of its own. */
export function fakeHuluClient(
  api: FakeHuluApi,
  options: Partial<hulu.HuluClientOptions> = {},
): hulu.HuluClient {
  return new hulu.HuluClient({
    baseUrl: FAKE_HULU_ORIGIN,
    fetch: api.fetch,
    minIntervalMs: 0,
    maxRetries: 0,
    responseCacheSize: 0,
    sleep: async () => {},
    limiter: new hulu.RateLimiter(),
    circuitBreaker: new hulu.CircuitBreaker({ onCircuitOpen: () => {} }),
    onWarning: () => {},
    ...options,
  });
}

/** One reader of the fake: `read()` runs it once, with its state kept between runs. */
export function fakeHuluReader(
  ctx: ScraperContext,
  api: FakeHuluApi,
  options: {
    matchBudget?: number;
    client?: hulu.HuluClient;
    prices?: boolean;
    fixtures?: boolean;
  } = {},
): {
  read: () => Promise<HulusportReadSummary>;
  state: HulusportReaderState;
  client: hulu.HuluClient;
} {
  const client = options.client ?? fakeHuluClient(api);
  const state = newHulusportReaderState();
  return {
    read: () =>
      readHulusportBoard(ctx, client, state, {
        matchBudget: options.matchBudget ?? 100,
        ...(options.prices === undefined ? {} : { prices: options.prices }),
        ...(options.fixtures === undefined ? {} : { fixtures: options.fixtures }),
      }),
    state,
    client,
  };
}
