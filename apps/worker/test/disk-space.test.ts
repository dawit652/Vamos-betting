import { schema } from '@vamos/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runDiskSpace } from '../src/tasks/disk-space';
import {
  createWorkerTestContext,
  SETUP_TIMEOUT,
  TEST_TIMEOUT,
  type WorkerTestContext,
} from './helpers';

/** The server disk watch (owner, 30 Nov 2026: a full disk stopped the database on 28 Nov). */

let t: WorkerTestContext;

beforeAll(async () => {
  t = await createWorkerTestContext();
}, SETUP_TIMEOUT);

afterAll(async () => {
  await t?.close();
});

const GB = 1e9;
/** A 100 GB disk of 1 kB blocks with `usedGb` used and no blocks reserved for root. */
const disk = (usedGb: number) => () =>
  Promise.resolve({
    bsize: 1000,
    blocks: (100 * GB) / 1000,
    bfree: ((100 - usedGb) * GB) / 1000,
    bavail: ((100 - usedGb) * GB) / 1000,
  });

describe('the disk watch', () => {
  it(
    'tells the owner from 85% full, once per window, and never fails on an unreadable disk',
    async () => {
      const alerts = {
        ...t.ctx,
        ownerAlerts: { phones: [], telegramChatIds: [1001], minIntervalMinutes: 30 },
      };
      expect(await runDiskSpace(alerts, disk(60))).toEqual({
        usage: { usedPercent: 60, freeGb: 40 },
        alerted: false,
      });
      expect(await runDiskSpace(alerts, disk(91))).toEqual({
        usage: { usedPercent: 91, freeGb: 9 },
        alerted: true,
      });
      // The next pass inside the 6 hours writes nothing more.
      expect((await runDiskSpace(alerts, disk(92))).alerted).toBe(false);
      const outbox = await t.db.db
        .select()
        .from(schema.outboxEvents)
        .where(eq(schema.outboxEvents.type, 'owner.alert'));
      const lines = outbox
        .map((row) => row.payload as { key: string; message: string })
        .filter((p) => p.key === 'disk_space_low');
      expect(lines).toHaveLength(1);
      expect(lines[0]?.message).toContain('91% full (9 GB free)');

      const broken = () => Promise.reject(new Error('EACCES'));
      expect(await runDiskSpace(alerts, broken)).toEqual({ usage: null, alerted: false });
    },
    TEST_TIMEOUT,
  );
});
