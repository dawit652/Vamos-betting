import { SCRAPED_FEED_PROVIDER } from '@vamos/core';
import {
  createAgentKey,
  finishRun,
  getApiFootballPricing,
  getCompetitionPolicy,
  getSource,
  loadKickoffEvidence,
  openReviewItem,
  recordKickoffConfirmation,
  schema,
  setSourceEnabled,
  setTeamRatings,
  startRun,
  upsertMarketOdds,
  upsertSource,
  writeAudit,
  type Database,
} from '@vamos/db';
import { assessKickoff, kickoffEvidenceOptions } from '@vamos/scraper';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENT_WRITES_PER_HOUR, takeAgentWrite } from '../src/modules/agent/tools';
import { seedStaff, staffLogin } from './admin-helpers';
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
 * The agent MCP's writing tools of 3 and 4 Dec 2026 (owner: "the MCP should be able to write or
 * flip switches on the admin dashboard", "Claude Code approve odds and other fixes"):
 * admin_betting_open (trading_write) opens betting only when the back office's bulk open and the
 * automatic opening's kickoff rules pass; the review decisions take the scope of each decision
 * (results_write applies results, with evidence); admin_switch_set (settings_write) flips an
 * allowlisted feed switch with the back office's permission. All act as the admin who made the
 * key, write nothing without confirm, and are audited with the key.
 */

const HOUR = 3_600_000;
const MINUTE = 60_000;
const SOURCE = 'src-agent-write';

let ctx: TestContext;
let db: Database;
let adminId: string;
const keys = {} as Record<
  'read' | 'open' | 'switch' | 'supportOpen' | 'traderSwitch' | 'results',
  string
>;
const ids = {} as Record<'league' | 'home' | 'away', string>;

interface CallResult {
  content: Array<{ type: string; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

function mcp(key: string, body: unknown) {
  return ctx.app.inject({
    method: 'POST',
    url: '/agent/mcp',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${key}`,
    },
    payload: JSON.stringify(body),
  });
}

async function call(key: string, name: string, args: Record<string, unknown> = {}) {
  const response = await mcp(key, {
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json<{ result: CallResult }>().result;
}

async function toolNames(key: string): Promise<Array<{ name: string; readOnly: unknown }>> {
  const response = await mcp(key, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  return response
    .json<{
      result: { tools: Array<{ name: string; annotations: { readOnlyHint: unknown } }> };
    }>()
    .result.tools.map((t) => ({ name: t.name, readOnly: t.annotations.readOnlyHint }));
}

async function key(role: 'admin' | 'support' | 'trader', scopes: string[], name: string) {
  const staff = role === 'admin' ? adminId : (await staffLogin(ctx, role)).id;
  return (
    await createAgentKey(db, {
      name,
      scopes,
      days: 30,
      adminId: staff,
      now: ctx.clock.now,
    })
  ).key;
}

beforeAll(async () => {
  ctx = await createTestContext();
  db = ctx.db.db;
  await seedStaff(ctx);
  adminId = (await staffLogin(ctx, 'admin')).id;
  await insertSport(db, 'football', { en: 'Football' }, 10);
  const category = await insertCategory(db, 'football', 'europe', { en: 'Europe' }, 10);
  ids.league = await insertCompetition(db, {
    sportId: 'football',
    categoryId: category,
    slug: 'uefa-europa-league',
    name: { en: 'UEFA Europa League' },
  });
  ids.home = await insertTeam(db, 'football', 'AWH', { en: 'Agent Home' });
  ids.away = await insertTeam(db, 'football', 'AWA', { en: 'Agent Away' });
  for (const team of [ids.home, ids.away]) {
    await db.transaction((tx) =>
      setTeamRatings(tx, team, { attack: 1.2, defence: 0.9, manual: 1 }, { system: 'test' }),
    );
  }
  await db.transaction((tx) =>
    upsertSource(
      tx,
      { id: SOURCE, name: 'Agent source', adapter: 'generic-json', upstream: SOURCE, config: {} },
      { system: 'test' },
    ),
  );
  keys.read = await key('admin', ['admin'], 'Reader');
  keys.open = await key('admin', ['admin', 'trading_write'], 'Claude opens');
  keys.switch = await key('admin', ['admin', 'settings_write'], 'Claude switches');
  keys.supportOpen = await key('support', ['admin', 'trading_write'], 'Support opens');
  keys.traderSwitch = await key('trader', ['admin', 'settings_write'], 'Trader switches');
  keys.results = await key('admin', ['admin', 'results_write'], 'Claude results');
}, 60_000);

afterAll(async () => {
  await ctx?.close();
});

/** Three books at 2.10 / 3.50 / 3.70: our GOOD book (6% margin) is within the 3% tolerance. */
const CONSENSUS = { '1': 2100, X: 3500, '2': 3700 } as const;
const GOOD: Array<[string, number]> = [
  ['1', 2040],
  ['X', 3400],
  ['2', 3600],
];
const BAD: Array<[string, number]> = [
  ['1', 1700],
  ['X', 3400],
  ['2', 3600],
];

async function addConsensus(eventId: string, startTime: Date): Promise<void> {
  const sourceId = `${SOURCE}-${eventId.slice(0, 8)}`;
  await db.transaction(async (tx) => {
    await upsertSource(
      tx,
      { id: sourceId, name: sourceId, adapter: 'generic-json', upstream: sourceId, config: {} },
      { system: 'test' },
    );
    await setSourceEnabled(tx, sourceId, true, { system: 'test' });
  });
  const observedAt = new Date(ctx.clock.now.getTime() - 5 * MINUTE);
  const run = await startRun(db, { sourceId, startedAt: observedAt });
  await finishRun(db, run.id, { status: 'ok', finishedAt: observedAt });
  const rows = ['pinnacle', 'betsson', 'unibet_se'].flatMap((bookmaker) =>
    (['1', 'X', '2'] as const).map((selection) => ({
      sourceKey: `match-${eventId}`,
      sport: 'football',
      competitionRaw: 'UEFA Europa League',
      homeRaw: 'Home',
      awayRaw: 'Away',
      kickoff: startTime,
      priceUpdatedAt: observedAt,
      observedAt,
      competitionId: ids.league,
      homeTeamId: ids.home,
      awayTeamId: ids.away,
      eventId,
      market: '1x2' as const,
      line: null,
      selection,
      bookmaker,
      priceMilli: CONSENSUS[selection],
    })),
  );
  await db.transaction((tx) =>
    upsertMarketOdds(tx, { sourceId, runId: run.id, rawId: null, rows }),
  );
}

/** C3: a person's confirmation of the event's start (the record the kickoff gate reads). */
async function confirmKickoff(eventId: string): Promise<void> {
  const now = ctx.clock.now;
  const evidence = (
    await loadKickoffEvidence(db, { eventIds: [eventId], ...kickoffEvidenceOptions(now) })
  ).get(eventId)!;
  const { evidenceKey } = assessKickoff({
    start: evidence.event.startTime,
    now,
    statements: evidence.statements.map((s) => ({ ...s })),
    person: null,
  });
  await db.transaction((tx) =>
    recordKickoffConfirmation(tx, {
      eventId,
      startTime: evidence.event.startTime,
      evidenceKey,
      actor: { adminId },
      via: 'trading',
    }),
  );
}

let subject = 0;
interface Made {
  eventId: string;
  itemId: string;
  feedRef: string;
}

/** A scraped, closed event with 1X2 prices, a fresh consensus, an open odds_approval item and (by default) a confirmed kickoff. */
async function make(
  opts: { prices?: Array<[string, number]>; confirmed?: boolean } = {},
): Promise<Made> {
  ctx.clock.advance(1000);
  const startTime = new Date(ctx.clock.now.getTime() + 7 * 24 * HOUR);
  const event = await insertEvent(db, {
    sportId: 'football',
    competitionId: ids.league,
    homeTeamId: ids.home,
    awayTeamId: ids.away,
    startTime,
    bettingOpen: false,
  });
  const [row] = await db
    .update(schema.events)
    .set({ feedProvider: SCRAPED_FEED_PROVIDER })
    .where(eq(schema.events.id, event.id))
    .returning({ feedRef: schema.events.feedRef });
  await insertMarket(db, event.id, '1x2', null, opts.prices ?? GOOD);
  await addConsensus(event.id, startTime);
  if (opts.confirmed !== false) await confirmKickoff(event.id);
  const { item } = await db.transaction((tx) =>
    openReviewItem(tx, {
      kind: 'odds_approval',
      subjectKey: `agent-open-${subject++}`,
      severity: 'warning',
      title: 'Open betting',
      payload: {
        eventId: event.id,
        gameId: '1',
        home: 'Agent Home',
        away: 'Agent Away',
        kickoff: startTime.toISOString(),
        reason: 'market_priced',
        markets: [],
      },
      now: ctx.clock.now,
    }),
  );
  return { eventId: event.id, itemId: item.id, feedRef: row!.feedRef };
}

const bettingOpen = async (eventId: string) =>
  (await db.select().from(schema.events).where(eq(schema.events.id, eventId)))[0]!.bettingOpen;

const itemRow = async (id: string) =>
  (await db.select().from(schema.scrapeReviewItems).where(eq(schema.scrapeReviewItems.id, id)))[0]!;

const audits = (action: string, targetId: string) =>
  db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.action, action), eq(schema.auditLog.targetId, targetId)));

interface OpenAnswer {
  dryRun: boolean;
  results: Array<{
    itemId: string;
    ok: boolean;
    kickoff: { confirmed: boolean; basis: string | null; reasons: string[] } | null;
    refused?: { code: string };
  }>;
}

describe('admin_betting_open (trading_write)', () => {
  it('is listed, as writing, only to a trading_write key', async () => {
    const read = await toolNames(keys.read);
    expect(read.map((t) => t.name)).not.toContain('admin_betting_open');
    expect(read.map((t) => t.name)).not.toContain('admin_switch_set');
    expect(read.map((t) => t.name)).toContain('admin_feed_competitions');
    const open = await toolNames(keys.open);
    expect(open.find((t) => t.name === 'admin_betting_open')).toEqual({
      name: 'admin_betting_open',
      readOnly: false,
    });
    expect(open.map((t) => t.name)).not.toContain('admin_switch_set');
    // It also decides price moves and kickoffs in the review queue (owner, 4 Dec 2026).
    expect(open.map((t) => t.name)).toContain('admin_feed_review_resolve');
  });

  it('a dry run checks everything, says what it would do and writes nothing', async () => {
    const one = await make();
    const unconfirmed = await make({ confirmed: false });
    const answer = await call(keys.open, 'admin_betting_open', {
      itemIds: [one.itemId, unconfirmed.itemId],
    });
    expect(answer.isError).toBeUndefined();
    const body = answer.structuredContent as unknown as OpenAnswer & { wouldOpen: number };
    expect(body).toMatchObject({ dryRun: true, wouldOpen: 1, wouldRefuse: 1 });
    expect(body.results[0]).toMatchObject({
      itemId: one.itemId,
      ok: true,
      kickoff: { confirmed: true, basis: 'C3' },
    });
    expect(body.results[1]).toMatchObject({
      itemId: unconfirmed.itemId,
      ok: false,
      refused: { code: 'kickoff_unconfirmed' },
      kickoff: { confirmed: false },
    });
    expect(await bettingOpen(one.eventId)).toBe(false);
    expect((await itemRow(one.itemId)).status).toBe('open');
    expect(await audits('scrape.review.open_batch', one.eventId)).toHaveLength(0);
    expect(await audits('catalog.event.betting_opened', one.eventId)).toHaveLength(0);
  });

  it('with confirm opens betting as the key admin, audited with the key and the kickoff basis', async () => {
    const one = await make();
    const answer = await call(keys.open, 'admin_betting_open', {
      itemIds: [one.itemId],
      confirm: true,
    });
    expect(answer.structuredContent).toMatchObject({ dryRun: false, opened: 1, refused: 0 });
    expect(await bettingOpen(one.eventId)).toBe(true);
    const item = await itemRow(one.itemId);
    expect(item.status).toBe('resolved');
    expect(JSON.parse(item.resolution!)).toMatchObject({
      decision: 'open_betting',
      batch: true,
      via: 'agent',
      agentKeyName: 'Claude opens',
      by: adminId,
    });
    const [audit] = await audits('scrape.review.open_batch', one.eventId);
    expect(audit).toMatchObject({ actorType: 'admin', actorId: adminId });
    expect(audit!.metadata).toMatchObject({ kickoffBasis: 'C3', agentKeyName: 'Claude opens' });
    expect(await audits('catalog.event.betting_opened', one.eventId)).toHaveLength(1);
    // Opened once: a second call finds the item closed.
    const again = await call(keys.open, 'admin_betting_open', {
      itemIds: [one.itemId],
      confirm: true,
    });
    expect((again.structuredContent as unknown as OpenAnswer).results[0]).toMatchObject({
      ok: false,
      refused: { code: 'review_closed' },
    });
  });

  it('refuses what the bulk open refuses and what the automatic opening would not do', async () => {
    const unconfirmed = await make({ confirmed: false });
    const bad = await make({ prices: BAD });
    const question = await make();
    await db.transaction((tx) =>
      openReviewItem(tx, {
        kind: 'kickoff_change',
        subjectKey: question.feedRef,
        severity: 'warning',
        title: 'Kickoff moved',
        payload: {
          eventId: question.eventId,
          gameId: '1',
          currentKickoff: new Date(ctx.clock.now.getTime() + 7 * 24 * HOUR).toISOString(),
          proposedKickoff: new Date(ctx.clock.now.getTime() + 8 * 24 * HOUR).toISOString(),
          sources: [],
        },
        now: ctx.clock.now,
      }),
    );
    const closedByPerson = await make();
    await writeAudit(db, {
      actorType: 'admin',
      actorId: adminId,
      action: 'catalog.event.betting_closed',
      targetType: 'event',
      targetId: closedByPerson.eventId,
      metadata: {},
      ip: null,
    });
    const answer = await call(keys.open, 'admin_betting_open', {
      itemIds: [unconfirmed.itemId, bad.itemId, question.itemId, closedByPerson.itemId],
      confirm: true,
    });
    const body = answer.structuredContent as unknown as OpenAnswer;
    expect(body.results.map((r) => r.refused?.code)).toEqual([
      'kickoff_unconfirmed',
      'out_of_tolerance',
      'kickoff_question',
      'person_closed',
    ]);
    for (const made of [unconfirmed, bad, question, closedByPerson]) {
      expect(await bettingOpen(made.eventId)).toBe(false);
      expect((await itemRow(made.itemId)).status).toBe('open');
    }
  });

  it("refuses a key whose admin's role cannot open betting", async () => {
    const one = await make();
    const answer = await call(keys.supportOpen, 'admin_betting_open', {
      itemIds: [one.itemId],
      confirm: true,
    });
    expect(answer.isError).toBe(true);
    expect(await bettingOpen(one.eventId)).toBe(false);
  });

  it('counts each item against the hourly writes, all or none', () => {
    const keyId = 'unit-test-key';
    const t = Date.parse('2026-12-03T10:00:00Z');
    expect(takeAgentWrite(keyId, t, AGENT_WRITES_PER_HOUR - 1)).toBe(true);
    expect(takeAgentWrite(keyId, t, 2)).toBe(false);
    expect(takeAgentWrite(keyId, t, 1)).toBe(true);
    expect(takeAgentWrite(keyId, t, 1)).toBe(false);
    expect(takeAgentWrite(keyId, t + HOUR, 1)).toBe(true);
  });
});

describe('admin_switch_set (settings_write)', () => {
  it('is listed, as writing, only to a settings_write key', async () => {
    const tools = await toolNames(keys.switch);
    expect(tools.find((t) => t.name === 'admin_switch_set')?.readOnly).toBe(false);
    expect(tools.map((t) => t.name)).not.toContain('admin_betting_open');
  });

  it("flips a competition's auto open: dry run first, then audited with the key", async () => {
    const competitions = await call(keys.read, 'admin_feed_competitions', { q: 'europa' });
    expect(competitions.structuredContent).toMatchObject({
      total: 1,
      competitions: [{ id: ids.league, autoOpen: false, configured: false }],
    });
    const dry = await call(keys.switch, 'admin_switch_set', {
      switch: 'competition_auto_open',
      id: ids.league,
      on: true,
    });
    expect(dry.structuredContent).toMatchObject({
      dryRun: true,
      wouldChange: { from: false, to: true, target: { id: ids.league } },
    });
    expect((await getCompetitionPolicy(db, ids.league)).autoOpen).toBe(false);
    const done = await call(keys.switch, 'admin_switch_set', {
      switch: 'competition_auto_open',
      id: ids.league,
      on: true,
      confirm: true,
    });
    expect(done.structuredContent).toMatchObject({ dryRun: false, changed: true, now: true });
    expect((await getCompetitionPolicy(db, ids.league)).autoOpen).toBe(true);
    const [audit] = await audits('agent.switch_set', ids.league);
    expect(audit).toMatchObject({ actorType: 'admin', actorId: adminId });
    expect(audit!.metadata).toMatchObject({
      switch: 'competition_auto_open',
      from: false,
      to: true,
      agentKeyName: 'Claude switches',
    });
    const same = await call(keys.switch, 'admin_switch_set', {
      switch: 'competition_auto_open',
      id: ids.league,
      on: true,
      confirm: true,
    });
    expect(same.structuredContent).toMatchObject({ changed: false });
  });

  it("uses the back office's permission: a trader may only turn things off", async () => {
    const on = await call(keys.traderSwitch, 'admin_switch_set', {
      switch: 'competition_enabled',
      id: ids.league,
      on: true,
      confirm: true,
    });
    expect(on.isError).toBe(true);
    expect((await getCompetitionPolicy(db, ids.league)).enabled).toBe(false);
    const off = await call(keys.traderSwitch, 'admin_switch_set', {
      switch: 'competition_auto_open',
      id: ids.league,
      on: false,
      confirm: true,
    });
    expect(off.structuredContent).toMatchObject({ changed: true, now: false });
  });

  it('turns a source and the API-Football prices on and off', async () => {
    const source = await call(keys.switch, 'admin_switch_set', {
      switch: 'source_enabled',
      id: SOURCE,
      on: true,
      confirm: true,
    });
    expect(source.structuredContent).toMatchObject({ changed: true, now: true });
    expect((await getSource(db, SOURCE))!.enabled).toBe(true);
    const before = (await getApiFootballPricing(db)).enabled;
    const prices = await call(keys.switch, 'admin_switch_set', {
      switch: 'apifootball_pricing',
      on: !before,
      confirm: true,
    });
    expect(prices.structuredContent).toMatchObject({ changed: true, now: !before });
    expect((await getApiFootballPricing(db)).enabled).toBe(!before);
  });

  it('refuses unknown targets and switches outside the allowlist', async () => {
    const noId = await call(keys.switch, 'admin_switch_set', {
      switch: 'competition_enabled',
      on: true,
    });
    expect(noId.isError).toBe(true);
    const unknown = await call(keys.switch, 'admin_switch_set', {
      switch: 'source_enabled',
      id: 'no-such-source',
      on: true,
    });
    expect(unknown.isError).toBe(true);
    const outside = await call(keys.switch, 'admin_switch_set', {
      switch: 'competition_auto_results',
      id: ids.league,
      on: true,
    });
    expect(outside.isError).toBe(true);
  });
});

describe('review decisions by scope (owner, 4 Dec 2026)', () => {
  async function item(kind: 'result_unverified' | 'kickoff_change', payload: object) {
    ctx.clock.advance(1000);
    const { item: opened } = await db.transaction((tx) =>
      openReviewItem(tx, {
        kind,
        subjectKey: `agent-decide-${subject++}`,
        severity: 'warning',
        title: `Item ${kind}`,
        payload: payload as Record<string, unknown>,
        now: ctx.clock.now,
      }),
    );
    return opened.id;
  }
  const kickoffChange = (hours: number) => {
    const current = new Date(ctx.clock.now.getTime() + 48 * HOUR);
    return item('kickoff_change', {
      eventId: '00000000-0000-4000-8000-000000000001',
      currentKickoff: current.toISOString(),
      proposedKickoff: new Date(current.getTime() + hours * HOUR).toISOString(),
      sources: [],
      hasBets: false,
    });
  };

  it('lists the decision tools to a results_write key, not the opening or switch tools', async () => {
    const names = (await toolNames(keys.results)).map((t) => t.name);
    expect(names).toContain('admin_feed_review_resolve');
    expect(names).toContain('admin_feed_review_resolve_many');
    expect(names).not.toContain('admin_betting_open');
    expect(names).not.toContain('admin_switch_set');
  });

  it('results_write applies a result with its evidence, recorded with the key', async () => {
    const id = await item('result_unverified', { eventId: null, score: { home: 2, away: 1 } });
    const evidence = 'API-Football fixture 99: FT 2-1; UEFA match centre: 2-1';
    const done = await call(keys.results, 'admin_feed_review_resolve', {
      id,
      decision: 'apply_result',
      evidence,
      confirm: true,
    });
    expect(done.isError, JSON.stringify(done)).toBeFalsy();
    const row = await itemRow(id);
    expect(row.status).toBe('resolved');
    expect(JSON.parse(row.resolution!)).toMatchObject({
      decision: 'apply_result',
      via: 'agent',
      agentKeyName: 'Claude results',
      agentEvidence: evidence,
      by: adminId,
    });
    // A trading_write key may not.
    const other = await item('result_unverified', { eventId: null, score: { home: 0, away: 0 } });
    const refused = await call(keys.open, 'admin_feed_review_resolve', {
      id: other,
      decision: 'apply_result',
      evidence,
      confirm: true,
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/needs the results_write scope/);
    expect((await itemRow(other)).status).toBe('open');
  });

  it('trading_write dismisses a kickoff change only when it would make the kickoff later', async () => {
    const later = await kickoffChange(2);
    const earlier = await kickoffChange(-2);
    const answer = await call(keys.open, 'admin_feed_review_resolve_many', {
      items: [
        { id: later, decision: 'dismiss', note: 'Our earlier kickoff closes betting in time.' },
        { id: earlier, decision: 'dismiss', note: 'Trying to keep the later kickoff.' },
      ],
      confirm: true,
    });
    expect(answer.structuredContent).toMatchObject({ dryRun: false, decided: 1, refused: 1 });
    const results = (answer.structuredContent as { results: Array<{ ok: boolean }> }).results;
    expect(results.map((r) => r.ok)).toEqual([true, false]);
    expect((await itemRow(later)).status).toBe('dismissed');
    expect((await itemRow(earlier)).status).toBe('open');
  });

  it('a dry run of several decisions writes nothing', async () => {
    const id = await item('result_unverified', { eventId: null, score: { home: 1, away: 1 } });
    const answer = await call(keys.results, 'admin_feed_review_resolve_many', {
      items: [{ id, decision: 'dismiss', note: 'The match was abandoned; no result.' }],
    });
    expect(answer.structuredContent).toMatchObject({ dryRun: true, wouldDecide: 1 });
    expect((await itemRow(id)).status).toBe('open');
    const twice = await call(keys.results, 'admin_feed_review_resolve_many', {
      items: [
        { id, decision: 'dismiss', note: 'one' },
        { id, decision: 'dismiss', note: 'two' },
      ],
    });
    expect(twice.isError).toBe(true);
  });
});
