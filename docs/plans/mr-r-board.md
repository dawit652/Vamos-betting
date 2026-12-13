# mr-r (meribets) in place of mr-z (Narobet)

Written 13 December 2026. Status: **phases 1 to 3 built** (tests, typecheck, lint green) on branch `claude/mr-r-board` (on the server's `claude/mr-p-results`, `85bbd9fb`; worktree `../vamos-mr-p-results`), pushed, not deployed (the compose and env-example lines done with the owner's yes, 13 Dec). Before every push:
`git fetch origin live/nahubet-new-2026-11-15 && git merge-base --is-ancestor FETCH_HEAD HEAD`.

## The owner's request (13 Dec 2026)

"remove mr-z and integrate mr-r in place of it (github.com/dawit652/mr-R); all leagues and matches
only mr-r reads should be displayed, all leagues and matches only mr-p reads should be displayed
when both switches are on; leagues and matches both read: Nahubet should choose the better; if one
of them is down the other fully takes over; for result settlement Nahubet can use their own results
(for mr-p mr-p's results); for matches they share Nahubet can compare both to speed up result
settlement; decide the best on your recommendation."

Why: Narobet refuses mr-z1 from the server (HTTP 403/429 on every address since 12 Dec 08:52 UTC).

## What mr-r gives (dawit652/mr-r, branch `migrate-to-meribets-01ovzn`, `ee1fbeb`)

The same proxy software as mr-p (`x-proxy-token`, `/health` with `ready`/`warming`/`degraded`/`down`),
reading www.meribets.com (its own sportsbook, all data from `api.meribets.com`), football only:

- **`GET /api/top`**: the upcoming matches of the site's best leagues (up to 1600, kicking off within
  14 days), each `{ id, leagueId, league, countryId, country, homeId, home, awayId, away, kickoff,
oddsAt, markets }`, main lines of the main markets, prices kept fresh in the background (within an
  hour of kickoff every 2 min, 6 h every 5, a day every 15, three days every 30, then hourly). Read
  whole once, then `?since=<next>` (changes only: `removed` ids, then `matches`; `reset: true` starts
  over). Reading it makes mr-r ask meribets nothing.
- **`GET /api/results`**: finished matches as they end over the site's socket (no history: only
  matches that end while mr-r runs), `{ id, league, home, away, kickoff, score, periods, period,
finishedAt, corrections, seq }`, polled with `?since=<next>`. Checked on 52 real football results of
  12 Dec: `score` is always `1H` + `2H`; `PEN` is penalty goals scored in play (`PEN 0:1` in a 1:2 league
  match), not a shoot-out.

## Decisions (recommended by Claude, the owner left them to us)

1. **A new board** `meribets`, shown to staff as **mr-r**: service key `mrr`, switches
   `meribets_pricing` and `meribets_events` (off by default, like mr-p's), board competitions `mb-`,
   settings `SCRAPER_MERIBETS_URL` / `_TOKEN` / `_INTERVAL_SECONDS`, the systemd service `mr-r` on
   docker0:**8084** with a token (`infra/scripts/install-mr-r.sh`).
2. **Prices**: mr-r's markets map onto ours only when certain (fail closed): `Match Result`
   W1/Draw/W2 → 1x2, `Double Chance` 1X/12/X2 → dc, `Both Teams To Score` Yes/No → btts, `Total Goals`
   Over/Under (x) → ou, `Asian Handicap` home/away (±x) → ah (the line is the home team's; dropped when
   its sign disagrees with the 1X2). Anything else is left out.
3. **Our matches**: of the boards quoting one of our matches the better one prices it (betterBoard,
   already: more of our markets, then fresher); a board that is down is not fresh, so the other one
   takes over by itself.
4. **Board-only matches**: every league either board brings and we do not list becomes matches (each
   board's switch `..._events`). A match both boards list is **one** event (never two): priced by the
   better fresh board, and by the other one while the better one is down (phase 2).
5. **Results**: API-Football first, as now. A board's own finished score settles its own match that
   API-Football does not have after 10 minutes unchanged (R16 for mr-p; the same for mr-r, its
   90-minute score `1H` + `2H`, half time `1H`). Two sources that agree (API-Football, mr-p, mr-r)
   settle after 5 minutes (R14); any disagreement waits for a person (phase 3).
6. **mr-z removed** like mr-x was: the reader, mr-z1's results check, the switches `narobet_pricing`
   and `narobet_events` (rows deleted), the Feed panel "mr-z prices", the agent switches `mrz_*`,
   service `mrz` (row deleted: no more "mr-z down" alerts), `SCRAPER_NAROBET_*`, the compose lines and
   install-mr-z1.sh. **Kept**: past Narobet events, competitions and teams; the open ones get their
   results from API-Football by their fixture ids as now (no mr-z1 needed), and the ones nobody bet on
   are cancelled 3 days after kickoff (O-F1).

## Phases (each: tests, typecheck, lint, format; pushed; deployed by the owner)

1. **mr-r board and mr-z removed**: adapter (`packages/scraper/src/adapters/meribets.ts`), reader
   (`apps/scraper/src/tasks/meribets.ts`, every 2 min, the feed kept in memory), migration **0095**
   (board CHECKs take `meribets`; Narobet's switches and service row go; mr-r's switches added, off),
   prices for our matches, mr-r-only matches, Feed panel "mr-r prices", Service health `mrr`, agent
   board `mr-r` and switches `mrr_*`, settings, compose, install-mr-r.sh; Narobet's reader and panel
   removed.
2. **One event per match across boards** (built 13 Dec): a board meeting another board's event of
   the same match takes it over (`moveBoardEvent`: its feed provider and ref change, nothing else)
   when that board is switched off ("mr-p switched off: mr-r takes over fully", owner 13 Dec), has no
   fresh prices (down), was removed (mr-z's matches left), or quotes fewer markets; a tie stays put,
   never a second copy. A league named like another board's is no longer taken for ours. mr-z's
   upcoming matches nobody takes over are suspended every pass (`sweepRetiredBoardEvents`).
   **Left:** one league both boards list can still show twice (each board's own competition).
3. **Results** (built 13 Dec): mr-r's `/api/results` read from its cursor (90-minute score = `1H` +
   `2H`). Each board's own score settles its own matches after 10 minutes (owner: "mr-r-only matches
   get their result from its own"); where API-Football has no match, the other board's score of the
   same match (names and kickoff) is compared: the same score settles after 5 minutes, different
   scores go to a person, either alone after 10. **API-Football ends** (owner, 13 Dec): the results
   task runs without its key (then API-Football has no match at all); mr-z's leftover matches
   (fixture ids) then wait for a person.

## Next (owner, 13 Dec 2026)

1. **Team logos for new teams, stored for good**: the team-logos task (docs/plans/team-logos.md)
   keeps 64 px PNGs in `team_logos` for teams with an API-Football id. Wanted: logos of new teams
   (board teams too) from API-Football while it lasts, and from mr-p (finished-events' `team1.logo`,
   the board's team data) or mr-r. Run a full pass before the subscription ends.
2. **Our own leagues without API-Football: decided by the owner (13 Dec 2026, "yes to both, use
   board results for our leagues too")**, to build next (the money path: tests first):
   - **Board results settle our own matches too**, by the same rules: mr-p and mr-r reporting the
     same 90-minute score settle after 5 minutes, one board alone after 10, different scores go to a
     person (and with API-Football still answering, it is weighed as now). The board scores of our
     match: its linked rows (`scrape_board_odds.event_id`) give each board's ref; mr-p's
     finished-events by id, mr-r's results by id.
   - Where: our matches' results are decided by `decideResult` in `packages/scraper/src/gates/result.ts`
     (R4 two agreeing upstreams, R5a score basis, R6a one upstream that may decide alone, "any other
     lone source waits 45 minutes"): feed mr-p's and mr-r's final scores of our matches in as two more
     upstreams (each board's own match id from `scrape_board_odds` rows linked by `event_id`), allow
     each to decide alone after 10 minutes like API-Football (R6a), mr-r's score being its two halves
     (no extra time); keep R5a for cups (mr-p's FT may include extra time: per-match basis only).
   - **Board matches in our leagues are listed** (until now "never in our league or with our
     team"): a board match in one of our leagues that we do not list ourselves becomes our match in
     our competition, with our teams (names resolved as now), priced by the boards. Where: `syncBoard` in
     `apps/scraper/src/pipeline/board-events.ts` skips a league in `ours` and a match with a team of
     ours (`sideOf` 'ours'); such a match should become a scraped event of ours instead (our
     competition and teams), only when no source of ours lists it (findEventByTeams finds none).
3. One league both boards list can still show twice (each board's own competition).

## Deploy (by the owner; never by a session)

1. Install mr-r and point Nahubet at it (`install-mr-r.sh`: Node.js 22 and Chrome when missing,
   `/opt/mr-r` from the branch above, `proxy.env` with a token made once, the ufw rule, the service
   on docker0:8084, then `SCRAPER_MERIBETS_URL` and `SCRAPER_MERIBETS_TOKEN` in the env file after a
   dated copy).
2. Deploy Nahubet (migration 0095) with deploy-full.sh and `ALLOW_DROPPED_SETTINGS=1` (the
   `SCRAPER_NAROBET_*` compose lines go).
3. Stop mr-z1 and the old mr-z: `systemctl disable --now mr-z1; cd /opt/mr-z && docker compose down`.
4. Back office → Feed → "mr-r prices": check the counts, then turn its switches on.
