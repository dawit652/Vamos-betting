import { readFileSync } from 'node:fs';
import { loadConfig } from '@vamos/config';
import { describe, expect, it } from 'vitest';
import type { ScraperContext } from '../src/context';
import { proxyHealthProblem } from '../src/lib/board-proxy';
import { createHuluClient } from '../src/tasks/hulusport';

/**
 * Hulusport through the owner's mr-hulu1 proxy (owner, 10 Dec 2026, in place of mr-x): with
 * SCRAPER_HULU_PROXY_URL set, the reader's requests go to the proxy's /api/fetch with its token.
 * Nothing here reaches the network.
 */

const MATCH = readFileSync(
  new URL('../../../packages/scraper/src/hulu/__fixtures__/match-82451.json', import.meta.url),
  'utf8',
);
const quiet = { warn: () => {}, error: () => {}, info: () => {} };
/** The address a fetch was asked for, whatever form it came in. */
const hrefOf = (url: string | URL | Request): string =>
  typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;

function contextWith(env: Record<string, string>): ScraperContext {
  // Demo mode: the default (mock) payment provider is refused in licensed mode.
  return {
    config: loadConfig({ OPERATING_MODE: 'demo', ...env }),
    logger: quiet,
  } as unknown as ScraperContext;
}

describe('Hulusport through mr-hulu1', () => {
  it('asks mr-hulu1 for the match document, with its token', async () => {
    const seen: Array<{ url: string; token: string | undefined }> = [];
    const ctx = contextWith({
      SCRAPER_HULU_PROXY_URL: 'http://mrhulu1.test:8082/',
      SCRAPER_HULU_PROXY_TOKEN: 'hulu-t0ken',
    });
    const client = createHuluClient(ctx, {
      fetch: async (url, init) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        seen.push({ url: hrefOf(url), token: headers['X-Proxy-Token'] });
        return new Response(MATCH, { headers: { 'content-type': 'application/json' } });
      },
    });
    const match = await client.getMatch(82451);
    expect(match.id).toBe(82451);
    expect(seen).toEqual([
      {
        url: 'http://mrhulu1.test:8082/api/fetch?endpoint=%2Fplayer%2Fsport%2Fevents%2F82451%2F%3Flocale%3Den',
        token: 'hulu-t0ken',
      },
    ]);
  });

  it('without SCRAPER_HULU_PROXY_URL, straight to the API', async () => {
    const seen: string[] = [];
    const client = createHuluClient(contextWith({}), {
      fetch: async (url) => {
        seen.push(hrefOf(url));
        return new Response(MATCH, { headers: { 'content-type': 'application/json' } });
      },
    });
    await client.getMatch(82451);
    expect(seen).toEqual(['https://api.hulusport.com/player/sport/events/82451/?locale=en']);
  });

  it("gives mr-hulu1's own reason in plain words, without an address or the site's name", () => {
    expect(
      proxyHealthProblem('mr-hulu1', {
        status: 'down',
        session: { warmupError: 'net::ERR_CONNECTION_RESET at https://hulusport.com/' },
      }),
    ).toBe('mr-hulu1 has no session with the site: net::ERR_CONNECTION_RESET at');
    expect(proxyHealthProblem('mr-hulu1', { status: 'ready' })).toBeNull();
    expect(proxyHealthProblem('mr-hulu1', { status: 'warming' })).toBe(
      'mr-hulu1 is still opening its session with the site',
    );
  });
});
