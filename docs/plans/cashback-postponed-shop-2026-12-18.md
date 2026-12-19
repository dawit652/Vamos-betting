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
confirmed by the owner on 18 Dec 2026, with the open points of the C1 report (docs/architecture.md,
"Cashback").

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

**Done (19 Dec 2026)**, docs/scraper.md R26: `decidePostponedVoid` / `boardPostponedVoid`
(packages/scraper), the promotion step `voidPostponedEvents` and the board and Narobet results
passes; tests `apps/scraper/test/postponed-void.test.ts` and the R26 cases in
`pissbett-board.test.ts`. The boards' own postponed states wait for M1.

## S1 to S3 Agent shop screen and match lists

- **S1** A shop ticket's stake is at least **ETB 20** (server-side in the shop sale, and the shop
  screen says so before printing). Online bets keep their own minimum. Owner, 18 Dec: a logged-in
  player's minimum bet is **ETB 10** (core DEFAULT_BET_RULES.minStake 10; an already saved
  `bet_rules` setting keeps its old value until an admin sets it in Settings) and a shop ticket **ETB 20**
  (core DEFAULT_RETAIL_TICKET_LIMITS.minStake; an agent limit never goes lower).
- **S2** On the agent shop screen the ticket (betslip) box with the print button **always stays on
  screen** (fixed or sticky), it never scrolls away; the match list scrolls beside or under it, on a
  desktop and on a small screen.
- **S3** A match that already has a pick on the slip is **highlighted** in the match list (a
  distinct background and border, not only the selected odds button), on the shop screen and on the
  player site, light and dark, so the person choosing sees which matches are already taken.

**Done (19 Dec 2026)**, on the helper's WIP 5ab0fb6 after review:

- S1: core `DEFAULT_RETAIL_TICKET_LIMITS.minStake` ETB 20 (an agent override only raises it);
  `DEFAULT_BET_RULES.minStake` ETB 10 for new installs. **The live `bet_rules` setting keeps ETB 5
  until an admin sets 10 in Back office → Settings → Bet rules.** The shop blocks Sell and print
  under ETB 20 with a message. The site's error text stays generic (it named "ETB 10", wrong while
  the setting says otherwise); the server's own error names the minimum in force.
- S2: on a wide screen the ticket column is sticky and its Sell and print button sticks to the
  foot of the box; on a phone, while the ticket box is scrolled away, the bottom bar shows the
  matches, odds and stake and sells (or opens the ticket when something is missing).
- S3: a match row is highlighted for a pick in any market: shop `match-picked` (main-market pick,
  or the check's event of a leg), site `PickedMarker` + `.list-row:has(.row-picked)`. The shop has
  no dark theme; the site's colours follow the theme. E2e: shop-tickets and guest-slip specs.

## M1 mr-p (separate repo, github.com/dawit652/mr-p; local `../mr-p`)

"Sometimes errors on matches kickoff times and postponed matches and result settlement": check the
proxy's kickoff conversion (time zone, a later change of kickoff), how pissbett1's postponed or
cancelled matches are passed on, and the finished-events reads; then Nahubet's side (board readers,
R16/R17). Fix in the repo that is wrong; mr-p's own deploy is separate (give the owner its command).

**Done (19 Dec 2026, with R1), docs/scraper.md R27**: nothing was wrong in mr-p (kickoffs are Unix
seconds passed on untouched; finished-events entries, closures included, as pissbett1 sends them).
In Nahubet: pissbett1's closures without a score were dropped by the reader (now R26 voids mr-p's
own match on them); the 13 Dec kickoffs were pissbett1's own (now matched to API-Football by both
teams on the same day, the event taking API-Football's kickoff; a kickoff moved in an `update`
message is taken; a match pissbett1 shows started or moved earlier at the last minute closes at
once). R1 (mr-p settles what it priced, API-Football the main supporter) is R27.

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

**Done (19 Dec 2026)**: nothing was missing; the existing cash-out already prices it so (docs/
architecture.md "Cash-out in the middle of a multi"). Tests for the example added in core and
`packages/db/test/betting-cashout.test.ts`. Shop tickets have no cash-out (existing feature).
