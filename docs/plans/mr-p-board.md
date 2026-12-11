# mr-p (pissbett1) in place of mr-x (Hulusport)

Written 10 December 2026. Status: **phase 1 built** (reader, prices for our matches, Feed panel
"mr-p prices", Service health `mrp`, migration 0093, install-mr-p.sh, the compose lines approved
by the owner; tests green), pushed; deployed by the owner (below). Build on the server's branch
(`claude/mr-hulu1-in-place-of-mr-x`, `81a2281b`; this work: branch `claude/mr-p-board`). Before every
push: `git fetch origin live/nahubet-new-2026-11-15 && git merge-base --is-ancestor FETCH_HEAD HEAD`.

## The owner's decisions (10 Dec 2026)

"integrate mr-p in place of mr-x and remove mr-x". Asked and answered the same day:

1. **A new board** for mr-p, with its own switch and panel (not Hulusport's slot relabelled).
2. Take from it **all three**: prices for our matches, its own matches (like Narobet-only matches),
   and its results as a check.
3. **Delete Hulusport** from Nahubet (the mr-x board, its reader, switch and panel).

Why: Hulusport answers "Ethiopia only" (HTTP 403, its own page through Cloudflare) to the server;
mr-hulu1 cannot read it from there (docs/plans/hulusport-feed.md). pissbett1 answers the server
(checked 10 Dec: the site and its results API, HTTP 200).

## What mr-p gives (measured 10 Dec 2026)

mr-p (`dawit652/mr-p`, the same proxy software as mr-z1 and mr-hulu1) keeps a warmed browser session
on `https://pissbett1.com/en/home` and serves:

- **`GET /api/ws/messages?since=<next>&session=<id>`**: what the page's WebSocket
  (`wss://sp.pissbett1.com/uws-player`) received, oldest first, up to 1000 messages (`next`, `more`,
  `gap`, `reset`, `sessionId`). In order:
  - the **menu** `{ menu, sports, countries, leagues, wsUuid }` (29 sports, 100 countries, 524 leagues:
    `id`, `name`; a league has `country.id`, `sport.id`; football is sport **50**);
  - the **top events** `{ action: "subscribeToTopEvents", events, teams, total, hasMore,
serverSentAt, ... }`: 48 of 68 top football matches (the site lists 1,089 prematch football
    matches: only the home page's top events come through). An event: `id`, `startDate` (Unix s),
    `isLive`, `blocked`, `sport.id`, `country.id`, `league.id`, `team1.id`, `team2.id`, `markets`;
    team names in `teams` (`id`, `name`) of the same message;
  - **markets** per event (10 Dec: across 48 events): `1x2` 48, `DC` 48, `BTS` 48, `OU` 621 (lines),
    `AH` 469 (lines). A market: `code`, `handicap`, `param`, `blocked`, `prices: [{ code, rate,
blocked }]` (1x2 codes `1`, `X`, `2`);
  - then `{ action: "update", menu, leagues, teams, events, countries }` (menu counts, names, event
    flags: **no prices**), `{ events: [{ id, ..., meta }] }` (counts only) and `{ action: "ping" }`.
    So prices are a **snapshot**, renewed when mr-p's session page loads again (`SESSION_MAX_AGE_MIN`,
    60 by default: phase 1 sets 10 on the server). Phase 4: mr-p's sports feed takes a snapshot of
    every match every 2 minutes instead (below).
- **`GET /api/fetch?endpoint=/api/sportsbook/finished-events?sportId=50&from=&to=&limit=50&offset=`**
  (URL-encoded): finished matches `{ events, count }`, each with `team1`/`team2`/`league`/`country`
  (`{ id, name }`), `unix` (kickoff), `data.score.FT` / `HT` (`[home, away]`), `data.finalize`,
  `data.ongoing`. mr-p's cache rule `CACHE_SPORTS_PREFIX=/api/sportsbook/finished-events`.

## Production facts (read on the server, 10 Dec 2026)

- Hulusport: events 811 finished, 358 cancelled, **none open**; **no bets** on any Hulusport match;
  no Hulusport rows left in `scrape_board_odds`. So deleting Hulusport strands nothing.
- Settings: `hulusport_pricing` **on** (its reads fail since the block: Service health mr-x
  failing), `narobet_pricing` on, `narobet_events` on (30 days), `apifootball_pricing` on,
  `board_risk_limits` ETB 2,000,000 per match.

## Design

Board **`pissbett`**, shown to staff as **"mr-p"** (the board's name never shows; agent `sanitize`
names the boards mr-p and mr-z). Service status key **`mrp`**. Switches **`pissbett_pricing`** and
**`pissbett_events`** (off by default, like Narobet's). Settings `SCRAPER_PISSBETT_URL` (mr-p's
origin, e.g. `http://host.docker.internal:8083`) and `SCRAPER_PISSBETT_TOKEN` (scraper service only).

- **Reader** (`apps/scraper/src/tasks/pissbett.ts`, every 2 min): reads new messages since its cursor
  (a `reset`/`gap` or a new session: starts again from that session's messages), keeps the menu, the
  teams and the latest top-events snapshot; `pricesAt` = the snapshot's `serverSentAt`. Maps markets
  (`adapters/pissbett.ts`, pure, tests on scrubbed real messages): `1x2` → `1x2`, `DC` → `dc`, `BTS` →
  `btts`, `OU` lines → `ou`, `AH` lines → `ah`; complete books only, blocked prices left out. Links to
  our events by team names (resolveNames, rule N2) and kickoff, stores `scrape_board_odds` board
  `pissbett`.
- **Prices for our matches**: `boardRule` (event-pricing.ts) takes `pissbett` where it took
  `hulusport`, our margin instead of theirs, only while `pissbett_pricing` is on and the snapshot is
  fresh (steps sized to the 10-minute snapshot).
- **Its own matches** (`pissbett_events`): pissbett1 matches in leagues we do not list become events
  of their own (feed provider `pissbett`), never in our league or with our team, never friendlies,
  capped by `board_risk_limits`, suspended when stale (board-events.ts, as Narobet's and
  Hulusport's were).
- **Results as a check**: for pissbett-only matches, API-Football by names and kickoff decides (as for
  Hulusport-only matches); pissbett1's finished-events confirm the 90-minute score (5 minutes instead
  of 10) or hold it for a person (another score; cancelled); never settles alone (R14 with pissbett1
  in Hulusport's place: decideHulusportResult generalised).
- **Removing Hulusport**: the vendored client `packages/scraper/src/hulu`, `adapters/hulusport*.ts`,
  `apps/scraper/src/tasks/hulusport*.ts` (reader, results R14, fixtures R15), the board name in
  `BoardName` and its switch, the Feed panel "mr-x prices" and its routes, service key `mrx`, the
  `SCRAPER_HULU_*` settings and compose lines, docs. Kept: the core market kinds and their settlement
  (finished matches use them; the factory too), historical events (`feed_provider` `hulusport`).
  Migration **0093**: `scrape_board_odds_board` CHECK `('narobet', 'pissbett')`; settings
  `hulusport_pricing` deleted, `pissbett_pricing` and `pissbett_events` added (off).
- **Server**: mr-p as the systemd service `mr-p` on docker0:**8083** with a token
  (`infra/scripts/install-mr-p.sh`, like install-mr-hulu1.sh; its repository: check access first),
  `TARGET_API_BASE=https://api.pissbett1.com`, the finished-events cache rule,
  `SESSION_MAX_AGE_MIN=10` (dropped once mr-p has its sports feed: phase 4). Then stop mr-x
  (`/opt/mr-x`) and mr-hulu1 (`systemctl disable --now mr-hulu1`).

## Phases (each: tests, typecheck, lint, format; pushed; deployed by the owner)

1. **mr-p board, prices for our matches**: adapter + reader + migration 0093 (board CHECK, settings) +
   switch + pricing + Feed panel "mr-p prices" + service health `mrp` + settings + compose +
   install-mr-p.sh. Hulusport untouched (the owner can turn its switch off meanwhile).
2. **mr-p-only matches and the results check** (built 11 Dec 2026, branch `claude/mr-p-phase2`,
   migration **0094**: the board-competition and board-team CHECKs take `pissbett`): switch
   `pissbett_events` (off; Feed → "mr-p prices" → "mr-p-only matches"; agent switches `mrp_events`,
   `mrp_pricing`, `mrz_events`, `mrz_pricing`); its leagues we do not list become matches (`pb-`
   competitions, never friendlies, at most 30 new a read), capped by `board_risk_limits` (`pissbett` is
   in BOARD_FEED_PROVIDERS), suspended when stale; results from API-Football by names and kickoff (the
   Hulusport-only pass now takes `pissbett` events too). Owner, 11 Dec: of two boards quoting one of
   our matches, **the better one wins** (betterBoard: more of our markets, then fresher), no longer
   the first in a fixed order. **Left:** finished-events as the second results source (R14), and a
   board-only match both boards list stays with the board that listed it first.
3. **Hulusport removed** (owner, 11 Dec 2026: "mr-x (mr-hulu1) will stop working from now on delete
   it"; built the same day on `claude/mr-p-phase2`, in the same migration 0094): the vendored client,
   adapters, reader, R14 results check, R15 match source (the `hulu` adapter value stays, its source
   row switched off), rule O1h (a board pricing a whole match for teams the model cannot rate), the
   switch `hulusport_pricing` (row deleted), Feed panel "mr-x prices" and its routes, agent switch
   `mrx_pricing`, service `mrx` (its row deleted, so no more "mr-x is down" alerts), the
   `SCRAPER_HULU_*` settings and compose lines, install-mr-hulu1.sh. Kept: past Hulusport events,
   competitions, teams (`hulusport` stays in BOARD_FEED_PROVIDERS and the two catalogue CHECKs).
4. **mr-p itself: every match, fresher prices** (12 Dec 2026: mr-p's sports feed; "Phase 4" below).

## Deploy phase 1 (by the owner; never by a session)

mr-p's repository is public, so the server clones it. Three lines from the owner's PC (PowerShell):

1. Install mr-p and point Nahubet at it (`infra/scripts/install-mr-p.sh`: Node.js 22 and Chrome when
   missing, `/opt/mr-p`, `proxy.env` with a token made once, the ufw rule, the service on
   docker0:8083, then `SCRAPER_PISSBETT_URL` and `SCRAPER_PISSBETT_TOKEN` in the env file after a
   dated copy):

   ```powershell
   ssh -t root@13.140.208.4 "cd /opt/nahubet && git fetch origin +refs/heads/claude/mr-p-board:refs/remotes/origin/claude/mr-p-board && bash <(git show origin/claude/mr-p-board:infra/scripts/install-mr-p.sh) /opt/nahubet-new/infra/.env.prod vamos"
   ```

2. Deploy Nahubet (migration 0093):

   ```powershell
   ssh -t root@13.140.208.4 "cd /opt/nahubet && git fetch origin claude/mr-p-board && (nohup bash -c 'ALLOW_DROPPED_SETTINGS=1 bash <(git show origin/claude/mr-p-board:infra/scripts/deploy-full.sh) claude/mr-p-board /opt/nahubet-new/infra/.env.prod vamos' > /root/deploy.log 2>&1 &) ; sleep 3 ; tail -f /root/deploy.log"
   ```

3. Back office → Feed → "mr-p prices": check that the board is read and how many matches link;
   turn it on when the counts look right. Service health → mr-p shows mr-p's own reason when it
   cannot serve.

## Deploy phases 2 and 3 (by the owner; never by a session)

Deploy `claude/mr-p-phase2` the same way as phase 1 (step 2 above, with that branch name; keep
`ALLOW_DROPPED_SETTINGS=1`: the `SCRAPER_HULU_*` compose lines go). Then stop mr-hulu1 and the old
mr-x on the server:

```powershell
ssh root@13.140.208.4 "systemctl disable --now mr-hulu1; cd /opt/mr-x 2>/dev/null && docker compose down"
```

The `SCRAPER_HULU_*` lines left in `/opt/nahubet-new/infra/.env.prod` are ignored. Then Back office →
Feed → "mr-p prices" → "mr-p-only matches": List them, when the board counts look right.

## Phase 3: more than the top events (11 Dec 2026, owner: "do both")

Why mr-p had 5 leagues: it records only what its session page subscribes to, and the home page
subscribes to the top events (48 matches, the big five). Measured live on 11 Dec: the site's
`/en/sport/pre-match/today/50` subscribes to today's football (`subscribeToSports`, 86 matches, 50
leagues) and `/en/sport/pre-match/upcoming` to the soonest 100 (`subscribeToUpcomingEvents`, 57
leagues, of 1,264); their events are shaped like the top events. The upcoming page subscribes only
when reached inside the site (its link on `/en/sport/pre-match`), and only in the desktop layout
(at 800x600 the phone layout redirects to `/en/sport/pre-match/football`).

- **mr-p** (branch `claude/more-leagues` of `dawit652/mr-p`, `da387d8`): `TARGET_THEN_PATHS` (pages the
  session moves on to after the home page: its link, else the app's router) and `PAGE_VIEWPORT`.
- **Reader** (branch `claude/mr-p-more-leagues`, `adapters/pissbett.ts`): keeps each list's latest
  snapshot, each match priced as of the newest list carrying it; ignores the answer to leaving a page
  (the same action, events `{ id, r: 1 }`, no markets). Also fixed: updates carry `menu` (counts), which
  replaced the menu and wiped every league name after the first update of a session, so mr-p matches
  went unnamed until the next session. Checked on a live recording: 155 matches, 58 leagues, all named.

Deploy order (by the owner): **Nahubet first** (an older reader would take the answer to leaving a
page as an empty top list), then mr-p: `git -C /opt/mr-p pull --ff-only origin claude/more-leagues`,
add `PAGE_VIEWPORT=1366x768` and
`TARGET_THEN_PATHS=/en/sport/pre-match/today/50,/en/sport/pre-match,/en/sport/pre-match/upcoming` to
`/opt/mr-p/proxy.env`, `systemctl restart mr-p`. Its log then shows "moved on to ... by its link" three
times per session.

## Phase 4: every match - mr-p's sports feed (12 Dec 2026, owner: "access all leagues and matches")

The today page's request, `subscribeToSports { sports: [{ id: 50, type: 1, codes }], from, to }`, takes any
time range. Asked for the next 30 days it answers every football match the site lists, in one message:
measured live on 11 Dec 2026, 1,149 matches in 189 leagues (the site's own count; 4 MB, 0.3 MB on the
wire, about 1.3 s), against 155 matches in 60 leagues from the pages of phase 3.

- **mr-p** (branch `claude/more-leagues` of `dawit652/mr-p`, after `da387d8`; its deploy/README.md, "Every
  match: the sports feed"): every `FEED_REFRESH_SEC` (120) it opens a socket of its own inside its session
  page, takes the site's menu, asks the request above and closes the socket; GET /api/ws/messages serves
  the menu and the answer like the page's own messages. A new session page takes its first snapshot
  before it goes live, so `reset: true` never shows a smaller board. `/health` has a `feed` block and
  answers `degraded` after `FEED_STALE_MIN` (10) without a snapshot.
- **Reader**: unchanged. The phase-3 reader (`8cf1c8ee`, in `claude/mr-p-more-leagues` and later) keeps
  the answer as the list `sports`; checked on the live recording with `foldMrpPage` /
  `pissbettMatches`: 1,149 matches, none unnamed, all priced. The phase-2 reader folds only the top
  events and would ignore it.
- **Here** (this phase): `board-proxy.ts` gives mr-p's two new `degraded` reasons in plain words (no
  snapshot of every match for N min, and why; the page's socket bringing nothing) instead of "the site
  refused it (HTTP 403 or 429)", and `plain()` drops `ws(s)://` addresses too; `install-mr-p.sh` drops
  `SESSION_MAX_AGE_MIN=10` and `TARGET_THEN_PATHS` when the mr-p it installs has the feed (`feed.js`),
  and keeps the 10-minute reload for one without it.

For the owner, before deploying mr-p's feed:

- With `pissbett_events` on, the reader sees about 1,000 more mr-p-only matches. board-events.ts lists at
  most `NAROBET_EVENTS_MAX_NEW_PER_READ` (100) new ones per read (every 2 minutes), so they are open
  within about 20 minutes, each under `board_risk_limits` (ETB 2,000,000 per match in production on 10
  Dec), never in our leagues, with our teams or in friendlies.
- Prices are now at most about 2 minutes old; `PISSBETT_FRESHNESS_STEPS` (25 min within 3 hours of
  kickoff, 45 within a day, 3 hours beyond) were sized to 10-minute snapshots and could be tightened (a
  pricing decision: not changed here).

Deploy order (by the owner; never by a session): Nahubet first if the server does not run the phase-3
reader yet, then mr-p: `git -C /opt/mr-p pull --ff-only origin claude/more-leagues`, delete
`SESSION_MAX_AGE_MIN=10` and `TARGET_THEN_PATHS` from `/opt/mr-p/proxy.env` (`PAGE_VIEWPORT` can stay; the
new install-mr-p.sh does this itself), `systemctl restart mr-p`. Its log then shows
`[feed] #1 first snapshot: ... matches in ... leagues` once per session and `[feed] #n refresh: ...` every
2 minutes; Back office → Feed → "mr-p prices" shows the larger board after the next read.
