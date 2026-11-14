import type { ScraperContext } from '../context';
import type { ScraperTask } from '../lib/interval';
import { hulusportTask } from './hulusport';
import { promoteTask } from './promote';
import { pruneTask } from './prune';
import { schedulerTask } from './scheduler';

/** The scraper's tasks, in start order (they stop in reverse); the Hulusport board only when configured. */
export function createTasks(ctx: ScraperContext): ScraperTask[] {
  const hulusport = hulusportTask(ctx);
  return [
    schedulerTask(ctx),
    promoteTask(ctx),
    pruneTask(ctx),
    ...(hulusport === null ? [] : [hulusport]),
  ];
}

export { runDueSources, SCHEDULER_INTERVAL_MS } from './scheduler';
export { runPromotion, PROMOTE_INTERVAL_MS } from './promote';
export { pruneRaw, PRUNE_INTERVAL_MS } from './prune';
export { readHulusportBoard, HULUSPORT_BOARD_PATH } from './hulusport';
