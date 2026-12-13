export * from './common';
export * from './registry';
export { createOpenFootballAdapter, OpenFootballConfigSchema } from './openfootball';
export type { OpenFootballConfig } from './openfootball';
export {
  createGenericJsonAdapter,
  GenericJsonConfigSchema,
  parsePath,
  resolvePath,
} from './generic-json';
export type { GenericJsonConfig, PathSegment } from './generic-json';
export { createGenericHtmlAdapter, GenericHtmlConfigSchema } from './generic-html';
export type { GenericHtmlConfig } from './generic-html';
export {
  createTheRundownAdapter,
  TheRundownConfigSchema,
  THERUNDOWN_AUTH_HEADER,
  THERUNDOWN_HOST,
  THERUNDOWN_MAX_REQUESTS,
  RETIRED_AFFILIATE_ID,
  therundownUrls,
} from './therundown';
export type { TheRundownConfig } from './therundown';
export {
  createTheOddsApiAdapter,
  TheOddsApiConfigSchema,
  THEODDSAPI_AUTH_HEADER,
  THEODDSAPI_HOST,
  THEODDSAPI_MAX_BOOKMAKERS,
  theOddsApiCost,
  theOddsApiMayGoToExtraTime,
  theOddsApiScoreBasis,
  theOddsApiUrl,
  readTheOddsApiUsage,
} from './theoddsapi';
export type { TheOddsApiConfig } from './theoddsapi';
export {
  createApiFootballAdapter,
  ApiFootballConfigSchema,
  APIFOOTBALL_AUTH_HEADER,
  APIFOOTBALL_HOST,
  apiFootballUrl,
  goalsAddUp,
  parseApiFootballEvents,
  readApiFootballRateLimit,
} from './apifootball';
export type {
  ApiFootballConfig,
  GoalEvent,
  GoalKind,
  GoalsCheck,
  OwnGoalRule,
  ParsedEvents,
} from './apifootball';
export { handicapSignsAgree } from './board';
export type { BoardMarket, BoardMatch } from './board';
export {
  NAROBET_BOARD,
  NAROBET_MAX_PAGES,
  narobetDetailEndpoint,
  narobetListEndpoint,
  narobetMatch,
  narobetProxyPath,
  narobetResult,
  parseNarobetDetail,
  parseNarobetList,
} from './narobet';
export type { NarobetDetail, NarobetList, NarobetListFixture, NarobetMatch } from './narobet';
export {
  foldMrpPage,
  mrpMessagesPath,
  newMrpState,
  parseMrpPage,
  PISSBETT_BOARD,
  PISSBETT_FOOTBALL,
  pissbettMarkets,
  pissbettMatches,
} from './pissbett';
export type { MrpPage, MrpState } from './pissbett';
export {
  decideBoardResult,
  mrpFetchPath,
  parsePissbettFinished,
  PISSBETT_FINISHED_PAGE,
  pissbettFinishedEndpoint,
  pissbettResultDoubt,
  pissbettResultFor,
} from './pissbett-results';
export type { BoardResultDecision, PissbettFinished } from './pissbett-results';
export {
  foldMrrTopPage,
  MERIBETS_BOARD,
  MERIBETS_FOOTBALL,
  meribetsMarkets,
  meribetsMatches,
  mrrTopPath,
  newMrrTopState,
  parseMrrTopPage,
} from './meribets';
export type { MrrTopMatch, MrrTopPage, MrrTopState } from './meribets';
export {
  API_FOOTBALL_FINISHED,
  API_FOOTBALL_HOST,
  API_FOOTBALL_KEY_HEADER,
  API_FOOTBALL_MAX_IDS,
  API_FOOTBALL_SECRET,
  apiFootballFixturesByIdsUrl,
  apiFootballFixturesUrl,
  decideNarobetResult,
  LATE_KICKOFF_TOLERANCE_MS,
  matchApiFootballFixture,
  parseApiFootballFixtures,
  RESULT_MATCH_KICKOFF_MS,
  sameTeamName,
} from './apifootball-results';
export type { ApiFootballFixture, MrzResult, NarobetResultDecision } from './apifootball-results';
export { API_FOOTBALL_STATUS_URL, parseApiFootballSubscription } from './apifootball-status';
export type { ApiFootballSubscription } from './apifootball-status';
export { americanToMilli, decimalToMilli, exactDecimal, priceToMilli } from './odds-price';
export type { PriceFormat, PriceProblem, PriceResult } from './odds-price';
export * from './capabilities';
