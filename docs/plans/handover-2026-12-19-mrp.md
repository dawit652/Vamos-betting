# Handover, 19 Dec 2026: mr-p results done, the owner's six decisions to build (second account)

Branch `claude/mrp-results-dec19` (d8257bbb and this note), on the live `3a7d6f8c`; worktree
`../vamos-results-rules` on the owner's PC. **Ready to deploy** (no migration; the owner has the
command, run it at a quiet hour): M1 + R27, docs/scraper.md R27 (mr-p settles what it priced,
API-Football the main supporter; disagreement: API-Football after 20 min + Telegram
`result_board_overruled`), pissbett1 closures void an mr-p-only match 5 h after kickoff (R26), kickoff
fixes (same teams same UTC day matched, API-Football's kickoff taken on settling, `update` kickoff
moves taken, started/blocked/moved-earlier mr-p matches suspended at once). Before every push:
`git fetch origin live/nahubet-new-2026-11-15 && git merge-base --is-ancestor FETCH_HEAD HEAD`.

## The owner's decisions (19 Dec 2026: "decide it for me"); build them next, on a new branch

1. **Late bets void automatically.** When API-Football's kickoff of a match (the main source) is
   more than 5 minutes earlier than the time we closed betting, every leg placed after
   API-Football's kickoff is void (odds 1.00, like a postponed leg); the bet settles on its other
   legs; audited; no person. Shop tickets the same. (Replaces "late bets: a person".)
2. **A board match whose real kickoff was later, with no bets,** settles automatically like our
   matches (no hold, no cancel after 3 days).
3. **pissbett1's closure also counts for our own matches** in R26 (void 5 h after kickoff), with the
   same API-Football check (its day read and showing no play) and never when a board has a score.
4. **135 minutes** stays the cup "ended in 90 minutes" limit (`CUP_CONFIRMED_ON_TIME_MS`).
5. **mr-r gets the same rules:** API-Football overrules mr-r (`SUPPORTED_BOARD_UPSTREAMS` gains
   `meribets`), and mr-r matches shown started, blocked or moved earlier close at once.
6. **Board kickoffs corrected from API-Football before kickoff:** read API-Football's day list for
   days with board matches in the next 24 hours (at most every 30 minutes per day, within the
   subscription's budget) and move a board match's kickoff to API-Football's when they differ, so
   betting closes at the real time.

Then **R2**: API-Football's by-date list covers every competition we offer, cups included (plan
`docs/plans/cashback-postponed-shop-2026-12-18.md` at b8882e44, section R2).

## Owner actions still open

Settings → Bet rules → Minimum stake 10 (still ETB 5 saved); Settings → Cash-out → Enabled; remove
the two wrong aliases (mr-r "England - Premier League" and "Germany - Bundesliga" point to the SRL
leagues); open questions: duplicate women's matches, "never with our team", is mr-r meant to be off.

Rules: at 90 % of the 5-hour limit commit and push everything and hand over (CLAUDE.md item 6);
never force-push (use a new branch name).
