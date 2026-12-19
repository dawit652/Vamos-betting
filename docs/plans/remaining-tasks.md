# Remaining tasks (read this first; updated 19 Dec 2026)

**HANDOVER, 19 Dec (afternoon): read docs/plans/handover-2026-12-19-mrp.md first.** Branch
`claude/mrp-results-dec19` (M1 + R27) is ready to deploy; the owner decided six follow-ups (late bets
void automatically, mr-r same rules, kickoffs corrected from API-Football before kickoff...): build
them next, then R2.

**19 Dec: R1 and M1 built** on `claude/mrp-results-dec19` (WIP `63b201c0` on the live `3a7d6f8c`;
not deployed), no migration: docs/scraper.md R27 (mr-p settles what it priced, API-Football the
main supporter; disagreement: API-Football's after 20 min + Telegram `result_board_overruled`),
pissbett1's not-played closures read (R26 for mr-p's own matches), board kickoffs matched by teams
on the same day, mr-p matches started early closed at once. No change in `../mr-p` (it passes
kickoffs and closures through untouched). Open: R2; the owner's late-kickoff auto-void question.

**HANDOVER, 19 Dec (to the second account).** The server runs `50c8d5dc`. Pushed, not deployed, no
PR; each branch contains the server's branch (`ce7761b`):

- `claude/happy-keller-i7cvrh` (`1deb271`): R20 to R25, ready to deploy; the owner has the steps.
- `claude/shop-ui-dec18` (on happy-keller) holds everything to deploy: C1 cashback (migration
  0098), C2 a postponed match voided 5 hours after kickoff (docs/scraper.md R26), C3 cash-out
  mid-multi tests (the three merged from `claude/cashback-postponed`, `f5aa805`, on 19 Dec), and S1
  minimum stakes (online ETB 10, a shop ticket ETB 20), S2 the phone's Sell bar, S3 a match with a
  pick highlighted (shop and site). Next migration 0099.

**Owner, after the deploy:** Settings → Bet rules → Minimum stake 10 (the saved value is still ETB
5; a new default does not change a saved setting); check Settings → Cash-out → Enabled.

**Next work:** M1, the mr-p repo (docs/plans/cashback-postponed-shop-2026-12-18.md, section M1).
Then R1 (mr-p settles the matches it priced, API-Football the main supporter) and R2
(API-Football's by-date list covers every competition we offer): plans only, on branch
`claude/results-mrp-apifootball` (`b8882e4`). Ask the owner before any owner decision, any PR and
anything on the live server.

**Open questions for the owner:** late-kickoff auto-void; duplicate women's matches; board matches
of our teams in leagues we do not list ("never with our team", 21 Nov); is mr-r meant to be off
since 14 Dec; a guest's "pay at a shop" slip under ETB 20 is accepted online but refused at the
counter (raise the booking-code minimum to the shop's?).

**Local tests:** the server stays in licensed mode. Locally `pnpm db:migrate`, `pnpm db:seed` and
the e2e stack run with `OPERATING_MODE=demo` (licensed mode refuses the mock provider), as CI does;
Playwright's feed.spec needs `DATABASE_URL`, `REDIS_URL` and `OPERATING_MODE=demo` in its
environment.

**14 Dec: handover of docs/plans/handover-2026-12-14-apifootball.md fixed** on
`claude/happy-keller-i7cvrh` (on top of `claude/apifootball-modes`, which holds cf116dd, the 14-day
look-back): API-Football finds the boards' matches under their own names (R18), no simulated SRL
matches (R19), cross-board duplicates with renamed teams, migration 0097 (API-Football switch on;
it was found off at 12:45 UTC) and the Feed page asks before switching it off. **Needs the owner:**
switch "API-Football by date" on now (Back office → Feed); a key with `feed_write` /
`results_write` to map the 46 unknown teams and 28 competitions and to enter the 8 old results;
decide whether board matches of our teams in leagues we do not list may be listed (about 30, rule
"never with our team" of 21 Nov). Next migration 0098.

**13 Dec: mr-r (meribets) replaces mr-z (owner: "remove mr-z and integrate mr-r in place of it").**
Branch `claude/mr-r-board` (on the server's `claude/mr-p-results`), pushed, not deployed: phases 1
and 2 of docs/plans/mr-r-board.md (mr-r reader, prices, mr-r-only matches, panel, agent tools, mr-z
removed, takeover when a board is off or down). Phase 3 too (mr-r's own results, mr-p and mr-r compared on shared matches, results without
API-Football). The owner has the three deploy commands. **Next:** team logos for new teams from
API-Football, mr-p or mr-r, stored for good; our own leagues without API-Football: owner said yes to board results settling our matches and to
listing board matches in our leagues (plan, "Next" 2).
See the plan's "Next". Everything about mr-z below is history.

**HANDOVER, 10 Dec: mr-z1 replaces mr-z (owner: "remove mr-z and integrate mr-z1 in place of
it").** Pushed as branch `claude/mr-z1-in-place-of-mr-z` (on the server's
`claude/happy-keller-i7cvrh`; the casino lobby stays uncommitted on `claude/casino-on-live`, now on
top of it): the scraper reads Narobet through mr-z1's `/api/fetch` (day lists + match details,
`apps/scraper/src/tasks/narobet.ts`), the results cross-check reads details through it, Service
health shows mr-z1's `/health`; config `SCRAPER_NAROBET_TOKEN`, `_DAYS_AHEAD`, `_DETAILS_PER_READ`.
Owner chose a token (not mr-z1 in Docker): the scraper service gets
`extra_hosts: host.docker.internal:host-gateway` and the token; mr-z1 listens on docker0:8081.
**Next (owner):** the three PowerShell lines in docs/plans/narobet-feed.md, "Deploy": install mr-z1
(`infra/scripts/install-mr-z1.sh`, also writes the env file), deploy the branch, stop mr-z. The mr-z
API-Football port below is obsolete.

**HANDOVER, 8 Dec late evening (to the second account): finish mr-z on API-Football.** Narobet's
firewall refuses the server (agent key: "HTTP 403 for /sports/leagues, 11 times in a row"); the
owner chose the official API-Football route for mr-z (task in the conversation: DATA_PROVIDER
default api-football, narobet kept as legacy; API_FOOTBALL_KEY; SPORTS default football skips
`/sports/leagues`; a 403 trips the breaker at once, never retried; `GET /fixtures?date=` and the
Match Winner odds of `GET /odds?date=` (bet id 1) into the unchanged `matches` schema; no odds = a
warning, never a crash; done when `node --test test/poller.test.js` passes). Guardrails: no browser
headers, proxies or Puppeteer; no new dependencies (native fetch); `db.js` and `server.js` stay
identical.

- **Work in progress, pushed to `dawit652/mr-z` branch `claude/api-football-port-wip` (`9da0832`, on
  top of the owner's `9f032d9`). Do not deploy it: pollOnce still runs only the Narobet reads.**
  Done there: `apifootball.js` (pure mapping; own-key lookups; over/under lines normalised); the
  Dockerfile copies it (it copies files by name: without it the container crashes); poller.js
  settings `PROVIDER`, `SOURCE`, `SPORTS`, `AF_*` (150 requests an hour for API-Football), SPORTS
  empty = football and discovery only with SPORTS=all, `fetchText(url, headers)`, `noteQuota`,
  `quotaLow`, `fetchApiFootball` (hourly cap, 20 MB limit, outage streak, retries as getJson; HTTP
  401/403/429/503 = `Blocked` with the status as kind, a 403 logs `event=upstream_403
provider=api-football`; an `errors` body = `Blocked` kind `refused` with `.field`).
- **Left, in this order** (the earlier full version is branch `claude/api-football-provider`
  `92bb43b`: poller.js lines 553-699 and its test/poller.test.js; copy from there):
  1. After `dueDays()`: `idForApiId` (a row already holding the api_id keeps its id, so Nahubet's
     Narobet-only events keep their feedRef; else the fixture id; `af-<id>` on a clash),
     `upsertFromApiFootball` (odds untouched on update), `saveApiFootballDay` (one bad row skipped, as
     `saveList`), `updateOdds` (only `status = 'SCHEDULED'`, sets `detail_at`), `saveOddsPage`,
     `dueDaysApiFootball`, `cycleApiFootball` (no key = an error and no request; odds for
     `AF_ODDS_DAYS` dates, meta `apifootball_odds_read:<date>`; `err.field === 'plan'` = meta
     `apifootball_odds_off_until` now + 24 h, `blocked = null`, a warning; any other `Blocked` rethrown).
  2. The owner's pollOnce steps 1-2 into `cycleNarobet(started)`; pollOnce throws when `PROVIDER` is
     null (no request), dispatches, adds `provider` (and the quota) to `last_poll`.
  3. `breakerFor(PROVIDER)` in main: the other provider's breaker is parked in meta
     `breaker:<provider>`, not deleted, and comes back on a switch back (Narobet is never asked
     sooner); `openBreaker` stores `provider`; "`${SOURCE} answers again`".
  4. docker-compose.yml poller env: `DATA_PROVIDER` (default api-football), `API_FOOTBALL_KEY`, the
     `AF_*` passthroughs, `SPORTS` default football, keep `BACKOFF_403_*`; `.env.example` from
     `92bb43b` plus `AF_ODDS_DAYS`.
  5. Tests, process-based with the owner's `test/helpers.js` and a local fake API-Football through
     `API_FOOTBALL_BASE` (nothing leaves the machine): the owner's `pollerEnv` gets
     `DATA_PROVIDER: 'narobet'`; `test/poller-data.test.js` env gets `DATA_PROVIDER: 'narobet'` and
     `SPORTS: 'all'` (it expects `/sports/leagues`); new: SPORTS football or empty never asks
     `/sports/leagues`; the mapping (the JSON and expected row of `92bb43b`); a 403 and an `errors`
     body = one request and a breaker; odds the plan lacks = fixtures kept, exit 0; no key = no
     request; a Narobet row keeps its id; a Narobet breaker is parked, not deleted.
  6. `npm test` (all four test files) green, then push fast-forward to `claude/read-narobet-gently`,
     never force.
- **Owner after that:** copy the key on the server without showing it (`grep
'^SCRAPER_SECRET_API_FOOTBALL=' /opt/nahubet-new/infra/.env.prod | sed
's/^SCRAPER_SECRET_API_FOOTBALL=/API_FOOTBALL_KEY=/' >> /opt/mr-z/.env`), then pull the branch and
  `docker compose up -d --build`; check with the agent key (Service health, mr-z).

**8 Dec, mr-z stopped reading (second account).** Since 02:32 Addis mr-z answered 503 "has not read
its board lately" (Service health, agent key). Its code (repository `dawit652/mr-z`, main `8c680ce`)
explains a 503 for hours: a refusal from Narobet opens its circuit breaker (no request for 10
minutes, doubling to 2 hours, kept in its database), and main reads far faster than the owner's
gentle pace of 21 Nov (200 details every 2 minutes, 150 ms apart). Not verified without the
server's log (this session may not contact Narobet). Done: Nahubet now shows mr-z's own reason in Service health, the alert and to the agent key
(`mrzStaleReason`, apps/scraper/src/tasks/narobet.ts). For mr-z itself the fix is pushed to
its branch `claude/read-narobet-gently` (`74e544f`, on top of main `8c680ce`; main untouched): 2 s
between requests, 50 details a 3-minute cycle, at most 1200 an hour, breaker 15 minutes doubling
to 6 hours, the last error in `/api/health`. Until then the owner can set the gentle pace with
`/opt/mr-z/.env` alone (POLL_SECONDS=180, DETAIL_BUDGET=50, REQUEST_GAP_MS=2000).

**8 Dec, latest (mr-hulu as a match source, R15; second account, pushed, NOT deployed; migration
0092, next free 0093).** The other session's unpushed start was rebuilt from the branch. The
Hulusport reader writes the kickoff and teams of every match it links to one of our events as a
fixture observation of source `hulusport` (adapter `hulu`, never fetched by the scheduler), so the
fixture and kickoff rules count Hulusport as a second, independent upstream next to API-Football:
the same kickoff confirms it, another one opens `kickoff_change` (`sources_disagree`) for a person
and moves nothing. It never creates fixtures, leagues or teams, opens no unknown name item and
reports no score. Rule `docs/scraper.md` R15; tests `apps/scraper/test/hulusport-fixtures.test.ts`.
**Owner after the deploy:** Back office → Feed → Enable "mr-x: kickoffs and teams of our matches"
(it comes switched off; the mr-x switch must be on too); then look at the review queue: a few
`kickoff_change` items are expected (real reschedules); many would mean Hulusport's times are off:
press Disable. **Still the owner's choice:** (1) Hulusport's vote on results in our leagues; (2)
Hulusport alone for matches API-Football does not have.

**8 Dec, later (mr-hulu as a second result source; pushed, NOT deployed, no migration).** Owner: "add
mr-hulu as a second result source". For Hulusport-only matches API-Football still gives the scores;
Hulusport's API now confirms them (same 90-minute score: 5-minute wait instead of 10) or holds them
for a person (another score, cancelled, postponed); never alone; asked only after API-Football has
finished the match, only while the mr-x switch is on. Rule `docs/scraper.md` R14; tests: 9 unit
(`hulusport-result.test.ts`) and 9 integration (`hulusport-board.test.ts`). **Not done, owner to
choose:** (1) the same second opinion for matches in leagues we list (a new source in the R2 vote:
needs a migration for the source row, larger); (2) letting Hulusport's score settle a Hulusport-only
match alone when API-Football does not have it (today: a person, or cancelled after 3 days if
nobody bet).

**Newest, 8 Dec (mr-hulu replaces mr-x; pushed as `1c78023` + a docs commit, NOT deployed; handed
to the second account).** Owner: "remove mr-x api and integrate mr-hulu in place of it ... compatible
with the Nahubet display league and competitions which Narobet don't have" and "mr-hulu needs to
have as many options as mr-z". Done and tested (apps/scraper 698, packages/scraper 1244, repo
lint, typecheck and format green): the scraper reads Hulusport's API itself (client vendored in
`packages/scraper/src/hulu`; at most 1 request a second; paused on a 403); mr-z's six markets plus
handicaps, the factory the rest; the retired mr-x events and leagues move to the new ids in place
(no duplicates; same leagues for players). Design: `docs/plans/hulusport-feed.md`, "Since 8
December 2026". **Nothing is left to build.** For the owner's deploy: nothing to run after it; the
server needs outbound HTTPS to api.hulusport.com; the reader runs only while Settings → mr-x prices
(`hulusport_pricing`) is on (off since 21 Nov); `SCRAPER_HULUSPORT_URL` and
`SCRAPER_HULUSPORT_INTERVAL_SECONDS` can be removed from the server's `.env` (unused); mr-x on the
owner's PC can be shut down; `SCRAPER_HULU_URL=off` stops the reader. After switching on, check
Back office → service health "mr-x" is OK and `scripts/feed-report.sh` section 23 shows fresh rows.

**Newest, 5 Dec late night (shop Fixture sheet; deployed with Fix F as `e56a4af`).** The owner
sent three photos of a competitor's agent sales page. Nahubet's sales dashboard (30 Nov) already has
every card in them, with the same rules. Built: **Fixture** in the shop app's top menu (cashiers). It
lists a day's sellable football with Game ID and the odds of 1 X 2 OV25 UN25 GG NG, and prints on the
receipt printer or an A4 page (or saves it as a PDF). The prices come from the same lookup as a typed
pick. **Owner to decide:** a cashback product (rule, amount, who pays) before a "Cashback paid" card
can exist. Details: `docs/plans/agent-shops.md`, "Fixture sheet". The P4 kickoff property fix is in
the same push.

**5 Dec night (Fix F: odds pages; deployed as `e56a4af`).** Owner: "why only 5
premier league matches". Every API-Football odds source read a fixed 3 or 4 pages; after a midweek
round the Premier League had 4 and LaLiga 4, so page 4 (nine Premier League matches of 12-14 Dec)
got no prices and never opened. Now page 1 gives the page count and the run reads from the last page
back until every match to come is read (at most `maxPages`, 6); needing more opens `source_broken`
(reason `pages_missing`) and texts the owner once. About a quarter fewer requests at 5 Dec's page
counts. Details: `docs/plans/feed-gaps-2026-11-23.md`, "F". Nothing to run after the deploy.

**Newest, 5 Dec late (Fix E = P3 duplicate teams; pushed, its own deploy, no migration).** Guard:
add_team refuses `team_exists` (the same normalised name) and `team_similar` (same country: the
name without legal form, or one team whose name holds all its words; the candidates are named,
`force` / "Create anyway" overrides; board teams are never candidates). Merge: Back office → Feed →
Aliases → Merge duplicate teams (Preview = dry run, then Merge; trading.status) and the key's
`admin_feed_teams` + `admin_teams_merge` (feed_write): events, sources, aliases, names, ratings and
logo go to the kept team, audited `scrape.team.merged`; of a twin match the copy nobody bet on is
cancelled (no money moves), bets on both copies or a live copy are refused; a moved event's open
review items follow its new fixture key (docs/scraper.md N5). **Deployed as `eca4321`; done with the key:** Brann → SK Brann,
FK Crvena Zvezda and FK Crvena Zvezda Belgrade → Red Star Belgrade; the never-listed twin copies
88770 and 90940 cancelled (no bets). **Fix E2 (deployed as `e35c5ea`):** a board team may be kept over
another board team; the key then merged Jagiellonia Bialystok → Jagiellonia, FC Viktoria Plzen →
Plzen, NK SAMPION CELJE → Celje, AGF Aarhus → Aarhus (copies 19412, 77590, 70381, 21743 cancelled,
no bets). No `fixture_missing` item is open; the six twins of 10 Dec are one match each.

**Newest, 5 Dec (owner: no tax at placement, shown win = paid win, scores on settled bets;
deployed as `a2c2117`).**
Tax is the `tax` setting, frozen into each bet's terms (and each jackpot round's) at placement:
the owner sets Back office → Settings → Winnings tax → Rate 0 (the agent key never edits money
settings); bets placed before keep and pay the tax their ticket showed. The betslip shows the tax
line only when there is tax, and the potential win once when there is neither tax nor bonus
(`slip-payout` test id, e2e moved to it). Quote and settlement share core `computePayout`; new
property tests: the quote equals the settlement of the same bet with every leg won, and with no
tax a win pays floor(stake × odds) + bonus, capped. My Bets: each match line shows the score once
it has one ("Arsenal 2-1 Man City"; `BetLegView.score`, already on Check coupon).

**5 Dec evening (the owner's open questions, decided at their request; deployed with H1-H5
as `a2c2117`).** **Saudi:** API-Football league 307 is ours (`leagueIds` of `apifootball-bydate` and
the odds source `apifootball-odds-sa1`; docs/deployment.md, "Saudi Pro League"): Ethiopian demand,
odds covered, little quota (1,075 of 7,500 used when checked), and the mr-z board's `nb-307` caps a
match at ETB 20,000. Done 5 Dec: the owner reran `infra/scripts/feed-apifootball-setup.sh` (26 sources); the key
enabled `apifootball-odds-sa1` and mapped `Saudi-Arabia - Pro League [307]` to `saudi-pro-league` (not
`nb-307`). **Rayo v Athletic:** not cancelled; after the deploy K5v closes its betting (football-data
says cancelled) and F4p takes a new date within 7 days (else the key). **Done with the key after the deploy:**
Primeira Liga on market; LaLiga J16 kickoffs taken (13 Dec: Real Sociedad v Getafe 17:30 UTC, Real
Madrid v Osasuna 20:00; Espanyol v Celta 14 Dec 20:00; API-Football's 16:00 is its placeholder).
Getafe v Levante (J17) left open: LaLiga has not scheduled it (Getafe's Copa del Rey tie). **Fix E:** go (its own deploy).

**5 Dec (code fixes H1-H5, deployed as `a2c2117`; no migration).** **H1** a later time
(within 48 h) supports our start while a listed source still states it (openfootball's static row):
K2 confirms, F4d keeps the start and closes the item (Birmingham v Watford, Lincoln v Norwich). **H2**
`apply_kickoff` takes `kickoff`, any time a source of ours gives, and records the admin's
confirmation (C3); F4d skips what that confirmation answered, so the placeholder does not pull it
back (LaLiga J16). **H3** F4p: a start that passed takes the later time every source gives, no bets,
betting closed (Tranmere loop). **H4** K5v: a fresh postponed/cancelled statement closes betting, no
void. **H5** `admin_switch_set` switch `competition_market_pricing`. **H6** not needed: leagues 3,
848, 207 are read; the 8 `fixture_missing` are Odds-API twins of API-Football events (Fix E). After
the deploy: key sets Primeira Liga to market; LaLiga J16 kickoffs via `apply_kickoff` + `kickoff`.
Owner's questions (Rayo, Saudi): decided the same evening (above). Next: Fix E.

**Newest, 4 Dec evening (agent key on the queue of 33; no code).** The key approved Millwall v
Sheffield United's market price and moved Tranmere v Salford to Sat 5 Dec 15:00 (API-Football
1563897). Its stored 1 Dec start had passed, so F4 raised `event_about_to_start` on every pass and the
sweep closed it as `event_started`: **code fix candidate**, a scheduled event whose start passed never
takes a fresh source's future time. football-data en2 and es1 broke at 11:20 UTC (fixed by `a2ff7b4`,
deployed 17:56) and back off up to 6 h after six failures, so their next runs are about 23:00-24:00
UTC. After that, Birmingham v Watford (Tue 8 Dec 20:00: bcfc.com, Sky) and Lincoln v Norwich (Sun 13
Dec 14:00: canaries.co.uk, Sky) need their kickoff and opening. Our 19:45 and Sat 15:00 come from
openfootball, and `apply_kickoff` takes the earliest proposal, so the key cannot set the later time; a
person confirms in the back office if K2 still refuses. Clear by themselves: 8 odds-feed-only matches
(F5r), 3 LaLiga kickoffs (API-Football's 16:00 placeholder), the 29 Dec conflict. Left closed: 6 model
prices far from the market or with none, and Man City v Bradford (ours 20:00, API-Football 19:45).
Owner: cancel Rayo v Athletic (betting open, football-data says cancelled).

**Newest, 4 Dec night (first account, `claude/eager-cerf-ox9vkq`, deployed: the server runs
`98fe5f0`; no migration, next free 0092).** The queue of 93 was read via the agent key (14 fixed by the key) and
its code fixes are done, rules in `docs/scraper.md`: **G2** (Q2d, Q2e, F5r) leftovers of The Odds
API sources switched off 1 Dec close and are not raised again, and a match no running source ever
listed is cancelled 24 h before kickoff when nobody bet on it; **G3** (F2m) a majority of
independent upstreams creates a fixture that only openfootball disputes; **G4** (F1p)
API-Football's whole-round placeholder kickoffs are ignored by fixture promotion (K1, K2 and F4d
evidence still sees them); **G5** (R1b) a result whose sources agree on another kickoff settles when
safe (a later one with two upstreams, or no open bet: Monza should settle by itself after the
deploy); G5a needed no code (the remaining `score_basis_unknown` items are API-Football gaps);
**G6** stale prices are a log line, not a queue item. Also pushed earlier: `a2ff7b4` (football-data
pages dropped as `low_yield`). Owner: deploy; cancel Rayo v Athletic (no bets); Saudi decision (add
API-Football league 307 or switch it off). Decided for the owner (4 Dec, at their request): **D1**
a match nobody bet on (no bet, no jackpot game) never asks a person about its result (R13, Q2d);
**D2** a lone earlier openfootball time keeps closing betting early (D3 kept: a past-posted bet costs
more than a day of lost betting). Next: Fix E (twin events, duplicate teams).

**Newest, 4 Dec afternoon (first account, `claude/eager-cerf-ox9vkq`, pushed, not deployed; no
migration).** Review queue code fixes (`review-queue-permanent-fixes.md`, section 6):

- API-Football's odds no longer stuck in the credit guard's economy (its 7,500 a day was read as a
  monthly quota); a daily key has no budget alarms.
- Stale-price notices close when the match leaves the re-pricing pass (kickoff near).
- No `ratings_uncalibrated` item while a market-priced match only waits for bookmaker prices
  (parked; handed over once when the market backs it).
- F4e: a midnight start (a date without a time) takes the published time by itself (no bets,
  betting closed); football-data.org `SCHEDULED` records are skipped (time not fixed).
- **Next (owner's "Go", not done):** fix 1, twin events and duplicate teams (join, merge teams,
  leftovers of a switched-off source): touches events with bets, its own deploy; fix 5, re-read old
  results by fixture id. Saudi Pro League (no source since The Odds API went off): owner decides.

**4 Dec morning (first account, `claude/eager-cerf-ox9vkq`, deployed as `3935a7a9`; no migration).**

- **Agent key fixes any review issue** (owner): new MCP tools `admin_kickoff_confirm` (C3 with
  evidence, no statement of ours against the start), `admin_team_ratings_set` (as the Ratings page,
  `trading.odds`, evidence) and `admin_kickoff_evidence` (read: why a kickoff is unconfirmed); an
  earlier-kickoff `kickoff_change` may be dismissed with evidence. MCP answers keep UUIDs whole (the
  phone filter cut digit runs inside ids). The back office shows mr-x / mr-z, never the board names.
- **Done live through the MCP (4 Dec):** the API-Football cups FA Cup [45], Copa del Rey [143], Coppa
  Italia [137], DFB Pokal [81] linked to ours; 16 team names mapped; 8 duplicate matches (Swiss and
  Europa/Conference, the same match under API-Football's team names) dismissed.
- **Live through the MCP after the deploy (4 Dec):** the six Swiss 5-6 Dec kickoffs confirmed (C3:
  API-Football, and The Odds API's rows until 1 Dec); St. Gallen - Grasshoppers and Lausanne - Sion
  opened; 22 held price moves approved (15 bookmaker proposals; 7 ratings proposals within 3% of the
  API-Football bookmaker median). Left: Estoril - Vitoria (6% off), six without bookmaker odds yet.
- **K2 `source_not_fresh` for API-Football-only leagues (found 4 Dec):** the server's
  `apifootball-bydate` reads 1 day back (the 2 Dec hand edit to 3 is gone), so no listed row ended 50 h
  ago and the source is never `known`. Fix: `cd /opt/nahubet && bash infra/scripts/feed-apifootball-setup.sh`
  (git says `daysBack: 3`; upsert keeps on/off). Check: `admin_kickoff_evidence` shows
  `apifootball-bydate` `known: true`; then 12 weekend matches (League One/Two, Super Lig) pass.
- **Open:** 9 matches `out_of_tolerance`: their kept bookmaker prices drift from today's 1X2 consensus
  and no re-price comes (likely the re-price needs a full fit and keeps the old prices while the open
  check reads 1X2 only): a code fix. 53 matches `teams_uncalibrated` without a 3-book consensus (even
  Premier League teams have 2-3 of 8 rated matches). Europa/Conference (10 Dec, 36 matches): API-Football
  has had 8-9 bookmakers per match since 4 Dec, Pinnacle and Betfair among them (O1m passes once our
  odds sources read them, `pages: 4`), then K2 after the setup script. Belgian: waits for prices. Duplicate teams (Brann / SK Brann ...) need a merge feature. Superettan: season over.

**Newest, 3 Dec (first account, `claude/eager-cerf-ox9vkq`, pushed, not deployed; no migration).**

- **Results within 20 minutes of the final whistle** (owner): API-Football read every 3 minutes after
  a match, alone settles after 10 minutes, cups by its per-match basis (R5a), after extra time on the
  90-minute score; R6 45 minutes, R12 3 hours; board matches the same. Rules in docs/scraper.md.
- **Review queue:** capped price notices and `fixture_missing` outside 7 days close by themselves.
  The owner's manual list and the permanent fixes P1 to P10: `review-queue-permanent-fixes.md`.
- **Site:** Games and Bingo buttons after the sports, each opens a "Coming soon" page.

**Newest, 2 Dec evening (second account, `claude/happy-keller-i7cvrh`, pushed, not deployed; the
server runs `b85ea0b4`). All checks pass, including the e2e of the changed flows (21 specs).**

- **Results faster** (owner's choice): two agreeing sources settle after 5 minutes unchanged (was
  15); a score only API-Football reports settles after 20 minutes unchanged with nothing against it
  (never after extra time or penalties), where it used to wait 6 hours for a person. Rule R6a in
  docs/scraper.md. The results already waiting in the review queue settle on their own after the
  deploy when they meet the rule. If the server's env file sets `SCRAPER_RESULT_CONFIRM_MINUTES`,
  remove the line (the default is now 5).
- **One admin alone** (owner's choice): the admin who records an agent top-up may approve it, and
  the admin who approves a withdrawal may claim and pay its manual payout. Migration 0089.
- **MCP:** `admin_feed_review` and `admin_feed_review_item` read the whole review queue. Opt-in
  writing scopes (migrations 0090 and 0091, next free 0092): `feed_write` (names, teams, items that
  move no money), `trading_write` (open betting with the bulk open's checks plus K2, approve price
  moves, take kickoffs), `results_write` (apply results, with evidence), `settings_write` (feed
  switches); dry run unless confirmed, audited, 300 writes an hour. docs/deployment.md, "Letting
  Claude fix the review queue".
- **Shop:** each ticket, receipt, payout slip and shift report prints on one page as long as itself,
  with no margins (no browser "Nahubet" header or footer, no empty paper); the Amharic name ናሁቤት is
  bold and large; the Dashboard shows counts, the in and out breakdown, Profit or Loss and
  "Maximum liability".
- **Site:** the betslip bar is always shown, with 0 before the first pick.
- **CLAUDE.md** is shorter: the old "Where we are" history moved to docs/plans/history.md, with a
  six-line resume card and resume rules.

**2 Dec afternoon (first account, a read-only check of the live site with the AI agent key; nothing
changed):**

- `apifootball_pricing` was switched on at 14:51 Addis. Before that no price source fed the cups:
  every The Odds API source is off although its key still has 19,408 of 20,000 credits.
- Champions League: 3 of matchday 6's 18 games listed (Villarreal, Viking, LASK); API-Football
  prices all 18 (9 bookmakers). Europa and Conference League: none listed. The server reads
  API-Football fixtures 7 days ahead, so their 10 Dec games are created from 3 Dec; bookmakers had
  not priced them yet.
- Review queue: 1,113 open (fixture_missing 346, source_broken 203, result_unverified 144,
  odds_approval 141, ratings_uncalibrated 94). API-Football Pro ends 13 Dec 2026.
- Waiting for the owner: the scraper's `auto open run` log line and a query of the cups' events
  (the commands are in the conversation) if the Champions League still shows 3 after an hour.

**2 Dec (second account, `claude/happy-keller-i7cvrh`, deployed as `b85ea0b4`):**

- **Lists:** Today and a chosen day list the top leagues first, one box per league, 30 a page.
  Upcoming lists the top leagues first. The Conference League is added to the Top leagues.
- **Check coupon:** every match is marked won, lost, void, live, pending or awaiting.
- **Navigation:** slip legs open their match, and the match page has a Back button.
- **Fixtures:** API-Football fixtures are read 10 days ahead, so the European matchday shows a week
  before. After the deploy, run `infra/scripts/feed-apifootball-setup.sh` once.
- **No migration.** docs/deployment.md, "Match lists, Check coupon and the match page".

**1 Dec evening (second account, deployed as `587e747e`):**

- **AI agent MCP server:** read only, at `https://api.nahubet.com/agent/mcp`.
  - Keys are made in Back office → AI agent access: scopes site, shop and admin; shown once,
    stored hashed, they always expire.
  - 12 tools: matches and odds, shop dashboards and agents, owner reports, the dashboard, service
    health, the feed, liabilities and money waiting.
  - No personal data; URLs removed.
  - Migration 0088 (next free 0089). Owner steps: docs/deployment.md, "AI agent access".

**1 Dec (second account, `claude/happy-keller-i7cvrh`, pushed with the MCP, not deployed; the server
runs `44b3ceb9`):**

- **Bet history** follows the owner's sample:
  - tabs All, Pending, Won, Lost and Refund (core `BET_LIST_FILTERS`; Refund covers void, rejected
    and cancelled bets);
  - each card shows the stake, odds and payout, and its legs open with "Show details".
- **Alarms** name the boards only as mr-x and mr-z, never Hulusport or Narobet.
- **Shop app Dashboard** (`/dashboard`): Daily, Weekly, Monthly or Custom dates, for a cashier's own
  shop or an owner's shops (docs/plans/agent-shops.md, "Sales dashboard").
- **API-Football payment reminder:** one Telegram line a day from 5 days before the subscription's
  end date, with no amount in it (docs/deployment.md, "API-Football payment reminder").
- **Deploy:** migration 0088 comes with the MCP above. Deploy with the line under "Deploy"; then run
  the league setup from 30 Nov below if it has not been run yet.

**30 Nov (second account, `claude/happy-keller-i7cvrh`, pushed with 1 Dec, not deployed; the server
runs `44b3ceb9` since 24 Nov):**

- 28 Nov the server disk filled (36 GB Docker build cache); freed by hand. Now: a daily cleanup
  (`infra/scripts/disk-cleanup.sh`, scheduled by every deploy in `/etc/cron.d`, backups kept 14 days,
  the newest dump always) and a `disk_space_low` Telegram alarm from 85% (docs/deployment.md, "Disk
  space").
- Owner's decisions of 30 Nov: a withdrawal to the own phone wallet needs no identity verification
  (bank account and counter cash still do; the "Verify now" line is gone); the shop ticket shows the
  payout code in the header and under the barcode and ends there (no box, booking line or footer on
  paper); disk backups kept 14 days.
- Also: "+" opens the wallet, Main markets open on a match page, bet legs show league, market, pick,
  odds, day and time (`BetLegView.competitionName`), the printer guide asks for the longest paper
  length so the printer cuts once after the ticket.
- Leagues (Champions, Europa, Conference, Belgium, Switzerland, Süper Lig…) left the lists because The
  Odds API's credits ended; the owner runs `infra/scripts/feed-apifootball-setup.sh` after the deploy
  and enables the sources (docs/deployment.md, "League prices after The Odds API").
- No migration (next free 0088). Deploy with the line under "Deploy".

**Newest, 24 Nov (second account, `claude/happy-keller-i7cvrh`, pushed, not deployed):** on top of
the first account's `78d3526` (both branches were equal), the owner's shop report
([agent-shops.md](agent-shops.md), "Sell page, top-up balance and print settings"): "Sell and
print" looked busy because it waited for a separate Check (and disabled buttons showed the busy
cursor); now one press checks and sells, the ticket with each match's league, kick-off, market,
pick and odds sits right under the code box (beside the list on a PC, a "Show ticket" bar on a
phone), the cashier dashboard and Sell page show the agent's top-up balance with "tell the agent
owner to top up" when low and "no ticket can be sold" when empty, and the Printer page has print
settings per device (text size, bold, spacing, font, paper, margin, barcode). No migration and no
new setting: deploy with the line under "Deploy" (now this branch). The first account brings
`claude/eager-cerf-ox9vkq` up with `git fetch origin claude/happy-keller-i7cvrh && git merge
--ff-only FETCH_HEAD` before starting.

**Newest, 23 Nov late evening (first account, `claude/eager-cerf-ox9vkq`, pushed, not deployed):**
both accounts' work is merged on this branch. The second account brings `claude/happy-keller-i7cvrh`
up with `git fetch origin claude/eager-cerf-ox9vkq && git merge --ff-only FETCH_HEAD` before
starting; one account at a time. The shop app is on since the 21:15 deploy of `26096ab`
(`shop.nahubet.com` through the vamos tunnel: `/etc/cloudflared/config.yml` -> `127.0.0.1:3002`,
`COMPOSE_PROFILES=shop` in the env file).

- From the second account ([guest-slips-and-staff.md](guest-slips-and-staff.md), the owner's
  request with Narobet samples): Football Today by default, no padlocked rows, visitor slip IDs
  with the stake (migration 0085; the shop fills the stake in), agent owner "New password and
  authenticator" (a generated password works until changed), the shop device page's clearer text.
- From the first account: the shop app's requests are no longer refused ("Your session needs a
  refresh") in a browser also signed in to the player site (`2a03e5a`: player auth skips `/shop`);
  name learning ([name-learning.md](name-learning.md), owner said go for all four): L1 a mapped name
  is known from every source where the team plays, L2 leagues by provider id, L3 guarded learning
  (no reserve, youth, women's or national team unless named; N4 needs two agreeing fixtures and is
  on in the compose; a daily alias check on Telegram), L4 `aliases export` /
  `import --skip-problems` and the deploy saving the mappings to `/root/vamos-backups/aliases/`.
- 24 Nov (first account): GS8 one person, several staff accounts under one email (back office,
  agent owner, cashier; migration 0087) and a band between matchweeks in the match lists. Fixed:
  the payout worker's job claimed shop-cash withdrawals (withdrawal codes, approved at once since
  O6) and hand-paid payouts by id and failed them before the cashier could pay; `claimPayout` now
  skips them like the sweep (`apps/worker/test/payments.test.ts`).
- GS4 Check coupon (first account, after the merge): Load coupon and Check coupon at the top of the
  betslip; `/ticket` checks a slip ID (awaiting payment, sold, expired; never the ticket) or a
  ticket number; migration 0086 (an index for it). End-to-end on the merge: 46 of 49 passed, 1
  skipped; `cashier.spec.ts` (shop code payout) timed out once under the full run's load and passed
  alone; the page budget is 171 KB now (the owner's country flags, `e2e/tests/budget.spec.ts`).
- The owner deploys with the line under "Deploy" (this branch, with `ALLOW_DROPPED_SETTINGS=1`: the
  `SCRAPER_AUTO_ALIAS` default changed to `on`, and the check compares with an old copy of the
  compose file next to the env file, which deploys never update). Migrations 0085 to 0087 are new.
- **Next:** GS5 several slips, GS6 the device's slip list, GS7 bet details, GS9
  one admin enough (owner's answer pending: which actions keep a check), GS10 every financial figure
  by period, then 4a/4b.

**Deployed 23 Nov 09:00 (first account's session): `26096ab`**, smoke 13 passed. Next, the owner:
E1 and the 24 odds sources (`docs/plans/feed-gaps-2026-11-23.md`, "E2 built"; the E1 command that
works fetches the file from GitHub first), Enable them, then the switch once the gap is small.

**Newest (23 Nov, second account):** `claude/happy-keller-i7cvrh` holds the first account's work
(merged at `2b53c60`, which the server runs) plus S1-S3 of `docs/plans/feed-gaps-2026-11-23.md`:

- a switched-off API is neither read nor alerted about (mr-x while `hulusport_pricing` is off);
- player lists show only matches that can be bet on;
- efficient compose defaults.

Also built: board matches with no result 3 days after kickoff that nobody bet on are cancelled
(O-F1, owner said yes). Owner, 23 Nov: The Odds API stops when its bought credits end, about 27 Nov.
E2 (API-Football pre-match odds as the price source) is built and on trial behind the switch
`apifootball_pricing`. **Next:** the owner deploys and runs the steps in the plan, "E2 built"
(E1 command, odds-sources command, Enable, switch on once the gap is small). Then E3 (price expiry)
at the switch-over, then the first account's 4a/4b. The first account brings its branch up with
`git fetch origin claude/happy-keller-i7cvrh && git merge --ff-only FETCH_HEAD`.

**Start here (23 Nov, first account, end of its session; the second account continues).**
The newest work is on `claude/eager-cerf-ox9vkq` (`d1d25ee` and later); `claude/happy-keller-i7cvrh`
is behind at `7a15b27`: bring it up with
`git fetch origin claude/eager-cerf-ox9vkq && git merge --ff-only FETCH_HEAD`. **Work with one
account at a time.** Next free migration: **0085**.

- **Deployed 22 Nov 22:36:** `b94684f`: the SMS rail reads the live telebirr (Amharic) and CBE
  credits (CBE's mbreciept and BranchReceipt links). The SMS forwarder on the owner's phone is
  connected (`cbe:1000438086378`, `telebirr:0911678426`; `SMS_GATEWAY_SECRET` rotated on 23 Nov).
  Deposits of 10.79 and 10.06 credited by themselves.
- **Pushed, not deployed** (deploy with the PowerShell line under "Deploy"): `1f9f4ea` (a transfer
  deposit says "Waiting for your payment"), `8ea2ab5` (telebirr's Amharic "money sent" message is a
  debit; the account's own number is never a payer or recipient), `b2c231f` (Today = today only:
  no day chips, started matches leave, stale "live" ones after 4 h; Upcoming = 30 days with a
  sideways row of 30 days; fixture horizon 30 days; e2e green), `d1d25ee` (`scripts/review-study.sh`),
  `18d99c8` (the review queue plan), `9b17600` (re-price rule A-2: a strong market replaces the
  stored prices whatever the move; held re-prices of such matches apply on the next pass),
  `c53b4f2` (sweeper Q2c: closes kickoff / fixture items of played, cancelled or gone matches) and
  the auto-open `held` counts (why each waiting match stays closed, in the `auto open run` log),
  and rule F4d (D3: a kickoff disagreement is answered by the earliest kickoff a fresh source
  gives: the start is kept or moved earlier, never later; K2 no longer lets a later report block
  a confirmation; K1 still closes betting on an earlier report first).
  After the deploy, staff press **Read again** in Back office → SMS rail on the three unparsed
  messages (CBE 00:26 for the ETB 10.40 deposit; telebirr 00:35 and 00:42).
- **Server state the owner set on 23 Nov:** switches `narobet_pricing` on (since 21 Nov) and
  `narobet_events` on (30 days ahead, 325 matches listed); mr-z `DETAIL_BUDGET=60` in
  `/opt/mr-z/.env` (was 40; still at most 1,200 requests an hour, stops on any refusal).
- **Next (owner's request of 23 Nov): the review queue** (665 open items, many matches with
  betting closed): plan with the server's numbers, decisions D1-D7 and build order in
  [review-queue-automation.md](review-queue-automation.md). **The owner said go ("implement the
  plan"): steps 1, 2, 3 (F4d) and the step 4 diagnostics are built; next 4a / 4b after the owner
  deploys and runs the study again (D4, D5, read the `held` counts first); step 5 stays with a
  person, step 6 needs a settlement design.** D1 (extra time off for
  leagues, back office only, the owner's job) is the biggest win: with
  `extra_time` on everywhere no result is applied by itself. Warnings there: The Odds API credits
  run out in about 5 days; 129 matches priced above the best bookmaker price.
- Smaller leftovers: the home page is 0.2 KB over its page-weight budget (168.2 / 168.0 KB, e2e
  `budget.spec.ts`; move the claim and withdrawal-code texts out of the shared bundle); phase 6
  (many POS devices) when the owner says go.

**22 Nov, evening (first account):** both accounts built counter codes steps 5-7 at the same time.
The first account dropped its own copies (never pushed) and took the second account's, so
`claude/eager-cerf-ox9vkq` equals `claude/happy-keller-i7cvrh` at `7a15b27` plus this note (full
checks green on it). **Work with one account at a time.** The owner's deploy line is under
"Deploy" below.

**Start here (22 Nov, newest):** the second account continues: the newest work is on
`claude/happy-keller-i7cvrh` (it contains all of `claude/eager-cerf-ox9vkq` up to `55f91d0`; bring
eager-cerf up to it with `git fetch origin claude/happy-keller-i7cvrh && git merge --ff-only
FETCH_HEAD` before working there). **Counter codes step 5 is built (22 Nov, pushed, NOT deployed):**
"My deposit did not arrive" claims on the Deposit page and Back office → Money not credited with
suggested players (migration `0082_deposit_claims`). Also built and pushed (22 Nov): the owner's
daily "money not credited" Telegram line, Back office → Service health, the shop's printed shift
report, and step 6, the Telegram "Deposit problem" (migration `0083_deposit_claim_source`; **next
free migration: 0084**), and step 7, the G4 withdrawal code (amount in the app, a 24-hour code,
paid by the code alone at any shop with player cash on; migration `0084_withdrawal_codes`; **next free
migration: 0085**). The counter codes plan is complete. Next: the owner deploys (migrations
0077-0084); phase 6 waits for the owner's POS.
**Before that (22 Nov):** the first account's work on `claude/eager-cerf-ox9vkq`. **Counter codes steps 3, 3b and 4 are built (22 Nov, pushed, NOT deployed):** the payout code
printed on each shop ticket and asked for at Pay (migration `0081_retail_ticket_payout_code`), the
public ticket check (website `/ticket`, Telegram `/ticket`), and manual deposits by one admin
(`deposits.credit`) with a re-check button ([counter-codes-and-deposit-recovery.md](counter-codes-and-deposit-recovery.md)).
**Next free migration: 0082.** Next: steps 5-8 there (the "Money not credited" page with suggested
players and deposit claims, the Telegram "Deposit problem", the cash withdrawal code, the shift
report print), and the Service health page (step 1's page). Earlier on 21 Nov the first account
also built: **Step 2 of the counter codes is built (22 Nov):**
6-digit booking codes and the code printed on the shop ticket (migration
`0079_retail_ticket_booking_code`; next free migration **0080**); next is step 3, the payout code.
**Owner, 22 Nov:** owner reports (day, week, month, year) built: from the ledger, checking
themselves, Back office → Reports ([owner-reports.md](owner-reports.md), migration
`0080_report_days`; next free migration **0081**). Odds of matches more than 72 hours away are unlocked (kickoff rule C2's window is
30 days, `packages/scraper/src/constants.ts`, pushed, not deployed); phase 6 supports many POS devices
(plan in [agent-shops.md](agent-shops.md), "Phase 6: many POS devices"). **Built there 21 Nov, pushed, NOT deployed:** the
owner's decisions O6 (cashiers pay any counter withdrawal and any winning ticket alone: no
supervisor, no HQ approval; the "Ticket payouts" page is gone) and O7 (players withdraw winnings
only, never deposited money), in [counter-codes-and-deposit-recovery.md](counter-codes-and-deposit-recovery.md),
"O6 and O7 are built". The live server runs `69f71a8` (deployed by the owner 21 Nov, migrations up
to 0076: Narobet prices through mr-z, switch `narobet_pricing` off; `SCRAPER_NAROBET_URL` set; the
shop app itself is not switched on yet). mr-z runs with gentle polling (`7f129c6`, owner: "mr-z
dont pull data aggresively"; on the server 900 requests an hour, 40 details per cycle). The 30-day top leagues
work was stopped by the owner (20 Nov) and not committed. **Built 21 Nov, pushed, NOT deployed (full checks green at `d83959e`: format, lint, typecheck,
every test):**
Narobet-only matches through mr-z, for more leagues on the site, with the ETB 20,000 cap per board
match (a setting) and results by API-Football fixture id ([narobet-events.md](narobet-events.md):
migration `0077_narobet_events`, switch `narobet_events` off, 30 days ahead; deploy and switch-on
steps there). Narobet is not affected: Nahubet reads only mr-z's copy. Not built: listing our own
seeded Ethiopian Premier League from Narobet (an owner decision). The next free migration number is
**0079**.

**Next (owner's request of 21 Nov; step 1 built: service-down alerts on Telegram every 15 minutes,
migration 0078, `7f14b22`; next free migration 0079):**
[counter-codes-and-deposit-recovery.md](counter-codes-and-deposit-recovery.md): 6-digit booking
codes for players without login and the code on the ticket; a 6-digit payout code printed on each
shop ticket; a 6-digit cash withdrawal code for logged-in players; provider re-check and manual
deposit with four eyes; "My deposit did not arrive" claims (app and Telegram); a "Money not
credited" page with suggested players; frequent Telegram alerts when a service is down (every 15
minutes, then "recovered"); completing the shop app. Build order in that file; the owner decided O1-O5 on 21 Nov (payout code printed at sale; cash
withdrawal at any shop with player cash on; the bot may store deposit claims; alerts every 15
minutes; **one admin credits a manual deposit, no second approval**). Then: the owner deploys and switches on the Narobet
work, phase 6 once the owner picks a POS model, or what the owner asks. The branch holds the server's own branch
(`live/nahubet-new-2026-11-15`); check with
`git merge-base --is-ancestor origin/live/nahubet-new-2026-11-15 HEAD` before every push. Deploy is
done by the owner (`ssh -t root@<server>` + `infra/scripts/deploy-full.sh`, licensed env file
`/opt/nahubet-new/infra/.env.prod`, project `vamos`). Never touch the live server yourself; never
paste secrets.

**Also built 19 Nov, not deployed: Deposit accounts** (owner's request: admins add, edit and delete
the bank and wallet accounts players deposit to, as many as they need): migration
`0069_collection_accounts`, `packages/db/src/payments/collectionaccounts.ts`, routes
`/admin/collection-accounts`, page `/collection-accounts`; runbook `docs/runbooks/sms-rail.md`
"Deposit accounts". A new account needs a second person's approval before players see it; numbers
never change; deleting keeps crediting money already sent for 7 days; the owner is texted on each
change. The first start after the deploy fills the list from `SMS_COLLECTION_ACCOUNTS`; after that
the page is the list. The server stays in **licensed mode** (owner's rule, 19 Nov): licensed mode
never shows or stores the demo accounts. Also: every password form (back office, shop app, player
site) posts instead of putting the password in the URL when its script has not loaded yet.

**Owner alerts (20 Nov, owner: "just notify when it's important"):** Telegram and SMS alerts
about deposits and withdrawals came every few minutes. `OWNER_ALERT_POLICY`
(`packages/core/src/owner-alert.ts`, runbook `docs/runbooks/sms-rail.md` "Alarms") now texts only
money alarms, each at most every 6-24 hours, and one summary for contradicted deposits; staff's
alarms stay log lines and panels. Live after the next deploy.

## Deploy (the owner does it; never from a session)

From the owner's PC (PowerShell), one line: it logs in, starts the deploy in the background on the
server and shows its log (Ctrl+C stops only the log, not the deploy):

```powershell
ssh -t root@13.140.208.4 "cd /opt/nahubet && git fetch origin claude/happy-keller-i7cvrh && (nohup bash -c 'ALLOW_DROPPED_SETTINGS=1 bash <(git show origin/claude/happy-keller-i7cvrh:infra/scripts/deploy-full.sh) claude/happy-keller-i7cvrh /opt/nahubet-new/infra/.env.prod vamos' > /root/deploy.log 2>&1 &) ; sleep 3 ; tail -f /root/deploy.log"
```

The deploy backs up the database, applies the new migrations (0088 after the live `44b3ceb9`),
runs the smoke test and rolls back by itself if it fails. Nothing new to set in the env file; the
switches `narobet_events`, `hulusport_pricing` and `apifootball_pricing` stay off until the owner
turns them on in the back office; Telegram alerts need `TELEGRAM_BOT_TOKEN` and
`TELEGRAM_OWNER_CHAT_IDS`. `ALLOW_DROPPED_SETTINGS=1` lets through the compose lines the branch
changes on purpose; read the lines the deploy prints first (the check compares with an old copy of
the compose file next to the env file, so the three feed defaults of 23 Nov show up every time).

## Next, in order

0. **Agent shops** (owner's interview and "build it", 19 Nov 2026). The plan, the owner's
   answers and every phase's design and status: `docs/plans/agent-shops.md`.
   - **Built, pushed, not deployed:** phase 0 (Staff screen `ac8a780`, printer card `df646e4`);
     phase 1a (agents numbered from 1001 with the owner's name and phone, shops `1001-01`, a phone
     for every new cashier, the Agents pages, blocking: `dce8e5d`, `80c103e`, `0a155f3`); phase 1b
     so far: shop devices an admin approves (`37636ca`), the sign-in on an approved device and
     shop sessions (`6795a21`), the `/shop` API with the desk's shifts (`7cf8186`, `680308c`), the
     shop app `apps/shop` (`e653a9c`; e2e `e2e/tests/shop-app.spec.ts`, started by
     `e2e/scripts/stack.sh`) and its production infra, off by default (`2ae3742`). Player cash at
     an independent agent's shop is refused until phase 2.
   - **Next, in order:**
     1. Agent owner accounts: **built and pushed 19 Nov** (migration `0067_agent_owners`; database
        `e447fe4`, API `0217525`, pages `24b1562`, `fd707ae`; e2e `e2e/tests/shop-owner.spec.ts`; full
        checks passed). Owners add and block their own cashiers too (20 Nov).
     2. Switching the shop app on in production, with the owner (`docs/deployment.md`, "Shop
        app"): build the shop image once (never built: no docker daemon in the cloud container),
        add `shop` to `SERVICES` in `infra/scripts/deploy-full.sh`.
     3. Phase 2, the agent balance (plan, "Phase 2 design"; money path: main session, Opus,
        high): **steps 1–3 built and pushed 19 Nov, full checks passed** (migration
        `0068_agent_balance`; database `6b813e1`, API `5911deb`, screens `33c0c52`, e2e
        `e2e/tests/agent-topups.spec.ts`): the agent's ledger account, top-ups and take-backs with
        four eyes, balances on the Agents pages and the owner's overview. **Step 4 built and
        pushed 19 Nov** (`078dbfa`, `9e5c943`; full checks passed): player cash at an agent's shop
        (provider `agent_cash`, an admin's switch per agent, reconciliation `agent_cash_records`).
        **The shop app's desk for player cash built 19 Nov** (API `54d8aca`, screens and e2e
        `e2e/tests/shop-desk-cash.spec.ts`; full checks passed): lookups, deposits, withdrawals
        with the shop code, receipts, the agent balance on the desk; one code path with the back
        office's desk (plan, "Phase 2 design", status). **Phase 2 is complete.**
     4. **Phase 3, selling tickets: built 20 Nov** (plan, "Phase 3 design"; steps 1-3: database,
        API, the shop app's sell screen and printed ticket with a Code128 barcode, cancel, the
        admin's ticket limits; e2e `e2e/tests/shop-tickets.spec.ts`). The match list and the
        Amharic footer added 20 Nov.
        **Phase 4, paying tickets: built 20 Nov** (plan, "Phase 4 design"; database, API, the
        shop app's pay screen and payout slip, the back office's waiting payouts with four eyes,
        the worker's hourly expiry task; e2e `e2e/tests/shop-payouts.spec.ts`). Phases 1-4 of the
        agent shops are complete and pushed; none is deployed.
     5. **Phase 5 (plan, "Phase 5 design"): built 20 Nov** — weekly statements and commission
        (migration 0072; back office `/statements` with CSV and "Mark paid", the agent page's
        weekly statements, the owner's statements in the shop app), the live monitor (0073
        indexes; `/retail-monitor`, refreshed every 15 s), alerts (0074, worker `retail-alerts`;
        `/retail-alerts` with Acknowledge); e2e `e2e/tests/agent-statements.spec.ts`.
        **The small gaps are closed (20 Nov):** owners add and block their own cashiers; the
        Sell page's match list (`GET /shop/desk/matches`); the Amharic ticket footer; an e2e of
        the HQ payout approval; the alert thresholds as settings (`/retail-alerts` form). Next:
        phase 6 (Android POS, once the owner picks a model).
   - **Waiting for the owner:** the DNS record shop.nahubet.com, the POS model, the winnings tax
     rate, agent licensing with the regulator.
   - The mr-y request (Narobet game links) was declined on 19 Nov: it runs on the owner's own
     Narobet account and bypasses the ledger.
1. **After the owner deploys the next build, check on live** (read-only queries, the owner runs
   them; `80c8a73` was deployed and checked on 18 Nov: 67 migrations, the team-logos task
   registered): migration 0064 applied (`SELECT number, name FROM agents` shows 1000 Nahubet HQ);
   the Staff and Agents pages open for an admin; add an agent, its shop and a cashier with a phone;
   a test shift with a deposit at an HQ shop; the Deposit accounts page lists exactly the accounts of
   `SMS_COLLECTION_ACCOUNTS` (filled on the first start) and the deposit screen still shows them; team logos after their 6-hour run (scraper log `team
logos`); the X6b alarm lines (`"alarm":"login_failures_`).
2. **Desk PIN reset redesign: built 20 Nov, off until the owner switches it on.** Only the
   player's own phone sets the PIN (desk code from the phone, ID check, supervisor approval; plan
   `docs/plans/cashier-dashboard.md`, phase 2; migration 0075; e2e `shop-pin-reset.spec.ts`). To
   switch on: `CASHIER_PIN_RESET=on` in the licensed env file, then deploy (the API and the web
   both read it). Owner's choice; nothing else is needed.
3. **Half-time score missing at settlement** (owner decision needed, then Opus, money path): the
   scraper log shows `cannot result market ... (h2_btts): the half-time score is required` when
   API-Football gives no half-time score. With the factory's markets on many matches this recurs;
   those markets stay open for a person (Feed page lists the match). Options: void the half-time-
   dependent markets automatically with stakes refunded, or keep waiting for a person. Live server
   deployed `80c8a73` on 18 Nov 10:35 (67 migrations).
4. **Walk-in tickets** (cashier phase 7): waits for the owner's decision (anonymous bets at a shop
   touch KYC and licensing rules).
5. Smaller: cash limits per cashier per day (owner's numbers); a reassigned cashier's open shift is
   not closed (review note, minor).

Done on 18 Nov by the first account (no need to re-read): Next.js 16.4.5; X6b; X11 rule O1h; cashier
phases 1 (failed deposit at the desk), 3 (variance posting, migration 0062, reconciliation aware), 4
(original receipt once, 0061), 5 (uncollected cash withdrawals back after 7 days,
`CASH_WITHDRAWAL_COLLECT_DAYS`), 6 (grouped shift totals); many shops (adding shops, a shop per
cashier with 0060, every shop on one day with CSV, `--shop`); the second-model review and its fixes.

## Owner decisions still open

- PIN rule: keep refusing 1111-style, 1234-style and the phone's last 4 (31 of 10,000), or allow all.
- A real SMS gateway (`SMS_PROVIDER=http`) before real players; until then PIN resets go by Telegram.
- In @BotFather `/setcommands`: add `reset - Forgot PIN` and `share - Share with friends`.
- Native-speaker review of the Amharic: `packages/core/src/amharic-names.data.ts` and the UI texts.

## Facts that save time

- Local checks: `pnpm services:start` (Postgres/Redis stop when the container restarts), then
  `e2e/scripts/stack.sh build && e2e/scripts/stack.sh start`; e2e with
  `E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium npx playwright test <spec> --trace off`.
- Home page weight 167.4 KB, budget 168 KB (`e2e/tests/budget.spec.ts`): new UI needs room first.
- Migrations: Drizzle runs one only if its journal `when` is later than the last applied one
  (handover, "migration" notes); next free number after 0057.
- Done on 16-17 Nov (no need to re-read): Telegram bot (alerts, menu, /status, Forgot PIN,
  share), Amharic names (`amharic-names.ts`), Top leagues fixed list, competition logos, featured
  row of big matches, team flags for national teams, merged country chips, tap feedback and the
  navigation bar, relaxed PIN rule, 21+ tick box removed, team logos (17 Nov).
