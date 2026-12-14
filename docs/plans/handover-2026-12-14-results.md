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

## In progress: code (see the commits after 8f5a988)

- **R20, learn which leagues leave matches without a result**: per board competition, over the
  last 14 days, a board-only match without its result 3 hours after kickoff is a miss; a league
  with misses on at least a tenth of its matches gets no new board-only matches and its listed
  ones are closed for betting (feed-suspended: they reopen by themselves once the misses age out).
  Query in `packages/db/src/scrape/board-events.ts`, used by `syncBoard` in
  `apps/scraper/src/pipeline/board-events.ts`.
- **Half time from the board**: when API-Football's finished score has no HT, the board's own HT
  of the same score is used (`decideBoardResult`); with no HT anywhere, half-time markets nobody bet
  on are voided and the rest settles (`settleBoardResult`); with a bet on one, a person (as now).

## Owner's open questions (ask, do not decide)

- Postponed (PST) or late-kickoff matches **with bets**: void automatically (terms only cover
  cancelled and abandoned matches)?
- Women's matches listed twice before the 14 Dec duplicate check (e.g. two copies of Kickstart (W)
  v Nita FA (W) in one multi): close one copy of each?
- Board matches of our teams in leagues we don't list ("never with our team", about 30).
