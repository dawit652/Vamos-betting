# Handover, 14 Dec 2026: API-Football modes, results clean-up (for the second Claude Code account)

Branch `claude/apifootball-modes` (worktree `../vamos-mr-p-results`), on top of the server's
`claude/board-our-leagues` (3c7421d8). Before every push:
`git fetch origin live/nahubet-new-2026-11-15 && git merge-base --is-ancestor FETCH_HEAD HEAD`.

## Where things stand

- **Live:** `6beefc57` (deployed 14 Dec ~11:00 UTC): the API-Football switch (source
  `apifootball-bydate`), quiet alerts when it is off, board-linked matches count as listed,
  nothing-at-stake D1, the key script `infra/scripts/set-apifootball-key.sh`.
  Plan: docs/plans/apifootball-modes.md.
- **Owner renewed API-Football** and switched it on (14 Dec ~11:10 UTC): by-date source ok (344
  matches), results up. Conference League betting opened; "fixture missing" items went from 125 to 0;
  odds approvals from 181 to 91.
- **Agent key** ("Nahu all", every scope): on 14 Dec it dismissed the 62 overdue items with no open
  bet. 8 overdue matches still hold an open bet (all mr-z, 7 Dec: Cordoba v Las Palmas, Pakhtakor v
  Tractor Sazi, Burgos v Cadiz, Uniao de Leiria v Chaves, Al-Hilal v Al Ain, OFK Beograd v Cukaricki,
  Dinamo Bucuresti v Otelul, Panetolikos v Atromitos).
- **This commit (after 6beefc57), to push and deploy:** a full board results pass looks 14 days back
  for a match an open bet or a jackpot game depends on (`BOARD_RESULT_AT_STAKE_WINDOW_MS`,
  `lookBack` in packages/db/src/scrape/board-events.ts), so API-Football settles those 8 by itself
  (mr-z's rows keep API-Football's fixture ids); and an overdue item closes once nothing is at stake
  (flagOverdueResults). Test: overdue-result.test.ts "closes an open item once every bet...".

## Next steps

1. Push this branch (if not pushed) and give the owner the deploy command (same as 6beefc57's with
   the branch name; no migration).
2. After the deploy, check with the agent key in about 20 minutes that the 8 matches above got a
   result (`site_get_match`, game ids 87637 Cordoba, 2620 Pakhtakor, 87806 Burgos, 28673 Leiria,
   31750 Al-Hilal, 23874 OFK, 37010 Dinamo, 30282 Panetolikos). If not, check official scores and
   enter them with `admin_result_set` (evidence required).
3. QPR v Watford (12 Dec, half-time 1-0 vs 2-1, full time 3-2 agreed) and Villarreal v Sabah (8 Dec,
   one source) are still held; check whether a jackpot game holds them, else apply the agreed score.
4. The 25 "API-Football odds" sources were switched on (they use API-Football requests; the boards
   price our matches). Recommended to the owner: switch them off unless API-Football prices are wanted.
5. Left for later (plan doc): a half-time-only disagreement should settle the full-time markets.

## Owner's request for the next deploy (14 Dec 2026)

"i want as much more leagues are possible accurate result settlement review admin dashboard and
configure a default setting by switching on and off buttons you can fix it the coming deploy".
Proposed (check each with `admin_feed_health`, `admin_feed_competitions`, `admin_board_leagues`):

1. **Switch defaults** (agent key `admin_switch_set`, or a seed/migration so a fresh install starts
   the same): `apifootball-bydate` on; the 25 `apifootball-odds-*` off (the boards price; they cost
   API-Football requests); football-data.org sources on; openfootball only where it adds a league;
   The Odds API sources off; `mrp_pricing`, `mrr_pricing`, `mrp_events`, `mrr_events` on.
2. **More leagues, more matches** (owner, 14 Dec 2026: "also include on handover more league more
   matches"): every competition API-Football or a board covers with results: enabled, auto open and
   auto results on, extra time on for cups. Map the open unknown names (28 competitions, 46 teams:
   `admin_feed_review_resolve_many`, map_alias / add_team) so their matches list. Look at why board
   matches stay off the site (`admin_board_matches` filter unlinked: mr-p 47, mr-r 262 on 14 Dec:
   duplicates of the other board's match, no main 1X2 price from mr-r, unknown names, a league we
   list without that match) and list every one that can be priced; extend the board events'
   horizon if more days ahead are wanted (30 days now). Goal: the most leagues and matches open
   for betting, each with a result source.
3. **Accurate settlement:** keep two-source agreement; check after each change that results settle
   within 20 minutes (`admin_board_results`, result items in `admin_feed_review`).
4. Report to the owner in plain words what is on and off and why.

## Why board matches settle late (owner, 14 Dec 2026: "why it failed to settle on time include it on handover")

Owner's slip (14 Dec, kickoffs 09:30-10:45 UTC): Ukraine U21 Premier League 2 (Kolos Kovalivka v
Zorya, Polissya v Chornomorets, Veres v Kharkiv, 10:00 UTC), Armenia FC Van v Alashkert, HK
Rangers U22: still open at 12:14 UTC. `admin_board_results` mr-r, last 4 hours, at 12:15 UTC: 15
matches, 1 resulted, 1 confirming, 13 waiting, **no API-Football score seen for any of them**
although API-Football was on since about 11:10.

- **API-Football is not finding mr-r's matches** (my claim that it follows the boards' new matches
  holds in the code path, not in practice): check the board results pass's log/summary (matched
  fixtures), `matchApiFootballFixture` with mr-r's names ("FC Van Charencavan", "FC Kolos
  Kovalivka U21", leagues named "Vbet Premier League", "U21 Premier League 2") and the day lists.
  Fix the matching (names, U21/W suffixes, sponsor league names) so API-Football settles them.
- **mr-r's own score comes late:** Polissya U21 4-0 was first seen 12:11 UTC, about 20 minutes after
  the final whistle, then it still waits before settling (Kickstart v Nita: seen 9 minutes after
  the whistle, settled 12 minutes later). mr-r reads results from its live socket only; a match it
  did not follow live never gets a score (Kolos, Veres: none 2 h 14 min after kickoff).
- **SRL (simulated) matches** (Hull City SRL, Atalanta SRL...): no source has their scores; stop
  listing them or find a source.
- **One match, two events:** Kickstart Karnataka FC (W) v Nita FA (W) (mr-p "League 2 Women") and
  Kickstart FC India (Wom) v Nita FA (Wom) (mr-r "Indian League - Women") are the same match listed
  twice: the cross-board duplicate check misses renamed teams. Two prices on one match, two
  results that could differ.

## Server

- Three freezes (12 Dec 20:17, 13 Dec 12:00, 14 Dec 11:02 UTC); kernel warnings before the last:
  `update_balloon_stats_func` (VMware balloon) and `blk_mq_run_work_fn hogged CPU`: the Contabo host.
  Owner has the ticket text (asks Contabo to check or move the node). The server clock is UTC+1.
- Offered, waiting for the owner: an automatic restart through the Contabo API when the server stops
  answering (owner creates Contabo API credentials first); turning SSH password logins off.
