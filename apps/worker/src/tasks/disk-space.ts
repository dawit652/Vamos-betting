import { statfs } from 'node:fs/promises';
import { diskAlarmDue, diskUsage, type DiskStats, type DiskUsage } from '@vamos/core';
import { intervalTask, type IntervalTask } from '../lib/interval';
import { raiseOwnerAlert } from '../lib/owner-alert';
import type { TaskContext } from './context';

/** The server's disk is read every 10 minutes. */
export const DISK_SPACE_INTERVAL_MS = 10 * 60_000;

export interface DiskSpaceSummary {
  usage: DiskUsage | null;
  /** An owner alert was queued (at most every 6 hours, OWNER_ALERT_POLICY). */
  alerted: boolean;
}

/**
 * The disk watch (owner, 30 Nov 2026: on 28 Nov the disk filled up and the database stopped
 * writing). The worker's container sits on the server's disk: Docker's overlay reports the
 * filesystem under it. From DISK_ALERT_PERCENT on, an `error` line with an `alarm` field and
 * `disk_space_low` on the owner's Telegram, every 6 hours while it lasts. A disk that cannot be read
 * is a warning, never a failure of the task.
 */
export async function runDiskSpace(
  ctx: TaskContext,
  read: (path: string) => Promise<DiskStats> = readStats,
): Promise<DiskSpaceSummary> {
  let usage: DiskUsage | null;
  try {
    usage = diskUsage(await read('/'));
  } catch (error) {
    ctx.logger.warn({ err: error }, 'the disk could not be read');
    return { usage: null, alerted: false };
  }
  if (usage === null || !diskAlarmDue(usage)) return { usage, alerted: false };
  ctx.logger.error(
    { alarm: 'disk_space_low', usedPercent: usage.usedPercent, freeGb: usage.freeGb },
    'the server disk is nearly full',
  );
  const alerted = await raiseOwnerAlert(ctx, { alarm: 'disk_space_low', ...usage });
  return { usage, alerted };
}

async function readStats(path: string): Promise<DiskStats> {
  const stats = await statfs(path);
  return {
    bsize: Number(stats.bsize),
    blocks: Number(stats.blocks),
    bfree: Number(stats.bfree),
    bavail: Number(stats.bavail),
  };
}

export function diskSpaceTask(ctx: TaskContext, intervalMs?: number): IntervalTask {
  return intervalTask({
    name: 'disk-space',
    intervalMs: intervalMs ?? DISK_SPACE_INTERVAL_MS,
    logger: ctx.logger,
    run: () => runDiskSpace(ctx),
  });
}
