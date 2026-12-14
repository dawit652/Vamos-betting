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

## Server

- Three freezes (12 Dec 20:17, 13 Dec 12:00, 14 Dec 11:02 UTC); kernel warnings before the last:
  `update_balloon_stats_func` (VMware balloon) and `blk_mq_run_work_fn hogged CPU`: the Contabo host.
  Owner has the ticket text (asks Contabo to check or move the node). The server clock is UTC+1.
- Offered, waiting for the owner: an automatic restart through the Contabo API when the server stops
  answering (owner creates Contabo API credentials first); turning SSH password logins off.
