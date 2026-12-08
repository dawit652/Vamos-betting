import {
  finishRun,
  getSource,
  startRun,
  upsertObservation,
  upsertSource,
  type UpsertObservationInput,
} from '@vamos/db';
import { competitions, events } from '@vamos/db/schema';
import { HULUSPORT_SOURCE_ID, hulusportRef } from '@vamos/scraper';
import { inArray, eq } from 'drizzle-orm';
import type { ScraperContext } from '../context';

/**
 * mr-hulu as a match source (owner, 8 Dec 2026; docs/scraper.md R15). The Hulusport reader
 * (hulusport.ts) already links each listed match to the one event of ours with the same two teams,
 * in the same order, and a kickoff within MARKET_ODDS_LINK_WINDOW_MS. Here those links become
 * fixture observations of source `hulusport` (adapter `hulu`, upstream `hulusport`: never fetched by
 * the scheduler), so the fixture and kickoff rules count Hulusport as a second, independent
 * upstream next to API-Football: two agreeing kickoffs confirm one, a different one is dissent.
 *
 * Only matches linked to our own events are recorded, with their teams and competition as the
 * event has them: mr-hulu never creates a fixture, a league or a team, and never opens an unknown
 * name item (the review queue stays as it is). Hulusport's own names are kept as the raw names
 * (they resolved to these teams); the competition is our competition's name, since boards name
 * competitions their own way. No score: results stay with the result rules (R14 for
 * Hulusport-only matches). The first run makes the source row, switched off; nothing is written
 * until a person enables it (Back office → Feed), and the reader itself runs only while the mr-x
 * switch is on.
 */

/** The source row the reader makes on its first run (switched off). */
export const HULUSPORT_FIXTURE_SOURCE = {
  id: HULUSPORT_SOURCE_ID,
  name: 'mr-x: kickoffs and teams of our matches (Hulusport API)',
  adapter: 'hulu',
  upstream: 'hulusport',
  config: {},
} as const;
const READER = { system: 'hulusport-reader' };

/** A listed Hulusport match the reader linked to one of our events. */
export interface HulusportLinkedMatch {
  matchId: number;
  eventId: string;
  homeRaw: string;
  awayRaw: string;
  homeTeamId: string;
  awayTeamId: string;
  kickoff: Date;
}

export interface HulusportFixturesSummary {
  /** Why nothing was written: no source row yet (now made, switched off), or switched off. */
  skipped: 'missing' | 'disabled' | null;
  recorded: number;
  changed: number;
}

/** Records the linked matches as observations of source `hulusport`, in one run. */
export async function recordHulusportFixtures(
  ctx: ScraperContext,
  linked: readonly HulusportLinkedMatch[],
  now: Date,
): Promise<HulusportFixturesSummary> {
  const source = await getSource(ctx.db, HULUSPORT_SOURCE_ID);
  if (source === null) {
    // The first run makes the source, switched off (upsertSource never enables): a person turns it
    // on in Back office → Feed.
    await ctx.db.transaction((tx) => upsertSource(tx, HULUSPORT_FIXTURE_SOURCE, READER));
    return { skipped: 'missing', recorded: 0, changed: 0 };
  }
  if (!source.enabled || source.adapter !== 'hulu') {
    return { skipped: 'disabled', recorded: 0, changed: 0 };
  }

  // The event as it is now: its competition, and teams still in the order Hulusport gave them.
  const ids = [...new Set(linked.map((m) => m.eventId))];
  const rows =
    ids.length === 0
      ? []
      : await ctx.db
          .select({
            id: events.id,
            competitionId: events.competitionId,
            homeTeamId: events.homeTeamId,
            awayTeamId: events.awayTeamId,
            competition: competitions.name,
          })
          .from(events)
          .innerJoin(competitions, eq(competitions.id, events.competitionId))
          .where(inArray(events.id, ids));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const seen = new Set<string>();
  const drafts: Omit<UpsertObservationInput, 'runId'>[] = [];
  for (const m of linked) {
    const event = byId.get(m.eventId);
    if (
      event === undefined ||
      event.homeTeamId !== m.homeTeamId ||
      event.awayTeamId !== m.awayTeamId ||
      event.competitionId === null
    ) {
      continue;
    }
    const sourceKey = hulusportRef(m.matchId);
    if (seen.has(sourceKey)) continue;
    seen.add(sourceKey);
    drafts.push({
      sourceId: HULUSPORT_SOURCE_ID,
      kind: 'fixture',
      sourceKey,
      sport: 'football',
      competitionRaw: event.competition.en,
      homeRaw: m.homeRaw,
      awayRaw: m.awayRaw,
      kickoff: m.kickoff,
      status: 'scheduled',
      round: null,
      observedAt: now,
      rawId: null,
      competitionId: event.competitionId,
      homeTeamId: event.homeTeamId,
      awayTeamId: event.awayTeamId,
    });
  }
  // A stable order: two writers never lock the same rows in another order.
  drafts.sort((a, b) => a.sourceKey.localeCompare(b.sourceKey));

  const run = await startRun(ctx.db, {
    sourceId: HULUSPORT_SOURCE_ID,
    trigger: 'schedule',
    startedAt: now,
  });
  try {
    let changed = 0;
    await ctx.db.transaction(async (tx) => {
      for (const draft of drafts) {
        const stored = await upsertObservation(tx, { ...draft, runId: run.id });
        if (stored.changed) changed += 1;
      }
    });
    await finishRun(ctx.db, run.id, {
      status: 'ok',
      requests: 0,
      recordsSeen: linked.length,
      recordsAccepted: drafts.length,
      fixtures: drafts.length,
      results: 0,
      finishedAt: ctx.clock(),
    });
    return { skipped: null, recorded: drafts.length, changed };
  } catch (error) {
    await finishRun(ctx.db, run.id, {
      status: 'failed',
      error: error instanceof Error ? error.message.slice(0, 500) : 'failed',
      finishedAt: ctx.clock(),
    });
    throw error;
  }
}
