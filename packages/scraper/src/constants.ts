/**
 * Thresholds of the scraper rules (docs/scraper.md section 6). Starting
 * values, to be tuned in shadow mode; each rule cites them by name, so a
 * change here is a change to the rule.
 */

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

// --- Fixtures ---------------------------------------------------------------

/** Fixtures further ahead than this are not created (owner, 23 Nov 2026: 30 days, was 14). */
export const FIXTURE_HORIZON_MS = 30 * DAY_MS;
/** A fixture must start at least this far ahead to be created or moved to. */
export const MIN_LEAD_MS = 10 * MINUTE_MS;
/** Kickoffs closer than this are the same time. */
export const KICKOFF_TOLERANCE_MS = 5 * MINUTE_MS;
/** Observations of the same pairing closer than this belong to one fixture. */
export const CLUSTER_WINDOW_MS = 36 * HOUR_MS;
/** A fixture can match an existing event whose start is within this distance. */
export const MATCH_WINDOW_MS = 45 * DAY_MS;
/** A single source may postpone a kickoff by at most this much, and only later, with no bets. */
export const SMALL_SHIFT_MS = 2 * HOUR_MS;
/**
 * F4e (fix 4 Dec 2026): a start at exactly 00:00 UTC is a date given without a time; with no bets
 * and betting closed it takes the earliest time its sources give, within this distance of it.
 */
export const DATE_ONLY_SHIFT_MAX_MS = 3 * DAY_MS;
/** An event no source has listed for this long is flagged (never cancelled). */
export const MISSING_AFTER_MS = 48 * HOUR_MS;
/**
 * F5 looks only at matches still to come within this (owner, 3 Dec 2026): a past match leaves a
 * by-date source's window by design (its result, and R12 when there is none, take over), and a
 * match further away is not yet in every source's window (API-Football reads 10 days ahead).
 */
export const MISSING_HORIZON_MS = 7 * DAY_MS;

// --- Results ----------------------------------------------------------------

/** No football result is accepted before kickoff plus this. */
export const MIN_MATCH_DURATION_MS = 105 * MINUTE_MS;
/**
 * Rule R1b (G5, 4 Dec 2026): the furthest the kickoff every result source agrees on may lie from
 * the event's start and still settle the event (`resultKickoffMove`).
 */
export const RESULT_KICKOFF_SHIFT_MAX_MS = 48 * HOUR_MS;
/** Independent upstreams that must agree before a result can be applied. A floor, not a setting. */
export const MIN_INDEPENDENT_SOURCES = 2;
/**
 * How long an agreed result must stay unchanged before it is applied (config can raise it). Owner's
 * decision of 2 Dec 2026: 5 minutes (it was 15) when two independent sources agree.
 */
export const DEFAULT_RESULT_CONFIRM_MS = 5 * MINUTE_MS;
/** The configured wait can never be shorter than this. */
export const MIN_RESULT_CONFIRM_MS = 5 * MINUTE_MS;
/**
 * A lone final score older than this (after the earliest possible end) goes to a person (R6).
 * Owner, 3 Dec 2026 ("settlement should not take more than 20 minutes"): 45 minutes (it was 6
 * hours), so a score that no source may settle alone reaches a person while the match is fresh.
 */
export const UNVERIFIED_AFTER_MS = 45 * MINUTE_MS;
/**
 * R12: a match of an enabled competition still without a score this long after kickoff needs a
 * person (owner, 3 Dec 2026; it was kickoff + 105 min + 6 h). Three hours leave room for extra
 * time and penalties.
 */
export const OVERDUE_AFTER_KICKOFF_MS = 3 * HOUR_MS;
/**
 * R6a (owner's decision, 2 Dec 2026: "auto after 20 min"): a final score that only an upstream of
 * SINGLE_SOURCE_RESULT_UPSTREAMS reports is applied without a person once every observation of the
 * match has stood this long (or the R4 wait, if that is longer), with nothing against it. Owner, 3
 * Dec 2026: "settlement should not take more than 20 minutes" from the final whistle, so 10
 * minutes: with the 2-minute result polling (RESULTS_HOT_INTERVAL_MS) a match settles in about 15.
 */
export const SINGLE_SOURCE_CONFIRM_MS = 10 * MINUTE_MS;
/**
 * The upstreams that may decide a result alone (R6a), normalised (upstreamKey): API-Football, and
 * since 13 Dec 2026 (owner: "use board results for our leagues too"; R17) the boards' final scores
 * of our matches: pissbett1 (mr-p) and meribets (mr-r).
 */
export const SINGLE_SOURCE_RESULT_UPSTREAMS: ReadonlySet<string> = new Set([
  'api-sports',
  'pissbett',
  'meribets',
]);
/**
 * R5a (owner, 3 Dec 2026): upstreams that read the basis of each match, not one setting for every
 * match: API-Football (status FT, or AET / PEN with score.fulltime: apifootball.ts),
 * football-data.org (score.duration) and meribets (mr-r: its score is its two halves, so extra time
 * never counts; R17). In a competition with "Extra time" on, finished scores from these alone may
 * still be applied without a person (normalised, upstreamKey). Not pissbett1: its FT may include
 * extra time; since R27 its regular-time score of a cup match votes only when it was confirmed on
 * time (CUP_CONFIRMED_ON_TIME_MS).
 */
export const PER_MATCH_BASIS_UPSTREAMS: ReadonlySet<string> = new Set([
  'api-sports',
  'football-data.org',
  'meribets',
]);
/**
 * R27 (owner, 18 Dec 2026: "mr-p should settle results for matches it priced, api football is main
 * supporter for results"): the upstream that supports a board's results (API-Football), normalised.
 */
export const RESULT_SUPPORTER_UPSTREAM = 'api-sports';
/** R27: the boards whose results API-Football supports and overrules: pissbett1 (mr-p), normalised. */
export const SUPPORTED_BOARD_UPSTREAMS: ReadonlySet<string> = new Set(['pissbett']);
/**
 * R27: when a supported board's final score and API-Football's differ, API-Football's is applied once
 * it has stood this long unchanged (the owner hears of it on Telegram); the board's is never applied
 * over API-Football's.
 */
export const BOARD_OVERRULED_CONFIRM_MS = 20 * MINUTE_MS;
/**
 * R27: a cup match (extra time possible) whose final score a supported board confirmed within this
 * long of the kickoff ended in 90 minutes: extra time, after the half-time break and the break before
 * it, cannot end before about 140 minutes. It counts with the board's goal minutes (every goal
 * listed, none after the 90th minute; stoppage time is fine) and, for our matches, when first seen.
 */
export const CUP_CONFIRMED_ON_TIME_MS = 135 * MINUTE_MS;

/**
 * Status values that give a match's date without its time (fix 4 Dec 2026), per upstream
 * (normalised, upstreamKey), for a generic-json source whose config names none
 * (`fields.status.timeUnknown`): football-data.org's `SCHEDULED` (`TIMED` once the time is fixed)
 * lists the day at 00:00 UTC. Such a record is skipped: it is no kickoff.
 */
export const TIME_UNKNOWN_STATUSES: ReadonlyMap<string, readonly string[]> = new Map([
  ['football-data.org', ['SCHEDULED']],
]);

// --- Source health ----------------------------------------------------------

/** Successful runs the parse-yield baseline is taken from. */
export const SHAPE_BASELINE_RUNS = 5;
/** Fewer successful runs than this and there is no baseline yet (the source is "learning"). */
export const SHAPE_MIN_BASELINE_RUNS = 3;
/** Accepted records below this share of the baseline mark a page as broken. */
export const SHAPE_MIN_RATIO = 0.5;
/**
 * F3: the run issue of a source that left pages unread (its pages called for more requests than
 * a run may make): matches on them get nothing. The run opens `source_broken` (reason
 * `pages_missing`) and texts the owner once; the next run that reads every page closes it.
 */
export const PAGES_MISSING_ISSUE = 'pages_missing';
/**
 * S5: a source that keeps answering but has shown nothing new since a match it lists ended, this
 * long after that match's earliest possible end, is "stale" (frozen or lagging) and a person is told.
 */
export const SOURCE_STALE_AFTER_MS = 48 * HOUR_MS;

// --- Kickoff safety (docs/scraper.md 6.1a, docs/scraper-plan/kickoff-safety.md) -----------

/**
 * C2: a single fresh source can confirm a kickoff only this close to it. Owner's decision of 22 Nov
 * 2026: odds of matches more than 72 hours away are no longer locked, so the window covers every
 * match we list (it was 72 h: 0 wrong opens measured at 72 h and 96 h). C2's other conditions stay:
 * no source disagrees, the source is fresh, and its kickoff held for KICKOFF_STABLE_MS.
 */
export const KICKOFF_CONFIRM_LEAD_MS = 30 * DAY_MS;
/** C2: the confirming statement must have held its value this long (insurance against a source mid-edit). */
export const KICKOFF_STABLE_MS = 24 * HOUR_MS;
/** A statement about an event has a kickoff at most this far from the event's start (largest measured early move 4.9 days). */
export const KICKOFF_EVIDENCE_WINDOW_MS = 7 * DAY_MS;
/**
 * H1 (owner, 5 Dec 2026): a fresh scheduled statement at most this much later than the start
 * supports it (K2's C1 and C2, F4d's keep). Betting closes at the start, before every such source's
 * kickoff, so it cannot run past the real one (D3). Typically a TV move the static openfootball
 * file, which gave our start, does not know.
 */
export const LATER_SUPPORT_MAX_MS = 2 * DAY_MS;
/**
 * H3 (owner, 5 Dec 2026): a scheduled event whose start passed without it starting takes the time
 * its sources agree on when that time is at most this far ahead (F4p).
 */
export const PAST_START_MOVE_MAX_MS = 7 * DAY_MS;

// --- Odds -------------------------------------------------------------------

/** A team's ratings need at least this many matches behind them to price real bets. */
export const MIN_RATING_MATCHES = 8;
/** Total implied probability of a market that partitions the outcomes must lie in this range. */
export const OVERROUND_MIN = 1.01;
export const OVERROUND_MAX = 1.3;
/** A re-price may move a selection by at most this factor (either way) without a person. */
export const MAX_PRICE_MOVE_RATIO = 1.25;

// --- Market odds (docs/scraper.md 3.1, rule O5) ---------------------------------

/**
 * O5: bookmaker prices last listed by a fetch longer ago than this are not used to price (the
 * licensed feed is fetched far more often; an older price means the feed has stopped).
 */
export const MARKET_ODDS_MAX_AGE_MS = 3 * HOUR_MS;
/**
 * Prematch betting on an event of a market-priced competition closes at least this long before its
 * start time (events.close_lead_ms). The licensed feed's prices and statuses arrive a minute or
 * more late (TheRundown Starter: 60 s, plus the time between polls), so no bet may be struck up to a
 * kick-off the feed has not reported yet. Only ever raised, never lowered.
 */
export const MARKET_CLOSE_LEAD_MS = 5 * MINUTE_MS;
/** A price row is linked to the event of the same competition and teams that starts within this of its kickoff. */
export const MARKET_ODDS_LINK_WINDOW_MS = 6 * HOUR_MS;
/**
 * How old pissbett1's prices (through mr-p, docs/plans/mr-p-board.md) may be for the pricing step, by
 * the time left to the kickoff. They are a snapshot of the site's top events, renewed whenever mr-p's
 * session page loads again (every 10 minutes on the server) and read every 2 minutes; each limit
 * leaves room for a late renewal. Older prices are not used: the event goes back to our own prices.
 */
export const PISSBETT_FRESHNESS_STEPS: ReadonlyArray<{ aheadMs: number; maxAgeMs: number }> = [
  { aheadMs: 3 * 60 * MINUTE_MS, maxAgeMs: 25 * MINUTE_MS },
  { aheadMs: 24 * 60 * MINUTE_MS, maxAgeMs: 45 * MINUTE_MS },
];
/** Beyond the last of PISSBETT_FRESHNESS_STEPS. */
export const PISSBETT_PRICES_MAX_AGE_FAR_MS = 3 * 60 * MINUTE_MS;

export function pissbettPricesMaxAgeMs(kickoff: Date, now: Date): number {
  const ahead = kickoff.getTime() - now.getTime();
  for (const step of PISSBETT_FRESHNESS_STEPS) {
    if (ahead <= step.aheadMs) return step.maxAgeMs;
  }
  return PISSBETT_PRICES_MAX_AGE_FAR_MS;
}
/**
 * How old meribets' prices (through mr-r, docs/plans/mr-r-board.md) may be for the pricing step, by
 * the time left to the kickoff. mr-r renews them in the background (within an hour of kickoff every
 * 2 minutes, within 6 hours every 5, a day every 15, three days every 30, then hourly) and is read
 * every 2 minutes; each limit is about twice mr-r's own interval, room for a late renewal.
 */
export const MERIBETS_FRESHNESS_STEPS: ReadonlyArray<{ aheadMs: number; maxAgeMs: number }> = [
  { aheadMs: 60 * MINUTE_MS, maxAgeMs: 8 * MINUTE_MS },
  { aheadMs: 6 * 60 * MINUTE_MS, maxAgeMs: 15 * MINUTE_MS },
  { aheadMs: 24 * 60 * MINUTE_MS, maxAgeMs: 40 * MINUTE_MS },
  { aheadMs: 72 * 60 * MINUTE_MS, maxAgeMs: 75 * MINUTE_MS },
];
/** Beyond the last of MERIBETS_FRESHNESS_STEPS. */
export const MERIBETS_PRICES_MAX_AGE_FAR_MS = 150 * MINUTE_MS;

export function meribetsPricesMaxAgeMs(kickoff: Date, now: Date): number {
  const ahead = kickoff.getTime() - now.getTime();
  for (const step of MERIBETS_FRESHNESS_STEPS) {
    if (ahead <= step.aheadMs) return step.maxAgeMs;
  }
  return MERIBETS_PRICES_MAX_AGE_FAR_MS;
}
/**
 * Board-only matches (first built for Narobet, docs/plans/narobet-events.md): at most this many new
 * events per read of a board, so the first fill spreads over a few reads instead of landing at once.
 */
export const NAROBET_EVENTS_MAX_NEW_PER_READ = 100;
/**
 * A board-only match gets the market factory's markets (about 500 options) only this close to its
 * kickoff; further out it has the board's own markets only (our server's load at 30 days ahead).
 */
export const NAROBET_FACTORY_WITHIN_MS = 72 * HOUR_MS;
/**
 * A2: an event priced from the market that starts within MARKET_LAPSE_LEAD_MS stays bettable only
 * while the market prices it from prices listed in the last MARKET_LAPSE_MAX_AGE_MS; otherwise the
 * re-pricing pass suspends its markets (`market_lapsed`) until a fresh market prices it again.
 */
export const MARKET_LAPSE_LEAD_MS = 3 * HOUR_MS;
export const MARKET_LAPSE_MAX_AGE_MS = 30 * MINUTE_MS;
/**
 * O1m: a market-priced event may open betting without calibrated team ratings only when its 1X2
 * consensus has at least this many distinct bookmakers, one of them in SHARP_BOOKMAKERS.
 */
export const MARKET_OPEN_MIN_BOOKS = 3;
/** Bookmakers whose prices follow the sharp money (low margin, high limits, or an exchange). */
export const SHARP_BOOKMAKERS: readonly string[] = Object.freeze([
  'pinnacle',
  'betfair_ex_uk',
  'betfair_ex_eu',
  'betfair_ex_au',
  'smarkets',
  'matchbook',
]);

/**
 * How often a bookmaker-odds source is read, by its next kickoff (docs/theoddsapi-plan/README.md,
 * section 4.5): within 3 h, within 24 h, within 14 days, none. Each read of The Odds API is metered.
 */
export const MARKET_ODDS_TIER_LIMITS_MS = [3 * HOUR_MS, 24 * HOUR_MS, 14 * DAY_MS] as const;
export const MARKET_ODDS_INTERVALS_MS = {
  normal: [10 * MINUTE_MS, 30 * MINUTE_MS, 2 * HOUR_MS, 6 * HOUR_MS],
  economy: [15 * MINUTE_MS, 60 * MINUTE_MS, 150 * MINUTE_MS, 6 * HOUR_MS],
} as const;
/**
 * C-2 (docs/feed-quality-plan.md): the odds of a `standard` competition (not in
 * SCRAPER_PRIORITY_COMPETITIONS) are read at least this far apart in the same bands: 30 min,
 * 2 h, 170 min, 6 h. A floor on the guard's own interval, so the guard can only slow it further.
 */
export const MARKET_ODDS_STANDARD_INTERVALS_MS = [
  30 * MINUTE_MS,
  2 * HOUR_MS,
  // Not 6 h: within 14 days a standard league's prices must stay younger than
  // MARKET_ODDS_MAX_AGE_MS (3 h, rule O5), or its market-priced events fall back to the model.
  170 * MINUTE_MS,
  6 * HOUR_MS,
] as const;
/** Minimal mode reads only leagues with a kickoff within 3 h, this often. */
export const MARKET_ODDS_MINIMAL_INTERVAL_MS = 30 * MINUTE_MS;

/**
 * A metered result source (The Odds API's /scores, 2 credits a read) reads its league only from
 * kickoff + METERED_RESULTS_WINDOW_START_MS to kickoff + METERED_RESULTS_WINDOW_END_MS of one of
 * the league's unresulted matches, this often per credit-guard mode; never otherwise (stop: never).
 * A match ends about 110 minutes after kickoff; once resulted it leaves the window at once.
 */
export const METERED_RESULTS_WINDOW_START_MS = 110 * MINUTE_MS;
export const METERED_RESULTS_WINDOW_END_MS = 4 * HOUR_MS;
export const METERED_RESULTS_INTERVALS_MS = {
  normal: 20 * MINUTE_MS,
  economy: 30 * MINUTE_MS,
  minimal: 60 * MINUTE_MS,
} as const;
