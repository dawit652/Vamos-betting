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
  upsertObservation,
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
  | 'read'
  | 'open'
  | 'switch'
  | 'supportOpen'
  | 'traderSwitch'
  | 'results'
  | 'merge'
  | 'supportMerge',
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
  keys.merge = await key('admin', ['admin', 'feed_write'], 'Claude merges');
  keys.supportMerge = await key('support', ['admin', 'feed_write'], 'Support merges');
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

describe('admin_kickoff_evidence (admin, read only)', () => {
  interface EvidenceAnswer {
    events: Array<{
      eventId: string;
      found: boolean;
      kickoff?: { confirmed: boolean; basis: string | null; reasons: string[] };
      statements?: Array<{ sourceId: string; sourceFresh: boolean }>;
      sightings?: Array<{ sourceId: string; listed: boolean; sourceEnabled: boolean }>;
      person?: { startTime: string } | null;
    }>;
    sources: Array<{ sourceId: string; healthy: boolean; known: boolean; fresh: boolean }>;
  }

  /** A source with an ok run that saw the event's pairing (`listed`), or did not in its latest run. */
  async function sighting(made: Made, sourceId: string, seenInLatestRun: boolean) {
    await db.transaction(async (tx) => {
      await upsertSource(
        tx,
        { id: sourceId, name: sourceId, adapter: 'generic-json', upstream: sourceId, config: {} },
        { system: 'test' },
      );
      await setSourceEnabled(tx, sourceId, true, { system: 'test' });
    });
    const [event] = await db
      .select({ startTime: schema.events.startTime })
      .from(schema.events)
      .where(eq(schema.events.id, made.eventId));
    const first = new Date(ctx.clock.now.getTime() - 30 * MINUTE);
    const run = await startRun(db, { sourceId, startedAt: first });
    await db.transaction((tx) =>
      upsertObservation(tx, {
        kind: 'fixture',
        sourceId,
        runId: run.id,
        sourceKey: `k-${made.eventId}`,
        sport: 'football',
        competitionRaw: 'UEFA Europa League',
        homeRaw: 'Agent Home',
        awayRaw: 'Agent Away',
        kickoff: event!.startTime,
        status: 'scheduled',
        observedAt: first,
        competitionId: ids.league,
        homeTeamId: ids.home,
        awayTeamId: ids.away,
      }),
    );
    await finishRun(db, run.id, { status: 'ok', finishedAt: first });
    if (!seenInLatestRun) {
      const later = new Date(ctx.clock.now.getTime() - 5 * MINUTE);
      const next = await startRun(db, { sourceId, startedAt: later });
      await finishRun(db, next.id, { status: 'ok', finishedAt: later });
    }
  }

  it('shows the verdict, the statements, every sighting and the freshness of each source', async () => {
    const made = await make({ confirmed: false });
    await sighting(made, `seen-${made.eventId.slice(0, 8)}`, true);
    await sighting(made, `gone-${made.eventId.slice(0, 8)}`, false);
    const missing = '00000000-0000-4000-8000-000000000000';
    const answer = await call(keys.read, 'admin_kickoff_evidence', {
      eventIds: [made.eventId, missing],
    });
    expect(answer.isError).toBeUndefined();
    const body = answer.structuredContent as unknown as EvidenceAnswer;
    const [event, absent] = body.events;
    expect(absent).toEqual({ eventId: missing, found: false });
    expect(event).toMatchObject({ eventId: made.eventId, found: true, person: null });
    // The one listed statement comes from a source that has not proved it follows matches to
    // their end (not known), so it cannot confirm: the reason an agent sees as source_not_fresh.
    expect(event!.kickoff).toMatchObject({ confirmed: false, reasons: ['source_not_fresh'] });
    expect(event!.statements).toEqual([
      expect.objectContaining({ sourceId: `seen-${made.eventId.slice(0, 8)}`, sourceFresh: false }),
    ]);
    expect(event!.sightings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceId: `seen-${made.eventId.slice(0, 8)}`, listed: true }),
        expect.objectContaining({ sourceId: `gone-${made.eventId.slice(0, 8)}`, listed: false }),
      ]),
    );
    expect(body.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: `seen-${made.eventId.slice(0, 8)}`,
          healthy: true,
          known: false,
          fresh: false,
        }),
      ]),
    );

    await confirmKickoff(made.eventId);
    const after = (await call(keys.read, 'admin_kickoff_evidence', { eventIds: [made.eventId] }))
      .structuredContent as unknown as EvidenceAnswer;
    expect(after.events[0]).toMatchObject({
      kickoff: { confirmed: true, basis: 'C3' },
      person: { startTime: expect.any(String) },
    });
  });

  it('is a read tool of every admin key and of no site key', async () => {
    expect(await toolNames(keys.read)).toContainEqual({
      name: 'admin_kickoff_evidence',
      readOnly: true,
    });
  });
});

describe('admin_kickoff_confirm (trading_write)', () => {
  interface ConfirmAnswer {
    dryRun: boolean;
    results: Array<{ eventId: string; ok: boolean; refused?: { code: string } }>;
  }
  const startOf = async (eventId: string) =>
    (
      await db
        .select({ startTime: schema.events.startTime })
        .from(schema.events)
        .where(eq(schema.events.id, eventId))
    )[0]!.startTime.toISOString();
  const EVIDENCE = 'API-Football fixture 123: same kickoff; competition site: same kickoff';

  it('confirms an unconfirmed kickoff (C3) after a dry run, audited with the key; then it opens', async () => {
    const made = await make({ confirmed: false });
    const start = await startOf(made.eventId);
    const dry = await call(keys.open, 'admin_kickoff_confirm', {
      items: [{ eventId: made.eventId, start, evidence: EVIDENCE }],
    });
    expect(dry.structuredContent).toMatchObject({
      dryRun: true,
      wouldPass: 1,
      results: [{ eventId: made.eventId, ok: true, wouldConfirm: true }],
    });
    expect(await audits('scrape.fixture.kickoff_confirmed', made.eventId)).toHaveLength(0);

    const done = await call(keys.open, 'admin_kickoff_confirm', {
      items: [{ eventId: made.eventId, start, evidence: EVIDENCE }],
      confirm: true,
    });
    expect(done.structuredContent).toMatchObject({
      dryRun: false,
      done: 1,
      results: [{ ok: true, confirmed: true, basis: 'C3' }],
    });
    const [record] = await audits('scrape.fixture.kickoff_confirmed', made.eventId);
    expect(record).toMatchObject({ actorId: adminId });
    expect(record!.metadata).toMatchObject({
      startTime: start,
      via: 'agent',
      agentKeyName: 'Claude opens',
      agentEvidence: EVIDENCE,
    });
    // Confirming again changes nothing.
    const again = await call(keys.open, 'admin_kickoff_confirm', {
      items: [{ eventId: made.eventId, start, evidence: EVIDENCE }],
      confirm: true,
    });
    expect(again.structuredContent).toMatchObject({ results: [{ ok: true, already: 'C3' }] });
    // The opening's K2 guard now passes.
    const open = await call(keys.open, 'admin_betting_open', {
      itemIds: [made.itemId],
      confirm: true,
    });
    expect(open.structuredContent).toMatchObject({ opened: 1 });
    expect(await bettingOpen(made.eventId)).toBe(true);
  });

  it('refuses another start, a kickoff question, a started match and a read-only key', async () => {
    const made = await make({ confirmed: false });
    const start = await startOf(made.eventId);
    const other = new Date(Date.parse(start) + HOUR).toISOString();
    const differs = (
      await call(keys.open, 'admin_kickoff_confirm', {
        items: [{ eventId: made.eventId, start: other, evidence: EVIDENCE }],
        confirm: true,
      })
    ).structuredContent as unknown as ConfirmAnswer;
    expect(differs.results[0]).toMatchObject({ ok: false, refused: { code: 'start_differs' } });

    await db.transaction((tx) =>
      openReviewItem(tx, {
        kind: 'kickoff_change',
        subjectKey: made.feedRef,
        severity: 'warning',
        title: 'Kickoff moved',
        payload: {
          eventId: made.eventId,
          currentKickoff: start,
          proposedKickoff: other,
          sources: [],
          hasBets: false,
        },
        now: ctx.clock.now,
      }),
    );
    const question = (
      await call(keys.open, 'admin_kickoff_confirm', {
        items: [{ eventId: made.eventId, start, evidence: EVIDENCE }],
      })
    ).structuredContent as unknown as ConfirmAnswer;
    expect(question.results[0]).toMatchObject({ ok: false, refused: { code: 'kickoff_question' } });

    const soon = await make({ confirmed: false });
    await db
      .update(schema.events)
      .set({ startTime: new Date(ctx.clock.now.getTime() + 5 * MINUTE) })
      .where(eq(schema.events.id, soon.eventId));
    const late = (
      await call(keys.open, 'admin_kickoff_confirm', {
        items: [{ eventId: soon.eventId, start: await startOf(soon.eventId), evidence: EVIDENCE }],
      })
    ).structuredContent as unknown as ConfirmAnswer;
    expect(late.results[0]).toMatchObject({ ok: false, refused: { code: 'too_late' } });

    expect((await toolNames(keys.read)).map((t) => t.name)).not.toContain('admin_kickoff_confirm');
    const short = await call(keys.open, 'admin_kickoff_confirm', {
      items: [{ eventId: made.eventId, start, evidence: 'trust me' }],
    });
    expect(short.isError).toBe(true);
  });
});

describe('admin_team_ratings_set (trading_write)', () => {
  const ratingsOf = async (teamId: string) =>
    (
      await db
        .select({ ratings: schema.teams.ratings })
        .from(schema.teams)
        .where(eq(schema.teams.id, teamId))
    )[0]!.ratings;
  const EVIDENCE = 'Fitted to API-Football 1X2 prices of its last 6 matches (9 books)';

  it('a dry run shows before and after and keeps nothing; confirm writes manual ratings, audited', async () => {
    const team = await insertTeam(db, 'football', 'RTA', { en: 'Rated Team' });
    const dry = await call(keys.open, 'admin_team_ratings_set', {
      items: [{ teamId: team, attack: 1.3, defence: 0.85, matches: 6, evidence: EVIDENCE }],
    });
    expect(dry.structuredContent).toMatchObject({
      dryRun: true,
      wouldPass: 1,
      results: [{ ok: true, before: null, after: { attack: 1.3, defence: 0.85, manual: 1 } }],
    });
    expect(await ratingsOf(team)).toBeNull();

    const done = await call(keys.open, 'admin_team_ratings_set', {
      items: [{ teamId: team, attack: 1.3, defence: 0.85, matches: 6, evidence: EVIDENCE }],
      confirm: true,
    });
    expect(done.structuredContent).toMatchObject({ dryRun: false, done: 1 });
    expect(await ratingsOf(team)).toMatchObject({
      attack: 1.3,
      defence: 0.85,
      matches: 6,
      manual: 1,
    });
    const [audit] = await audits('agent.ratings_set', team);
    expect(audit!.metadata).toMatchObject({
      agentKeyName: 'Claude opens',
      agentEvidence: EVIDENCE,
    });
  });

  it("refuses a rating out of the band, and a key whose admin's role cannot set prices", async () => {
    const team = await insertTeam(db, 'football', 'RTB', { en: 'Banded Team' });
    const out = await call(keys.open, 'admin_team_ratings_set', {
      items: [{ teamId: team, attack: 50, defence: 1, evidence: EVIDENCE }],
      confirm: true,
    });
    expect(out.structuredContent).toMatchObject({
      results: [{ ok: false, refused: { code: 'rating_out_of_band' } }],
    });
    expect(await ratingsOf(team)).toBeNull();
    const support = await call(keys.supportOpen, 'admin_team_ratings_set', {
      items: [{ teamId: team, attack: 1.1, defence: 1, evidence: EVIDENCE }],
    });
    expect(support.isError).toBe(true);
  });
});

describe('admin_feed_teams and admin_teams_merge (Fix E, feed_write)', () => {
  const EVIDENCE = 'The same club: Bergen, Norway; API-Football team 319 "Brann" (league 103)';
  const teamRow = async (id: string) =>
    (await db.select().from(schema.teams).where(eq(schema.teams.id, id)))[0];
  const eventStatus = async (id: string) =>
    (await db.select().from(schema.events).where(eq(schema.events.id, id)))[0]!;

  it('lists the merge only to a feed_write key, as writing', async () => {
    expect(
      (await toolNames(keys.merge)).find((t) => t.name === 'admin_teams_merge')?.readOnly,
    ).toBe(false);
    expect((await toolNames(keys.read)).map((t) => t.name)).not.toContain('admin_teams_merge');
  });

  it('finds the duplicate, previews the merge, then merges it audited with the key', async () => {
    const keep = await insertTeam(db, 'football', 'SK Brann', { en: 'SK Brann' });
    const drop = await insertTeam(db, 'football', 'Brann', { en: 'Brann' });
    const opponent = await insertTeam(db, 'football', 'MOL', { en: 'Molde' });
    const start = new Date(ctx.clock.now.getTime() + 72 * HOUR);
    const kept = await insertEvent(db, {
      sportId: 'football',
      competitionId: ids.league,
      homeTeamId: drop,
      awayTeamId: opponent,
      startTime: start,
    });
    const copy = await insertEvent(db, {
      sportId: 'football',
      competitionId: ids.league,
      homeTeamId: keep,
      awayTeamId: opponent,
      startTime: start,
    });

    const found = await call(keys.read, 'admin_feed_teams', { q: 'brann' });
    expect(found.structuredContent).toMatchObject({
      total: 2,
      teams: [
        { id: drop, openEvents: 1 },
        { id: keep, openEvents: 1 },
      ],
    });

    const item = { keepTeamId: keep, dropTeamId: drop, evidence: EVIDENCE };
    const dry = await call(keys.merge, 'admin_teams_merge', { items: [item] });
    expect(dry.structuredContent).toMatchObject({
      dryRun: true,
      wouldPass: 1,
      results: [{ ok: true, eventsMoved: 1, twins: [{ cancelledEventId: copy.id }] }],
    });
    expect((await eventStatus(copy.id)).status).toBe('scheduled');
    expect(await teamRow(drop)).toBeDefined();

    const done = await call(keys.merge, 'admin_teams_merge', { items: [item], confirm: true });
    expect(done.structuredContent).toMatchObject({ dryRun: false, done: 1 });
    expect((await eventStatus(kept.id)).homeTeamId).toBe(keep);
    expect((await eventStatus(copy.id)).status).toBe('cancelled');
    expect(await teamRow(drop)).toBeUndefined();
    const [audit] = await audits('agent.teams_merged', keep);
    expect(audit!.metadata).toMatchObject({
      dropTeamId: drop,
      agentKeyName: 'Claude merges',
      agentEvidence: EVIDENCE,
    });

    // Again: the duplicate is gone, so the back office's 404 comes back per item.
    const again = await call(keys.merge, 'admin_teams_merge', { items: [item], confirm: true });
    expect(again.structuredContent).toMatchObject({ done: 0, results: [{ ok: false }] });
  });

  it("refuses a key whose admin's role cannot write aliases", async () => {
    const a = await insertTeam(db, 'football', 'SPA', { en: 'Support Alpha' });
    const b = await insertTeam(db, 'football', 'SPB', { en: 'Support Alpha FC' });
    const out = await call(keys.supportMerge, 'admin_teams_merge', {
      items: [{ keepTeamId: a, dropTeamId: b, evidence: EVIDENCE }],
    });
    expect(out.isError).toBe(true);
    expect(await teamRow(b)).toBeDefined();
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

  it("sets a competition's price source (H5): on is the market, off our model; a trader may only turn it off", async () => {
    const asTrader = await call(keys.traderSwitch, 'admin_switch_set', {
      switch: 'competition_market_pricing',
      id: ids.league,
      on: true,
      confirm: true,
    });
    expect(asTrader.isError).toBe(true);
    expect((await getCompetitionPolicy(db, ids.league)).pricingSource).toBe('model');
    const on = await call(keys.switch, 'admin_switch_set', {
      switch: 'competition_market_pricing',
      id: ids.league,
      on: true,
      confirm: true,
    });
    expect(on.structuredContent).toMatchObject({ changed: true, now: true });
    expect((await getCompetitionPolicy(db, ids.league)).pricingSource).toBe('market');
    const [audit] = (await audits('agent.switch_set', ids.league)).filter(
      (a) => (a.metadata as { switch?: string }).switch === 'competition_market_pricing',
    );
    expect(audit!.metadata).toMatchObject({
      from: false,
      to: true,
      agentKeyName: 'Claude switches',
    });
    const off = await call(keys.traderSwitch, 'admin_switch_set', {
      switch: 'competition_market_pricing',
      id: ids.league,
      on: false,
      confirm: true,
    });
    expect(off.structuredContent).toMatchObject({ changed: true, now: false });
    expect((await getCompetitionPolicy(db, ids.league)).pricingSource).toBe('model');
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

  it('trading_write dismisses a kickoff change; one reporting an earlier kickoff only with evidence', async () => {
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
    expect(JSON.stringify(results[1])).toContain('name in evidence');
    expect((await itemRow(later)).status).toBe('dismissed');
    expect((await itemRow(earlier)).status).toBe('open');

    const withEvidence = await call(keys.open, 'admin_feed_review_resolve', {
      id: earlier,
      decision: 'dismiss',
      note: 'The earlier time was a typo at one source.',
      evidence: 'API-Football fixture 99: 18:00 UTC; club site: 18:00 UTC; ours is right',
      confirm: true,
    });
    expect(withEvidence.isError).toBeUndefined();
    const row = await itemRow(earlier);
    expect(row.status).toBe('dismissed');
    expect(JSON.parse(row.resolution!)).toMatchObject({
      agentEvidence: 'API-Football fixture 99: 18:00 UTC; club site: 18:00 UTC; ours is right',
    });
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

describe('apply_kickoff takes any time a source gives and records the confirmation (H2)', () => {
  const EVIDENCE = 'Club site and Sky Sports: kickoff two hours after the placeholder';

  /** `sourceId` (enabled, an ok run that listed it) says the match starts at `kickoff`. */
  async function says(made: Made, sourceId: string, kickoff: Date) {
    await db.transaction(async (tx) => {
      await upsertSource(
        tx,
        { id: sourceId, name: sourceId, adapter: 'generic-json', upstream: sourceId, config: {} },
        { system: 'test' },
      );
      await setSourceEnabled(tx, sourceId, true, { system: 'test' });
    });
    const at = new Date(ctx.clock.now.getTime() - 30 * MINUTE);
    const run = await startRun(db, { sourceId, startedAt: at });
    await db.transaction((tx) =>
      upsertObservation(tx, {
        kind: 'fixture',
        sourceId,
        runId: run.id,
        sourceKey: `k-${made.eventId}`,
        sport: 'football',
        competitionRaw: 'UEFA Europa League',
        homeRaw: 'Agent Home',
        awayRaw: 'Agent Away',
        kickoff,
        status: 'scheduled',
        observedAt: at,
        competitionId: ids.league,
        homeTeamId: ids.home,
        awayTeamId: ids.away,
      }),
    );
    await finishRun(db, run.id, { status: 'ok', finishedAt: at });
  }

  async function kickoffItem(made: Made, start: Date, proposed: Date): Promise<string> {
    const { item } = await db.transaction((tx) =>
      openReviewItem(tx, {
        kind: 'kickoff_change',
        subjectKey: made.feedRef,
        severity: 'warning',
        title: 'Kickoff change proposed',
        payload: {
          eventId: made.eventId,
          currentKickoff: start.toISOString(),
          proposedKickoff: proposed.toISOString(),
          sources: [],
          hasBets: false,
        },
        now: ctx.clock.now,
      }),
    );
    return item.id;
  }

  it('moves to a later source time, records C3 with the evidence; K2 then holds on it', async () => {
    const made = await make({ confirmed: false });
    const [row] = await db
      .select({ startTime: schema.events.startTime })
      .from(schema.events)
      .where(eq(schema.events.id, made.eventId));
    const start = row!.startTime;
    const real = new Date(start.getTime() + 2 * HOUR);
    const tag = made.eventId.slice(0, 8);
    await says(made, `placeholder-${tag}`, start);
    await says(made, `real-${tag}`, real);
    const itemId = await kickoffItem(made, start, start);

    const invented = await call(keys.open, 'admin_feed_review_resolve', {
      id: itemId,
      decision: 'apply_kickoff',
      kickoff: new Date(start.getTime() + 3 * HOUR).toISOString(),
      evidence: EVIDENCE,
      confirm: true,
    });
    expect(invented.isError).toBe(true);
    expect(JSON.stringify(invented.content)).toContain('No source of ours gives that kickoff');
    expect((await itemRow(itemId)).status).toBe('open');

    const done = await call(keys.open, 'admin_feed_review_resolve', {
      id: itemId,
      decision: 'apply_kickoff',
      kickoff: real.toISOString(),
      evidence: EVIDENCE,
      confirm: true,
    });
    expect(done.isError).toBeUndefined();
    const [moved] = await db
      .select({ startTime: schema.events.startTime })
      .from(schema.events)
      .where(eq(schema.events.id, made.eventId));
    expect(moved!.startTime.toISOString()).toBe(real.toISOString());
    const { resolution } = await itemRow(itemId);
    expect(typeof resolution === 'string' ? JSON.parse(resolution) : resolution).toMatchObject({
      decision: 'apply_kickoff',
      kickoff: real.toISOString(),
      confirmed: 'C3',
    });
    const [record] = await audits('scrape.fixture.kickoff_confirmed', made.eventId);
    expect(record).toMatchObject({ actorId: adminId });
    expect(record!.metadata).toMatchObject({
      startTime: real.toISOString(),
      via: 'agent',
      itemId,
      agentKeyName: 'Claude opens',
      agentEvidence: EVIDENCE,
    });
    // The placeholder's earlier time is answered: K2 confirms on the person's record (C3).
    const evidence = (
      await loadKickoffEvidence(db, {
        eventIds: [made.eventId],
        ...kickoffEvidenceOptions(ctx.clock.now),
      })
    ).get(made.eventId)!;
    const k2 = assessKickoff({
      start: evidence.event.startTime,
      now: ctx.clock.now,
      statements: evidence.statements,
      person: evidence.person,
    });
    expect(k2).toMatchObject({ confirmed: true, basis: 'C3', earlier: [] });
  });
});
