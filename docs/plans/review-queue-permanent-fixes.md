# Review queue: the 3 Dec 2026 clean-up and the permanent fixes

Owner, 3 Dec 2026: "fix issues inside admin review queue ... issues that need permanent fixes make a
plan to modify a code ... Matches result settlement should not take more than 20 minutes."

Build on the server's branch: before every push,
`git fetch origin live/nahubet-new-2026-11-15 && git merge-base --is-ancestor FETCH_HEAD HEAD` must
succeed (else merge it in first).

## 1. The queue on 3 Dec 2026 (1,053 open items, read with the agent key)

| Kind                               | Open | Why                                                                             | After this change                                                        |
| ---------------------------------- | ---: | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `fixture_missing`                  |  320 | 166 already past kickoff, 86 more than 7 days away, 68 within 7 days            | the 252 close by themselves on the next fixture pass (F5, 7-day horizon) |
| `source_broken` `odds_out_of_line` |  122 | all capped at the best bookmaker price already: nothing to do                   | close on the next re-pricing pass (O7)                                   |
| `odds_approval`                    |  120 | price moves held for a person (O3)                                              | unchanged: P5                                                            |
| `ratings_uncalibrated`             |  110 | teams without measured ratings                                                  | unchanged: P5                                                            |
| `result_unverified`                |  102 | 76 API-Football alone (no bets), 20 The Odds API alone, 6 football-data.org     | cups settle by R5a; the rest of API-Football's by R6a once re-read       |
| `source_broken` `market_stale`     |   80 | market-priced events whose book prices stopped (The Odds API is off)            | unchanged: P6                                                            |
| `score_basis_unknown`              |   42 | cup scores after extra time or penalties read as "unknown"                      | close when the automatic result applies (R5, R5a)                        |
| `unknown_team`                     |   40 | Copa del Rey, Coupe de France and Saudi club names not mapped                   | owner maps them (section 3); P1, P2                                      |
| `kickoff_change`                   |   38 | kickoffs that moved; kept while a bet has a leg on the match (Q2c)              | unchanged: P4                                                            |
| `result_overdue`                   |   37 | mostly matches of the 4 unmapped cups: API-Football's score cannot be linked    | settle after the competitions are mapped (section 3)                     |
| `result_ready`                     |   17 | competitions whose results a person confirms                                    | cups now settle by R5a; the rest stay for a person                       |
| `result_conflict`                  |   10 | sources disagree on the score                                                   | a person; an automatic result now also closes an older one               |
| other                              |   15 | 5 fixture conflicts, 4 cancellations, 4 unknown competitions, 1 credit, 1 stale | the 4 competitions: section 3                                            |

Only one result item held a bet: Monza 3-0 Fiorentina (half time 1-0), ETB 10. Our kickoff was earlier
than the real one, so every bet was placed before the match started.

## 2. What changed (branch `claude/eager-cerf-ox9vkq`)

Results within 20 minutes of the final whistle:

- API-Football by date is read every 3 minutes from kickoff + 90 minutes until the result (up to
  6 hours), each time in full: about 280 requests an hour while matches wait, against 168 before,
  well inside the 7,500 a day. (A cheaper run of yesterday and today only was tried and dropped:
  kickoff confirmation reads only what the latest run listed, so future matches would have dropped
  out of it.)
- R6a: API-Football alone settles after its score stood 10 minutes with nothing against it (it was 20).
  Two agreeing sources still wait 5 minutes.
- After extra time or penalties API-Football's `score.fulltime` is the 90-minute score when it plus
  `score.extratime` makes the goals, so a cup match no longer waits for a person.
- R5a: in a competition with **extra time** on, only per-match scores (API-Football,
  football-data.org) vote; a source set to "regular time" for the whole competition never decides.
- R6: a lone source other than API-Football goes to a person 45 minutes after the earliest end
  (it was 6 hours). R12: no score at all 3 hours after kickoff asks a person (it was 7 h 45 min).
- Hulusport and Narobet matches: the API-Football pass runs every 2 minutes for matches that kicked
  off 105 minutes to 6 hours ago (a full pass every 15 minutes) and settles after 10 minutes.

From the final whistle: API-Football shows FT, the next 3-minute read sees it, 10 minutes of
standing, the promotion pass (every minute) applies it and the worker's settlement sweep (every
30 seconds) pays. About 13 to 16 minutes; two agreeing sources about 8.

Less noise: capped price notices are no longer opened (and close), `fixture_missing` covers only
matches still to come within 7 days (others close), and an automatic result also closes the
event's older `score_basis_unknown`, `result_conflict` and `cancellation_proposed` items.

Rules: `docs/scraper.md` (cadence, F5, R5, R5a, R6, R6a, R12, O7).

## 3. For the owner, by hand (Back office → Feed → Review queue)

1. Map the 4 competitions: "England - FA Cup [45]", "Spain - Copa del Rey [143]",
   "Italy - Coppa Italia [137]", "Germany - DFB Pokal [81]". Their 37 overdue matches then settle.
2. Map the 40 team names (pick our team, or add it): Copa del Rey clubs (Ponferradina,
   Gimnástica Torrelavega, Extremadura, CE Europa, Sant Andreu, Huesca, Mirandés, Numancia, Eldense,
   Cultural Leonesa, Zamora, Real Ávila, ...), Coupe de France clubs (Nîmes, Épinal, Troyes, ...),
   and Saudi clubs (Al-Hilal, Al-Ahli, Al-Qadsiah, ...). Several are the same club twice
   ("Mirandes" and "CD Mirandés", "Ponferradina" and "SD Ponferradina"): map both to one team.
3. Trading: confirm Monza 3-0 Fiorentina (half time 1-0).
4. Optional: create an agent key with Back office and the writing boxes (docs/deployment.md, "Letting
   Claude fix the review queue") so Claude maps names, approves odds and applies checked results.
5. After the deploy, dismiss what stays from 25 to 29 November with a score basis "unknown": those
   matches are older than the 3-day look-back, carry no bets, and are not read again.

## 4. Permanent fixes (next code work, in this order)

- **P1 Competitions by API-Football league id.** API-Football's label carries the league id
  ("[45]"). When one of our competitions has that provider id (L2), map the label at once; otherwise
  open one item per competition, not one per match. Test: a new cup label with a known id maps
  without an item.
- **P2 Teams by API-Football team id** inside a mapped competition: the fixture gives both team
  ids; link a team that already carries the id, and propose (not create) a team for a new id. Same
  guard as L1 (country, never a team of another country).
- **P3 Duplicate teams. Done 5 Dec 2026 (Fix E, docs/scraper.md N5).** The add-team guard refuses
  the same name (`team_exists`) and a similar one of the same country (`team_similar`, `force` to
  override); Back office → Feed → Aliases → Merge duplicate teams (and the agent's
  `admin_teams_merge`) moves events, sources, aliases, names, ratings and logo to the kept team,
  audited, and cancels the twin copy of a match nobody bet on. The 5 big-club Champions League
  matches closed on 2 Dec pointed at duplicates.
- **P4 A later kickoff is not a finding against a result.** When the real kickoff is later than
  ours, betting closed before the match started, so no bet can be late: R6a should not hold for it
  and Q2c should close its `kickoff_change` item once the match has a result, bets or not. An
  earlier real kickoff keeps today's rule (a person checks for late bets).
- **P5 Price approvals and ratings.** 120 held price moves and 110 uncalibrated teams are more than
  a person can read. Proposal for the owner: an approval expires when the next re-price replaces it
  (the item closes), a bulk "approve this competition" action, and `ratings_uncalibrated` grouped by
  competition (one item each). Needs the owner's decision before code.
- **P6 Stale market prices.** With The Odds API off, 80 market-priced events keep old prices. Hand
  them over to our own model prices after a fixed time (O5's hand-over) and close the item, or stop
  the alarm for a switched-off source. Owner's decision.
- **P7 Brasileirão.** Check that the league source lists Série A (API-Football league 71) for the
  current season; overdue items there came from fixtures API-Football did not list by date.
- **P8 Telegram when a result needs a person.** When `result_unverified`, `result_overdue` or
  `result_ready` opens for a match with open bets, text the owner (once per match), so a person
  can still settle it within 20 minutes.
- **P9 football-data.org alone (owner's decision).** It reads each match's basis too; letting it
  settle alone like API-Football (R6a) would clear its items (6 today).
- **P10 Old cup scores.** A back-office "read again by fixture id" for a match older than the
  look-back, so a score basis fixed in the adapter can settle it without a person.

## 5. Europa and Conference League matches missing (3 Dec evening)

The 36 matches of 10 Dec exist, priced from 5 to 7 bookmakers through API-Football, but betting is
closed until a trader approves them (`odds_approval`, reason `market_priced`), so the lists hide them.
F7b should open them once the kickoff is confirmed (K2), but it has not. Every league that only
API-Football lists (Belgium, Switzerland, Scotland, League One and Two) has no open match either,
so the cause is probably the same: the kickoff of a single-source match is never confirmed (C2), or
`auto_open` is off for those competitions. Six of the 36 also have a second event because a team
exists twice ("Brann" and "SK Brann", "Celje" and "NK SAMPION CELJE", ...): P3.

- **Now (owner):** Review queue → Odds approval → open betting on each match (confirm the kickoff
  when asked). Or, after the deploy, make a key with **Odds approval and kickoffs**: Claude's
  `admin_betting_open` dry run names, per match, the check that holds it (the kickoff's K2 reasons
  among them), which also answers P11 without the log line.
- **P11:** read the scraper's `auto open run` log line (its `held` counts name the F7b condition that
  failed) and fix that condition, so single-source leagues open by themselves again.

## 6. 4 Dec 2026: the queue read again, and four fixes

The agent key cleared about 250 items (dismissals, names, 33 kickoffs, 27 results, 11 price moves);
about 120 stayed. What kept coming back, and the fix on the branch:

- **Credit guard (new):** API-Football's 7,500 requests a day were read as a monthly quota, so 1,385
  a day (more than 7.5% in 24 h) kept its odds in economy all the time and opened a budget note. A
  daily key is now guarded by today's limit alone (`creditStatus(..., 'day')`), with no budget
  alarms.
- **Stale-price notices (P6, part):** `market_stale` closes once the match leaves the re-pricing
  pass (kickoff near, a result, policy changed), like `odds_out_of_line`.
- **Ratings items (P5, part):** in a market-priced competition the `ratings_uncalibrated` item is
  parked (`awaiting-market.ts`): nothing for a person while the match waits for bookmaker prices;
  the hand-over still asks to open it once O1m holds, and F7b opens it when the kickoff is
  confirmed. Ratings learned from API-Football's history: follow-up.
- **Midnight kickoffs (P4, part):** F4e moves a midnight start to the earliest published time (no
  bets, betting closed), and football-data.org `SCHEDULED` records (time not fixed) are skipped.
  API-Football's own placeholder (a whole round at 16:00 UTC, status NS) cannot be told from a real
  time: it can still close betting early (K1, F4d), never late.
- **Not done yet:** P10 old results by fixture id (P3 done 5 Dec: Fix E).
