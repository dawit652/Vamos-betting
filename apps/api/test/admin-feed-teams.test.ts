import {
  ApiErrorSchema,
  MergeTeamsResponse,
  TeamSearchResponse,
  type StaffRole,
} from '@vamos/contracts';
import { schema, type Database } from '@vamos/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BACK_OFFICE_ROLES,
  asStaff,
  seedStaff,
  staffLogin,
  type StaffSession,
} from './admin-helpers';
import {
  insertCategory,
  insertCompetition,
  insertEvent,
  insertSport,
  insertTeam,
} from './fixtures';
import { createTestContext, type TestContext } from './helpers';

/** Fix E (P3): the back office finds duplicate teams and merges one into the other. */

const HOUR = 3_600_000;
const ABSENT_ID = '00000000-0000-4000-8000-000000000000';

let ctx: TestContext;
let db: Database;
let league: string;
const staff = new Map<StaffRole, StaffSession>();
const as = (role: StaffRole) => staff.get(role)!;

beforeAll(async () => {
  ctx = await createTestContext();
  db = ctx.db.db;
  await seedStaff(ctx);
  for (const role of BACK_OFFICE_ROLES) staff.set(role, await staffLogin(ctx, role));
  await insertSport(db, 'football', { en: 'Football' }, 10);
  const category = await insertCategory(db, 'football', 'norway', { en: 'Norway' }, 10);
  league = await insertCompetition(db, {
    sportId: 'football',
    categoryId: category,
    slug: 'eliteserien',
    name: { en: 'Eliteserien' },
  });
}, 60_000);

afterAll(async () => {
  await ctx?.close();
});

const errorOf = (response: { json(): unknown }) => ApiErrorSchema.parse(response.json()).error;

const match = (home: string, away: string, hours = 72) =>
  insertEvent(db, {
    sportId: 'football',
    competitionId: league,
    homeTeamId: home,
    awayTeamId: away,
    startTime: new Date(ctx.clock.now.getTime() + hours * HOUR),
  });

const merge = (role: StaffRole, body: Record<string, unknown>) =>
  asStaff(ctx, as(role), 'POST', '/admin/feed/teams/merge', body);

const teamRow = async (id: string) =>
  (await db.select().from(schema.teams).where(eq(schema.teams.id, id)))[0];

const eventRow = async (id: string) =>
  (await db.select().from(schema.events).where(eq(schema.events.id, id)))[0]!;

describe('GET /admin/feed/teams', () => {
  it('finds teams by name or alias: exact names first, then the most open events', async () => {
    const exact = await insertTeam(db, 'football', 'Brann', { en: 'Brann' });
    const longer = await insertTeam(db, 'football', 'SK Brann', { en: 'SK Brann' });
    const byAlias = await insertTeam(db, 'football', 'Bergen', { en: 'Bergen Lions' });
    await db
      .insert(schema.teamAliases)
      .values({ sportId: 'football', aliasNorm: 'brann bergen', teamId: byAlias });
    await match(longer, await insertTeam(db, 'football', 'OPP', { en: 'Opponent' }));

    const response = await asStaff(ctx, as('trader'), 'GET', '/admin/feed/teams?q=Brann');
    expect(response.statusCode).toBe(200);
    const body = TeamSearchResponse.parse(response.json());
    expect(body.total).toBe(3);
    expect(body.teams.map((t) => t.id)).toEqual([exact, longer, byAlias]);
    expect(body.teams[1]).toMatchObject({ openEvents: 1, events: 1, board: false });
    expect(body.teams[2]).toMatchObject({ aliases: 1, matchedAlias: 'brann bergen' });

    const anon = await ctx.app.inject({ method: 'GET', url: '/admin/feed/teams?q=brann' });
    expect(anon.statusCode).toBe(401);
    const empty = await asStaff(ctx, as('trader'), 'GET', '/admin/feed/teams');
    expect(empty.statusCode).toBe(400);
  });
});

describe('POST /admin/feed/teams/merge', () => {
  it('needs trading.status; a dry run changes nothing; the merge moves the match and cancels the twin', async () => {
    const keep = await insertTeam(db, 'football', 'MKP', { en: 'Merge Keepers' });
    const drop = await insertTeam(db, 'football', 'MKD', { en: 'Merge Keep' });
    const opponent = await insertTeam(db, 'football', 'MOP', { en: 'Merge Opponents' });
    const kept = await match(drop, opponent);
    const copy = await match(keep, opponent);
    const body = { keepTeamId: keep, dropTeamId: drop };

    for (const role of ['support', 'kyc', 'finance', 'compliance'] as const) {
      expect((await merge(role, body)).statusCode, role).toBe(403);
    }

    const dry = await merge('trader', { ...body, dryRun: true });
    expect(dry.statusCode).toBe(200);
    expect(MergeTeamsResponse.parse(dry.json())).toMatchObject({
      dryRun: true,
      eventsMoved: 1,
      dropDeleted: true,
      twins: [{ cancelledEventId: copy.id, keptEventId: kept.id }],
      aliasesAdded: expect.arrayContaining(['merge keep']),
    });
    expect((await eventRow(copy.id)).status).toBe('scheduled');
    expect((await eventRow(kept.id)).homeTeamId).toBe(drop);
    expect(await teamRow(drop)).toBeDefined();

    const done = await merge('trader', body);
    expect(done.statusCode).toBe(200);
    expect(MergeTeamsResponse.parse(done.json())).toMatchObject({ dryRun: false, eventsMoved: 1 });
    expect((await eventRow(kept.id)).homeTeamId).toBe(keep);
    expect((await eventRow(copy.id)).status).toBe('cancelled');
    expect(await teamRow(drop)).toBeUndefined();
    const audit = await db
      .select()
      .from(schema.auditLog)
      .where(
        and(eq(schema.auditLog.action, 'scrape.team.merged'), eq(schema.auditLog.targetId, keep)),
      );
    expect(audit).toHaveLength(1);
  });

  it('refuses two teams that played each other and an unknown team', async () => {
    const a = await insertTeam(db, 'football', 'MTA', { en: 'Met Alpha' });
    const b = await insertTeam(db, 'football', 'MTB', { en: 'Met Beta' });
    await match(a, b, 24);
    const met = await merge('admin', { keepTeamId: a, dropTeamId: b });
    expect(met.statusCode).toBe(409);
    expect(errorOf(met).code).toBe('merge_teams_met');
    expect(await teamRow(b)).toBeDefined();

    expect((await merge('admin', { keepTeamId: a, dropTeamId: ABSENT_ID })).statusCode).toBe(404);
    expect((await merge('admin', { keepTeamId: a, dropTeamId: 'not-a-uuid' })).statusCode).toBe(
      404,
    );
  });
});
