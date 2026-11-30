/**
 * The server disk check (owner, 30 Nov 2026): on 28 Nov the disk filled up (Docker build leftovers)
 * and the database stopped writing, so the site went down. The worker reads the disk every few
 * minutes and tells the owner on Telegram from DISK_ALERT_PERCENT on (`disk_space_low`), while the
 * daily cleanup (infra/scripts/disk-cleanup.sh) keeps it from filling.
 */

/** From this much used (as `df` shows it) the owner is told. */
export const DISK_ALERT_PERCENT = 85;

/** What statfs reports (fs.statfs): block size, total blocks, free blocks, blocks free to users. */
export interface DiskStats {
  bsize: number;
  blocks: number;
  bfree: number;
  bavail: number;
}

export interface DiskUsage {
  /** Used, as `df` shows it: used / (used + available to users), rounded up. */
  usedPercent: number;
  /** Space available to users, GB (10^9 bytes), one decimal, rounded down. */
  freeGb: number;
}

/** The disk's use as `df` shows it; null for nonsense stats (no blocks, negative counts). */
export function diskUsage(stats: DiskStats): DiskUsage | null {
  const { bsize, blocks, bfree, bavail } = stats;
  if (![bsize, blocks, bfree, bavail].every((n) => Number.isFinite(n) && n >= 0)) return null;
  const used = blocks - bfree;
  if (blocks <= 0 || used < 0 || used + bavail <= 0) return null;
  const usedPercent = Math.min(100, Math.ceil((used * 100) / (used + bavail)));
  const freeGb = Math.floor((bavail * bsize) / 1e8) / 10;
  return { usedPercent, freeGb };
}

/** The owner is told from `threshold` percent on. */
export function diskAlarmDue(usage: DiskUsage, threshold = DISK_ALERT_PERCENT): boolean {
  return usage.usedPercent >= threshold;
}
