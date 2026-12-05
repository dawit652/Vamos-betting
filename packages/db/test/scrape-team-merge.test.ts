import { birr } from '@vamos/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../src/client';
import {
  loadGameSettings,
  mergeTeams,
  openReviewItem,
  startRun,
  upsertFixture,
  upsertObservation,
  type GameSettings,
} from '../src/index';
import { auditLog, events, teams } from '../src/schema/index';
import {
  scrapeBoardTeams,
  scrapeObservations,
  scrapeReviewItems,
  teamAliases,
} from '../src/schema/scrape';
import { place } from './betting-fixtures';
import { createUser, dropTestDatabase, fund } from './helpers';
import {
  addSource,
  createScrapeDatabase,
  STAFF,
  T0,
  type ScrapeTestContext,
} from './scrape-fixtures';

/** A stand-in for the scraper's normalizeName (lower case, single spaces). */
const normalize = (name: string): string => name.toLowerCase().replace(/\s+/g, ' ').trim();
/** In the future, so betting is open on the test matches. */
const KICKOFF = new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 3 * 86_400_000);
const DAY = KICKOFF.toISOString().slice(0, 10);

let ctx: ScrapeTestContext;
let db: Database;
let settings: GameSettings;
let n = 0;

beforeAll(async () => {
  ctx = await createScrapeDatabase();
  db = ctx.handle.db;
  settings = await loadGameSettings(db);
  await addSource(db, 'src-merge');
});

afterAll(async () => {
  await dropTestDatabase(ctx.handle);
});

async function addTeam(name: string, ratings: Record<string, number> | null = null) {
  n += 1;
  const [row] = await db
    .insert(teams)
    .values({ sportId: 'football', name: { en: name }, shortName: `${name} ${n}`, ratings })
    .returning({ id: teams.id });
  return row!.id;
}

/** A scraped event under its fixture key (fx|competition|home|away|day). */
async function addEvent(
  home: string,
  away: string,
  options: { feedProvider?: string; startTime?: Date } = {},
) {
  const feedProvider = options.feedProvider ?? 'scraped';
  const feedRef =
    feedProvider === 'scraped'
      ? `fx|${ctx.competitionId}|${home}|${away}|${DAY}`
      : `b|${home}|${away}`;
  const result = await db.transaction((tx) =>
    upsertFixture(
      tx,
      {
        feedProvider,
        feedRef,
        sport: 'football',
        competitionId: ctx.competitionId,
        homeTeamId: home,
        awayTeamId: away,
        startTime: options.startTime ?? KICKOFF,
      },
      [
        {
          type: '1x2',
          line: null,
          selections: [
            { code: '1', oddsMilli: 2000 },
            { code: 'X', oddsMilli: 3200 },
            { code: '2', oddsMilli: 3500 },
          ],
        },
      ],
    ),
  );
  return { id: result.eventId, feedRef };
}

/** A fresh fixture listing of a source under these team ids. */
async function listed(home: string, away: string, key: string) {
  const run = await startRun(db, { sourceId: 'src-merge', startedAt: T0 });
  await db.transaction((tx) =>
    upsertObservation(tx, {
      sourceId: 'src-merge',
      runId: run.id,
      kind: 'fixture',
      sourceKey: key,
      sport: 'football',
      competitionRaw: 'Premier League',
      homeRaw: 'Home',
      awayRaw: 'Away',
      kickoff: KICKOFF,
      status: 'scheduled',
      observedAt: T0,
      competitionId: ctx.competitionId,
      homeTeamId: home,
      awayTeamId: away,
    }),
  );
}

async function betOn(eventId: string) {
  const rows = await db.execute<{ id: string; odds: number }>(sql`
    SELECT s.id, s.odds_milli AS "odds" FROM selections s JOIN markets m ON m.id = s.market_id
    WHERE m.event_id = ${eventId} ORDER BY s.code LIMIT 1`);
  const leg = rows.rows[0]!;
  const userId = await createUser(db);
  await fund(db, userId, birr(100));
  await place(db, userId, {
    stake: birr(10),
    legs: [{ selectionId: leg.id, oddsMilli: Number(leg.odds) }],
    settings,
  });
}

const merge = (keepTeamId: string, dropTeamId: string) =>
  db.transaction((tx) =>
    mergeTeams(tx, { keepTeamId, dropTeamId, normalize, now: new Date() }, STAFF),
  );

async function eventRow(id: string) {
  const [row] = await db.select().from(events).where(eq(events.id, id));
  return row!;
}

describe('merging duplicate teams (Fix E, P3)', () => {
  it('moves everything to the kept team and cancels the twin copy nobody bet on', async () => {
    const opponent = ctx.team('Arsenal');
    const keep = await addTeam('Jagiellonia Bialystok');
    const drop = await addTeam('Jagiellonia', { rating: 1510 });
    // The live event (a source lists it) under the duplicate; the copy under the kept team.
    const live = await addEvent(drop, opponent);
    const copy = await addEvent(keep, opponent);
    await listed(drop, opponent, 'jag-1');
    await db.insert(teamAliases).values({
      sportId: 'football',
      aliasNorm: 'jagiellonia bialystok ks',
      sourceId: 'src-merge',
      teamId: drop,
    });
    await db.transaction((tx) =>
      openReviewItem(tx, {
        kind: 'fixture_missing',
        subjectKey: copy.feedRef,
        severity: 'warning',
        title: 'No source lists this fixture any more',
        payload: { eventId: copy.id, reasons: ['never_listed'] },
      }),
    );
    await db.transaction((tx) =>
      openReviewItem(tx, {
        kind: 'kickoff_change',
        subjectKey: `${live.feedRef}|earlier`,
        severity: 'warning',
        title: 'A source gives an earlier kickoff',
        payload: { eventId: live.id },
      }),
    );

    const out = await merge(keep, drop);

    expect(out.drop.board).toBe(false);
    expect(out.dropDeleted).toBe(true);
    expect(out.eventsMoved).toBe(1);
    expect(out.twins).toEqual([
      expect.objectContaining({ cancelledEventId: copy.id, keptEventId: live.id }),
    ]);
    const kept = await eventRow(live.id);
    expect(kept.homeTeamId).toBe(keep);
    expect(kept.feedRef).toBe(copy.feedRef);
    expect(kept.status).toBe('scheduled');
    const cancelled = await eventRow(copy.id);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.feedRef).toMatch(/\|merged:[0-9a-f]{8}$/);

    // Sources, aliases, names and ratings follow; the duplicate is gone.
    const obs = await db
      .select({ home: scrapeObservations.homeTeamId })
      .from(scrapeObservations)
      .where(eq(scrapeObservations.sourceKey, 'jag-1'));
    expect(obs).toEqual([{ home: keep }]);
    expect(out.aliasesMoved).toBe(1);
    expect(out.aliasesAdded).toContain('jagiellonia');
    const aliases = await db
      .select({ alias: teamAliases.aliasNorm, team: teamAliases.teamId })
      .from(teamAliases)
      .where(inArray(teamAliases.aliasNorm, ['jagiellonia', 'jagiellonia bialystok ks']));
    expect(aliases.every((a) => a.team === keep)).toBe(true);
    const [kept1] = await db.select().from(teams).where(eq(teams.id, keep));
    expect(kept1!.ratings).toEqual({ rating: 1510 });
    expect(await db.select().from(teams).where(eq(teams.id, drop))).toEqual([]);

    // The copy's review item is answered; the merge is audited.
    const [item] = await db
      .select({ status: scrapeReviewItems.status })
      .from(scrapeReviewItems)
      .where(eq(scrapeReviewItems.subjectKey, copy.feedRef));
    expect(item!.status).toBe('resolved');
    // The live event's open item follows its new fixture key.
    const [moved] = await db
      .select({ status: scrapeReviewItems.status })
      .from(scrapeReviewItems)
      .where(eq(scrapeReviewItems.subjectKey, `${copy.feedRef}|earlier`));
    expect(moved!.status).toBe('open');
    const audit = await db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.action, 'scrape.team.merged'), eq(auditLog.targetId, keep)));
    expect(audit).toHaveLength(1);
  });

  it('keeps the event with a bet even when the other one is listed', async () => {
    const opponent = ctx.team('Chelsea');
    const keep = await addTeam('Plzen');
    const drop = await addTeam('Viktoria Plzen');
    const listedEvent = await addEvent(drop, opponent);
    const withBet = await addEvent(keep, opponent);
    await listed(drop, opponent, 'plz-1');
    await betOn(withBet.id);

    const out = await merge(keep, drop);

    expect(out.twins).toEqual([
      expect.objectContaining({ cancelledEventId: listedEvent.id, keptEventId: withBet.id }),
    ]);
    expect((await eventRow(withBet.id)).status).toBe('scheduled');
    expect((await eventRow(listedEvent.id)).status).toBe('cancelled');
  });

  it('refuses when both events of the match have bets, and changes nothing', async () => {
    const opponent = ctx.team('Liverpool');
    const keep = await addTeam('Celje');
    const drop = await addTeam('NK Sampion Celje');
    const a = await addEvent(drop, opponent);
    const b = await addEvent(keep, opponent);
    await betOn(a.id);
    await betOn(b.id);

    await expect(merge(keep, drop)).rejects.toMatchObject({ code: 'merge_twin_has_bets' });
    expect((await eventRow(a.id)).homeTeamId).toBe(drop);
    expect((await eventRow(b.id)).status).toBe('scheduled');
    expect(await db.select().from(teams).where(eq(teams.id, drop))).toHaveLength(1);
  });

  it('leaves a board team its board matches and keeps it', async () => {
    const opponent = ctx.team('Arsenal');
    const keep = await addTeam('SK Brann');
    const board = await addTeam('Brann');
    await db.insert(scrapeBoardTeams).values({ board: 'narobet', rawName: 'Brann', teamId: board });
    const ours = await addEvent(board, opponent, {
      startTime: new Date(KICKOFF.getTime() + 7 * 86_400_000),
    });
    const boardEvent = await addEvent(board, await addTeam('Molde'), { feedProvider: 'narobet' });

    const out = await merge(keep, board);

    expect(out.drop.board).toBe(true);
    expect(out.dropDeleted).toBe(false);
    expect(out.eventsMoved).toBe(1);
    expect(out.boardEventsLeft).toBe(1);
    expect((await eventRow(ours.id)).homeTeamId).toBe(keep);
    expect((await eventRow(boardEvent.id)).homeTeamId).toBe(board);
    expect(out.aliasesAdded).toContain('brann');
    expect(await db.select().from(teams).where(eq(teams.id, board))).toHaveLength(1);
  });

  it('keeps one board team over another: our events move, each keeps its board matches', async () => {
    const opponent = await addTeam('Crystal Palace');
    const keep = await addTeam('Jagiellonia');
    const drop = await addTeam('Jagiellonia Bialystok');
    await db.insert(scrapeBoardTeams).values([
      { board: 'narobet', rawName: 'Jagiellonia', teamId: keep },
      { board: 'hulusport', rawName: 'Jagiellonia Bialystok', teamId: drop },
    ]);
    const listedEvent = await addEvent(keep, opponent);
    const copy = await addEvent(drop, opponent);
    await listed(keep, opponent, 'jag-board-1');
    const boardMatch = await addEvent(drop, await addTeam('Lech Poznan'), {
      feedProvider: 'hulusport',
    });

    const out = await merge(keep, drop);

    expect(out.drop.board).toBe(true);
    expect(out.dropDeleted).toBe(false);
    expect(out.boardEventsLeft).toBe(1);
    expect(out.twins).toEqual([
      expect.objectContaining({ cancelledEventId: copy.id, keptEventId: listedEvent.id }),
    ]);
    expect((await eventRow(copy.id)).status).toBe('cancelled');
    expect((await eventRow(listedEvent.id)).status).toBe('scheduled');
    expect((await eventRow(boardMatch.id)).homeTeamId).toBe(drop);
    expect(out.aliasesAdded).toContain('jagiellonia bialystok');
  });

  it('refuses the same team, a board team to keep over a catalogue team, and two teams that met', async () => {
    const a = await addTeam('Aarhus');
    const b = await addTeam('AGF Aarhus');
    await expect(merge(a, a)).rejects.toMatchObject({ code: 'merge_same_team' });

    const board = await addTeam('Twente');
    await db
      .insert(scrapeBoardTeams)
      .values({ board: 'hulusport', rawName: 'Twente', teamId: board });
    await expect(merge(board, a)).rejects.toMatchObject({ code: 'merge_keep_board' });

    await addEvent(a, b);
    await expect(merge(a, b)).rejects.toMatchObject({ code: 'merge_teams_met' });
    expect(
      await db
        .select()
        .from(teams)
        .where(inArray(teams.id, [a, b])),
    ).toHaveLength(2);
  });
});
