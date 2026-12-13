import type { ScraperContext } from '../context';
import type { ScraperTask } from '../lib/interval';
import { aliasCheckTask } from './alias-check';
import { subscriptionCheckTask } from './apifootball-subscription';
import { marketFamilyTask } from './market-families';
import { boardResultsTask, stuckBoardEventsTask } from './board-results';
import { meribetsTask } from './meribets';
import { narobetTask } from './narobet';
import { pissbettTask } from './pissbett';
import { promoteTask } from './promote';
import { pruneTask } from './prune';
import { schedulerTask } from './scheduler';
import { teamLogosTask } from './team-logos';
import { trustTask } from './trust';
import { weeklyReportTask } from './weekly-report';

/**
 * The scraper's tasks, in start order (they stop in reverse). The Narobet board (mr-z1) only when
 * SCRAPER_NAROBET_URL is set; the pissbett1 board (mr-p) only when SCRAPER_PISSBETT_URL is set; the
 * meribets board (mr-r) only when SCRAPER_MERIBETS_URL is set (each
 * reads nothing while its switches are off; mr-x, Hulusport, was removed on 11 Dec 2026). With a
 * board: the board matches' API-Football results (with a key as well) and the cancelling of stuck
 * board matches nobody bet on (O-F1). With the API-Football key: team logos
 * and the subscription's payment reminder.
 */
export function createTasks(ctx: ScraperContext): ScraperTask[] {
  const narobet = narobetTask(ctx);
  const pissbett = pissbettTask(ctx);
  const meribets = meribetsTask(ctx);
  const boards = narobet !== null || pissbett !== null || meribets !== null;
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
    ...(narobet === null ? [] : [narobet]),
    ...(pissbett === null ? [] : [pissbett]),
    ...(meribets === null ? [] : [meribets]),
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
export { readNarobetBoard } from './narobet';
export { newPissbettReaderState, readPissbettBoard } from './pissbett';
export { newMeribetsReaderState, readMeribetsBoard } from './meribets';
export {
  cancelStuckBoardEvents,
  runBoardResults,
  BOARD_RESULTS_INTERVAL_MS,
} from './board-results';
export { runTeamLogos, TEAM_LOGOS_INTERVAL_MS } from './team-logos';
export { runSubscriptionCheck, SUBSCRIPTION_CHECK_INTERVAL_MS } from './apifootball-subscription';
