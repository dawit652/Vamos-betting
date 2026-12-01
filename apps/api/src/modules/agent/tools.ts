import {
  eventListQueryAt,
  EventListFilter,
  OWNER_REPORT_PERIODS,
  SportCodeSchema,
  SearchQuery,
} from '@vamos/contracts';
import {
  AGENT_SCOPES,
  businessDateOf,
  businessDaysBetween,
  businessDayWindow,
  businessWeekStartOf,
  formatOdds,
  isBusinessDate,
  type AgentScope,
} from '@vamos/core';
import {
  getDashboard,
  listAgentBalances,
  listAgents,
  listMoneyNotCredited,
  listSelectionLiabilities,
  retailDashboard,
  type AgentPrincipal,
} from '@vamos/db';
import { cashierShops } from '@vamos/db/schema';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDeps } from '../../deps';
import { feedHealthView } from '../admin/feed';
import { ownerReport } from '../admin/reports';
import { serviceHealthView } from '../admin/service-health';
import { getEventByGameId, getEventById, listEvents, searchCatalog } from '../catalog/queries';
import { addisTime, etb, etbDeep, eventOut, marketOut } from './format';

/**
 * The agent MCP's tools (owner, 1 Dec 2026). Every one only reads. A key sees the tools of its
 * scopes (core AGENT_SCOPES) and `about`. Money is birr as decimal strings, odds decimals; no tool
 * returns a player's name, phone, documents or codes, or an agent owner's contact details.
 */

export interface ToolContext {
  deps: AppDeps;
  now: Date;
  principal: AgentPrincipal;
}

/** A tool's own refusal (bad arguments, nothing found): told to the model, not an outage. */
export class ToolError extends Error {}

export interface AgentTool {
  name: string;
  title: string;
  description: string;
  /** Null: every key sees it. */
  scope: AgentScope | null;
  input: z.ZodObject;
  run(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown>;
}

function tool<S extends z.ZodObject>(spec: {
  name: string;
  title: string;
  description: string;
  scope: AgentScope | null;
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
    server: 'Nahubet live data (read only)',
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
    'Every service Nahubet calls (payments, SMS gateway, boards mr-x and mr-z, API-Football and others): up, down since when, off or unknown, with its last error.',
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
  adminLiabilities,
  adminMoneyWaiting,
];

/** The tools a key with these scopes may list and call. */
export function toolsFor(scopes: readonly AgentScope[]): AgentTool[] {
  return AGENT_TOOLS.filter((t) => t.scope === null || scopes.includes(t.scope));
}

/** A tool as tools/list describes it: read only, closed world. */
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
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  };
}

export { AGENT_SCOPES };
