import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildOwnerAlert, ownerAlertDelivery } from './owner-alert';
import { DISK_ALERT_PERCENT, diskAlarmDue, diskUsage } from './disk-space';

const GB = 1e9;

describe('diskUsage', () => {
  it('reads like df: used over used plus available, rounded up', () => {
    // 96 GB disk, 65 GB used, 30 GB available to users (1 GB reserved for root).
    const bsize = 4096;
    const usage = diskUsage({
      bsize,
      blocks: Math.round((96 * GB) / bsize),
      bfree: Math.round((31 * GB) / bsize),
      bavail: Math.round((30 * GB) / bsize),
    });
    expect(usage).toEqual({ usedPercent: 69, freeGb: 30 });
  });

  it('is 100% on a full disk', () => {
    expect(diskUsage({ bsize: 4096, blocks: 1000, bfree: 10, bavail: 0 })).toEqual({
      usedPercent: 100,
      freeGb: 0,
    });
  });

  it('refuses nonsense stats', () => {
    expect(diskUsage({ bsize: 4096, blocks: 0, bfree: 0, bavail: 0 })).toBeNull();
    expect(diskUsage({ bsize: 4096, blocks: 10, bfree: 20, bavail: 5 })).toBeNull();
    expect(diskUsage({ bsize: Number.NaN, blocks: 10, bfree: 5, bavail: 5 })).toBeNull();
  });

  it('stays between 0 and 100 percent', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1e9 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (blocks, freeShare, reservedShare) => {
          const bfree = Math.floor(blocks * freeShare);
          const bavail = Math.floor(bfree * (1 - reservedShare));
          const usage = diskUsage({ bsize: 4096, blocks, bfree, bavail });
          if (usage === null) return bfree === blocks && bavail === 0;
          return usage.usedPercent >= 0 && usage.usedPercent <= 100 && usage.freeGb >= 0;
        },
      ),
    );
  });
});

describe('the disk alarm', () => {
  it('is due from 85% on', () => {
    expect(DISK_ALERT_PERCENT).toBe(85);
    expect(diskAlarmDue({ usedPercent: 84, freeGb: 15 })).toBe(false);
    expect(diskAlarmDue({ usedPercent: 85, freeGb: 14 })).toBe(true);
  });

  it('reaches Telegram every 6 hours, with the numbers', () => {
    const input = { alarm: 'disk_space_low', usedPercent: 91, freeGb: 8.4 } as const;
    expect(buildOwnerAlert(input)).toEqual({
      key: 'disk_space_low',
      message:
        'The server disk is 91% full (8.4 GB free). At 100% the site stops: free space now (docs/deployment.md, "Disk space").',
    });
    expect(ownerAlertDelivery(input, 30 * 60_000)).toEqual({
      send: true,
      intervalMs: 6 * 60 * 60_000,
      telegramOnly: true,
    });
  });
});
