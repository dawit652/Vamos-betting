import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  API_FOOTBALL_SWITCH_SOURCE,
  apiFootballSwitchedOn,
  servicesSwitchedOff,
  setSourceEnabled,
} from '../src/index';
import { dropTestDatabase } from './helpers';
import { addSource, createScrapeDatabase, SYSTEM, type ScrapeTestContext } from './scrape-fixtures';

/**
 * The owner's API-Football switch (docs/plans/apifootball-modes.md, 14 Dec 2026): the source
 * `apifootball-bydate`. Off (or missing), API-Football is a switched-off service: no outage
 * alert, its health forgotten.
 */
let ctx: ScrapeTestContext;
beforeAll(async () => {
  ctx = await createScrapeDatabase();
});
afterAll(async () => {
  await dropTestDatabase(ctx?.handle);
});

describe('the API-Football switch', () => {
  it('is off without its source, on while the source is enabled, off again when switched off', async () => {
    const db = ctx.handle.db;
    const off = () => servicesSwitchedOff(db, ['api-football', 'mrp'], { paymentProviders: [] });
    expect(await apiFootballSwitchedOn(db)).toBe(false);
    expect((await off()).has('api-football')).toBe(true);

    await addSource(db, API_FOOTBALL_SWITCH_SOURCE, { upstream: 'api-sports' });
    expect(await apiFootballSwitchedOn(db)).toBe(true);
    expect((await off()).has('api-football')).toBe(false);

    await db.transaction((tx) => setSourceEnabled(tx, API_FOOTBALL_SWITCH_SOURCE, false, SYSTEM));
    expect(await apiFootballSwitchedOn(db)).toBe(false);
    expect((await off()).has('api-football')).toBe(true);
    // Only the services asked about are named.
    expect(
      (await servicesSwitchedOff(db, ['mrp'], { paymentProviders: [] })).has('api-football'),
    ).toBe(false);
  });
});
