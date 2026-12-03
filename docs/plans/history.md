# Nahubet: where we were (history)

Moved out of CLAUDE.md on 2 Dec 2026 so that every session loads less (owner: "create your best
mechanism not to consume too much tokens"). CLAUDE.md keeps only the short resume card; read this
file only when a task needs an old detail (search it with grep, do not read it whole).

## 2 Dec night (the resume card replaced on 3 Dec 2026, verbatim)

8. **Where we are (resume card: at most six lines; rewrite it, never append):** 2 Dec night, first
   account, `claude/eager-cerf-ox9vkq`: **deployed as `443acd8a`** = `8634f056` (R6a faster results,
   one admin alone, MCP review tools, betslip bar) + the printer fix (tickets print from the top of
   the driver's paper; Printer page "Page length"; shop only; no migration, next free 0091).
   **Second account:** `git merge --ff-only origin/claude/eager-cerf-ox9vkq` before any deploy, or the
   old printing returns. **Not deployed yet:** `daysBack: 3` in the league source file (set by hand on
   the server 2 Dec; the server's checkout still says 1: do not run `feed-apifootball-setup.sh` first).
   **Owner next:** a test ticket; approve the Champions League price moves; Europa and Conference
   open from 3 Dec. Open: 5 big-club CL matches closed (duplicate teams?); 30 days of fixtures?
   History: `docs/plans/history.md`.

## Until 2 Dec 2026 (the old "Where we are" item of CLAUDE.md, verbatim)

8. **Where we are** (update this item first after every limit, cheaply; see "The token budget").
   **2 Dec afternoon (first account, read only):** live check with the AI agent key; findings at the
   top of `docs/plans/remaining-tasks.md` (cups closed for lack of prices, fixtures 7 days ahead).
   **Newest, 2 Dec (second account, `claude/happy-keller-i7cvrh`, pushed, not deployed):** Today and
   a chosen day list the top leagues first with one box per league (30 a page; API `/events?top=`),
   Upcoming top leagues first, Conference League added to Top leagues, Check coupon marks each match
   (won, lost, void, live, pending, awaiting; core `couponLegResult`), slip legs open their match,
   match page Back button, API-Football fixtures 10 days ahead (rerun the league setup after the
   deploy). No migration (next free 0089). Found with the MCP: the lists showed 12 a page by time.
   **1 Dec late (second account):** the server runs
   `587e747e` (deployed 1 Dec; the first disk cleanup's large backlog caused about 30 page timeouts
   right after it, not repeated). Pushed after it, not deployed: "Make key" no longer sits greyed
   out (it says what is missing). League setup run (25 sources saved, to Enable in Feed).
   **1 Dec evening (deployed as `587e747e`):** the AI agent MCP server, read only, at `https://api.nahubet.com/agent/mcp`, with keys from Back
   office → AI agent access (scopes site, shop and admin, 12 tools; migration 0088, next free 0089;
   docs/deployment.md, "AI agent access"). **Next:** the owner deploys, makes a key and connects
   Claude Code; then GS5-GS7.
   **Earlier, 1 Dec (second account, pushed with the MCP, not deployed; the server runs
   `44b3ceb9`):** bet history tabs All, Pending, Won, Lost and Refund, with legs behind "Show
   details"; alarms say only mr-x and mr-z; shop app Dashboard (`/dashboard`, Daily, Weekly, Monthly
   or Custom; docs/plans/agent-shops.md, "Sales dashboard"); a Telegram API-Football payment reminder
   from 5 days before the end date, with no amount (docs/deployment.md). No migration (next free 0088).
   **Next:** the owner deploys and runs the league setup; then GS5-GS7.
   **Earlier, 30 Nov (second account, `claude/happy-keller-i7cvrh`, pushed with 1 Dec, not deployed):**
   the disk filled on 28 Nov (36 GB build cache), now a daily cleanup the deploy
   schedules (`infra/scripts/disk-cleanup.sh`, 14 days of backups) and a Telegram alarm at 85%; owner
   decisions: withdrawals to the own phone wallet need no KYC (bank and counter cash still do), the
   printed ticket shows the payout code in the header and under the barcode and ends there; "+" opens
   the wallet, Main markets open, bet legs show league and kick-off; leagues come back with
   `infra/scripts/feed-apifootball-setup.sh` (docs/deployment.md, "League prices after The Odds API").
   No migration (next free 0088). **Next:** the owner deploys and runs the setup; then GS5-GS7.
   **Earlier, 24 Nov (second account, `claude/happy-keller-i7cvrh`, pushed, deployed 24 Nov):** the
   first account's `78d3526` plus the owner's shop report: "Sell and print" in one press (it waited
   for a separate Check, and disabled buttons showed the busy cursor), the ticket under the code box
   (league, kick-off, market, pick, odds), the agent's top-up balance on the desk and Sell page (low:
   ask the owner to top up; empty: no sale), print settings per device on the Printer page
   (`docs/plans/agent-shops.md`, last section); then the empty second sheet after every print
   (only the receipt was on its named page; now the whole body is). No migration (next free 0088); the deploy line in
   `docs/plans/remaining-tasks.md` now names this branch. **Next:** GS5-GS7 (GS9 waits).
   **Earlier, 23 Nov late evening:** both accounts' work merged on `claude/eager-cerf-ox9vkq` (pushed,
   not deployed; the second account fast-forwards `claude/happy-keller-i7cvrh` to it before starting):
   the second account's GS1-GS3 and GS11 (below) and the first account's shop fix ("session needs a
   refresh" when the browser is also signed in to the player site: player auth skips `/shop`) and
   name learning L1-L4 (`docs/plans/name-learning.md`). Deploy line in `docs/plans/remaining-tasks.md`,
   with `ALLOW_DROPPED_SETTINGS=1`. Shop app switched on (`shop.nahubet.com` through the vamos tunnel,
   `/etc/cloudflared/config.yml` -> 127.0.0.1:3002, `COMPOSE_PROFILES=shop`; deployed 21:15 as `26096ab`).
   Then GS4 Check coupon (migration 0086); 24 Nov GS8 one email, several staff accounts (back office,
   agent owner, cashier; migration 0087, next free 0088), a band between matchweeks, and the payout
   worker no longer fails shop-cash withdrawal codes (`claimPayout`). **Next:
   GS5-GS7**, GS9 waits for the owner's answer (`docs/plans/guest-slips-and-staff.md`).
   **23 Nov (second account, deployed at 09:00 as `26096ab`):** the
   server ran `2b53c60` (everything below up to F4d is live). On top of it: a switched-off API is
   not read and its 15-minute "down" alert stops (mr-x with `hulusport_pricing` off); the player
   lists show only matches that can be bet on; efficient compose defaults (half time covered, no
   third scores read, cap at best price); feed report section 37; board matches with no result 3
   days after kickoff and no bet are cancelled (O-F1, owner yes); E2 built: API-Football odds as
   bookmaker prices (`apifootball` mode `odds`, 24 league source files), on trial behind the switch
   `apifootball_pricing` (Back office → Feed). Owner, 23 Nov: The Odds API stops when its bought
   credits end (about 27 Nov). **Next:** the owner deploys, runs E1 and the odds-sources command,
   enables them, and switches the prices on once the gap is small; then E3 (price expiry)
   (`docs/plans/feed-gaps-2026-11-23.md`, "E2 built"). Also on 23 Nov: guest slips and staff plan
   `docs/plans/guest-slips-and-staff.md` (GS1 Today default, GS2 no padlocked rows, GS11 agent
   owner password reset until changed, device page text, GS3 visitor slip IDs with the stake,
   migration 0085; GS4 Check coupon built after the merge, migration 0086; next GS5-GS7, GS9-GS10
   and 4a/4b). Next free migration 0087.
   **Deployed 22 Nov 19:02:** `7a15b27` (licensed mode, smoke test 13 passed; migrations up to
   0084: everything listed below is now live; switches `narobet_events`, `narobet_pricing` and
   `hulusport_pricing` off; BotFather `/setcommands` needs `deposit - Deposit problem`).
   **Deployed 23 Nov 09:00:** `26096ab` (smoke 13 passed; everything pushed up to it is live, E2 on
   trial with `apifootball_pricing` off; deployed with `ALLOW_DROPPED_SETTINGS=1` for the new feed
   defaults). **Deployed 22 Nov 22:36:** `b94684f` (live telebirr / CBE SMS read). **Pushed, not deployed:**
   `1f9f4ea`, `8ea2ab5`, `b2c231f` (Today / Upcoming lists, 30 days), `d1d25ee`
   (`scripts/review-study.sh`), `18d99c8`, `9b17600` (re-price rule A-2), `c53b4f2` (sweeper Q2c), the
   auto-open `held` counts, rule F4d (kickoff disagreements: the earliest fresh kickoff). **Next:**
   4a / 4b of the review queue plan once the owner deploys and reruns the study
   (`docs/plans/review-queue-automation.md`; steps 1-3 and 4-diagnostics built); handover of 23 Nov
   at the top of `docs/plans/remaining-tasks.md`. Newest branch `claude/happy-keller-i7cvrh`.
   Two branch names hold the same work: `claude/eager-cerf-ox9vkq` (first account) and
   `claude/happy-keller-i7cvrh` (second account); before starting, bring yours up to the other if
   it is ahead (`git fetch origin <other> && git merge --ff-only FETCH_HEAD`). Built: agent shops
   phases 0-5 (the shop app is deployed but not switched on: `docs/deployment.md`, "Shop app"),
   the desk PIN reset redesign (off until `CASHIER_PIN_RESET=on`), quieter owner alerts. Pushed,
   not deployed: owner's decisions O6 and O7 of 21 Nov (cashiers pay any amount alone; players
   withdraw winnings only; `docs/plans/counter-codes-and-deposit-recovery.md`), step 2 of that plan
   (6-digit booking codes, printed on the shop ticket; migration 0079), the unlocked odds of matches
   more than 72 hours away (owner, 22 Nov: kickoff rule C2 now 30 days; `docs/scraper.md`), owner
   reports for day, week, month and year that check themselves (migration 0080;
   `docs/plans/owner-reports.md`), and
   Narobet-only matches for more leagues with the ETB 20,000 cap
   per board match and results by API-Football fixture id (migration 0077, switch `narobet_events`
   off; `docs/plans/narobet-events.md`), and service-down alerts on Telegram every 15 minutes
   (migration 0078), the shop ticket payout code (migration 0081), the public ticket check and
   manual deposits by one admin (steps 3, 3b, 4, by the first account), and step 5 by the second
   account: "My deposit did not arrive" claims and Back office → Money not credited (migration 0082),
   the owner's daily "money not credited" Telegram line, Back office → Service health, the shop's
   printed shift report, the Telegram "Deposit problem" (step 6, migration 0083) and the G4
   withdrawal code (step 7, migration 0084; both branches equal at `7a15b27` on 22 Nov evening;
   next free migration 0085). **Work with one account at a time:** on 22 Nov both accounts built
   steps 5-7 at once and the first account dropped its copies. The owner deploys with the
   PowerShell line in `docs/plans/remaining-tasks.md`, "Deploy". The counter codes plan is built. The server runs `2b53c60`
   (23 Nov). `scripts/feed-report.sh` reads the whole Feed page on the server; its 23 Nov findings beyond the
   review queue plan: `docs/plans/feed-gaps-2026-11-23.md`. Next: the owner deploys (migrations 0077-0084) and
   `docs/plans/counter-codes-and-deposit-recovery.md` (owner,
   21 Nov: 6-digit booking, payout and withdrawal codes, deposit recovery, the health page, completing
   the shop app; decisions O1-O5 made), the owner deploys; phase 6 supports many POS devices (owner, 22 Nov: `docs/plans/agent-shops.md`,
   "Phase 6: many POS devices"), built after the owner buys a test unit or says go.
