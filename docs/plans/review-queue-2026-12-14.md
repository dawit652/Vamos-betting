# Review queue, 14 Dec 2026: what to fix and how (for a session with a write key)

Owner, 14 Dec 2026: "through agent key analyze review queue and fix the issue using the cheapest
model". Read on 14 Dec, 13:55 UTC, through the read-only key: 197 open items. A session that has the
owner's key with **Back office + Feed review: decide + Odds approval and kickoffs + Results** (network
secret of the environment: host `api.nahubet.com`, header `Authorization`, prefix `Bearer`) applies
this list. Read the queue again first (`admin_feed_review`, small pages: "too large" at 20), since
items close by themselves. Every write is a dry run first, then `confirm: true`, with evidence.

## 1. Kickoffs (12): openfootball's provisional times closed betting

- 7 items (K1 "Betting closed ... may start earlier"): openfootball-en1 alone states "Saturday 15:00"
  (its file's provisional time, unchanged since 22 Nov) for Hull City v Tottenham (14 Dec 20:00 UTC),
  Liverpool v Tottenham, Nottingham Forest v Everton, Arsenal v Manchester United, Chelsea v Aston
  Villa, Brighton v Ipswich and Sunderland v Crystal Palace, against API-Football, football-data.org
  and both boards. **Fix: switch the openfootball sources off** (Back office → Feed → Sources, or
  `admin_switch_set`). Kickoff evidence counts enabled sources only, so K2 confirms and F7b reopens
  betting by itself on the next pass; these items then resolve. Also off: openfootball-en2 (both
  fixture conflicts are openfootball against football-data.org), openfootball-nl1 (stale 33 days: the
  `source_stale` item), it1 and br1. football-data.org and API-Football cover every one of these
  leagues, so no league is lost.
- 5 others: check the official schedule (the league's site), then `admin_kickoff_confirm` with that
  evidence: Sporting CP v Estoril (API-Football 20 Dec 16:00 UTC, ours and football-data.org 22 Dec
  20:45 UTC), Estrela da Amadora v Marítimo (API-Football 16:00 against 18:00 UTC), RC Lens v PSG and
  ES Troyes v Stade Rennais (mr-r earlier by 4 to 5 hours), and one item titled only "Kickoff change
  needs a person" (API-Football: 17 Dec 18:00 UTC, ours 16 Dec 20:00 UTC).

## 2. Results (11)

- 8 `result_overdue`, mr-z's matches of 7 Dec with an open bet each: their API-Football ids sat on
  mr-z's old board rows, which the prune deletes 7 days after the last read (`pruneOldBoardOdds`,
  `MARKET_ODDS_RETENTION_MS`). If still open: check two official sources and enter the score with
  `admin_result_set`. Scores seen on 14 Dec (check again): Pakhtakor 3-2 Tractor (HT 2-1), OFK
  Beograd 3-0 Cukaricki (HT 0-0), Panetolikos 2-1 Atromitos (HT 2-1), Cordoba 4-1 Las Palmas (HT
  0-0), Dinamo Bucuresti 3-0 Otelul (HT 2-0), Al-Hilal 1-0 Al Ain (HT 0-0), Leiria 2-4 Chaves (HT
  unknown), **Burgos v Cadiz disputed** (4-3 against 1-2: settle only on two agreeing sources).
- `result_conflict` + one `result_unverified` (Championship, 12 Dec, 12:30 UTC; QPR v Watford in the
  earlier handover): full time 3-2 agreed, half time 2-1 (API-Football) against 1-0
  (football-data.org): check the half-time score in a third source, then apply.
- `result_unverified` (Champions League, 8 Dec, football-data.org alone 4-2, HT 2-1): check a
  second source, then apply.

## 3. Names (74): the boards' 13 Dec 22:05 UTC batch

46 `unknown_team` (25 mr-p, 21 mr-r; Coupe de France 13, Primeira Liga 4, Conference League 4) and
28 `unknown_competition`. Most list a candidate that is the same club or league spelled otherwise
("Sporting Braga" / "Braga", "SL Benfica" / "Benfica", "Stade Brest" / "Stade Brestois 29"): map
the alias to it (`admin_feed_review_resolve_many`). Never map across women's, youth (U19, U21...)
or reserve (B, II) sides, or across countries; when unsure, add the team instead.

## 4. Odds approvals (96)

49 F7 (32 first approval of a priced market, 17 kickoff unconfirmed) and 49 O3 (price move over the
limit). Leave the kickoff-unconfirmed ones with a placeholder start (10 Jan 2027 00:00 UTC, LaLiga
and Primeira Liga matchdays not yet timed): they open by themselves once timed. Approve an O3 move
only when the new price is the boards' current price (`admin_board_matches`) and the kickoff is
confirmed; the oldest are a month before kickoff (Real Madrid v Getafe, 3 Jan).

## 5. One postponed match

`cancellation_proposed` (Eredivisie, 6 Dec): API-Football and football-data.org both say postponed.
Accept it.
