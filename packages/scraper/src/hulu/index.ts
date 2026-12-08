/**
 * mr-hulu: the read-only client of the Hulusport sport API (https://api.hulusport.com), vendored
 * from the owner's repository github.com/dawit652/mr-hulu at commit b438b39 (8 Dec 2026), so the
 * scraper bundle needs no new package. Changes against that commit: the list endpoints
 * (getPrematchEvents, getLiveEvents, parseEventList), the feed's market and outcome ids on
 * Market and Outcome, the repository's import and format style, and trimmed test fixtures.
 *
 * Its limits hold for every client in the process: one request start per second at most against
 * the real API (a lower minIntervalMs is refused), a circuit breaker that stops every request on a
 * 403 or three failures in a row (it cannot be turned off against the real API), retries with
 * backoff, Retry-After honoured. apps/scraper (tasks/hulusport.ts) is its only user and imports it
 * as the `hulu` namespace of @vamos/scraper.
 */
export { HuluClient, endpoints, type CallOptions, type HuluClientOptions } from './client';
export {
  DEFAULT_HTTP_OPTIONS,
  HttpClient,
  REAL_API_MIN_INTERVAL_MS,
  REAL_API_ORIGIN,
  RateLimiter,
  parseRetryAfter,
  sharedLimiter,
  type HttpClientOptions,
  type JsonResponse,
  type RequestOptions,
  type RetryInfo,
} from './http';
export * from './errors';
export {
  normalizeConfig,
  normalizeMatch,
  parseConfig,
  parseEventList,
  parseMatch,
  type ParseOptions,
} from './normalize';
export * from './schemas';
export type * from './types';
export {
  CircuitBreaker,
  DEFAULT_CIRCUIT_BREAKER_OPTIONS,
  sharedCircuitBreaker,
  type CircuitBreakerOptions,
  type CircuitCloseInfo,
  type CircuitOpenInfo,
  type CircuitState,
} from './circuit-breaker';
