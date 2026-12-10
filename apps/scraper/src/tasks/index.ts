import type { ScraperContext } from '../context';
import type { ScraperTask } from '../lib/interval';
import { aliasCheckTask } from './alias-check';
import { subscriptionCheckTask } from './apifootball-subscription';
import { marketFamilyTask } from './market-families';
import { boardResultsTask, stuckBoardEventsTask } from './board-results';
import { hulusportTask } from './hulusport';
import { narobetTask } from './narobet';
import { pissbettTask } from './pissbett';
import { promoteTask } from './promote';
import { pruneTask } from './prune';
import { schedulerTask } from './scheduler';
import { teamLogosTask } from './team-logos';
import { trustTask } from './trust';
import { weeklyReportTask } from './weekly-report';

/**
 * The scraper's tasks, in start order (they stop in reverse). The Hulusport board unless
 * SCRAPER_HULU_URL is `off` (it reads nothing while `hulusport_pricing` is off); the Narobet board
 * (mr-z1) only when SCRAPER_NAROBET_URL is set; the pissbett1 board (mr-p) only when
 * SCRAPER_PISSBETT_URL is set (it reads nothing while `pissbett_pricing` is off). With the Hulusport
 * or the Narobet board: the board matches' API-Football results (with a key as well) and the
 * cancelling of stuck board matches nobody bet on (O-F1). With the API-Football key: team logos
 * and the subscription's payment reminder.
 */
export function createTasks(ctx: ScraperContext): ScraperTask[] {
  const hulusport = hulusportTask(ctx);
  const narobet = narobetTask(ctx);
  const pissbett = pissbettTask(ctx);
  const boards = hulusport !== null || narobet !== null;
  const results = boards ? boardResultsTask(ctx) : null;
  const stuck = boards ? stuckBoardEventsTask(ctx) : null;
  const logos = teamLogosTask(ctx);
  const subscription = subscriptionCheckTask(ctx);
  return [
    schedulerTask(ctx),
    promoteTask(ctx),
    pruneTask(ctx),
    trustTask(ctx),
    marketFamilyTask(ctx),
    weeklyReportTask(ctx),
    aliasCheckTask(ctx),
    ...(hulusport === null ? [] : [hulusport]),
    ...(narobet === null ? [] : [narobet]),
    ...(pissbett === null ? [] : [pissbett]),
    ...(results === null ? [] : [results]),
    ...(stuck === null ? [] : [stuck]),
    ...(logos === null ? [] : [logos]),
    ...(subscription === null ? [] : [subscription]),
  ];
}

export { runDueSources, SCHEDULER_INTERVAL_MS } from './scheduler';
export { runPromotion, PROMOTE_INTERVAL_MS } from './promote';
export { pruneRaw, PRUNE_INTERVAL_MS } from './prune';
export { runTrustCheck, TRUST_INTERVAL_MS, TRUST_MIN_AGE_MS } from './trust';
export {
  MARKET_FAMILY_INTERVAL_MS,
  MARKET_FAMILY_WAIT_MS,
  runMarketFamilyJob,
} from './market-families';
export {
  runWeeklyReport,
  weeklyReportPaths,
  WEEKLY_REPORT_INTERVAL_MS,
  WEEKLY_REPORT_WAIT_MS,
} from './weekly-report';
export {
  createHuluClient,
  newHulusportReaderState,
  readHulusportBoard,
  sharedHuluClient,
} from './hulusport';
export { createHulusportResultsReader } from './hulusport-results';
export { readNarobetBoard } from './narobet';
export { newPissbettReaderState, readPissbettBoard } from './pissbett';
export {
  cancelStuckBoardEvents,
  runBoardResults,
  BOARD_RESULTS_INTERVAL_MS,
} from './board-results';
export { runTeamLogos, TEAM_LOGOS_INTERVAL_MS } from './team-logos';
export { runSubscriptionCheck, SUBSCRIPTION_CHECK_INTERVAL_MS } from './apifootball-subscription';
