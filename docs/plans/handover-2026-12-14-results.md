# Handover, 14 Dec 2026 (afternoon): unsettled board matches, learning from them

For the next Claude Code session (owner: "when the 5-hour limit reaches 95% hand over to the second
Claude Code account"). Branch `claude/happy-keller-i7cvrh`; the server runs `50c8d5dc`. Licensed
mode, as always. Never touch the server; the owner deploys.

## Done today through the agent key (no code)

- Names: 74 unknown team and competition items mapped (Haiku's research, four targets corrected:
  the boards' Saudi league names → our `saudi-pro-league`, Switzerland → `swiss-super-league`,
  "England - Premier League" → `premier-league`; Al Ittihad Jeddah and Al Shabab Riyadh → the
  teams of our listed Saudi matches 51759 and 84048). 0 refused.
- Results of 7 Dec: all 8 overdue matches entered with `admin_result_set` (FT from API-Football and
  a second source each; HT from API-Football). They held the only open bets: none is left.

## What leaves board-only matches without a result (admin_board_results, 72 h)

mr-p: 7 of 175 past matches unresolved; mr-r: 16 of 183. Causes:

1. **No source has the score**: mr-r's U21 Ukraine (Kolos v Zorya, Veres v Kharkiv, 14 Dec), Saudi
   U21, mr-p's Cameroon Elite One (3), Bermuda, Indian I-League 3: API-Football does not cover them
   and the board published no final score. Only a person, or not listing them.
2. **API-Football has no half-time score** (lower leagues): `resultEvent` refuses a score without
   HT when the event has a half-time market, so the result stays "confirming" for ever (All Saints v
   Pigotts, Vianes v Berceo, Casatese v Crema).
3. **The board's kickoff was wrong** (Maceratese v Termoli 30 min, Erbil v Naft 90 min later than
   API-Football's): not matched (15-minute window); late bets would need voiding.
4. **Postponed** (API-Football PST: Jablonec v Bohemians, HK FC U22 v Shatin): waits; O-F1 cancels
   it after 3 days when nobody bet.
5. SRL matches listed before R19: no source (R19 now suspends them).

## State at handover (94 % of the limit): last commit is WORK IN PROGRESS, do not deploy

- **R20** (leagues that miss results are held back): `boardLeaguesMissingResults` and
  `leagueMissesResults` in `packages/db/src/scrape/board-events.ts` (record 14 days; a miss = a
  board-only match kicked off over 3 h ago whose score no board results pass applied; held back
  once misses >= 1 and >= 10 %); `syncBoard` (`apps/scraper/src/pipeline/board-events.ts`) skips
  new matches of such a league and feed-suspends its listed ones. db tests pass
  (`packages/db/test/scrape-board-league-record.test.ts`, first describe).
- **R21** (no half-time score): `agreeingHalfTime` + `decideBoardResult` use a board's HT of the
  same FT (unit tests pass); `halfTimeMarketsOf` and `resultEvent(..., { voidMarketIds })` in
  `packages/db/src/catalog/results.ts`; `settleBoardResult` voids the HT markets nobody bet on.
  **Failing:** the db test "no half-time score anywhere (R21)": `halfTimeMarketsOf` returns []
  for an `ht_1x2` market (core does throw without HT: check the rows the query returns).
- Next: fix that test; scraper app tests for the R20 gate and the R21 void; docs/scraper.md R20,
  R21 and the CLAUDE.md rule line; `pnpm lint`, `typecheck`, `test`, `format:check`; push; then
  tell the owner the branch is ready to deploy.

## Owner's open questions (ask, do not decide)

- Postponed (PST) or late-kickoff matches **with bets**: void automatically (terms only cover
  cancelled and abandoned matches)?
- Women's matches listed twice before the 14 Dec duplicate check (e.g. two copies of Kickstart (W)
  v Nita FA (W) in one multi): close one copy of each?
- Board matches of our teams in leagues we don't list ("never with our team", about 30).
