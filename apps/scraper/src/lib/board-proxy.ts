/**
 * The owner's board proxies, mr-z1 (Narobet) and mr-p (pissbett1), are the same software: a
 * warmed browser session that passes the site's JSON through, with its own pacing, backoff and circuit
 * breaker, and a `/health` that says whether it can serve now. Owner, 8 Dec 2026: why a board is not
 * read shows in Service health, the Telegram alert and to the agent key, in plain words and without
 * the server's log; these give the proxy's own reason.
 */

const FETCH_TIMEOUT_MS = 30_000;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** A proxy's words, safe for Service health and Telegram: no address, no site's name, one short line. */
export const plain = (text: string): string =>
  text
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/((api\.)?meribets|narobet|pissbett1?)(\.(bet|com|et))?/gi, 'the site')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);

const inMinutes = (seconds: unknown): string =>
  typeof seconds === 'number' && seconds >= 0
    ? ` in ${Math.max(1, Math.ceil(seconds / 60))} min`
    : '';

/**
 * Why the proxy `name` cannot serve the site's data now, in its own words (the body of its `/health`),
 * or null when its `status` is `ready`.
 */
export function proxyHealthProblem(name: string, body: unknown): string | null {
  if (!isRecord(body) || typeof body.status !== 'string') return `${name} health: not its answer`;
  const session = isRecord(body.session) ? body.session : {};
  const upstream = isRecord(body.upstream) ? body.upstream : {};
  const proxies = isRecord(body.proxies) ? body.proxies : {};
  switch (body.status) {
    case 'ready':
      return null;
    case 'warming':
      return `${name} is still opening its session with the site`;
    case 'down': {
      const why = typeof session.warmupError === 'string' ? `: ${plain(session.warmupError)}` : '';
      return `${name} has no session with the site${why}`;
    }
    case 'degraded': {
      if (upstream.circuit === 'open') {
        const last = isRecord(upstream.lastError) ? upstream.lastError : {};
        const why = typeof last.message === 'string' ? ` (${plain(last.message)})` : '';
        const times =
          typeof upstream.failuresInARow === 'number' && upstream.failuresInARow > 1
            ? `, ${upstream.failuresInARow} times in a row`
            : '';
        return `${name} is held back: the site failed${why}${times}; it asks again${inMinutes(upstream.reopensInSec)}`;
      }
      if (proxies.fallbackToDirect === true) {
        return `${name} is held back: every proxy is benched, calls go direct`;
      }
      return `${name} is held back: the site refused it (HTTP 403 or 429); its calls are backing off`;
    }
    default:
      return `${name} is ${plain(body.status)}`;
  }
}

/**
 * Whether the proxy `name` at `base` can serve now: its `/health` (local only, it makes the proxy ask
 * the site nothing). Null when it is fine, else why.
 */
export async function proxyProblem(
  name: string,
  base: string,
  token: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<string | null> {
  try {
    const response = await fetchImpl(`${base}/health`, {
      headers: {
        accept: 'application/json',
        ...(token === null ? {} : { 'x-proxy-token': token }),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return `${name} health: HTTP ${response.status}`;
    return proxyHealthProblem(name, await response.json().catch(() => null));
  } catch (error) {
    return `${name} health: ${(error as Error).message}`;
  }
}
