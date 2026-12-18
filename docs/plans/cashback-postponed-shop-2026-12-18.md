# Cashback, postponed matches, agent shop screen, mr-p (owner, 18 Dec 2026)

Owner: "postponed matches will be removed after 5 hours on placed bets and they will be excluded from
placed bet, on agent shops minimum ticket to buy is 20 birr to place a bet, on agent shop screen
ticket print box should always exist on screen it should not be scrollable, bet placed matches
should be highlighted by different color to avoid confusion while players choose options and odds.
learn and analyze the uploaded document its amharic convert it in english and understand it then
apply the refund rule based on it" (+ "fix mr-p api ... sometimes errors on matches kickoff times and
postponed matches and result settlement").

Branches: `claude/cashback-postponed` (C1, C2) and `claude/shop-ui-dec18` (S1 to S3), both from
`claude/happy-keller-i7cvrh` 1deb2716. Before every push:
`git fetch origin live/nahubet-new-2026-11-15 && git merge-base --is-ancestor FETCH_HEAD HEAD`.

## C1 Cashback (the owner's Amharic document "$ Cash Back $ / ተመላሽ", translated)

A **multi** (accumulator) that **lost** gets money back by how many of its matches lost and by the
**win odds**: the product of the odds of the matches that won (= the ticket's total odds divided by
the odds of the lost matches; the document's example: total 84, the lost match at 2.4, 84 ÷ 2.4 = 35,
so 1 × the stake).

| Lost by ONE match: at least 5 matches, any odds | refund     | Lost by TWO matches: at least 10 matches, any odds | refund     |
| ----------------------------------------------- | ---------- | -------------------------------------------------- | ---------- |
| win odds 18 to under 42                         | 1 × stake  | 80 to under 160                                    | 1 × stake  |
| 42 to under 80                                  | 2 × stake  | 160 to under 320                                   | 2 × stake  |
| 80 to under 100                                 | 3 × stake  | 320 to under 600                                   | 3 × stake  |
| 100 to under 200                                | 4 × stake  | 600 to under 1200                                  | 4 × stake  |
| 200 to under 400                                | 5 × stake  | 1200 to under 2500                                 | 5 × stake  |
| 400 and more                                    | 10 × stake | 2500 and more                                      | 10 × stake |
| at most ETB 3,000                               |            | at most ETB 5,000                                  |            |

Below the first band (18, or 80): nothing. Three or more lost matches: nothing.

**Owner's decisions (18 Dec 2026):** paid as **cash, withdrawable** (a refund, not a deposit: it is
not wagering-locked); **online and agent shop tickets**; **no tax** (a refund of the stake, not
winnings).

**Defaults to apply (state them in docs/compliance or the rule text; the owner may change them):**

- The stake is the bet's stake (santim, bigint); the win odds are computed in integer milli from the
  legs' accepted odds (never floats; round the refund **down** to the santim; the bands compare the
  exact product).
- A **void** leg (cancelled, postponed: odds 1.00) is neither won nor lost and does **not** count
  toward the 5 or 10 matches. A leg lost counts once. Only bets whose final status is `lost`;
  never cashed-out, void, rejected or cancelled bets; singles never (a single cannot be "lost by one
  of 5").
- Paid **at settlement**, in the same database transaction as the bet's settlement: a ledger
  transaction of a new type `cashback` (the house's promotion cost account to the player's cash),
  entries summing to zero, with its outbox event; **once per bet** (a table `bet_cashbacks` keyed by
  bet id; idempotent). Shop tickets: the cashback is owed on the ticket and paid at the counter
  like a winning ticket (the same payout code and checks; not moved online).
- A **settlement correction** (a result changed) recomputes it: the old cashback is reversed by a
  new posting and the new one (if any) paid, never an edit.
- **Owner reports** (`summarizeReport`, the five checks): `cashback` must be its own line (a cost,
  like bonuses), or the checks fail. Every figure stays from the ledger.
- My bets and the shop ticket check show "Cashback ETB x" on such a bet (i18n am, en, om, ti).
- Pure rule in `packages/core` (`cashbackFor`) with unit tests (the document's example, every band
  edge, caps, void legs, 4 and 9 matches) and property tests (never more than the cap; more win
  odds never less refund; integer santim).

## C2 Postponed matches with bets are voided after 5 hours

A match that a trusted source reports **postponed** (API-Football PST, or a board's postponed or
cancelled state; never one source's absence) and that has not started **5 hours after its
scheduled kickoff** is resulted `postponed`: every market void, the legs on it count as odds 1.00,
and the bets settle on their other legs (existing void-leg settlement). With or without bets (the
owner's terms only covered cancelled and abandoned; this is the owner's decision of 18 Dec 2026).
Audited; nothing else changes. A match that is then played later is a new event if a source lists
it again. Add the rule to docs/scraper.md with the next free R number (R26 if R25 is the last) and
the CLAUDE.md rule line; tests in apps/scraper (a postponed match with an open multi: before 5 h
nothing, at 5 h void and the multi settles on its other legs).

## S1 to S3 Agent shop screen and match lists

- **S1** A shop ticket's stake is at least **ETB 20** (server-side in the shop sale, and the shop
  screen says so before printing). Online bets keep their own minimum.
- **S2** On the agent shop screen the ticket (betslip) box with the print button **always stays on
  screen** (fixed or sticky), it never scrolls away; the match list scrolls beside or under it, on a
  desktop and on a small screen.
- **S3** A match that already has a pick on the slip is **highlighted** in the match list (a
  distinct background and border, not only the selected odds button), on the shop screen and on the
  player site, light and dark, so the person choosing sees which matches are already taken.

## M1 mr-p (separate repo, github.com/dawit652/mr-p; local `../mr-p`)

"Sometimes errors on matches kickoff times and postponed matches and result settlement": check the
proxy's kickoff conversion (time zone, a later change of kickoff), how pissbett1's postponed or
cancelled matches are passed on, and the finished-events reads; then Nahubet's side (board readers,
R16/R17). Fix in the repo that is wrong; mr-p's own deploy is separate (give the owner its command).

## C3 Cash-out in the middle of a multi (owner, 18 Dec 2026)

"players can cashout in the middle for example they bet 6 matches and win three of them and the other
3 matches will take place after an hour so the system will calculate and they can cashout". A
cash-out feature exists (packages/core cash-out, bet status `cashed_out`, `bet_cashouts`): check
that an open multi with some legs already won and the others not started (or live, if the existing
rules allow) gets an offer computed from the won legs at their odds and the remaining legs at their
current prices (with the existing margin and limits), that it is switched on, that My bets shows
the offer and the player can take it (online; shop tickets only if the existing feature covers
them), and that a cashed-out bet never gets cashback (C1). Fix what is missing; tests for the
example (6 legs, 3 won, 3 to play).

## R1 mr-p settles the matches it priced; API-Football is the main supporter (owner, 18 Dec 2026)

"mr-p should settle results for matches it priced, api football is main supporter for results". For
every match mr-p prices (our matches linked to it, R17, and its own board-only matches, R16):

| situation | settles |
| --- | --- |
| mr-p and API-Football give the same score | after 5 minutes (R4) |
| only API-Football | after 10 minutes (R6a) |
| only mr-p (its confirmed score) | after 10 minutes; in a cup too when the match ended in 90 minutes: no goal after 90'+stoppage in its goal minutes and its end confirmed on time |
| they disagree | API-Football's score once it stood 20 minutes unchanged, with a Telegram note naming the match; never mr-p over API-Football |

A person only when neither has a score, or a cup match went to extra time that API-Football does not
have. Pyramids v Al Hilal Omdurman (CAF CL, 18 Dec) and U Craiova v Copenhagen (UECL, 17 Dec) are the
examples. Update docs/scraper.md (R5a, R6a, R14, R16, R17 and a new R number), the CLAUDE.md rule
lines, tests.

## R2 API-Football's by-date list covers every competition we offer

Board-added matches of our cups and leagues (CAF Champions League and Confederation Cup, Conference
League ties, Copa del Rey, Coupe de France, Scottish, Swiss, Saudi...) had no API-Football listing on
14 to 18 Dec, so their kickoffs stayed unconfirmed (odds approvals) and their results waited. Find
how the by-date source chooses its leagues (feed-apifootball-setup.sh, the source config, the league
mapping) and make it cover every enabled competition API-Football has, cups included, within the
subscription's request budget (one request per date reads every league: check whether leagues are
filtered after the read rather than requested one by one).
