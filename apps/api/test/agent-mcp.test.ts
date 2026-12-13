import {
  createAgentKey,
  openReviewItem,
  recordBoardResultSighting,
  revokeAgentKey,
  upsertBoardOdds,
  type BoardOddsInput,
} from '@vamos/db';
import { auditLog, events } from '@vamos/db/schema';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asStaff, seedStaff, staffLogin, type StaffSession } from './admin-helpers';
import {
  insertCategory,
  insertCompetition,
  insertEvent,
  insertMarket,
  insertSport,
  insertTeam,
} from './fixtures';
import { createTestContext, type TestContext } from './helpers';

/**
 * The AI agent MCP (owner, 1 Dec 2026): POST /agent/mcp with a key made in the back office;
 * MCP's initialize, ping, tools/list and tools/call; every tool reads only, answers in birr, and
 * returns no personal data; a key sees only its scopes' tools.
 */

let ctx: TestContext;
let adminId: string;
let admin: StaffSession;
let fullKey: string;
let siteKey: string;
let gameId: number;
const NOW = new Date('2026-12-01T06:00:00Z'); // 09:00 in Addis Ababa
const OWNER_PHONE = '0911 22 33 44';
const OWNER_NAME = 'Abebe Kebede';
let agentNumber: number;

interface Rpc<R = unknown> {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: R;
  error?: { code: number; message: string };
}
interface InitResult {
  protocolVersion: string;
  capabilities: Record<string, unknown>;
  serverInfo: { name: string };
  instructions: string;
}
interface ToolsResult {
  tools: Array<{
    name: string;
    inputSchema: { type: string };
    annotations: Record<string, unknown>;
  }>;
}
interface CallResult {
  content: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

function mcp(key: string | null, body: unknown, headers: Record<string, string> = {}) {
  return ctx.app.inject({
    method: 'POST',
    url: '/agent/mcp',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(key === null ? {} : { authorization: `Bearer ${key}` }),
      ...headers,
    },
    payload: JSON.stringify(body),
  });
}

async function call(key: string, name: string, args: Record<string, unknown> = {}) {
  const response = await mcp(key, {
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json<Rpc<CallResult>>().result!;
}

beforeAll(async () => {
  ctx = await createTestContext();
  // The fixed clock first: a later jump back would make the next sign-in code a replay.
  ctx.clock.now = new Date(NOW);
  await seedStaff(ctx);
  admin = await staffLogin(ctx, 'admin');
  adminId = admin.id;
  const created = await asStaff(ctx, admin, 'POST', '/admin/agents', {
    name: 'Bole Agent',
    ownerName: OWNER_NAME,
    ownerPhone: OWNER_PHONE,
    commissionKind: 'ggr',
    commissionBps: 1_000,
  });
  expect(created.statusCode).toBe(201);
  agentNumber = created.json<{ agent: { number: number } }>().agent.number;

  const db = ctx.deps.db;
  await insertSport(db, 'football', { en: 'Football' }, 10);
  const england = await insertCategory(db, 'football', 'england', { en: 'England' }, 10, 'GB');
  const league = await insertCompetition(db, {
    sportId: 'football',
    categoryId: england,
    slug: 'premier-league',
    name: { en: 'Premier League' },
  });
  const arsenal = await insertTeam(db, 'football', 'ARS', { en: 'Arsenal' });
  const chelsea = await insertTeam(db, 'football', 'CHE', { en: 'Chelsea' });
  const event = await insertEvent(db, {
    sportId: 'football',
    competitionId: league,
    homeTeamId: arsenal,
    awayTeamId: chelsea,
    startTime: new Date('2026-12-01T12:00:00Z'),
  });
  gameId = event.gameId;
  await insertMarket(db, event.id, '1x2', null, [
    ['1', 2100],
    ['X', 3300],
    ['2', 3400],
  ]);

  fullKey = (
    await createAgentKey(db, {
      name: 'Claude Code',
      scopes: ['site', 'shop', 'admin'],
      days: 30,
      adminId,
      now: NOW,
    })
  ).key;
  siteKey = (
    await createAgentKey(db, { name: 'Site only', scopes: ['site'], days: 30, adminId, now: NOW })
  ).key;
});

afterAll(async () => {
  await ctx?.close();
});

describe('the MCP protocol', () => {
  it('initializes, takes notifications, pings and lists the tools of the key', async () => {
    const init = await mcp(fullKey, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      },
    });
    expect(init.statusCode).toBe(200);
    expect(init.headers['content-type']).toMatch(/^application\/json/);
    const result = init.json<Rpc<InitResult>>().result!;
    expect(result).toMatchObject({
      protocolVersion: '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'nahubet' },
    });
    expect(result.instructions).toContain('every tool reads, except the writing tools');
    const older = await mcp(fullKey, {
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '2099-01-01' },
    });
    expect(older.json<Rpc<InitResult>>().result?.protocolVersion).toBe('2025-06-18');

    const note = await mcp(fullKey, { jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(note.statusCode).toBe(202);
    expect(note.body).toBe('');
    expect((await mcp(fullKey, { jsonrpc: '2.0', id: 'p', method: 'ping' })).json()).toEqual({
      jsonrpc: '2.0',
      id: 'p',
      result: {},
    });

    const tools = (await mcp(fullKey, { jsonrpc: '2.0', id: 3, method: 'tools/list' })).json<
      Rpc<ToolsResult>
    >().result!.tools;
    expect(tools.map((t) => t.name)).toEqual([
      'about',
      'site_list_matches',
      'site_get_match',
      'site_search',
      'shop_list_agents',
      'shop_dashboard',
      'admin_dashboard',
      'admin_owner_report',
      'admin_service_health',
      'admin_feed_health',
      'admin_board_matches',
      'admin_board_leagues',
      'admin_board_results',
      'admin_kickoff_evidence',
      'admin_liabilities',
      'admin_money_waiting',
      'admin_feed_review',
      'admin_feed_review_item',
      'admin_feed_competitions',
      'admin_feed_teams',
    ]);
    for (const t of tools) {
      expect(t.inputSchema.type, t.name).toBe('object');
      expect(t.annotations, t.name).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
    const siteTools = (await mcp(siteKey, { jsonrpc: '2.0', id: 4, method: 'tools/list' })).json<
      Rpc<ToolsResult>
    >().result!.tools;
    expect(siteTools.map((t) => t.name)).toEqual([
      'about',
      'site_list_matches',
      'site_get_match',
      'site_search',
    ]);

    // A batch answers its requests only; an unknown method is an error, not an outage.
    const batch = await mcp(fullKey, [
      { jsonrpc: '2.0', id: 5, method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } },
      { jsonrpc: '2.0', id: 6, method: 'resources/list' },
    ]);
    expect(batch.json()).toEqual([
      { jsonrpc: '2.0', id: 5, result: {} },
      {
        jsonrpc: '2.0',
        id: 6,
        error: { code: -32601, message: 'Method not found: resources/list' },
      },
    ]);
    expect((await mcp(fullKey, { id: 9, method: 'ping' })).json()).toMatchObject({
      id: 9,
      error: { code: -32600 },
    });
  });

  it('refuses without a live key, from a browser, another protocol version and other methods', async () => {
    const none = await mcp(null, { jsonrpc: '2.0', id: 1, method: 'ping' });
    expect(none.statusCode).toBe(401);
    expect(none.headers['www-authenticate']).toBe('Bearer realm="nahubet-agent"');
    expect(
      (await mcp('nhb_agent_wrong', { jsonrpc: '2.0', id: 1, method: 'ping' })).statusCode,
    ).toBe(401);
    const browser = await mcp(
      fullKey,
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      {
        origin: 'https://nahubet.com',
      },
    );
    expect(browser.statusCode).toBe(403);
    const version = await mcp(
      fullKey,
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      {
        'mcp-protocol-version': '1999-01-01',
      },
    );
    expect(version.statusCode).toBe(400);
    expect(
      (
        await mcp(
          fullKey,
          { jsonrpc: '2.0', id: 1, method: 'ping' },
          {
            'mcp-protocol-version': '2025-03-26',
          },
        )
      ).statusCode,
    ).toBe(200);
    const get = await ctx.app.inject({ method: 'GET', url: '/agent/mcp' });
    expect(get.statusCode).toBe(405);
    expect(get.headers.allow).toBe('POST');

    // A tool outside the key's scopes does not exist for it.
    const outside = await mcp(siteKey, {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'admin_owner_report', arguments: {} },
    });
    expect(outside.json<Rpc>().error).toEqual({
      code: -32602,
      message: 'Unknown tool: admin_owner_report',
    });

    // Revoked: refused at once.
    const { key, agentKey } = await createAgentKey(ctx.deps.db, {
      name: 'Gone soon',
      scopes: ['site'],
      days: 1,
      adminId,
      now: NOW,
    });
    expect((await mcp(key, { jsonrpc: '2.0', id: 1, method: 'ping' })).statusCode).toBe(200);
    await revokeAgentKey(ctx.deps.db, { id: agentKey.id, adminId, now: NOW });
    expect((await mcp(key, { jsonrpc: '2.0', id: 1, method: 'ping' })).statusCode).toBe(401);
  });
});

describe('the tools', () => {
  it('reads what nahubet.com shows: the lists, one match, the search', async () => {
    const list = await call(siteKey, 'site_list_matches', { when: 'today' });
    expect(list.isError).toBeUndefined();
    expect(JSON.parse(list.content[0]!.text)).toEqual(list.structuredContent);
    expect(list.structuredContent?.matches).toEqual([
      expect.objectContaining({
        gameId: String(gameId),
        competition: 'Premier League',
        country: 'England',
        home: 'Arsenal',
        away: 'Chelsea',
        kickoff: '2026-12-01T12:00:00.000Z',
        kickoffAddis: '2026-12-01 15:00',
        main: expect.objectContaining({
          type: '1x2',
          selections: [
            expect.objectContaining({ code: '1', odds: '2.10', open: true }),
            expect.objectContaining({ code: 'X', odds: '3.30' }),
            expect.objectContaining({ code: '2', odds: '3.40' }),
          ],
        }),
      }),
    ]);
    const match = await call(siteKey, 'site_get_match', { gameId: String(gameId) });
    expect(match.structuredContent).toMatchObject({
      match: { home: 'Arsenal', away: 'Chelsea' },
      marketsShown: 1,
      marketsTotal: 1,
      markets: [{ type: '1x2' }],
    });
    expect((await call(siteKey, 'site_get_match', {})).isError).toBe(true);
    const found = await call(siteKey, 'site_search', { q: 'Arsen' });
    expect(found.structuredContent?.matches).toHaveLength(1);
    const bad = await call(siteKey, 'site_list_matches', { limit: 1000 });
    expect(bad.isError).toBe(true);
    expect(bad.content[0]!.text).toMatch(/^Invalid arguments: limit/);
  });

  it('answers the shop and admin questions in birr, without personal data', async () => {
    const asked = ctx.deps.clock();
    const about = await call(fullKey, 'about');
    expect(about.structuredContent).toMatchObject({
      mode: 'demo',
      now: asked.toISOString(),
      nowAddis: '2026-12-01 09:00',
      key: { name: 'Claude Code', scopes: ['site', 'shop', 'admin'] },
    });

    const agents = await call(fullKey, 'shop_list_agents');
    const listed = agents.structuredContent as { agents: Array<{ number: number }> };
    const bole = listed.agents.find((a) => a.number === agentNumber);
    expect(bole).toMatchObject({ name: 'Bole Agent', status: 'active', balanceEtb: '0.00' });
    expect(agents.content[0]!.text).not.toContain('911');
    expect(agents.content[0]!.text).not.toContain(OWNER_NAME);

    const board = await call(fullKey, 'shop_dashboard', { agentNumber, period: 'week' });
    expect(board.structuredContent).toMatchObject({
      from: '2026-11-30',
      to: '2026-12-01',
      agents: [{ agent: { number: agentNumber }, confirmed: { bets: 0, stakeEtb: '0.00' } }],
    });
    expect(
      (await call(fullKey, 'shop_dashboard', { shopId: '00000000-0000-4000-8000-000000000000' }))
        .isError,
    ).toBe(true);
    expect((await call(fullKey, 'shop_dashboard', { agentNumber: 99_999 })).isError).toBe(true);

    const dashboard = await call(fullKey, 'admin_dashboard', {});
    expect(dashboard.structuredContent).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-01',
      betting: { turnover: '0.00' },
    });
    const report = await call(fullKey, 'admin_owner_report', { period: 'day' });
    expect(report.structuredContent).toMatchObject({ period: 'day', firstDay: '2026-12-01' });
    expect(report.structuredContent).toMatchObject({ figures: { totalGgr: '0.00' } });
    for (const name of [
      'admin_service_health',
      'admin_feed_health',
      'admin_liabilities',
      'admin_money_waiting',
    ]) {
      const answer = await call(fullKey, name);
      expect(answer.isError, name).toBeUndefined();
    }
    expect((await call(fullKey, 'admin_money_waiting')).structuredContent).toMatchObject({
      notCredited: { payments: 0, amountEtb: '0.00' },
      openClaims: 0,
    });
  });
});

describe('the boards: what the scraper last read from mr-p and mr-r (owner, 11 Dec 2026)', () => {
  it("lists a board's matches with its prices, its leagues and its own matches' results, to an admin key only", async () => {
    const db = ctx.deps.db;
    const kenya = await insertCategory(db, 'football', 'hl-kenya', { en: 'Kenya' }, 30, 'KE');
    const superLeague = await insertCompetition(db, {
      sportId: 'football',
      categoryId: kenya,
      slug: 'pb-41',
      name: { en: 'Super League' },
    });
    const team = (code: string, name: string) => insertTeam(db, 'football', code, { en: name });
    const gor = await team('GOR', 'Gor Mahia');
    const afc = await team('AFC', 'AFC Leopards');
    const tusker = await team('TUS', 'Tusker');
    const bandari = await team('BAN', 'Bandari');
    const ulinzi = await team('ULI', 'Ulinzi Stars');
    const kcb = await team('KCB', 'KCB');
    const KICK = new Date('2026-12-01T15:00:00Z');
    const boardEvent = async (
      ref: string,
      home: string,
      away: string,
      startTime: Date,
      extra: { score?: [number, number]; finished?: boolean } = {},
    ) => {
      const made = await insertEvent(db, {
        sportId: 'football',
        competitionId: superLeague,
        homeTeamId: home,
        awayTeamId: away,
        startTime,
        ...(extra.score === undefined
          ? {}
          : { score: extra.score, htScore: [1, 0] as [number, number] }),
        ...(extra.finished === true ? { status: 'finished' as const } : {}),
      });
      await db
        .update(events)
        .set({
          feedProvider: 'pissbett',
          feedRef: ref,
          ...(extra.finished === true ? { resultedAt: NOW } : {}),
        })
        .where(eq(events.id, made.id));
      return made;
    };
    // One of ours the board prices (linked), and one board-only match listed on the site.
    const ours = await insertEvent(db, {
      sportId: 'football',
      competitionId: superLeague,
      homeTeamId: gor,
      awayTeamId: afc,
      startTime: KICK,
    });
    const listed = await boardEvent('8002', tusker, bandari, KICK);
    await insertMarket(db, listed.id, '1x2', null, [
      ['1', 1900],
      ['X', 3200],
      ['2', 3900],
    ]);
    const markets = [
      {
        type: '1x2',
        line: null,
        prices: [
          { code: '1', priceMilli: 1950 },
          { code: 'X', priceMilli: 3400 },
          { code: '2', priceMilli: 4000 },
        ],
      },
      {
        type: 'ou',
        line: '2.5',
        prices: [
          { code: 'over', priceMilli: 1850 },
          { code: 'under', priceMilli: 1950 },
        ],
      },
    ];
    const row = (
      ref: string,
      home: string,
      away: string,
      eventId: string | null,
      board: 'pissbett' | 'meribets' = 'pissbett',
    ): BoardOddsInput => ({
      sourceKey: `${board}:${ref}`,
      board,
      competitionRaw: 'Kenya - Super League',
      homeRaw: home,
      awayRaw: away,
      kickoff: KICK,
      homeTeamId: eventId === null ? null : gor,
      awayTeamId: eventId === null ? null : afc,
      eventId,
      markets,
      pricesAt: new Date(NOW.getTime() - 2 * 60_000),
      observedAt: NOW,
      fixtureId: null,
    });
    await db.transaction((tx) =>
      upsertBoardOdds(tx, [
        row('8001', 'Gor Mahia', 'AFC Leopards', ours.id),
        row('8002', 'Tusker', 'Bandari', null),
        row('8003', 'Nobody United', 'Nowhere Town', null),
        row('cm-1', 'Gor Mahia', 'AFC Leopards', null, 'meribets'),
      ]),
    );

    const answer = await call(fullKey, 'admin_board_matches', { board: 'mr-p' });
    expect(answer.isError).toBeUndefined();
    const content = answer.structuredContent as {
      matches: Array<Record<string, unknown>>;
    };
    expect(answer.structuredContent).toMatchObject({
      board: 'mr-p',
      pricesForOurMatches: 'off',
      ownMatches: 'off',
      upcoming: 3,
      linkedToOurMatches: 1,
      total: 3,
      nextOffset: null,
    });
    expect(content.matches.map((m) => m.ref)).toEqual(['8001', '8002', '8003']);
    expect(content.matches[0]).toMatchObject({
      league: 'Kenya - Super League',
      home: 'Gor Mahia',
      kickoffAddis: '2026-12-01 18:00',
      fresh: true,
      teamsKnown: true,
      ourMatch: { id: ours.id, gameId: ours.gameId },
      listedAs: null,
      markets: [{ type: '1x2', line: null, odds: { '1': '1.95', X: '3.40', '2': '4.00' } }],
      otherMarkets: 1,
    });
    expect(content.matches[1]).toMatchObject({
      ourMatch: null,
      listedAs: { gameId: listed.gameId, bettingOpen: true, openMarkets: 1 },
    });
    // The boards are never named after the site they read.
    expect(JSON.stringify(answer.structuredContent)).not.toMatch(/pissbett|meribets/i);
    const unlinked = await call(fullKey, 'admin_board_matches', {
      board: 'mr-p',
      filter: 'unlinked',
      markets: 'all',
    });
    expect(unlinked.structuredContent).toMatchObject({
      total: 1,
      matches: [
        {
          ref: '8003',
          teamsKnown: false,
          markets: [{ type: '1x2' }, { type: 'ou', line: '2.5' }],
        },
      ],
    });
    // Each board reads its own rows.
    expect(
      (await call(fullKey, 'admin_board_matches', { board: 'mr-r' })).structuredContent,
    ).toMatchObject({ board: 'mr-r', total: 1, matches: [{ ref: 'cm-1' }] });

    const leagues = await call(fullKey, 'admin_board_leagues', { board: 'mr-p' });
    expect(leagues.structuredContent).toMatchObject({
      leaguesTotal: 1,
      leagues: [
        {
          league: 'Kenya - Super League',
          matches: 3,
          linkedToOurMatches: 1,
          listedOnSite: 1,
          bettingOpen: 1,
          nextKickoff: KICK.toISOString(),
        },
      ],
    });

    // Its own matches that kicked off: resulted, confirming (API-Football seen), waiting.
    const hoursAgo = (n: number) => new Date(NOW.getTime() - n * 3_600_000);
    const done = await boardEvent('7001', ulinzi, kcb, hoursAgo(4), {
      score: [2, 1],
      finished: true,
    });
    const seen = await boardEvent('7002', kcb, ulinzi, hoursAgo(3));
    await boardEvent('7003', bandari, tusker, hoursAgo(2.5));
    await db.transaction((tx) =>
      recordBoardResultSighting(tx, {
        eventId: seen.id,
        fixtureId: 991,
        status: 'FT',
        home: 0,
        away: 0,
        htHome: 0,
        htAway: 0,
        seenAt: hoursAgo(1),
      }),
    );
    const results = await call(fullKey, 'admin_board_results', { board: 'mr-p' });
    expect(results.structuredContent).toMatchObject({
      matches: 3,
      resulted: 1,
      confirming: 1,
      waiting: 1,
    });
    const byGame = new Map(
      (results.structuredContent as { results: Array<{ gameId: number }> }).results.map((r) => [
        r.gameId,
        r,
      ]),
    );
    expect(byGame.get(done.gameId)).toMatchObject({
      state: 'resulted',
      score: { home: 2, away: 1, htHome: 1, htAway: 0 },
    });
    expect(byGame.get(seen.gameId)).toMatchObject({
      state: 'confirming',
      apiFootball: { fixtureId: 991, status: 'FT', score: { home: 0, away: 0 }, appliedAt: null },
    });

    // A key without the admin scope does not see them.
    const outside = await mcp(siteKey, {
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'admin_board_matches', arguments: { board: 'mr-p' } },
    });
    expect(outside.json<Rpc>().error?.message).toMatch(/Unknown tool/);
  });
});

describe('Back office → AI agent access', () => {
  it('lets an admin make a key shown once, list it without the key, and revoke it', async () => {
    // The tests above moved the clock on: a fresh back-office session.
    admin = await staffLogin(ctx, 'admin');
    const made = await asStaff(ctx, admin, 'POST', '/admin/agent-keys', {
      name: 'Owner laptop',
      scopes: ['admin', 'site'],
      days: 7,
    });
    expect(made.statusCode, made.body).toBe(201);
    expect(made.headers['cache-control']).toBe('no-store');
    const { key, agentKey, mcpUrl } = made.json<{
      key: string;
      agentKey: { id: string; scopes: string[]; hint: string; status: string };
      mcpUrl: string;
    }>();
    expect(key).toMatch(/^nhb_agent_/);
    expect(agentKey).toMatchObject({ scopes: ['site', 'admin'], status: 'active' });
    expect(mcpUrl).toMatch(/\/agent\/mcp$/);

    const list = await asStaff(ctx, admin, 'GET', '/admin/agent-keys');
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain(key);
    expect(list.body).toContain(agentKey.hint);

    expect((await mcp(key, { jsonrpc: '2.0', id: 1, method: 'ping' })).statusCode).toBe(200);
    const revoked = await asStaff(ctx, admin, 'POST', `/admin/agent-keys/${agentKey.id}/revoke`);
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json<{ agentKey: { status: string } }>().agentKey.status).toBe('revoked');
    expect((await mcp(key, { jsonrpc: '2.0', id: 1, method: 'ping' })).statusCode).toBe(401);

    const bad = await asStaff(ctx, admin, 'POST', '/admin/agent-keys', {
      name: 'x',
      scopes: ['write'],
    });
    expect(bad.statusCode).toBe(400);
    expect(
      (await asStaff(ctx, admin, 'POST', '/admin/agent-keys/not-a-uuid/revoke')).statusCode,
    ).toBe(404);
  });

  it('refuses every role but the admin', async () => {
    const finance = await staffLogin(ctx, 'finance');
    expect((await asStaff(ctx, finance, 'GET', '/admin/agent-keys')).statusCode).toBe(403);
    expect(
      (
        await asStaff(ctx, finance, 'POST', '/admin/agent-keys', {
          name: 'Nope',
          scopes: ['site'],
        })
      ).statusCode,
    ).toBe(403);
  });
});

describe('the feed review queue: read with admin, decide with feed_write (owner, 2 Dec 2026)', () => {
  let writeKey: string;
  let supportKey: string;
  const ids = { team: '', broken: '', missing: '', result: '' };

  async function open(kind: Parameters<typeof openReviewItem>[1]['kind'], payload: object) {
    const { item } = await ctx.deps.db.transaction((tx) =>
      openReviewItem(tx, {
        kind,
        subjectKey: `agent-${kind}`,
        severity: 'warning',
        title: `Item ${kind}`,
        payload: payload as Record<string, unknown>,
        now: ctx.clock.now,
      }),
    );
    return item.id;
  }

  beforeAll(async () => {
    ids.team = await open('unknown_team', {
      sport: 'football',
      raw: 'Nova Gebeya FC',
      competition: 'Cup',
      sourceId: 'src-x',
      suggestions: [],
    });
    ids.broken = await open('source_broken', { sourceId: 'src-x', reason: 'parse_yield' });
    ids.missing = await open('fixture_missing', { eventId: null, gameId: '77' });
    ids.result = await open('result_unverified', { eventId: null, score: { home: 1, away: 0 } });
    writeKey = (
      await createAgentKey(ctx.deps.db, {
        name: 'Claude fixes',
        scopes: ['admin', 'feed_write'],
        days: 30,
        adminId,
        now: NOW,
      })
    ).key;
    const support = await staffLogin(ctx, 'support');
    supportKey = (
      await createAgentKey(ctx.deps.db, {
        name: 'Support helper',
        scopes: ['admin', 'feed_write'],
        days: 30,
        adminId: support.id,
        now: NOW,
      })
    ).key;
  });

  it('reads the open items with every field, by kind, and one item by id', async () => {
    const all = await call(fullKey, 'admin_feed_review', {});
    const items = (all.structuredContent as { items: Array<{ id: string; kind: string }> }).items;
    expect(items.map((i) => i.kind).sort()).toEqual([
      'fixture_missing',
      'result_unverified',
      'source_broken',
      'unknown_team',
    ]);
    const teams = await call(fullKey, 'admin_feed_review', { kind: ['unknown_team'] });
    expect(teams.structuredContent).toMatchObject({
      items: [{ id: ids.team, status: 'open', payload: { raw: 'Nova Gebeya FC' } }],
      nextCursor: null,
    });
    const one = await call(fullKey, 'admin_feed_review_item', { id: ids.result });
    expect(one.structuredContent).toMatchObject({
      item: { id: ids.result, kind: 'result_unverified' },
    });
    const none = await call(fullKey, 'admin_feed_review_item', {
      id: '00000000-0000-4000-8000-000000000000',
    });
    expect(none.isError).toBe(true);
    const badCursor = await call(fullKey, 'admin_feed_review', { cursor: 'nonsense' });
    expect(badCursor.isError).toBe(true);
  });

  it('shows the deciding tool only to a feed_write key, marked as writing', async () => {
    const list = async (key: string) =>
      (await mcp(key, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json<Rpc<ToolsResult>>()
        .result!.tools;
    expect((await list(fullKey)).map((t) => t.name)).not.toContain('admin_feed_review_resolve');
    const writeTools = await list(writeKey);
    const resolve = writeTools.find((t) => t.name === 'admin_feed_review_resolve');
    expect(resolve?.annotations).toMatchObject({ readOnlyHint: false });
    expect(writeTools.find((t) => t.name === 'admin_feed_review')?.annotations).toMatchObject({
      readOnlyHint: true,
    });
    const refused = await mcp(fullKey, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'admin_feed_review_resolve',
        arguments: { id: ids.broken, decision: 'dismiss', note: 'x', confirm: true },
      },
    });
    expect(refused.json<Rpc>().error?.message).toMatch(/Unknown tool/);
  });

  it('checks without writing unless confirmed, then decides as the key admin, audited with the key name', async () => {
    const dry = await call(writeKey, 'admin_feed_review_resolve', {
      id: ids.broken,
      decision: 'dismiss',
      note: 'The source was switched off on purpose.',
    });
    expect(dry.structuredContent).toMatchObject({
      dryRun: true,
      wouldDecide: { id: ids.broken, kind: 'source_broken', decision: 'dismiss' },
    });
    const still = await call(fullKey, 'admin_feed_review_item', { id: ids.broken });
    expect(still.structuredContent).toMatchObject({ item: { status: 'open' } });

    const done = await call(writeKey, 'admin_feed_review_resolve', {
      id: ids.broken,
      decision: 'dismiss',
      note: 'The source was switched off on purpose.',
      confirm: true,
    });
    expect(done.isError, JSON.stringify(done)).toBeFalsy();
    expect(done.structuredContent).toMatchObject({
      dryRun: false,
      item: {
        id: ids.broken,
        status: 'dismissed',
        resolvedBy: adminId,
        resolution: { decision: 'dismiss', via: 'agent', agentKeyName: 'Claude fixes' },
      },
    });
    const audits = await ctx.deps.db
      .select()
      .from(auditLog)
      .where(
        and(eq(auditLog.targetId, ids.broken), eq(auditLog.action, 'scrape.review.dismissed')),
      );
    expect(audits).toHaveLength(1);
    expect(audits[0]!.actorId).toBe(adminId);
    expect(JSON.stringify(audits[0]!.metadata)).toContain('Claude fixes');

    const added = await call(writeKey, 'admin_feed_review_resolve', {
      id: ids.team,
      decision: 'add_team',
      name: { en: 'Nova Gebeya FC' },
      shortName: 'NOVA',
      confirm: true,
    });
    expect(added.isError, JSON.stringify(added)).toBeFalsy();
    expect(added.structuredContent).toMatchObject({
      item: { status: 'resolved', resolution: { decision: 'add_team', via: 'agent' } },
    });
  });

  it('a feed_write key decides no results, prices or kickoffs, no decision a kind does not take, no closed item', async () => {
    const result = await call(writeKey, 'admin_feed_review_resolve', {
      id: ids.result,
      decision: 'dismiss',
      note: 'no',
      confirm: true,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/needs the results_write scope/);
    const noEvidence = await call(writeKey, 'admin_feed_review_resolve', {
      id: ids.result,
      decision: 'apply_result',
      confirm: true,
    });
    expect(noEvidence.isError).toBe(true);
    expect(noEvidence.content[0]!.text).toMatch(/evidence/);
    const applyResult = await call(writeKey, 'admin_feed_review_resolve', {
      id: ids.result,
      decision: 'apply_result',
      evidence: 'API-Football fixture 1: FT 1-0',
      confirm: true,
    });
    expect(applyResult.isError).toBe(true);
    expect(applyResult.content[0]!.text).toMatch(/needs the results_write scope/);
    const wrongKind = await call(writeKey, 'admin_feed_review_resolve', {
      id: ids.missing,
      decision: 'map_alias',
      targetId: '00000000-0000-4000-8000-000000000000',
      confirm: true,
    });
    expect(wrongKind.isError).toBe(true);
    expect(wrongKind.content[0]!.text).toMatch(/does not take the decision map_alias/);
    const closed = await call(writeKey, 'admin_feed_review_resolve', {
      id: ids.broken,
      decision: 'dismiss',
      note: 'again',
      confirm: true,
    });
    expect(closed.isError).toBe(true);
    expect(closed.content[0]!.text).toMatch(/already dismissed/);
    const noNote = await call(writeKey, 'admin_feed_review_resolve', {
      id: ids.missing,
      decision: 'dismiss',
      confirm: true,
    });
    expect(noNote.isError).toBe(true);
    const item = await call(fullKey, 'admin_feed_review_item', { id: ids.result });
    expect(item.structuredContent).toMatchObject({ item: { status: 'open' } });
  });

  it('acts with the role of the admin who made the key: a support key decides nothing', async () => {
    const refused = await call(supportKey, 'admin_feed_review_resolve', {
      id: ids.missing,
      decision: 'dismiss',
      note: 'The match moved to another day.',
      confirm: true,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/may not take this decision/);
  });
});

describe('admin_result_set: an agent key enters a final score (owner, 13 Dec 2026)', () => {
  it('dry run first, then the score settles the match; only with results_write, never before the match is over, never twice', async () => {
    const db = ctx.deps.db;
    const [league] = await db
      .select({ id: events.competitionId })
      .from(events)
      .where(eq(events.gameId, gameId));
    const home = await insertTeam(db, 'football', 'LIV', { en: 'Liverpool' });
    const away = await insertTeam(db, 'football', 'EVE', { en: 'Everton' });
    const over = await insertEvent(db, {
      sportId: 'football',
      competitionId: league!.id,
      homeTeamId: home,
      awayTeamId: away,
      startTime: new Date(NOW.getTime() - 3 * 3_600_000),
    });
    await insertMarket(db, over.id, '1x2', null, [
      ['1', 2000],
      ['X', 3300],
      ['2', 3600],
    ]);
    const resultsKey = (
      await createAgentKey(db, {
        name: 'Results agent',
        scopes: ['site', 'admin', 'results_write'],
        days: 30,
        adminId,
        now: NOW,
      })
    ).key;
    const item = {
      eventId: over.id,
      home: 2,
      away: 1,
      htHome: 1,
      htAway: 0,
      evidence: "BBC Sport and both clubs' sites: 2-1, 1-0 at half time",
    };
    const status = async () =>
      (
        await db
          .select({ status: events.status, home: events.scoreHome, away: events.scoreAway })
          .from(events)
          .where(eq(events.id, over.id))
      )[0];

    // A key without results_write does not even see the tool.
    const hidden = await mcp(fullKey, {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'admin_result_set', arguments: { items: [item], confirm: true } },
    });
    expect(hidden.json<Rpc<CallResult>>().result?.isError ?? true).toBe(true);

    // Dry run: nothing written.
    const dry = await call(resultsKey, 'admin_result_set', { items: [item] });
    expect(dry.structuredContent).toMatchObject({ dryRun: true, wouldPass: 1 });
    expect(await status()).toEqual({ status: 'scheduled', home: null, away: null });

    // Confirmed: the match is resulted (its bets settle), audited with the key and its evidence.
    const done = await call(resultsKey, 'admin_result_set', { items: [item], confirm: true });
    expect(done.structuredContent).toMatchObject({ dryRun: false, done: 1 });
    expect(await status()).toEqual({ status: 'finished', home: 2, away: 1 });
    const audits = await db
      .select({ metadata: auditLog.metadata })
      .from(auditLog)
      .where(and(eq(auditLog.targetType, 'event'), eq(auditLog.targetId, over.id)));
    expect(JSON.stringify(audits)).toContain('Results agent');

    // Never twice: an existing result is a person's to correct.
    const again = await call(resultsKey, 'admin_result_set', {
      items: [{ ...item, home: 3 }],
      confirm: true,
    });
    expect(again.structuredContent).toMatchObject({ results: [{ already: 'finished' }] });
    expect(await status()).toEqual({ status: 'finished', home: 2, away: 1 });

    // A match not over yet (kickoff at 12:00, now 06:00): refused; half time above full time too.
    const [early] = await db
      .select({ id: events.id })
      .from(events)
      .where(eq(events.gameId, gameId));
    const notOver = await call(resultsKey, 'admin_result_set', {
      items: [{ ...item, eventId: early!.id }],
    });
    expect(notOver.structuredContent).toMatchObject({ dryRun: true, wouldRefuse: 1 });
    const badHalf = await call(resultsKey, 'admin_result_set', {
      items: [{ ...item, htHome: 3 }],
    });
    expect(badHalf.structuredContent).toMatchObject({ wouldRefuse: 1 });
  });
});
