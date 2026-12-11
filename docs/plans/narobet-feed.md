# Narobet prices through mr-z (since 10 Dec 2026: mr-z1)

**10 Dec 2026, owner: "remove mr-z and integrate mr-z1 in place of it."** Nahubet now reads
Narobet through **mr-z1** (`dawit652/mr-z1`), a proxy that passes Narobet's own JSON through
(`GET /api/fetch?endpoint=<URL-encoded path>`), with its own warmed browser session, pacing (0.8 s
between calls to Narobet by default), cache, 403/429 backoff and circuit breaker. mr-z (the poller
with its SQLite copy and `/api/matches`) is no longer read. What changed in Nahubet:

- `apps/scraper/src/tasks/narobet.ts` does the reading mr-z did: Narobet's day lists
  (`/api/sports/fixtures?status=SCHEDULED&limit=500&date=D&sportSlug=football`, today and tomorrow
  every read, later days at most every 30 minutes, `SCRAPER_NAROBET_DAYS_AHEAD` days, default 7)
  and match details (`/api/sports/fixtures/<id>`: every market and API-Football's fixture id), at
  most `SCRAPER_NAROBET_DETAILS_PER_READ` (default 40) per read, soonest kickoff first, each read
  again at mr-z's old pace (table below; `detailEveryMs`). What it read is kept in memory: after a
  restart the first reads ask for everything again.
- **Every match is priced from its day list** (owner, 11 Dec 2026: "mr-z1 should fetch all 750+
  matches"). The list carries each match's 1X2, double chance and 2.5 line, so the board's ~750
  upcoming matches stay fresh from about 3 calls every 5 minutes; until then a match was priced only
  once its detail was read, and with mr-z1's cap (25 calls in 5 minutes, shared with the results
  cross-check) only about 15 of 209 linked matches had fresh prices. A detail adds Narobet's other
  books while it is younger than the freshness limit less one read; of the two, the newer read wins
  each book and the kickoff, and `pricesAt` is the older read used. Details go only where they are
  used: matches linked to our events, Narobet-only events already listed, and, while
  `narobet_events` is on, a match's first detail (its API-Football ids decide whether it can be
  listed). A match is re-priced when its prices or kickoff move, not on every read.
- The results cross-check (`board-results.ts`) reads the detail of a Narobet-only match once
  API-Football says it is finished (at most 50 a pass) and confirms as mr-z did (FINISHED, FT/AET/PEN,
  not entered by hand, both scores).
- Service health (`mrz`, key unchanged) shows mr-z1's own `/health`: ready, or why not (circuit
  open, backing off after 403/429, no session, warming).
- Settings: `SCRAPER_NAROBET_URL` (mr-z1's origin), `SCRAPER_NAROBET_TOKEN` (its `PROXY_TOKEN`, sent
  as `X-Proxy-Token`), `SCRAPER_NAROBET_DAYS_AHEAD`, `SCRAPER_NAROBET_DETAILS_PER_READ`. Narobet-only
  events still go up to their own horizon (30 days by default), but only for the days read: raise
  `SCRAPER_NAROBET_DAYS_AHEAD` (and the details budget) for more.
- Staff still see the board named "mr-z" (Feed page, agent key): only the service behind it changed.

Deploy of mr-z1 and the switch from mr-z: "Deploy" at the end of this file.

Written 21 November 2026. Status: **built, switched off.** Nothing changes for players until
someone turns the switch on in the back office. mr-z runs on the server since 21 November
(`/opt/mr-z`, next to mr-x). Before every push, build on top of the server's branch:
`git fetch origin live/nahubet-new-2026-11-15 && git merge-base --is-ancestor FETCH_HEAD HEAD`.

## The decision

On 21 November 2026 the owner asked to connect the mr-z API (`dawit652/mr-z`, which reads Narobet)
to Nahubet, the same way as Hulusport's prices through mr-x
([hulusport-feed.md](hulusport-feed.md)): Narobet's odds with our margin instead of Narobet's,
behind a back office switch, and mr-z not limited to a list of leagues. The same caveat as for
Hulusport applies: copying a competitor's prices to our players may break its terms.

The owner also asked (21 Nov) that mr-z **not pull data aggressively** from Narobet (see "How mr-z
reads Narobet").

## What the first release does, and does not do

- **Only matches Nahubet already lists and prices.** For those matches, Narobet's prices replace
  ours in the markets we already price. Narobet adds no market and no match. A match that Narobet
  lists and we do not is shown under "Not linked" and is otherwise ignored.
- **Only while `narobet_pricing` is on** (a setting, off by default; Feed page, "mr-z prices").
  Turning it on needs `settings.edit`. Turning it off (back to our own prices) needs only
  `trading.status`, like Hulusport's switch. Each change is audited as
  `scrape.narobet_pricing.updated`.
- **Hulusport first.** While Hulusport's switch is on and a match has fresh Hulusport prices, those
  win. Narobet is the second choice, and our own prices the last.
- **Fresh prices only**, by the time left to the kickoff. Each limit is mr-z's re-read pace plus
  slack for one late read:

  | Kickoff in | mr-z re-reads every | Narobet prices used up to |
  | ---------- | ------------------- | ------------------------- |
  | 3 hours    | 10 minutes          | 20 minutes old            |
  | 24 hours   | 30 minutes          | 45 minutes old            |
  | later      | 6 hours             | 7 hours old               |

  Older prices, or a failed read, bring our own prices back on the next pricing pass.

- **Not done:** no whole-match pricing (rule O1h stays Hulusport's only), no Narobet-only events,
  and no results from mr-z. Release 2 (Narobet-only matches, results by API-Football fixture id) is
  built and switched off: [narobet-events.md](narobet-events.md).
- **Kickoff confirmation (K2):** Narobet's data comes from API-Football, so it is not an
  independent second source for a kickoff time. Matches more than 72 hours away stay locked as
  before.

## How it works

1. **mr-z** (its own repository, deployed by the owner at `/opt/mr-z`, compose project `mrz`)
   reads Narobet into SQLite and serves `GET /api/matches` on Nahubet's private network as
   `http://mrz:3200`. No port is published.
2. **The scraper** (`apps/scraper/src/tasks/narobet.ts`) reads
   `/api/matches?sport=football&status=SCHEDULED&markets=1X2,FIRST_HALF_WINNER,DOUBLE_CHANCE,OVER_UNDER,BTTS,DRAW_NO_BET`
   every 5 minutes (`SCRAPER_NAROBET_INTERVAL_SECONDS`, default 300). It reads only while
   `SCRAPER_NAROBET_URL` is set. The traffic stays on the server: only mr-z talks to Narobet.
3. **The parser** (`packages/scraper/src/adapters/narobet.ts`, `parseMrzMatches`) keeps complete
   books only: 1X2 → `1x2`, first half winner → `ht_1x2`, double chance → `dc`, each
   over/under line → `ou`, both teams to score → `btts`, draw no bet → `dnb`. Matches with no
   markets yet, or past their kickoff, are skipped.
4. **Linking.** Team names resolve as every source's do (aliases, catalogue names). A match links
   to the Nahubet event with the same two teams within the usual window. Each read is stored in
   `scrape_board_odds` as board `narobet` (migration `0076_narobet_board`), one row per mr-z match
   (`narobet:<id>`). `pricesAt` is when mr-z last read the match's markets from Narobet.
5. **Pricing** (`apps/scraper/src/pipeline/event-pricing.ts`, `boardRule`) picks Hulusport, then
   Narobet, under the freshness rules above (`narobetPricesMaxAgeMs` and `NAROBET_FRESHNESS_STEPS`
   in `packages/scraper/src/constants.ts`). Narobet's margin is removed and ours is applied
   (`priceBoardMarket`), as for Hulusport.
6. **Back office:** `GET /admin/feed/narobet` (`trading.view`) and `PUT /admin/feed/narobet`. The
   Feed page panel "mr-z prices" shows the switch, when the board was last read, upcoming, linked
   and fresh counts, and the matches that did not link (add an alias for an unknown team name).

## How mr-z reads Narobet (gently)

Owner's rule, 21 Nov 2026: mr-z must not pull data aggressively (mr-z commit `7f129c6`):

- one request at a time, 2 seconds after each, and at most 50 match details per 3-minute cycle;
- **at most 1200 requests in any hour**, retries included. When the hour is full, the cycle stops;
- **a refusal is never retried.** On HTTP 401, 403 or 429, a redirect, or a Cloudflare challenge,
  mr-z stops at once and waits 15 minutes. Each further refusal in a row doubles the wait, up to
  6 hours, or longer if Narobet's `Retry-After` says so;
- only football (all Narobet offers today), 30 days ahead, all leagues;
- live matches are re-read every 10 minutes and unconfirmed results every 60 minutes, because
  Nahubet uses neither. The far list days are re-read every hour.

Before, mr-z sent up to three requests at once, 0.15 seconds apart (about 75 a minute), and kept
going after a refusal. The settings are in `/opt/mr-z/.env`. Do not raise them without the owner.

## Deploy (by the owner; never by a session)

**mr-z1 in place of mr-z (10 Dec 2026), branch `claude/mr-z1-in-place-of-mr-z`.** mr-z1 needs
Chrome, so it runs on the host as the systemd service `mr-z1` (not in Docker), listening on Docker's
bridge address only (docker0, port 8081), with a token. The scraper reaches it as
`http://host.docker.internal:8081` (`extra_hosts` in `infra/docker-compose.prod.yml`). Three lines
from the owner's PC (PowerShell), one after the other:

1. Install mr-z1 and point Nahubet at it (`infra/scripts/install-mr-z1.sh`: Node.js 22 and Google
   Chrome when missing, `/opt/mr-z1` from GitHub, `proxy.env` with a token made once, the ufw rule
   for Nahubet's network, the service, its `/health`, then `SCRAPER_NAROBET_URL` and
   `SCRAPER_NAROBET_TOKEN` in the env file, after a dated copy of it; the token is never shown):

   ```powershell
   ssh -t root@13.140.208.4 "cd /opt/nahubet && git fetch origin +refs/heads/claude/mr-z1-in-place-of-mr-z:refs/remotes/origin/claude/mr-z1-in-place-of-mr-z && bash <(git show origin/claude/mr-z1-in-place-of-mr-z:infra/scripts/install-mr-z1.sh) /opt/nahubet-new/infra/.env.prod vamos"
   ```

2. Deploy Nahubet (backup, build, smoke test, rollback by itself on failure):

   ```powershell
   ssh -t root@13.140.208.4 "cd /opt/nahubet && git fetch origin claude/mr-z1-in-place-of-mr-z && (nohup bash -c 'ALLOW_DROPPED_SETTINGS=1 bash <(git show origin/claude/mr-z1-in-place-of-mr-z:infra/scripts/deploy-full.sh) claude/mr-z1-in-place-of-mr-z /opt/nahubet-new/infra/.env.prod vamos' > /root/deploy.log 2>&1 &) ; sleep 3 ; tail -f /root/deploy.log"
   ```

3. Once the deploy has finished well, stop mr-z (its containers go, its data stays in `/opt/mr-z`):

   ```powershell
   ssh root@13.140.208.4 "cd /opt/mr-z && docker compose down"
   ```

Then Back office → Service health → mr-z: OK (or mr-z1's own reason); Feed → "mr-z prices": the
board is read and matches link. Turn a switch on only when the counts look right. mr-z1's log:
`journalctl -u mr-z1 -n 50`. If Narobet refuses the server, mr-z1 backs off by itself and Service
health says so. The way back: put the dated copy of the env file back and deploy
`claude/happy-keller-i7cvrh` again (mr-z: `cd /opt/mr-z && docker compose up -d`).

The earlier mr-z steps, for history:

1. mr-z: `cd /opt/mr-z && git pull && docker compose up -d --build`. If `/opt/mr-z/.env` sets
   `POLL_SECONDS`, `DETAIL_BUDGET`, `CONCURRENCY` or `REQUEST_GAP_MS`, remove those lines so the
   gentle defaults apply.
2. Nahubet: add `SCRAPER_NAROBET_URL=http://mrz:3200` to `/opt/nahubet-new/infra/.env.prod`, then
   the usual `infra/scripts/deploy-full.sh`, which runs migration 0076.
3. Back office → Feed → "mr-z prices": check that the board is read and see how many matches link.
   Turn the switch on only when the counts look right.

## Tests

`packages/scraper/src/adapters/narobet.test.ts`, `packages/scraper/src/narobet-freshness.test.ts`,
`packages/db/test/scrape-board-narobet.test.ts`, `apps/scraper/test/narobet-board.test.ts` and the
"Narobet prices" block of `apps/api/test/admin-feed.test.ts`.
