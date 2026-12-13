import {
  eventListQueryAt,
  EventListFilter,
  FEED_RESOLVE_DECISION_KINDS,
  FEED_REVIEW_KINDS,
  FEED_REVIEW_STATUSES,
  competitionPolicyPermission,
  hasPermission,
  OWNER_REPORT_PERIODS,
  parseReviewPayload,
  ResolveReviewRequest,
  resolveReviewPermission,
  SportCodeSchema,
  SearchQuery,
  type StaffPermission,
} from '@vamos/contracts';
import {
  AGENT_SCOPES,
  businessDateOf,
  businessDaysBetween,
  businessDayWindow,
  businessWeekStartOf,
  formatOdds,
  isAgentWriteScope,
  isBusinessDate,
  type AgentScope,
  type ResolutionInput,
} from '@vamos/core';
import {
  DomainError,
  findTeams,
  getApiFootballPricing,
  getCompetitionPolicy,
  getDashboard,
  boardOddsSummary,
  getBoardPricing,
  getMeribetsEvents,
  getPissbettEvents,
  getReviewItem,
  getSource,
  listAgentBalances,
  listAgents,
  listCompetitionPolicies,
  listMoneyNotCredited,
  listSelectionLiabilities,
  recordKickoffConfirmation,
  retailDashboard,
  setApiFootballPricing,
  setCompetitionPolicy,
  setBoardPricing,
  setMeribetsEvents,
  setPissbettEvents,
  setSourceEnabled,
  staffResultEvent,
  writeAudit,
  type AgentPrincipal,
  type DbExecutor,
  type DbTransaction,
  type LiveMessage,
  listBoardLeagues,
  listBoardMatches,
  listBoardResults,
  type BoardMatchEvent,
  type BoardResultRow,
} from '@vamos/db';
import { adminUsers, cashierShops, competitions, events } from '@vamos/db/schema';
import {
  MIN_LEAD_MS,
  MIN_MATCH_DURATION_MS,
  MERIBETS_FRESHNESS_STEPS,
  MERIBETS_PRICES_MAX_AGE_FAR_MS,
  meribetsPricesMaxAgeMs,
  normalizeName,
  PISSBETT_FRESHNESS_STEPS,
  PISSBETT_PRICES_MAX_AGE_FAR_MS,
  pissbettPricesMaxAgeMs,
} from '@vamos/scraper';
import { asc, eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../../deps';
import { inTx, publishLiveWith } from '../admin/common';
import { assertScrapedMatchOver } from '../admin/scraped-result';
import {
  feedHealthView,
  mergeTeamsInTx,
  mergeView,
  openItemWithinTolerance,
  resolveReviewInTx,
  setTeamRatingsByHand,
  reviewDetailView,
  reviewListView,
  reviewView,
} from '../admin/feed';
import { ownerReport } from '../admin/reports';
import { serviceHealthView } from '../admin/service-health';
import { getEventByGameId, getEventById, listEvents, searchCatalog } from '../catalog/queries';
import { addisTime, etb, etbDeep, eventOut, marketOut } from './format';
import {
  agentKickoffCheck,
  agentOpenGuards,
  kickoffEvidenceView,
  kickoffStatuses,
} from './open-guards';

/**
 * The agent MCP's tools (owner, 1 Dec 2026). Every one only reads, except three writing tools,
 * each behind its own opt-in scope (with `admin`), acting as the admin who made the key:
 * `admin_feed_review_resolve` and `admin_feed_review_resolve_many` decide feed review items, each
 * decision behind its scope (owner, 2 Dec 2026: "fix issues through the MCP, in a safest way";
 * 4 Dec: "fix any issue inside the review queue ... approve odds"): feed_write names, teams and
 * items that move no money, trading_write price moves, kickoffs and odds approvals, results_write
 * results; `admin_betting_open` (trading_write; 3 Dec: "the MCP should be able to write or flip
 * switches on the admin dashboard") opens betting when the bulk open's checks and K2 pass;
 * `admin_switch_set` (settings_write) flips an allowlisted feed switch. A key sees the
 * tools of its scopes (core AGENT_SCOPES) and `about`. Money is birr as decimal strings,
 * odds decimals; no tool returns a player's name, phone, documents or codes, or an agent owner's
 * contact details.
 */

export interface ToolContext {
  deps: AppDeps;
  now: Date;
  principal: AgentPrincipal;
  /** For the writing tools' warnings (the MCP route passes the request's logger). */
  log?: Pick<FastifyBaseLogger, 'warn'>;
}

/** A tool's own refusal (bad arguments, nothing found): told to the model, not an outage. */
export class ToolError extends Error {}

export interface AgentTool {
  name: string;
  title: string;
  description: string;
  /** Null: every key sees it; a list: a key with any of them. */
  scope: AgentScope | readonly AgentScope[] | null;
  /** True for a tool that changes something (listed without readOnlyHint). */
  write?: boolean;
  input: z.ZodObject;
  run(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown>;
}

function tool<S extends z.ZodObject>(spec: {
  name: string;
  title: string;
  description: string;
  scope: AgentScope | readonly AgentScope[] | null;
  write?: boolean;
  input: S;
  run(ctx: ToolContext, args: z.infer<S>): Promise<unknown>;
}): AgentTool {
  return spec;
}

const Day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe('A date in Addis Ababa, YYYY-MM-DD');

const PeriodInput = {
  period: z
    .enum(['today', 'week', 'month'])
    .default('today')
    .describe('today; this week (Monday to today); this month (the 1st to today)'),
  from: Day.optional().describe('First day (Addis Ababa), with `to`; overrides `period`'),
  to: Day.optional().describe('Last day (Addis Ababa), with `from`'),
};

/** [start, end) of a period or of two dates (Addis Ababa days, both included, at most 366). */
function periodWindow(
  args: { period: 'today' | 'week' | 'month'; from?: string | undefined; to?: string | undefined },
  now: Date,
): { from: string; to: string; start: Date; end: Date } {
  let from: string;
  let to: string;
  if (args.from !== undefined || args.to !== undefined) {
    if (args.from === undefined || args.to === undefined) {
      throw new ToolError('Give both `from` and `to`, or neither.');
    }
    if (!isBusinessDate(args.from) || !isBusinessDate(args.to) || args.from > args.to) {
      throw new ToolError('`from` and `to` must be real dates, `from` not after `to`.');
    }
    if (businessDaysBetween(args.from, args.to) >= 366) {
      throw new ToolError('Choose at most 366 days.');
    }
    from = args.from;
    to = args.to;
  } else {
    to = businessDateOf(now);
    from =
      args.period === 'today'
        ? to
        : args.period === 'week'
          ? businessWeekStartOf(now)
          : `${to.slice(0, 8)}01`;
  }
  return { from, to, start: businessDayWindow(from).start, end: businessDayWindow(to).end };
}

const about = tool({
  name: 'about',
  title: 'About this server',
  description:
    "What this server is: the time now (UTC and Addis Ababa), the operating mode, this key's name and scopes, and the units used. Call it first if unsure of the date.",
  scope: null,
  input: z.object({}).strict(),
  run: async ({ deps, now, principal }) => ({
    server: principal.scopes.some(isAgentWriteScope)
      ? 'Nahubet live data (reads; writes only with confirm: true, as the admin who made this key)'
      : 'Nahubet live data (read only)',
    mode: deps.config.mode,
    now: now.toISOString(),
    nowAddis: addisTime(now),
    businessDate: businessDateOf(now),
    key: { name: principal.name, scopes: principal.scopes },
    units: {
      money: 'Ethiopian birr (ETB), decimal strings',
      odds: 'decimal odds',
      times: 'UTC ISO 8601; fields ending in Addis are Addis Ababa time (UTC+3)',
    },
  }),
});

const siteListMatches = tool({
  name: 'site_list_matches',
  title: 'Matches on nahubet.com',
  description:
    "The matches the player site lists, with the main market's odds: live now, today, upcoming (30 days) or the highlights. Pages with `cursor`.",
  scope: 'site',
  input: z
    .object({
      when: EventListFilter.default('today').describe('live, today, upcoming or highlights'),
      sport: SportCodeSchema.default('football'),
      competition: z.string().max(100).optional().describe('A competition slug, from a match'),
      day: Day.optional().describe('Only this Addis Ababa day (today to 30 days ahead)'),
      limit: z.number().int().min(1).max(100).default(30),
      cursor: z.string().max(200).optional().describe('nextCursor of the previous page'),
    })
    .strict(),
  run: async ({ deps, now }, args) => {
    const parsed = eventListQueryAt(now).safeParse({
      sport: args.sport,
      filter: args.when,
      limit: args.limit,
      ...(args.competition === undefined ? {} : { competition: args.competition }),
      ...(args.day === undefined ? {} : { day: args.day }),
      ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
    });
    if (!parsed.success) throw new ToolError('That list cannot be read (check day and cursor).');
    const list = await listEvents(deps.db, parsed.data, now, {
      factoryMarkets: deps.config.features.factoryMarkets,
    });
    return { matches: list.items.map(eventOut), nextCursor: list.nextCursor };
  },
});

const siteGetMatch = tool({
  name: 'site_get_match',
  title: 'One match and its markets',
  description:
    'One match by its id or its game id (the number shops type), with its open markets and odds.',
  scope: 'site',
  input: z
    .object({
      id: z.uuid().optional(),
      gameId: z
        .string()
        .regex(/^\d{1,10}$/)
        .optional(),
      marketType: z
        .string()
        .max(40)
        .optional()
        .describe('Only markets whose type contains this, e.g. 1x2, ou, btts, dc'),
      maxMarkets: z.number().int().min(1).max(400).default(80),
    })
    .strict(),
  run: async ({ deps, now }, args) => {
    if ((args.id === undefined) === (args.gameId === undefined)) {
      throw new ToolError('Give either `id` or `gameId`.');
    }
    const options = { factoryMarkets: deps.config.features.factoryMarkets };
    const match =
      args.id !== undefined
        ? await getEventById(deps.db, args.id, now, options)
        : await getEventByGameId(deps.db, args.gameId!, now, options);
    if (match === null) throw new ToolError('No such match.');
    const wanted = args.marketType?.toLowerCase();
    const markets = match.markets.filter(
      (market) => wanted === undefined || market.type.toLowerCase().includes(wanted),
    );
    return {
      match: { ...eventOut(match), htScore: match.htScore },
      markets: markets.slice(0, args.maxMarkets).map(marketOut),
      marketsShown: Math.min(markets.length, args.maxMarkets),
      marketsTotal: markets.length,
    };
  },
});

const siteSearch = tool({
  name: 'site_search',
  title: 'Search matches and competitions',
  description: "Finds teams, matches and competitions by name, as the player site's search does.",
  scope: 'site',
  input: z
    .object({
      q: z.string().describe('A team or competition name, 2 characters or more'),
      sport: SportCodeSchema.optional(),
    })
    .strict(),
  run: async ({ deps, now }, args) => {
    const parsed = SearchQuery.safeParse(args);
    if (!parsed.success) throw new ToolError('Search with 2 to 60 characters.');
    const found = await searchCatalog(deps.db, parsed.data, now, {
      factoryMarkets: deps.config.features.factoryMarkets,
    });
    return {
      competitions: found.competitions.map((c) => ({ slug: c.slug, name: c.name.en })),
      matches: found.events.map(eventOut),
    };
  },
});

async function agentRows(deps: AppDeps) {
  const [items, balances] = await Promise.all([listAgents(deps.db), listAgentBalances(deps.db)]);
  return items.map((agent) => ({
    agent,
    balance: agent.isHouse ? null : (balances.get(agent.id) ?? 0n),
  }));
}

const shopListAgents = tool({
  name: 'shop_list_agents',
  title: 'Agents and their shops',
  description:
    'Every agent (shop owner business): number, name, status, shops, cashiers and the top-up balance left. No owner contact details.',
  scope: 'shop',
  input: z.object({}).strict(),
  run: async ({ deps }) => {
    const rows = await agentRows(deps);
    const shops = await deps.db
      .select({
        id: cashierShops.id,
        agentId: cashierShops.agentId,
        code: cashierShops.code,
        name: cashierShops.name,
        active: cashierShops.active,
      })
      .from(cashierShops)
      .orderBy(asc(cashierShops.code));
    return {
      agents: rows.map(({ agent, balance }) => ({
        number: agent.number,
        name: agent.name,
        status: agent.status,
        hq: agent.isHouse,
        playerCash: agent.playerCashEnabled,
        commission: { kind: agent.commissionKind, percent: agent.commissionBps / 100 },
        balanceEtb: balance === null ? null : etb(balance),
        cashiers: agent.cashiers,
        shops: shops
          .filter((shop) => shop.agentId === agent.id)
          .map((shop) => ({ id: shop.id, code: shop.code, name: shop.name, active: shop.active })),
      })),
    };
  },
});

function dashboardOut(board: Awaited<ReturnType<typeof retailDashboard>>) {
  return {
    confirmed: {
      bets: board.confirmed.count,
      stakeEtb: etb(board.confirmed.stake),
      potentialWinEtb: etb(board.confirmed.potentialWin),
    },
    results: {
      won: board.results.won,
      winAmountEtb: etb(board.results.wonAmount),
      lost: board.results.lost,
      pending: board.results.pending,
      void: board.results.voided,
    },
    payouts: { tickets: board.payouts.count, amountEtb: etb(board.payouts.amount) },
    payable: { tickets: board.payable.count, amountEtb: etb(board.payable.amount) },
    cancellations: {
      tickets: board.cancellations.count,
      refundEtb: etb(board.cancellations.amount),
    },
    cash: {
      deposits: board.cash.deposits,
      depositsEtb: etb(board.cash.depositAmount),
      withdrawals: board.cash.withdrawals,
      withdrawalsEtb: etb(board.cash.withdrawalAmount),
      netEtb: etb(board.cash.depositAmount - board.cash.withdrawalAmount),
    },
    totals: {
      inEtb: etb(board.totals.in),
      outEtb: etb(board.totals.out),
      netEtb: etb(board.totals.net),
    },
  };
}

const shopDashboard = tool({
  name: 'shop_dashboard',
  title: 'Shop sales dashboard',
  description:
    "The shop app's sales dashboard for a period: confirmed bets and potential win, results, payouts, payable tickets, cancellations, cash at the desk and the net. One agent (by number), one of its shops, or every agent.",
  scope: 'shop',
  input: z
    .object({
      agentNumber: z.number().int().min(1).optional().describe('Omit for every agent'),
      shopId: z.uuid().optional().describe('One shop of that agent'),
      ...PeriodInput,
    })
    .strict(),
  run: async ({ deps, now }, args) => {
    const window = periodWindow(args, now);
    const rows = await agentRows(deps);
    if (args.shopId !== undefined && args.agentNumber === undefined) {
      throw new ToolError('Give the agentNumber of the shop too.');
    }
    const chosen =
      args.agentNumber === undefined
        ? rows
        : rows.filter((row) => row.agent.number === args.agentNumber);
    if (chosen.length === 0) throw new ToolError('No agent has that number.');
    if (args.shopId !== undefined) {
      const [shop] = await deps.db
        .select({ agentId: cashierShops.agentId })
        .from(cashierShops)
        .where(eq(cashierShops.id, args.shopId));
      if (shop === undefined || shop.agentId !== chosen[0]!.agent.id) {
        throw new ToolError("That shop is not one of this agent's.");
      }
    }
    const boards = [];
    for (const { agent, balance } of chosen) {
      const board = await retailDashboard(deps.db, {
        agentId: agent.id,
        shopId: args.shopId ?? null,
        start: window.start,
        end: window.end,
      });
      boards.push({
        agent: { number: agent.number, name: agent.name, hq: agent.isHouse },
        balanceEtb: balance === null ? null : etb(balance),
        ...dashboardOut(board),
      });
    }
    return { from: window.from, to: window.to, agents: boards };
  },
});

const adminDashboard = tool({
  name: 'admin_dashboard',
  title: 'Back office dashboard',
  description:
    "The back office dashboard for a period: bets placed, turnover, settlements, payouts, tax and GGR; jackpots; the open bets' liability now; deposits, withdrawals and those waiting; players registered and active.",
  scope: 'admin',
  input: z.object(PeriodInput).strict(),
  run: async ({ deps, now }, args) => {
    const window = periodWindow(args, now);
    const dashboard = await getDashboard(deps.db, { from: window.start, to: window.end });
    return {
      ...(etbDeep(JSON.parse(JSON.stringify(dashboard, bigintText))) as Record<string, unknown>),
      from: window.from,
      to: window.to,
    };
  },
});

const adminOwnerReport = tool({
  name: 'admin_owner_report',
  title: 'Owner report (from the ledger)',
  description:
    'The owner report of a day, week, month or year, computed from the ledger with its five checks (the same as Back office → Reports): online and shop figures, GGR, tax, deposits and withdrawals by provider, balances.',
  scope: 'admin',
  input: z
    .object({
      period: z.enum(OWNER_REPORT_PERIODS).default('day'),
      date: Day.optional().describe('A day inside the period; default today'),
    })
    .strict(),
  run: async ({ deps }, args) => {
    if (args.date !== undefined && !isBusinessDate(args.date)) throw new ToolError('No such date.');
    const report = await ownerReport(deps, {
      period: args.period,
      ...(args.date === undefined ? {} : { date: args.date }),
    });
    return {
      period: report.period,
      firstDay: report.firstDay,
      lastDay: report.lastDay,
      open: report.open,
      asOf: report.asOf,
      figures: etbDeep(report.figures),
      checks: report.checks,
      days: report.days,
      balances: report.balances.map((b) => ({
        key: b.key,
        openingEtb: etb(b.opening),
        closingEtb: etb(b.closing),
      })),
    };
  },
});

const adminServiceHealth = tool({
  name: 'admin_service_health',
  title: 'Service health',
  description:
    'Every service Nahubet calls (payments, SMS gateway, boards mr-p and mr-r, API-Football and others): up, down since when, off or unknown, with its last error.',
  scope: 'admin',
  input: z.object({}).strict(),
  run: async ({ deps }) => serviceHealthView(deps),
});

const adminFeedHealth = tool({
  name: 'admin_feed_health',
  title: 'Feed health',
  description:
    'The feed: each source (on or off, last success, failures, state), the odds API credits left, the review queue by kind, and the competitions open.',
  scope: 'admin',
  input: z.object({}).strict(),
  run: async ({ deps }) => feedHealthView(deps),
});

/**
 * The boards as the agent names them (owner, 11 Dec 2026: "the agent key should have the capability
 * of reading mr-z1 and mr-p"; mr-z1 was replaced by mr-r): what the scraper last read from each, from the database. The API never
 * calls a board proxy itself (CLAUDE.md, the rule for scraped feeds; nothing may make mr-r read
 * meribets more), so these are as fresh as the scraper's last read, and say when that was.
 */
const BoardInput = z.enum(['mr-p', 'mr-r']).describe('The board: mr-p or mr-r');
const BOARDS = {
  'mr-p': {
    board: 'pissbett',
    service: 'mrp',
    steps: PISSBETT_FRESHNESS_STEPS,
    farMs: PISSBETT_PRICES_MAX_AGE_FAR_MS,
    maxAgeMs: pissbettPricesMaxAgeMs,
    events: getPissbettEvents,
  },
  'mr-r': {
    board: 'meribets',
    service: 'mrr',
    steps: MERIBETS_FRESHNESS_STEPS,
    farMs: MERIBETS_PRICES_MAX_AGE_FAR_MS,
    maxAgeMs: meribetsPricesMaxAgeMs,
    events: getMeribetsEvents,
  },
} as const;

/** A board's switches, how the scraper reaches it (Service health) and its counts. */
async function boardState(deps: AppDeps, name: keyof typeof BOARDS, now: Date) {
  const spec = BOARDS[name];
  const [pricing, events, summary, health] = await Promise.all([
    getBoardPricing(deps.db, spec.board),
    spec.events(deps.db),
    boardOddsSummary(deps.db, {
      now,
      maxAgeMs: spec.farMs,
      steps: spec.steps,
      limit: 1,
      board: spec.board,
    }),
    serviceHealthView(deps),
  ]);
  const service = health.services.find((s) => s.service === spec.service);
  return {
    board: name,
    pricesForOurMatches: pricing.enabled ? 'on' : 'off',
    ownMatches: events.enabled ? `on, up to ${events.horizonDays} days ahead` : 'off',
    service:
      service === undefined
        ? 'not reported yet'
        : { status: service.status, since: service.since, lastError: service.lastError },
    lastReadAt: summary.lastReadAt?.toISOString() ?? null,
    newestPricesAt: summary.newestPricesAt?.toISOString() ?? null,
    upcoming: summary.upcoming,
    linkedToOurMatches: summary.linked,
    linkedWithFreshPrices: summary.fresh,
  };
}

const boardEventOut = (e: BoardMatchEvent | null) =>
  e === null
    ? null
    : {
        id: e.eventId,
        gameId: e.gameId,
        status: e.status,
        bettingOpen: e.bettingOpen,
        openMarkets: e.openMarkets,
      };

const adminBoardMatches = tool({
  name: 'admin_board_matches',
  title: 'A board: its matches and prices',
  description:
    "What the scraper last read from a board (mr-p or mr-r), as fresh as its last read (every few minutes; readAt and pricesAt say when): the board's switches, its state in Service health and its counts, then its upcoming matches, soonest first, each with the board's own prices (decimal odds, the board's margin included), whether they are fresh enough to use, and what the match is at Nahubet: ourMatch (one of our matches the board prices) or listedAs (a board-only match on the site, in a league we do not list), or neither (filter unlinked: an unknown team name, or a league we list without that match). Filter with q (league or team), day (Addis Ababa) and filter; markets main (1X2) or all. Pages with offset.",
  scope: 'admin',
  input: z
    .object({
      board: BoardInput,
      filter: z.enum(['all', 'linked', 'listed', 'unlinked']).default('all'),
      q: z.string().trim().min(2).max(60).optional().describe('Part of a league or team name'),
      day: Day.optional(),
      markets: z.enum(['main', 'all']).default('main'),
      limit: z.number().int().min(1).max(100).default(30),
      offset: z.number().int().min(0).max(100_000).default(0),
    })
    .strict(),
  run: async ({ deps, now }, args) => {
    const spec = BOARDS[args.board];
    if (args.day !== undefined && !isBusinessDate(args.day)) {
      throw new ToolError('`day` must be a real date.');
    }
    const window = args.day === undefined ? null : businessDayWindow(args.day);
    const [state, page] = await Promise.all([
      boardState(deps, args.board, now),
      listBoardMatches(deps.db, {
        board: spec.board,
        now,
        filter: args.filter,
        ...(args.q === undefined ? {} : { q: args.q }),
        ...(window === null ? {} : { from: window.start, to: window.end }),
        limit: args.limit,
        offset: args.offset,
      }),
    ]);
    const next = args.offset + page.rows.length;
    return {
      ...state,
      total: page.total,
      nextOffset: next < page.total ? next : null,
      matches: page.rows.map((row) => {
        const maxAge = spec.maxAgeMs(row.kickoff, now);
        const shown =
          args.markets === 'all' ? row.markets : row.markets.filter((m) => m.type === '1x2');
        return {
          ref: row.ref,
          league: row.competition,
          home: row.home,
          away: row.away,
          kickoff: row.kickoff.toISOString(),
          kickoffAddis: addisTime(row.kickoff),
          fresh:
            now.getTime() - row.pricesAt.getTime() <= maxAge &&
            now.getTime() - row.observedAt.getTime() <= maxAge,
          pricesAt: row.pricesAt.toISOString(),
          readAt: row.observedAt.toISOString(),
          teamsKnown: row.teamsResolved,
          ourMatch: boardEventOut(row.linked),
          listedAs: boardEventOut(row.listed),
          markets: shown.map((m) => ({
            type: m.type,
            line: m.line,
            odds: Object.fromEntries(m.prices.map((p) => [p.code, formatOdds(p.priceMilli)])),
          })),
          ...(args.markets === 'all' ? {} : { otherMarkets: row.markets.length - shown.length }),
        };
      }),
    };
  },
});

const adminBoardLeagues = tool({
  name: 'admin_board_leagues',
  title: 'A board: its leagues',
  description:
    "Every league of a board's upcoming matches (mr-p or mr-r), as the scraper last read it, the most matches first: how many matches, how many are linked to our own matches (the league is one of ours: the board then prices them), how many are listed on the site as board-only matches and how many of those are open for betting, and the next kickoff. A league with matches but none linked or listed is one Nahubet does not offer yet. Filter with q (part of the league's name).",
  scope: 'admin',
  input: z
    .object({
      board: BoardInput,
      q: z.string().trim().min(2).max(60).optional(),
      limit: z.number().int().min(1).max(500).default(100),
    })
    .strict(),
  run: async ({ deps, now }, args) => {
    const [state, leagues] = await Promise.all([
      boardState(deps, args.board, now),
      listBoardLeagues(deps.db, {
        board: BOARDS[args.board].board,
        now,
        ...(args.q === undefined ? {} : { q: args.q }),
        limit: args.limit,
      }),
    ]);
    return {
      ...state,
      leaguesTotal: leagues.total,
      leagues: leagues.rows.map((row) => ({
        league: row.competition,
        matches: row.matches,
        linkedToOurMatches: row.linked,
        listedOnSite: row.listed,
        bettingOpen: row.bettingOpen,
        nextKickoff: row.nextKickoff.toISOString(),
      })),
    };
  },
});

const adminBoardResults = tool({
  name: 'admin_board_results',
  title: 'A board: results of its own matches',
  description:
    "The board-only matches of a board (mr-p or mr-r) that kicked off in the last `hours`, the latest first: our result once applied (90 minutes, half time), and the finished score the results task saw (apiFootball; its source is api-football, or the board's own name when only that board has the match; a score settles once it has stood; appliedAt is then set). state: resulted, confirming (a finished score not yet standing long enough), waiting (no finished score yet), or the match's status (cancelled, postponed). A match still waiting long after the whistle needs a person (Back office, Feed).",
  scope: 'admin',
  input: z
    .object({
      board: BoardInput,
      hours: z.number().int().min(1).max(72).default(24),
      limit: z.number().int().min(1).max(200).default(50),
    })
    .strict(),
  run: async ({ deps, now }, args) => {
    const rows = await listBoardResults(deps.db, {
      board: BOARDS[args.board].board,
      now,
      withinMs: args.hours * 3_600_000,
      limit: args.limit,
    });
    const stateOf = (row: BoardResultRow): string =>
      row.resultedAt !== null
        ? 'resulted'
        : row.status !== 'scheduled' && row.status !== 'live'
          ? row.status
          : row.apiFootball !== null && row.apiFootball.appliedAt === null
            ? 'confirming'
            : 'waiting';
    const out = rows.map((row) => ({
      id: row.eventId,
      gameId: row.gameId,
      league: row.competition,
      home: row.home,
      away: row.away,
      kickoff: row.kickoff.toISOString(),
      kickoffAddis: addisTime(row.kickoff),
      state: stateOf(row),
      score: row.score,
      resultedAt: row.resultedAt?.toISOString() ?? null,
      apiFootball:
        row.apiFootball === null
          ? null
          : {
              source: row.apiFootball.fixtureId === 0 ? args.board : 'api-football',
              fixtureId: row.apiFootball.fixtureId,
              status: row.apiFootball.status,
              score: { home: row.apiFootball.home, away: row.apiFootball.away },
              halfTime:
                row.apiFootball.htHome === null || row.apiFootball.htAway === null
                  ? null
                  : { home: row.apiFootball.htHome, away: row.apiFootball.htAway },
              firstSeenAt: row.apiFootball.firstSeenAt.toISOString(),
              appliedAt: row.apiFootball.appliedAt?.toISOString() ?? null,
            },
    }));
    const count = (state: string) => out.filter((r) => r.state === state).length;
    return {
      board: args.board,
      hours: args.hours,
      matches: out.length,
      resulted: count('resulted'),
      confirming: count('confirming'),
      waiting: count('waiting'),
      results: out,
    };
  },
});

const adminKickoffEvidence = tool({
  name: 'admin_kickoff_evidence',
  title: 'Kickoff evidence',
  description:
    "Why a scraped match's kickoff is or is not confirmed (rule K2, which opening betting needs): per event (an odds_approval item's payload has its eventId) the verdict and its reasons, the statements counted, every source's sighting of the pairing (listed or not, the source on or off, its latest ok run) and each named source's freshness (healthy, known, not stale). allSources lists the freshness of every source that is on. Up to 50 events.",
  scope: 'admin',
  input: z
    .object({
      eventIds: z.array(z.uuid()).min(1).max(50),
      allSources: z.boolean().default(false),
    })
    .strict(),
  run: async ({ deps, now }, args) =>
    kickoffEvidenceView(deps.db, args.eventIds, now, args.allSources),
});

const adminLiabilities = tool({
  name: 'admin_liabilities',
  title: 'Largest liabilities',
  description:
    'The selections with the most at stake now: open bets on each, their stakes and the potential payout if it wins (singles apart).',
  scope: 'admin',
  input: z
    .object({
      minLiabilityEtb: z.number().min(0).max(100_000_000).optional(),
      limit: z.number().int().min(1).max(100).default(20),
    })
    .strict(),
  run: async ({ deps }, args) => {
    const items = await listSelectionLiabilities(deps.db, {
      limit: args.limit,
      ...(args.minLiabilityEtb === undefined
        ? {}
        : { minLiability: BigInt(Math.round(args.minLiabilityEtb * 100)) }),
    });
    return {
      selections: items.map((item) => ({
        match: `${item.homeTeam.en} v ${item.awayTeam.en}`,
        competition: item.competition.en,
        gameId: item.gameId,
        kickoff: item.startTime.toISOString(),
        kickoffAddis: addisTime(item.startTime),
        matchStatus: item.eventStatus,
        market: item.marketKey,
        marketStatus: item.marketStatus,
        pick: item.code,
        odds: formatOdds(item.oddsMilli),
        bets: item.bets,
        stakeEtb: etb(item.stake),
        liabilityEtb: etb(item.liability),
        singlesStakeEtb: etb(item.singlesStake),
        singlesLiabilityEtb: etb(item.singlesLiability),
      })),
    };
  },
});

const adminMoneyWaiting = tool({
  name: 'admin_money_waiting',
  title: 'Money waiting',
  description:
    'Money that needs staff: payments that arrived but are not credited, players\' open "my deposit did not arrive" claims, and withdrawals open, awaiting review or flagged. Counts and amounts only.',
  scope: 'admin',
  input: z.object({}).strict(),
  run: async ({ deps, now }) => {
    const today = businessDayWindow(businessDateOf(now));
    const [money, dashboard] = await Promise.all([
      listMoneyNotCredited(deps.db),
      getDashboard(deps.db, { from: today.start, to: today.end }),
    ]);
    return {
      notCredited: {
        payments: money.waiting.count,
        amountEtb: etb(money.waiting.amount),
        oldestAt: money.waiting.oldestAt?.toISOString() ?? null,
      },
      openClaims: money.claims.length,
      withdrawals: {
        open: dashboard.payments.openWithdrawals.count,
        openEtb: etb(dashboard.payments.openWithdrawals.amount),
        awaitingReview: dashboard.payments.awaitingReview,
        flagged: dashboard.payments.flaggedWithdrawals,
      },
      flaggedDeposits: dashboard.payments.flaggedDeposits,
    };
  },
});

/** A refusal the API would answer with a 4xx (closed item, bad cursor, name taken): told to the model. */
async function refusalsAsToolErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof DomainError && error.status >= 400 && error.status < 500) {
      throw new ToolError(`${error.message} (${error.code})`);
    }
    throw error;
  }
}

const ReviewKind = z.enum(FEED_REVIEW_KINDS);
const ReviewStatus = z.enum(FEED_REVIEW_STATUSES);

const adminFeedReview = tool({
  name: 'admin_feed_review',
  title: 'Feed review queue',
  description:
    'The items of Back office → Feed → Review queue, newest first, with every field: kind, severity, title, subject, the match, team, competition or source it is about, what it proposes and the evidence (observations, scores, prices, exposure), its status and how and by whom it was decided. Filter by kinds and statuses (open only unless asked); page on with nextCursor.',
  scope: 'admin',
  input: z
    .object({
      kind: z.array(ReviewKind).max(FEED_REVIEW_KINDS.length).optional(),
      status: z.array(ReviewStatus).max(FEED_REVIEW_STATUSES.length).optional(),
      limit: z.number().int().min(1).max(100).default(20),
      cursor: z.string().min(1).max(500).optional(),
    })
    .strict(),
  run: async ({ deps }, args) =>
    refusalsAsToolErrors(() =>
      reviewListView(deps, {
        status: args.status ?? ['open'],
        ...(args.kind === undefined ? {} : { kind: args.kind }),
        limit: args.limit,
        ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
      }),
    ),
});

const adminFeedReviewItem = tool({
  name: 'admin_feed_review_item',
  title: 'Feed review item',
  description:
    'One review queue item by its id, with every field and, for an odds item, the bookmaker consensus its prices were compared with.',
  scope: 'admin',
  input: z.object({ id: z.uuid() }).strict(),
  run: async ({ deps }, { id }) => {
    const detail = await reviewDetailView(deps, id);
    if (detail === null) throw new ToolError('No review item has that id.');
    return detail;
  },
});

/**
 * The review decisions an agent key may take, each behind its scope (decisionScope; owner, 2 and
 * 4 Dec 2026: "fix any issue inside the review queue ... approve odds"). Opening betting goes
 * through admin_betting_open, which adds the automatic opening's kickoff rules.
 */
export const AGENT_REVIEW_DECISIONS = [
  'dismiss',
  'map_alias',
  'add_team',
  'apply_reprice',
  'apply_kickoff',
  'apply_result',
] as const;
type AgentReviewDecision = (typeof AGENT_REVIEW_DECISIONS)[number];
/** The scopes whose keys see the review decision tools. */
const REVIEW_WRITE_SCOPES: readonly AgentScope[] = ['feed_write', 'trading_write', 'results_write'];
/** The kinds a `feed_write` key may dismiss: none moves money, a price, a result or a kickoff. */
export const AGENT_DISMISS_KINDS: readonly string[] = [
  'unknown_team',
  'unknown_competition',
  'fixture_conflict',
  'fixture_missing',
  'ratings_uncalibrated',
  'source_broken',
  'source_stale',
];
/** The kinds a `results_write` key may dismiss. */
const RESULT_DISMISS_KINDS: readonly string[] = [
  'result_ready',
  'result_unverified',
  'result_conflict',
  'result_correction',
  'result_overdue',
  'score_basis_unknown',
  'cancellation_proposed',
];
/** The decisions that change a price, a kickoff or a result: the agent names its evidence. */
const EVIDENCE_DECISIONS: readonly AgentReviewDecision[] = [
  'apply_reprice',
  'apply_kickoff',
  'apply_result',
];
/** Writes per key per hour, shared by every writing tool (owner, 4 Dec 2026: fix the whole queue). */
export const AGENT_WRITES_PER_HOUR = 300;
const HOUR_MS = 3_600_000;
const writesByKey = new Map<string, number[]>();

/**
 * Takes `count` of the key's writes for this hour, all or none; false when the hour's are used
 * up. Every writing tool shares them.
 */
export function takeAgentWrite(keyId: string, nowMs: number, count = 1): boolean {
  const recent = (writesByKey.get(keyId) ?? []).filter((at) => nowMs - at < HOUR_MS);
  if (recent.length + count > AGENT_WRITES_PER_HOUR) {
    writesByKey.set(keyId, recent);
    return false;
  }
  for (let i = 0; i < count; i += 1) recent.push(nowMs);
  writesByKey.set(keyId, recent);
  return true;
}

/** The writes the key has left this hour. */
function agentWritesLeft(keyId: string, nowMs: number): number {
  const recent = (writesByKey.get(keyId) ?? []).filter((at) => nowMs - at < HOUR_MS);
  return Math.max(0, AGENT_WRITES_PER_HOUR - recent.length);
}

/**
 * The role of the admin who made the key when that admin may act now (not disabled, not locked)
 * and holds every one of `permissions`; null otherwise. A writing key acts as that admin.
 */
async function actingAdminRole(
  deps: AppDeps,
  principal: AgentPrincipal,
  now: Date,
  permissions: readonly StaffPermission[],
): Promise<string | null> {
  const [admin] = await deps.db
    .select({
      role: adminUsers.role,
      disabledAt: adminUsers.disabledAt,
      lockedUntil: adminUsers.lockedUntil,
    })
    .from(adminUsers)
    .where(eq(adminUsers.id, principal.createdBy))
    .limit(1);
  const active =
    admin !== undefined &&
    admin.disabledAt === null &&
    (admin.lockedUntil === null || admin.lockedUntil.getTime() <= now.getTime());
  if (!active || !permissions.every((p) => hasPermission(admin.role, p))) return null;
  return admin.role;
}

const Text = z.string().max(2000);

const AgentDecisionFields = {
  id: z.uuid(),
  decision: z.enum(AGENT_REVIEW_DECISIONS),
  note: Text.optional().describe('dismiss: why'),
  evidence: z
    .string()
    .trim()
    .min(10)
    .max(500)
    .optional()
    .describe(
      'apply_reprice, apply_kickoff, apply_result: the sources you checked and what they say',
    ),
  kickoff: z.iso
    .datetime({ offset: true })
    .optional()
    .describe(
      'apply_kickoff: the kickoff to take (ISO), any time a source of ours gives for the match (admin_kickoff_evidence lists them); default the earliest proposed',
    ),
  targetId: z.string().max(200).optional(),
  sourceId: z.string().max(200).optional(),
  name: z
    .object({ en: z.string().max(200), am: z.string().max(200).optional() })
    .strict()
    .optional(),
  shortName: z.string().max(200).optional(),
  countryCode: z.string().max(20).optional(),
  force: z
    .boolean()
    .optional()
    .describe(
      'add_team: create it although the refusal named a similar team, only once you checked it is another club',
    ),
};
const AgentDecision = z.object(AgentDecisionFields).strict();
type AgentDecision = z.infer<typeof AgentDecision>;

/** The scope a decision on an item needs, or why no agent may take it. */
function decisionScope(
  decision: AgentReviewDecision,
  item: { kind: string; payload: unknown },
): { scope: AgentScope; evidence?: true } | { refused: string } {
  switch (decision) {
    case 'map_alias':
    case 'add_team':
      return { scope: 'feed_write' };
    case 'apply_reprice':
    case 'apply_kickoff':
      return { scope: 'trading_write' };
    case 'apply_result':
      return { scope: 'results_write' };
    case 'dismiss': {
      if (AGENT_DISMISS_KINDS.includes(item.kind)) return { scope: 'feed_write' };
      if (item.kind === 'odds_approval') return { scope: 'trading_write' };
      if (RESULT_DISMISS_KINDS.includes(item.kind)) return { scope: 'results_write' };
      if (item.kind === 'kickoff_change') {
        const payload = parseReviewPayload('kickoff_change', item.payload);
        if (
          payload !== null &&
          Date.parse(payload.proposedKickoff) > Date.parse(payload.currentKickoff)
        ) {
          return { scope: 'trading_write' };
        }
        // Keeping our later kickoff against a source's earlier one: only with the reliable
        // sources that confirm ours named in evidence (owner, 4 Dec 2026: any queue issue).
        return { scope: 'trading_write', evidence: true };
      }
      return {
        refused: `A ${item.kind} item is decided by a person in the back office, not through the MCP.`,
      };
    }
  }
}

type DecisionPlan = { id: string; kind: string; title: string; decision: AgentReviewDecision };

/**
 * Checks one decision as the key may take it (scope, kind, state, the admin's role now) and, when
 * `write`, takes it through resolveReviewInTx (the back office's own checks), as that admin and
 * named with the key and its evidence. Throws ToolError to refuse.
 */
async function decideReviewItem(
  { deps, now, principal }: ToolContext,
  args: AgentDecision,
  write: boolean,
): Promise<{ plan: DecisionPlan; item?: ReturnType<typeof reviewView> }> {
  const fields =
    args.decision === 'dismiss'
      ? { decision: args.decision, note: args.note }
      : args.decision === 'map_alias'
        ? { decision: args.decision, targetId: args.targetId, sourceId: args.sourceId }
        : args.decision === 'add_team'
          ? {
              decision: args.decision,
              name: args.name,
              shortName: args.shortName,
              countryCode: args.countryCode,
              sourceId: args.sourceId,
              force: args.force,
            }
          : args.decision === 'apply_kickoff'
            ? { decision: args.decision, kickoff: args.kickoff }
            : { decision: args.decision };
  const parsed = ResolveReviewRequest.safeParse(
    Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)),
  );
  if (!parsed.success) {
    const why = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || 'decision'}: ${i.message}`)
      .join('; ');
    throw new ToolError(`The ${args.decision} decision is incomplete: ${why}`);
  }
  const request = parsed.data;
  if (EVIDENCE_DECISIONS.includes(args.decision) && args.evidence === undefined) {
    throw new ToolError(
      `Name the sources you checked in evidence (for example "API-Football fixture 1234: FT 2-1; BBC Sport: 2-1") to take ${args.decision}.`,
    );
  }

  const detail = await reviewDetailView(deps, args.id);
  if (detail === null) throw new ToolError('No review item has that id.');
  const { item } = detail;
  if (item.status !== 'open') throw new ToolError(`The item is already ${item.status}.`);
  const kinds: readonly string[] = FEED_RESOLVE_DECISION_KINDS[request.decision];
  if (!kinds.includes(item.kind)) {
    throw new ToolError(`A ${item.kind} item does not take the decision ${request.decision}.`);
  }
  const needed = decisionScope(args.decision, item);
  if ('refused' in needed) throw new ToolError(needed.refused);
  if (needed.evidence === true && args.evidence === undefined) {
    throw new ToolError(
      'Dismissing a kickoff change that reports an earlier kickoff keeps our later start: name in evidence the reliable sources that confirm our start (for example "API-Football fixture 1234: 15:30 UTC; club site: 15:30 UTC").',
    );
  }
  if (!principal.scopes.includes(needed.scope)) {
    throw new ToolError(
      `${args.decision} on a ${item.kind} item needs the ${needed.scope} scope, which this key does not have.`,
    );
  }

  // The key acts as the admin who made it, with that admin's role and state now.
  const role = await actingAdminRole(deps, principal, now, [
    'trading.status',
    resolveReviewPermission(request),
  ]);
  if (role === null) {
    throw new ToolError(
      'The admin who made this key may not take this decision now (role, disabled or locked).',
    );
  }

  const plan = { id: item.id, kind: item.kind, title: item.title, decision: args.decision };
  if (!write) return { plan };
  const outcome = await refusalsAsToolErrors(() =>
    resolveReviewInTx(deps, {
      id: item.id,
      input: request,
      actor: { adminId: principal.createdBy, ip: null },
      now,
      agent: {
        keyId: principal.keyId,
        name: principal.name,
        ...(args.evidence === undefined ? {} : { evidence: args.evidence }),
      },
    }),
  );
  return { plan, item: reviewView(outcome.item) };
}

const REVIEW_DECISIONS_TEXT =
  "Each decision needs its scope: feed_write maps an unknown team or competition to an existing one (map_alias: targetId; sourceId to map it for that source only), adds an unknown team as a new club (add_team: name.en, optional name.am, shortName, optional countryCode; refused as team_similar when a catalogue team has a similar name: map to it, or force: true once you checked it is another club) and dismisses, with a note, an item that moves no money (unknown team or competition, fixture conflict or missing, ratings uncalibrated, source broken or stale); trading_write approves a held price move (apply_reprice on a re-price odds_approval item), takes a source's new kickoff (apply_kickoff on a kickoff_change item: the earliest proposed, or kickoff, any time a source of ours gives for the match; it also records the admin's confirmation of that start, K2's C3, so betting is not closed again on what the sources said before) and dismisses an odds approval or a kickoff change (one that reports an earlier kickoff only with evidence that ours is right); results_write applies the score a result_ready or result_unverified item carries (apply_result; the scraper checks it again before settling) and dismisses result, score basis, overdue, correction and cancellation items. apply_reprice, apply_kickoff and apply_result need evidence: the reliable sources you checked (API-Football, the competition's official site, major sports media) and what they say. Opening betting is admin_betting_open. The key acts as the admin who made it (that admin's role must allow the decision, now). Without confirm: true nothing is written: every check runs and the answer says what would be decided. Each decision is audited with this key's name and its evidence.";

const adminFeedReviewResolve = tool({
  name: 'admin_feed_review_resolve',
  title: 'Decide a feed review item',
  description: `Decides one open feed review item. ${REVIEW_DECISIONS_TEXT} Counts as one of ${AGENT_WRITES_PER_HOUR} writes an hour.`,
  scope: REVIEW_WRITE_SCOPES,
  write: true,
  input: z.object({ ...AgentDecisionFields, confirm: z.boolean().default(false) }).strict(),
  run: async (ctx, args) => {
    const { confirm, ...decision } = args;
    const checked = await decideReviewItem(ctx, decision, false);
    if (!confirm) {
      return {
        dryRun: true,
        wouldDecide: checked.plan,
        note: 'Nothing was written: send confirm: true.',
      };
    }
    if (!takeAgentWrite(ctx.principal.keyId, ctx.now.getTime())) {
      throw new ToolError(`At most ${AGENT_WRITES_PER_HOUR} writes an hour: try again later.`);
    }
    const done = await decideReviewItem(ctx, decision, true);
    return { dryRun: false, decided: done.plan, item: done.item };
  },
});

/** Most decisions one admin_feed_review_resolve_many call takes. */
export const AGENT_DECISIONS_MAX = 50;

const adminFeedReviewResolveMany = tool({
  name: 'admin_feed_review_resolve_many',
  title: 'Decide several feed review items',
  description: `Decides up to ${AGENT_DECISIONS_MAX} open feed review items in one call, each exactly as admin_feed_review_resolve would, each on its own (one refusal does not stop the others), answered in request order. ${REVIEW_DECISIONS_TEXT} Each decision counts as one of ${AGENT_WRITES_PER_HOUR} writes an hour.`,
  scope: REVIEW_WRITE_SCOPES,
  write: true,
  input: z
    .object({
      items: z.array(AgentDecision).min(1).max(AGENT_DECISIONS_MAX),
      confirm: z.boolean().default(false),
    })
    .strict(),
  run: async (ctx, { items, confirm }) => {
    const ids = items.map((i) => i.id);
    if (new Set(ids).size !== ids.length) throw new ToolError('Each item may appear only once.');
    if (confirm && !takeAgentWrite(ctx.principal.keyId, ctx.now.getTime(), items.length)) {
      throw new ToolError(
        `At most ${AGENT_WRITES_PER_HOUR} writes an hour: ${agentWritesLeft(ctx.principal.keyId, ctx.now.getTime())} left, ${items.length} asked.`,
      );
    }
    const results = [];
    for (const decision of items) {
      try {
        const checked = await decideReviewItem(ctx, decision, false);
        if (!confirm) {
          results.push({ id: decision.id, ok: true, wouldDecide: checked.plan });
          continue;
        }
        const done = await decideReviewItem(ctx, decision, true);
        results.push({ id: decision.id, ok: true, decided: done.plan, status: done.item?.status });
      } catch (error) {
        if (!(error instanceof ToolError)) throw error;
        results.push({ id: decision.id, ok: false, refused: error.message });
      }
    }
    const passed = results.filter((r) => r.ok).length;
    return confirm
      ? { dryRun: false, decided: passed, refused: results.length - passed, results }
      : {
          dryRun: true,
          wouldDecide: passed,
          wouldRefuse: results.length - passed,
          results,
          note: 'Nothing was written: send confirm: true.',
        };
  },
});

const adminFeedCompetitions = tool({
  name: 'admin_feed_competitions',
  title: 'Competitions and their feed switches',
  description:
    'Football competitions with their feed policy: enabled (fixtures come in), autoOpen (betting opens by itself once the kickoff is confirmed), autoResults, extraTime, pricingSource, and whether the policy is configured at all. Filter with q (part of the name or slug). The ids are what admin_switch_set takes.',
  scope: 'admin',
  input: z
    .object({
      q: z.string().trim().max(60).optional(),
      limit: z.number().int().min(1).max(200).default(50),
    })
    .strict(),
  run: async ({ deps }, { q, limit }) => {
    const rows = await listCompetitionPolicies(deps.db, { sportId: 'football' });
    const needle = q?.toLowerCase();
    const matches = rows.filter(
      (row) =>
        needle === undefined ||
        row.slug.toLowerCase().includes(needle) ||
        Object.values(row.name as Record<string, unknown>).some(
          (name) => typeof name === 'string' && name.toLowerCase().includes(needle),
        ),
    );
    return {
      total: matches.length,
      competitions: matches.slice(0, limit).map((row) => ({
        id: row.competitionId,
        slug: row.slug,
        name: row.name,
        configured: row.configured,
        enabled: row.enabled,
        autoOpen: row.autoOpen,
        autoResults: row.autoResults,
        extraTime: row.extraTime,
        pricingSource: row.pricingSource,
      })),
    };
  },
});

/** Most items one admin_betting_open call takes. */
export const AGENT_OPEN_MAX = 50;

const adminBettingOpen = tool({
  name: 'admin_betting_open',
  title: 'Open betting on matches waiting in Odds approval',
  description: `Opens betting on open odds_approval review items (matches waiting for a trader), as the admin who made this key (that admin's role must allow trading.status). Each item passes exactly the back office's bulk open (every 1X2 price within 3% of the bookmakers' no-vig consensus after our margin, ratings or market calibration, kickoff far enough away, betting still closed) and the automatic opening's kickoff rules: kickoff confirmed (K2), no open kickoff question, no earlier change of its betting by a person. Re-price items are not opened. Without confirm: true nothing is written: every check runs and the answer says, per item, whether it would open or why not, with the kickoff status. Each opening is audited with this key's name; each item counts as one of ${AGENT_WRITES_PER_HOUR} writes an hour.`,
  scope: 'trading_write',
  write: true,
  input: z
    .object({
      itemIds: z.array(z.uuid()).min(1).max(AGENT_OPEN_MAX),
      confirm: z.boolean().default(false),
    })
    .strict(),
  run: async ({ deps, now, principal, log }, args) => {
    const itemIds = [...new Set(args.itemIds)];
    if ((await actingAdminRole(deps, principal, now, ['trading.status'])) === null) {
      throw new ToolError(
        'The admin who made this key may not open betting now (role, disabled or locked).',
      );
    }
    // The kickoff status of each item's event, for the answer (checked again under the lock).
    const items = await Promise.all(itemIds.map((id) => getReviewItem(deps.db, id)));
    const eventOf = new Map<string, string>();
    for (const item of items) {
      if (item === null || item.kind !== 'odds_approval') continue;
      const payload = parseReviewPayload('odds_approval', item.payload);
      if (payload !== null) eventOf.set(item.id, payload.eventId);
    }
    const kickoffs = await kickoffStatuses(deps.db, [...new Set(eventOf.values())], now);

    if (args.confirm && !takeAgentWrite(principal.keyId, now.getTime(), itemIds.length)) {
      throw new ToolError(
        `At most ${AGENT_WRITES_PER_HOUR} writes an hour: ${agentWritesLeft(principal.keyId, now.getTime())} left, ${itemIds.length} asked.`,
      );
    }
    const actor = { adminId: principal.createdBy, ip: null };
    const agent = { keyId: principal.keyId, name: principal.name };
    const messages: LiveMessage[] = [];
    const results = [];
    for (const [index, itemId] of itemIds.entries()) {
      const item = items[index] ?? null;
      const eventId = eventOf.get(itemId);
      const base = {
        itemId,
        title: item?.title ?? null,
        kickoff: eventId === undefined ? null : (kickoffs.get(eventId) ?? null),
      };
      try {
        const done = await openItemWithinTolerance(deps, {
          itemId,
          actor,
          now,
          agent,
          dryRun: !args.confirm,
          extraCheck: (tx, id) => agentOpenGuards(tx, id, now),
        });
        messages.push(...done.messages);
        results.push({ ...base, ok: true, eventId: done.eventId });
      } catch (error) {
        if (!(error instanceof DomainError) || error.status >= 500) throw error;
        results.push({
          ...base,
          ok: false,
          refused: { code: error.code, message: error.message, details: error.details ?? null },
        });
      }
    }
    if (args.confirm) await publishLiveWith(deps, log ?? console, messages);
    const passed = results.filter((r) => r.ok).length;
    return args.confirm
      ? { dryRun: false, opened: passed, refused: results.length - passed, results }
      : {
          dryRun: true,
          wouldOpen: passed,
          wouldRefuse: results.length - passed,
          results,
          note: 'Nothing was written: send confirm: true.',
        };
  },
});

/**
 * The switches a `settings_write` key may flip (owner, 3 Dec 2026), as a list of what is allowed:
 * a competition's enabled and auto open, a competition's price source (H5, owner, 5 Dec 2026:
 * `competition_market_pricing` on is `market`, off is `model`), a source on or off, API-Football's
 * prices on or off, and each board's two switches (owner, 11 Dec 2026: `mrp_pricing`, `mrp_events`,
 * `mrr_pricing`, `mrr_events`; the MCP names the boards mr-p and mr-r; mr-x, Hulusport, was
 * removed). Never results (autoResults), the score basis, factory markets, or any money, payment,
 * limit, tax or bonus setting.
 */
export const AGENT_SWITCHES = [
  'competition_enabled',
  'competition_auto_open',
  'competition_market_pricing',
  'source_enabled',
  'apifootball_pricing',
  'mrp_pricing',
  'mrp_events',
  'mrr_pricing',
  'mrr_events',
] as const;
type AgentSwitch = (typeof AGENT_SWITCHES)[number];

/** The back office's permission for a switch change (the routes' rule: turning off is a kill switch). */
function switchPermission(name: AgentSwitch, on: boolean): StaffPermission {
  switch (name) {
    case 'competition_enabled':
      return competitionPolicyPermission({ enabled: on });
    case 'competition_auto_open':
      return competitionPolicyPermission({ autoOpen: on });
    case 'competition_market_pricing':
      return competitionPolicyPermission({ pricingSource: on ? 'market' : 'model' });
    case 'source_enabled':
      return 'trading.status';
    case 'apifootball_pricing':
    case 'mrp_pricing':
    case 'mrp_events':
    case 'mrr_pricing':
    case 'mrr_events':
      return on ? 'settings.edit' : 'trading.status';
  }
}

interface SwitchState {
  target: { id: string | null; name: string };
  on: boolean;
}

async function switchState(
  exec: DbExecutor,
  name: AgentSwitch,
  id: string | undefined,
): Promise<SwitchState> {
  switch (name) {
    case 'competition_enabled':
    case 'competition_auto_open':
    case 'competition_market_pricing': {
      const competitionId = z.uuid().safeParse(id);
      if (!competitionId.success) throw new ToolError('Give the competition id (a UUID) in id.');
      const [row] = await exec
        .select({ slug: competitions.slug })
        .from(competitions)
        .where(eq(competitions.id, competitionId.data))
        .limit(1);
      if (row === undefined) throw new ToolError('No competition has that id.');
      const policy = await getCompetitionPolicy(exec, competitionId.data);
      return {
        target: { id: competitionId.data, name: row.slug },
        on:
          name === 'competition_enabled'
            ? policy.enabled
            : name === 'competition_auto_open'
              ? policy.autoOpen
              : policy.pricingSource === 'market',
      };
    }
    case 'source_enabled': {
      if (id === undefined || id.trim() === '') throw new ToolError('Give the source id in id.');
      const source = await getSource(exec, id);
      if (source === null) throw new ToolError('No source has that id.');
      return { target: { id: source.id, name: source.name }, on: source.enabled };
    }
    case 'apifootball_pricing':
      return {
        target: { id: null, name: 'API-Football prices' },
        on: (await getApiFootballPricing(exec)).enabled,
      };
    case 'mrp_pricing':
      return {
        target: { id: null, name: 'mr-p prices' },
        on: (await getBoardPricing(exec, 'pissbett')).enabled,
      };
    case 'mrp_events':
      return {
        target: { id: null, name: 'mr-p-only matches' },
        on: (await getPissbettEvents(exec)).enabled,
      };
    case 'mrr_pricing':
      return {
        target: { id: null, name: 'mr-r prices' },
        on: (await getBoardPricing(exec, 'meribets')).enabled,
      };
    case 'mrr_events':
      return {
        target: { id: null, name: 'mr-r-only matches' },
        on: (await getMeribetsEvents(exec)).enabled,
      };
  }
}

async function flipSwitch(
  tx: DbTransaction,
  name: AgentSwitch,
  id: string | null,
  on: boolean,
  actor: { adminId: string; ip: null },
): Promise<void> {
  switch (name) {
    case 'competition_enabled':
      await setCompetitionPolicy(tx, id!, { enabled: on }, actor);
      return;
    case 'competition_auto_open':
      await setCompetitionPolicy(tx, id!, { autoOpen: on }, actor);
      return;
    case 'competition_market_pricing':
      await setCompetitionPolicy(tx, id!, { pricingSource: on ? 'market' : 'model' }, actor);
      return;
    case 'source_enabled':
      await setSourceEnabled(tx, id!, on, actor);
      return;
    case 'apifootball_pricing':
      await setApiFootballPricing(tx, on, actor);
      return;
    case 'mrp_pricing':
      await setBoardPricing(tx, 'pissbett', on, actor);
      return;
    case 'mrp_events':
      await setPissbettEvents(tx, { enabled: on }, actor);
      return;
    case 'mrr_pricing':
      await setBoardPricing(tx, 'meribets', on, actor);
      return;
    case 'mrr_events':
      await setMeribetsEvents(tx, { enabled: on }, actor);
      return;
  }
}

const adminSwitchSet = tool({
  name: 'admin_switch_set',
  title: 'Flip a feed switch',
  description: `Turns one feed switch on or off, as the admin who made this key, with the back office's permission for it (turning on needs settings.edit except a source; turning off is a trader's kill switch, trading.status). The switches: competition_enabled, competition_auto_open and competition_market_pricing (on: the competition's matches are priced from the bookmaker market, off: from our model; id: a competition id from admin_feed_competitions), source_enabled (id: a source id from admin_feed_health), apifootball_pricing (no id), mrp_pricing and mrr_pricing (a board's prices for our matches; no id), mrp_events and mrr_events (a board's own matches in leagues we do not list; no id). Never results, prices themselves, money or other settings. Without confirm: true nothing is written: it says what is on now and what would change. Each change is audited with this key's name and counts as one of ${AGENT_WRITES_PER_HOUR} writes an hour.`,
  scope: 'settings_write',
  write: true,
  input: z
    .object({
      switch: z.enum(AGENT_SWITCHES),
      id: z.string().trim().max(100).optional(),
      on: z.boolean(),
      confirm: z.boolean().default(false),
    })
    .strict(),
  run: async ({ deps, now, principal }, args) => {
    const name = args.switch;
    const permission = switchPermission(name, args.on);
    if ((await actingAdminRole(deps, principal, now, [permission])) === null) {
      throw new ToolError(
        `The admin who made this key may not change this switch now (needs ${permission}; or disabled or locked).`,
      );
    }
    const before = await switchState(deps.db, name, args.id);
    const plan = { switch: name, target: before.target, from: before.on, to: args.on };
    if (before.on === args.on) return { dryRun: !args.confirm, changed: false, ...plan };
    if (!args.confirm) {
      return { dryRun: true, wouldChange: plan, note: 'Nothing was written: send confirm: true.' };
    }
    if (!takeAgentWrite(principal.keyId, now.getTime())) {
      throw new ToolError(`At most ${AGENT_WRITES_PER_HOUR} writes an hour: try again later.`);
    }
    const actor = { adminId: principal.createdBy, ip: null };
    await refusalsAsToolErrors(() =>
      inTx(deps, async (tx) => {
        await flipSwitch(tx, name, before.target.id, args.on, actor);
        await writeAudit(tx, {
          actorType: 'admin',
          actorId: principal.createdBy,
          action: 'agent.switch_set',
          targetType: name.startsWith('competition') ? 'competition' : 'setting',
          targetId: before.target.id ?? name,
          metadata: {
            switch: name,
            from: before.on,
            to: args.on,
            via: 'agent',
            agentKeyId: principal.keyId,
            agentKeyName: principal.name,
          },
          ip: null,
        });
      }),
    );
    const after = await switchState(deps.db, name, before.target.id ?? undefined);
    return { dryRun: false, changed: after.on !== before.on, ...plan, now: after.on };
  },
});

/** The evidence an agent gives for a write: the reliable sources it checked and what they say. */
const Evidence = z
  .string()
  .trim()
  .min(10)
  .max(500)
  .describe('The reliable sources you checked and what they say');

/** One answer per item: what was (or would be) done, or the back office's refusal. */
async function perItem<T extends Record<string, unknown>>(
  key: Record<string, unknown>,
  work: () => Promise<T>,
): Promise<Record<string, unknown>> {
  try {
    return { ...key, ok: true, ...(await work()) };
  } catch (error) {
    if (!(error instanceof DomainError) || error.status >= 500) throw error;
    return {
      ...key,
      ok: false,
      refused: { code: error.code, message: error.message, details: error.details ?? null },
    };
  }
}

function distinct(values: readonly string[], what: string): void {
  if (new Set(values).size !== values.length) throw new ToolError(`Name each ${what} once.`);
}

const adminKickoffConfirm = tool({
  name: 'admin_kickoff_confirm',
  title: 'Confirm kickoffs',
  description: `Confirms the kickoff of scraped matches that our own sources cannot confirm yet (rule K2's C3, what a person's confirmation does), as the admin who made this key (trading.status), once you have checked it in reliable sources (API-Football's fixture, the competition's or club's official site, major sports media). Per match: eventId (an odds_approval item's payload has it), start (the kickoff you checked, which must equal ours exactly) and evidence (the sources and what they say). Refused when a statement of ours says otherwise (an earlier kickoff, sources disagreeing, a result or a void status: decide its kickoff_change item, or a person does), when a kickoff change waits, or when the match starts within minutes. The confirmation holds for that start only; a later change or a new disagreeing statement undoes it, and the earlier-kickoff closure still works. Then admin_betting_open or the automatic opening can open the match. Use admin_kickoff_evidence to see why a kickoff is unconfirmed. Up to 50; without confirm: true nothing is written. Audited with this key's name and evidence; each confirmation counts as one of ${AGENT_WRITES_PER_HOUR} writes an hour.`,
  scope: 'trading_write',
  write: true,
  input: z
    .object({
      items: z
        .array(
          z
            .object({
              eventId: z.uuid(),
              start: z.iso.datetime({ offset: true }).describe('The kickoff you checked (ISO)'),
              evidence: Evidence,
            })
            .strict(),
        )
        .min(1)
        .max(50),
      confirm: z.boolean().default(false),
    })
    .strict(),
  run: async ({ deps, now, principal }, args) => {
    distinct(
      args.items.map((i) => i.eventId),
      'match',
    );
    if ((await actingAdminRole(deps, principal, now, ['trading.status'])) === null) {
      throw new ToolError(
        'The admin who made this key may not confirm kickoffs now (needs trading.status; or disabled or locked).',
      );
    }
    if (args.confirm && !takeAgentWrite(principal.keyId, now.getTime(), args.items.length)) {
      throw new ToolError(`At most ${AGENT_WRITES_PER_HOUR} writes an hour: try again later.`);
    }
    const results: Array<Record<string, unknown>> = [];
    for (const item of args.items) {
      results.push(
        await perItem({ eventId: item.eventId }, () =>
          inTx(deps, async (tx) => {
            const check = await agentKickoffCheck(
              tx,
              item.eventId,
              new Date(item.start),
              now,
              MIN_LEAD_MS,
            );
            if (check.already !== null) return { already: check.already };
            if (!args.confirm) return { wouldConfirm: true, answers: check.reasons };
            await recordKickoffConfirmation(tx, {
              eventId: item.eventId,
              startTime: check.startTime,
              evidenceKey: check.evidenceKey,
              actor: { adminId: principal.createdBy, ip: null },
              via: 'agent',
              agent: { keyId: principal.keyId, name: principal.name, evidence: item.evidence },
            });
            return { confirmed: true, basis: 'C3', answered: check.reasons };
          }),
        ),
      );
    }
    const passed = results.filter((r) => r.ok === true).length;
    return args.confirm
      ? { dryRun: false, done: passed, refused: results.length - passed, results }
      : {
          dryRun: true,
          wouldPass: passed,
          wouldRefuse: results.length - passed,
          results,
          note: 'Nothing was written: send confirm: true.',
        };
  },
});

const adminTeamRatingsSet = tool({
  name: 'admin_team_ratings_set',
  title: 'Set team ratings',
  description: `Sets football teams' ratings by hand, as the back office's Ratings page does (attack and defence, 1 = league average, within the allowed band; optionally the matches they rest on; marked manual, so rule O1 counts the team calibrated and the model can price its matches), as the admin who made this key (trading.odds). This prices every match of the team: derive the values from reliable evidence (bookmaker prices of its matches, its recent results) and name it in evidence. Fixes ratings_uncalibrated items and teams_uncalibrated refusals. Up to 50 teams; without confirm: true nothing is written. Audited with this key's name and evidence (before and after); each team counts as one of ${AGENT_WRITES_PER_HOUR} writes an hour.`,
  scope: 'trading_write',
  write: true,
  input: z
    .object({
      items: z
        .array(
          z
            .object({
              teamId: z.uuid(),
              attack: z.number().finite(),
              defence: z.number().finite(),
              matches: z.number().int().min(0).max(1000).optional(),
              evidence: Evidence,
            })
            .strict(),
        )
        .min(1)
        .max(50),
      confirm: z.boolean().default(false),
    })
    .strict(),
  run: async ({ deps, now, principal }, args) => {
    distinct(
      args.items.map((i) => i.teamId),
      'team',
    );
    if ((await actingAdminRole(deps, principal, now, ['trading.odds'])) === null) {
      throw new ToolError(
        'The admin who made this key may not set ratings now (needs trading.odds; or disabled or locked).',
      );
    }
    if (args.confirm && !takeAgentWrite(principal.keyId, now.getTime(), args.items.length)) {
      throw new ToolError(`At most ${AGENT_WRITES_PER_HOUR} writes an hour: try again later.`);
    }
    const actor = { adminId: principal.createdBy, ip: null };
    const results: Array<Record<string, unknown>> = [];
    for (const item of args.items) {
      results.push(
        await perItem({ teamId: item.teamId }, async () => {
          try {
            return await inTx(deps, async (tx) => {
              const done = await setTeamRatingsByHand(tx, item.teamId, item, actor);
              const answer = {
                team: done.team.shortName,
                before: done.was,
                after: done.next,
                changed: !done.unchanged,
              };
              if (!args.confirm) throw new RollBack(answer);
              if (!done.unchanged) {
                await writeAudit(tx, {
                  actorType: 'admin',
                  actorId: principal.createdBy,
                  action: 'agent.ratings_set',
                  targetType: 'team',
                  targetId: item.teamId,
                  metadata: {
                    before: done.was,
                    after: done.next,
                    via: 'agent',
                    agentKeyId: principal.keyId,
                    agentKeyName: principal.name,
                    agentEvidence: item.evidence,
                  },
                  ip: null,
                });
              }
              return answer;
            });
          } catch (error) {
            // A dry run runs the write and rolls it back: the same checks, nothing kept.
            if (error instanceof RollBack) return error.answer;
            throw error;
          }
        }),
      );
    }
    const passed = results.filter((r) => r.ok === true).length;
    return args.confirm
      ? { dryRun: false, done: passed, refused: results.length - passed, results }
      : {
          dryRun: true,
          wouldPass: passed,
          wouldRefuse: results.length - passed,
          results,
          note: 'Nothing was written: send confirm: true.',
        };
  },
});

const adminFeedTeams = tool({
  name: 'admin_feed_teams',
  title: 'Find teams (duplicates)',
  description:
    'Football teams whose name, short name or alias contains q, with country, openEvents (not resulted and still open), events, aliases, matchedAlias (when only an alias matched) and board (true: a team a board match created, which is kept only over another board team). Exact names first, then the most open events. Use it to find the same club twice (e.g. "Brann" and "SK Brann") before admin_teams_merge, which takes these ids.',
  scope: 'admin',
  input: z
    .object({
      q: z.string().trim().min(1).max(60),
      limit: z.number().int().min(1).max(50).default(20),
    })
    .strict(),
  run: async ({ deps }, { q, limit }) => findTeams(deps.db, { q, normalize: normalizeName, limit }),
});

const adminTeamsMerge = tool({
  name: 'admin_teams_merge',
  title: 'Merge duplicate teams',
  description: `Merges a duplicate team into the team that stays, as the back office's Feed → Aliases → Merge teams does, as the admin who made this key (trading.status). The duplicate's events, source listings, aliases, names (they become aliases of the kept team for every source), ratings (when the kept team has none) and logo move to the kept team, and the duplicate is deleted; a board team stays for its board matches, and is kept only over another board team. Where both teams have the same match (twin events), the copy nobody bet on is cancelled (every market void, no money moves). Refused when both copies have bets or the copy is live (a person decides), when the two teams played each other (two clubs), or when a board team would be kept over a catalogue team. Only for the same club twice: check it with admin_feed_teams and name the evidence (country, city, the sources' names or ids). Up to 20 pairs, each in its own transaction; without confirm: true nothing is written (the dry run shows what would move and which twin would be cancelled). Audited with this key's name and evidence; each pair counts as one of ${AGENT_WRITES_PER_HOUR} writes an hour.`,
  scope: 'feed_write',
  write: true,
  input: z
    .object({
      items: z
        .array(
          z.object({ keepTeamId: z.uuid(), dropTeamId: z.uuid(), evidence: Evidence }).strict(),
        )
        .min(1)
        .max(20),
      confirm: z.boolean().default(false),
    })
    .strict(),
  run: async ({ deps, now, principal, log }, args) => {
    distinct(
      args.items.map((i) => i.dropTeamId),
      'duplicate team',
    );
    if ((await actingAdminRole(deps, principal, now, ['trading.status'])) === null) {
      throw new ToolError(
        'The admin who made this key may not merge teams now (needs trading.status; or disabled or locked).',
      );
    }
    if (args.confirm && !takeAgentWrite(principal.keyId, now.getTime(), args.items.length)) {
      throw new ToolError(`At most ${AGENT_WRITES_PER_HOUR} writes an hour: try again later.`);
    }
    const actor = { adminId: principal.createdBy, ip: null };
    const messages: LiveMessage[] = [];
    const results: Array<Record<string, unknown>> = [];
    for (const item of args.items) {
      results.push(
        await perItem({ keepTeamId: item.keepTeamId, dropTeamId: item.dropTeamId }, async () => {
          const outcome = await mergeTeamsInTx(deps, {
            keepTeamId: item.keepTeamId,
            dropTeamId: item.dropTeamId,
            dryRun: !args.confirm,
            actor,
            now,
            agent: { keyId: principal.keyId, name: principal.name, evidence: item.evidence },
          });
          messages.push(...outcome.messages);
          const { dryRun: _dryRun, ...view } = mergeView(outcome, !args.confirm);
          return view;
        }),
      );
    }
    if (args.confirm && messages.length > 0) await publishLiveWith(deps, log ?? console, messages);
    const passed = results.filter((r) => r.ok === true).length;
    return args.confirm
      ? { dryRun: false, done: passed, refused: results.length - passed, results }
      : {
          dryRun: true,
          wouldPass: passed,
          wouldRefuse: results.length - passed,
          results,
          note: 'Nothing was written: send confirm: true.',
        };
  },
});

const adminResultSet = tool({
  name: 'admin_result_set',
  title: 'Enter final scores',
  description: `Enters the final score of finished matches that still have no result (owner, 13 Dec 2026: "the AI agent or like Claude Code can write results through agent key"), what a person's "Result" in Back office → Trading does, as the admin who made this key (trading.result): the 90-minute score, and the half-time score (needed when the match has half-time markets). Check reliable sources first (the competition's or clubs' official sites, major sports media, livescore sites, the boards' own results: admin_board_results) and name them in evidence; never guess. Only a match that kicked off at least 105 minutes ago and has no result yet: a result is never corrected, cancelled or voided here (a person does that). The bets settle at once. Up to 50; without confirm: true nothing is written. Audited with this key's name and evidence; each match counts as one of ${AGENT_WRITES_PER_HOUR} writes an hour.`,
  scope: 'results_write',
  write: true,
  input: z
    .object({
      items: z
        .array(
          z
            .object({
              eventId: z.uuid(),
              home: z.number().int().min(0).max(99),
              away: z.number().int().min(0).max(99),
              htHome: z.number().int().min(0).max(99).optional(),
              htAway: z.number().int().min(0).max(99).optional(),
              evidence: Evidence,
            })
            .strict(),
        )
        .min(1)
        .max(50),
      confirm: z.boolean().default(false),
    })
    .strict(),
  run: async ({ deps, now, principal, log }, args) => {
    distinct(
      args.items.map((i) => i.eventId),
      'match',
    );
    if ((await actingAdminRole(deps, principal, now, ['trading.result'])) === null) {
      throw new ToolError(
        'The admin who made this key may not enter results now (needs trading.result; or disabled or locked).',
      );
    }
    if (args.confirm && !takeAgentWrite(principal.keyId, now.getTime(), args.items.length)) {
      throw new ToolError(`At most ${AGENT_WRITES_PER_HOUR} writes an hour: try again later.`);
    }
    const messages: LiveMessage[] = [];
    const results: Array<Record<string, unknown>> = [];
    for (const item of args.items) {
      results.push(
        await perItem({ eventId: item.eventId }, () =>
          inTx(deps, async (tx) => {
            if ((item.htHome === undefined) !== (item.htAway === undefined)) {
              throw new DomainError(
                422,
                'half_time_incomplete',
                'Give both half-time goals, or neither.',
              );
            }
            if (
              item.htHome !== undefined &&
              (item.htHome > item.home || item.htAway! > item.away)
            ) {
              throw new DomainError(
                422,
                'half_time_above_full_time',
                'A half-time score cannot have more goals than the final one.',
              );
            }
            const [event] = await tx
              .select({
                status: events.status,
                startTime: events.startTime,
                resultedAt: events.resultedAt,
              })
              .from(events)
              .where(eq(events.id, item.eventId))
              .for('update');
            if (event === undefined)
              throw new DomainError(404, 'event_not_found', 'No such match.');
            if (event.resultedAt !== null || !['scheduled', 'live'].includes(event.status)) {
              return { already: event.status };
            }
            if (now.getTime() - event.startTime.getTime() < MIN_MATCH_DURATION_MS) {
              throw new DomainError(
                409,
                'match_not_over',
                'The match cannot be over yet: a result is entered at least 105 minutes after kickoff.',
              );
            }
            const result: ResolutionInput = {
              status: 'finished',
              score: {
                home: item.home,
                away: item.away,
                htHome: item.htHome ?? null,
                htAway: item.htAway ?? null,
              },
            };
            // A scraped match is not resulted by hand before the scraper itself could (R1, S-5).
            await assertScrapedMatchOver(tx, item.eventId, result, now);
            if (!args.confirm) return { wouldEnter: result.score };
            const outcome = await staffResultEvent(tx, {
              eventId: item.eventId,
              result,
              reason: `agent key "${principal.name}": ${item.evidence}`,
              actor: { adminId: principal.createdBy, ip: null },
              now,
            });
            messages.push(...outcome.messages);
            return {
              entered: result.score,
              marketsSettled: outcome.marketsSettled,
              marketsVoided: outcome.marketsVoided,
            };
          }),
        ),
      );
    }
    if (args.confirm && messages.length > 0) await publishLiveWith(deps, log ?? console, messages);
    const passed = results.filter((r) => r.ok === true).length;
    return args.confirm
      ? { dryRun: false, done: passed, refused: results.length - passed, results }
      : {
          dryRun: true,
          wouldPass: passed,
          wouldRefuse: results.length - passed,
          results,
          note: 'Nothing was written: send confirm: true.',
        };
  },
});

/** Thrown inside a transaction to roll a dry run back with its answer. */
class RollBack extends Error {
  constructor(readonly answer: Record<string, unknown>) {
    super('dry run');
  }
}

function bigintText(_key: string, value: unknown): unknown {
  return typeof value === 'bigint'
    ? value.toString()
    : value instanceof Date
      ? value.toISOString()
      : value;
}

export const AGENT_TOOLS: readonly AgentTool[] = [
  about,
  siteListMatches,
  siteGetMatch,
  siteSearch,
  shopListAgents,
  shopDashboard,
  adminDashboard,
  adminOwnerReport,
  adminServiceHealth,
  adminFeedHealth,
  adminBoardMatches,
  adminBoardLeagues,
  adminBoardResults,
  adminKickoffEvidence,
  adminLiabilities,
  adminMoneyWaiting,
  adminFeedReview,
  adminFeedReviewItem,
  adminFeedCompetitions,
  adminFeedReviewResolve,
  adminFeedReviewResolveMany,
  adminBettingOpen,
  adminKickoffConfirm,
  adminTeamRatingsSet,
  adminSwitchSet,
  adminFeedTeams,
  adminTeamsMerge,
  adminResultSet,
];

/** The tools a key with these scopes may list and call (a writing scope only together with `admin`). */
export function toolsFor(scopes: readonly AgentScope[]): AgentTool[] {
  const usable = (scope: AgentScope) =>
    scopes.includes(scope) && (!isAgentWriteScope(scope) || scopes.includes('admin'));
  return AGENT_TOOLS.filter(
    (t) => t.scope === null || (typeof t.scope === 'string' ? [t.scope] : t.scope).some(usable),
  );
}

/** A tool as tools/list describes it: closed world; read only unless it is a writing tool. */
export function toolListing(t: AgentTool) {
  const { $schema: _schema, ...inputSchema } = z.toJSONSchema(t.input, { io: 'input' }) as Record<
    string,
    unknown
  >;
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema,
    annotations: {
      title: t.title,
      readOnlyHint: t.write !== true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  };
}

export { AGENT_SCOPES };
