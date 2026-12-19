# Nahubet – contributor notes

Oct 27, 2026 · @Which Version Of Claude Are U

## After a 5-hour limit or a restart: the token budget (owner's rule, read this first)

What costs is the context: after a limit the whole conversation is sent again at full price, and
this file is loaded in every session. So:

1. **Owner, coming back to the same session:** type `/compact` first (it shrinks the conversation
   to a short summary), then your message. If the last task was finished, `/clear` or a new
   session is cheaper still: Claude starts from the resume card (item 8 of "Start here").
2. **Claude, first reply after a limit, a restart or a summary:** the resume card plus at most
   `git status --short` and `git log --oneline -1`. Never re-read a file, plan, log or transcript
   that is already in the conversation or the summary; never re-run checks, tests, builds, e2e,
   screenshots or agents that were reported green; never restart a background run that stopped at
   the limit.
3. **Do only what the owner's message asks**, in a few lines, with no recap and no long output.
4. **Operations questions** (deploy, sign-in, server commands, settings): one targeted `grep` in
   `docs/deployment.md` and `docs/runbooks/`, not code.
5. **Cheapest model that fits** (see "Working with Claude Code"): Haiku (`quick-task`) for checks,
   Sonnet (`routine-coder`) for routine edits, Opus only for money, security and design.
6. **At 90 % of the 5-hour limit, ALWAYS commit and push, then hand over** (owner, 19 Dec 2026:
   "always commit and push after 90% 5hours limit", "when 5 hours limit reaches 90% handover two second
   claude code account"; check with get_usage between steps): stop new work, commit and push
   everything, a helper's uncommitted work included (if checks do not pass yet, as "WIP, do not
   deploy" on its own branch, never on a deployed one; never force-push: use a new branch name),
   rewrite the resume card (item 8) in at most six lines (branch and what is pushed or deployed, what
   is half done with the file and the next step, the owner's open questions) and hand over to the
   second Claude Code account.
7. **Keep this file short:** history goes to `docs/plans/history.md` (never loaded by itself);
   the resume card is rewritten, never appended to.

## Start here (every session, to save tokens)

1. Read only `docs/plans/remaining-tasks.md` (short), then the plan doc of the task you take. Do
   not read the long handover, progress or architecture docs unless that task needs a section.
2. Read code with targeted `grep` and line ranges, not whole files. No screenshots and no full
   test suites unless the change needs them: test what you change; full checks before a push.
3. One build and one e2e run per batch of changes; reuse a running stack (`e2e/scripts/stack.sh`).
4. Short answers to the owner; never re-explain earlier work.
5. Near the end of the 5-hour window: stop new work, commit and push, and update
   `docs/plans/remaining-tasks.md` in a few lines. After a limit reset or a restart, follow "The
   token budget" above and do not resume on your own: wait for the owner's next message.
6. Always build on top of the server's branch: before every push,
   `git fetch origin live/nahubet-new-2026-11-15 && git merge-base --is-ancestor FETCH_HEAD HEAD`
   must succeed (else merge it in first). Every plan in `docs/plans/` says so too.
7. Switch model and effort by task (see "Working with Claude Code" below): mechanical steps to
   `quick-task`, routine coding to `routine-coder`, the money path and design in the main session.
8. **Where we are (resume card: at most six lines; rewrite it, never append):** 19 Dec: the server runs
   `50c8d5dc`; `claude/happy-keller-i7cvrh` (R20 to R25) is ready to deploy. `claude/shop-ui-dec18` adds on top
   of it C1 cashback, C2 postponed voided 5 h after kickoff, C3 cash-out mid-multi tests (merged from
   `claude/cashback-postponed`) and S1 to S3 (minimum stakes, Sell bar, picked matches marked); pushed, not
   deployed, no PR. Owner: after the deploy, Settings → Bet rules → Minimum stake 10; next M1 (mr-p repo).
   Open: late-kickoff auto-void; duplicate women's matches; "never with our team"; is mr-r meant to be off since 14 Dec?

## Overview

Vamos Betting is a mobile-first sportsbook for Costa Rica, modelled on Betika: a TypeScript pnpm monorepo. Money stays in Ethiopian birr (ETB) and deposits and payouts go through telebirr, CBE (SMS rail) and Chapa.

| Path                 | Package               | What it holds                                                                                                                             |
| -------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api`           | `@vamos/api`          | REST + SSE API (Fastify), :4000                                                                                                           |
| `apps/worker`        | `@vamos/worker`       | Feed ingest, live simulator, settlement, payouts, notifications, reporting, SMS rail checks                                               |
| `apps/web`           | `@vamos/web`          | Player PWA (Next.js), Betika-style lite mobile web, :3000                                                                                 |
| `apps/admin`         | `@vamos/admin`        | Back office: trading, risk, KYC, finance, compliance, SMS rail, manual payouts, :3001                                                     |
| `apps/payout-agent`  | `@vamos/payout-agent` | The payout sender's agent (types a wallet's USSD menu through a modem); simulator-tested, not wired: `docs/plans/payout-sender-design.md` |
| `packages/core`      | `@vamos/core`         | Pure domain logic: money, odds, betslip, bonus, tax, cash-out, jackpot, SMS parsing and matching                                          |
| `packages/db`        | `@vamos/db`           | Drizzle schema, migrations, seed and the services that write money (PostgreSQL 16)                                                        |
| `packages/contracts` | `@vamos/contracts`    | Zod request/response contracts shared by api, web and admin                                                                               |
| `packages/payments`  | `@vamos/payments`     | Provider adapters (mock, Chapa, telebirr, SMS rail) and the receipt verifier; no database                                                 |
| `packages/feed`      | `@vamos/feed`         | Odds feed interface, mock Poisson pricing and live match simulator                                                                        |
| `packages/config`    | `@vamos/config`       | Environment loading and the operating-mode guard                                                                                          |
| `packages/i18n`      | `@vamos/i18n`         | UI messages: Amharic, English, Afaan Oromo, Tigrinya                                                                                      |
| `e2e`                | `@vamos/e2e`          | Playwright end-to-end specs                                                                                                               |
| `infra`, `scripts`   |                       | Docker, Caddy, ops scripts, load tests, SBOM                                                                                              |

## Commands

Node 22 and pnpm 10. Run these from the repository root.

| Command                                                   | What it does                                                                                                                                         |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install`                                            | Install everything                                                                                                                                   |
| `pnpm services:start`                                     | Native Postgres 16 + Redis 7, no Docker (`services:stop`, `services:status`). Docker alternative: `docker compose -f infra/docker-compose.yml up -d` |
| `pnpm db:generate`                                        | Generate a Drizzle migration after editing `packages/db/src/schema/*`                                                                                |
| `pnpm db:migrate` / `pnpm db:seed`                        | Apply migrations / seed house accounts, settings and demo staff                                                                                      |
| `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm format` | The checks every change passes (`format:check` in CI)                                                                                                |
| `pnpm dev`                                                | api (:4000) + worker + web (:3000); `pnpm dev:all` also starts admin (:3001)                                                                         |
| `e2e/scripts/stack.sh build` then `start`                 | Production-like stack for e2e, with `PAYMENT_PROVIDERS=mock,sms` and a fast match simulator                                                          |
| `pnpm e2e`                                                | Playwright, against a running stack (see `e2e/README.md`)                                                                                            |
| `pnpm load:bets`                                          | Bet-placement load test                                                                                                                              |
| `pnpm admin:create` / `pnpm admin:unlock`                 | Create or unlock a staff account                                                                                                                     |

## Rules that matter

- **Operating mode.** `OPERATING_MODE` is `licensed` (the default: real money) or `demo` (play money, mock providers, the SMS rail simulated). In licensed mode `licensedModeViolations` refuses only the mock payment provider; SMS-rail problems and non-https provider URLs are logged as warnings.
- **Money** is `bigint` santim (1 ETB = 100 santim) end to end; odds are integer milli (1.85 → 1850). Never use floating point for money. Round payouts **down**. Over the wire, money is a decimal string.
- **Ledger.** Every balance change is a double-entry `ledger_transaction` whose entries sum to zero, written in the same DB transaction as the business row and its `outbox_events`. Never edit the ledger by hand: corrections are new postings through the application.
- **Idempotency.** Bet placement, deposits, payouts and webhooks take idempotency keys.
- Domain math lives in `packages/core` (pure, no I/O) and must have unit + property tests.
- API input is validated with zod contracts from `packages/contracts` via `parseInput`.
- Integration tests use a real Postgres (`createTestDatabase` from `@vamos/db/testing`).
- **Scraper.** Scraped data and automated feeds may update results, void/cancel events, or adjust markets directly when configured. Results (owner, 3 Dec 2026: settled within 20 minutes of the final whistle; docs/scraper.md R5a, R6a): API-Football is read every 3 minutes after a match; two agreeing sources settle after 5 minutes unchanged; API-Football alone after 10 minutes unchanged with nothing against it (after extra time or penalties on its 90-minute score); in cups only per-match scores vote; any other lone source waits 45 minutes, then a person; no score 3 hours after kickoff asks a person. Owner's D1 (4 Dec 2026): a match nobody bet on (no bet, no jackpot game a round still depends on) never asks a person about its result (docs/scraper.md R13, R23).
- **API-Football switch** (owner, 14 Dec 2026; docs/plans/apifootball-modes.md): the source `apifootball-bydate` on means subscribed (fixtures, kickoffs, results, the boards' matches cross-checked every 2 minutes); off means no API-Football request and no API-Football Telegram alert, mr-p and mr-r run the feed (a match a board prices counts as listed). New key: `infra/scripts/set-apifootball-key.sh` on the server. Migration 0097 switched it on (found off by mistake); Back office → Feed asks before switching it off. Result questions go to a person only when something is at stake (an open bet or a jackpot game whose round is open or has an open entry: `nothingAtStakeOn`, R23).
- **Hulusport (mr-x, mr-hulu1) removed** (owner, 11 Dec 2026: "mr-x (mr-hulu1) will stop working from now on delete it"): its reader, switch, panel, results check, O1h rule and settings are gone (migration 0094); its finished matches, competitions and teams stay. Boards now: mr-z1 (Narobet) and mr-p (pissbett1); of two boards quoting one of our matches the better one wins (more of our markets, then fresher).
- **mr-p results** (owner, 12 Dec 2026: "use mr-p as a result source"; docs/scraper.md R16): an mr-p-only match API-Football does not have settles on pissbett1's confirmed finished score (finished-events through mr-p) after 10 minutes unchanged; a kickoff before our betting closed, goal minutes that do not add up or extra time goes to a person.
- **Board results for our own leagues** (owner, 13 Dec 2026: "use board results for our leagues too"; "100% accurate and less than 20 minutes"; docs/scraper.md R17): mr-p's and mr-r's confirmed scores of our matches (linked board rows) are observations of the sources `board-mrp-results` / `board-mrr-results` (adapter `board`, migration 0096; the results task makes each switched on when missing; Back office → Feed switches them off for good); `decideResult` settles: both agreeing 5 min, one board alone 10 min, any other disagreement or kickoff difference a person; with extra time mr-r (its halves) decides, mr-p under R27.
- **R27: mr-p settles what it priced, API-Football the main supporter** (owner, 18 Dec 2026; docs/scraper.md R27), for our matches mr-p lists and its own: the same score 5 min; API-Football alone, or mr-p's confirmed score alone, 10 min (in a cup only when it ended in 90 minutes: every goal listed up to the 90th and confirmed within 135 min of kickoff); a different score: API-Football's after 20 min and a Telegram alert (`result_board_overruled`), never mr-p over API-Football. A board kickoff off API-Football's is matched by both teams on the same day; a real kickoff before our betting closed stays with a person (late bets are not voided by themselves), otherwise the event takes API-Football's kickoff. pissbett1's started, blocked or earlier-moved matches close for betting at once; a match it closes without a score is voided 5 h after kickoff (R26).
- **Narobet-only matches** (owner's decisions, 21 Nov 2026; `docs/plans/narobet-events.md`): while the back office switch `narobet_events` is on (off by default), mr-z's matches in leagues we do not list become events of their own (feed_provider `narobet`), up to 30 days ahead (changeable), never in our league or with our team, never club friendlies; results from API-Football by fixture id, cross-checked with mr-z. Every board's own match (Narobet's, pissbett1's) pays out at most `board_risk_limits` (ETB 20,000 per match by default, Settings). Nahubet never contacts Narobet, and nothing may make mr-z read Narobet more (owner: Narobet must not be affected).
- **AI agent MCP** (owner, 1 to 4 Dec 2026: "Claude Code approve odds and other fixes"; docs/deployment.md,
  "AI agent access"): `/agent/mcp` reads; writing needs opt-in scopes (with `admin`, never on an older
  key): `feed_write` (names, teams, merge duplicate teams, dismiss items that move no money), `trading_write` (open betting
  only with the bulk open's checks plus K2, approve price moves, take or confirm kickoffs, set team
  ratings by hand), `results_write` (apply
  results, or enter a checked final score with `admin_result_set`), `settings_write` (allowlisted feed switches, a competition's price source included). Each write acts as the key's admin with that
  admin's role now, goes through the back office's server checks, is a dry run unless `confirm: true`,
  is audited with the key's name (evidence for prices, kickoffs, results), at most 300 an hour; never
  money, payouts, staff, keys, player data or money settings. A new tool never returns a player's
  personal data, an agent owner's contact or a code, and goes through `sanitize` (no URL, boards
  named mr-z and mr-p); keys are made only by an admin, shown once, stored as SHA-256, and expire.
- **Cashback** (owner, 18 Dec 2026; docs/architecture.md "Cashback"): a lost multi, once every leg
  is decided, gets core `cashbackFor` (lost by 1 of at least 5 counted legs or 2 of at least 10,
  bands on the win odds, at most ETB 3,000 / 5,000, void legs not counted): settlement posts ledger
  type `cashback` (house_promotions to player cash, withdrawable, no tax; a shop ticket's is paid at
  the counter), once per bet (`bet_cashbacks`); a correction reverses it and pays the new one.
- **Cash-out mid-multi** (owner, 18 Dec 2026; docs/architecture.md): won legs keep their odds, legs
  still to play at their prices now while bettable, less the margin; online only (no shop tickets); a
  cashed-out bet is never settled again, so it never gets cashback.
- **Postponed** (owner, 18 Dec 2026; docs/scraper.md R26): a match a trusted source (API-Football
  PST, or a board: pissbett1 closing it without a score, M1) still reports postponed 5 hours after
  our kickoff, and that nobody reports played, is resulted `postponed`: its markets void, its legs
  count 1.00 and each bet settles on its other legs; with or without bets, audited. Never on a
  source's silence. Played later: a new event.
- **Minimum stakes** (owner, 18 Dec 2026): online ETB 10 (`bet_rules.minStake`, Settings → Bet
  rules); a shop ticket ETB 20 (core `DEFAULT_RETAIL_TICKET_LIMITS.minStake`; an agent's ticket limit
  may raise it, never lower). Never write a fixed amount into UI text: the setting can change.
- included by policy: casino/crash/virtual games, crypto, payouts to third-party wallets.

## Payments

- **Providers:** `chapa`, `telebirr`, and `sms`, the SMS deposit rail ported from Melabingo (`docs/plans/melabingo-payments-port.md`, operations in `docs/runbooks/sms-rail.md`).
- **SMS rail deposits.** The exact amount (requested + 1–99 santim, never a whole birr, unique among open deposits) is the reference. Only an SMS the gateway forwarded (or the dev simulator) or a receipt the institution served can credit; what a player pastes is only a lookup key. A credit only pays a deposit created before the money moved (core `smsPaidBy`). Another payer's phone or another amount is flagged for staff, never credited. A debit SMS never credits; it only proposes a manual payout.
- **Manual payouts** (owner, 2 Dec 2026: "do not ask a second admin approval"): the admin who approved a withdrawal may claim and pay it too (migration 0089 dropped the four-eyes check); only the operator who claimed a payout settles, releases or fails it. The worker never touches manual payouts. Agent top-ups and take-backs: the admin who recorded one may approve it. Collection accounts and the shop supervisor steps keep two people.
- **Payout destinations:** the player's currently registered phone wallet, or a bank account in their KYC name confirmed with an SMS code. Nothing else. Owner, 30 Nov 2026: a payout to the own phone wallet needs no identity verification (it goes out in the verified name, else the registered name, else the phone number); a bank account and cash at a shop counter still need a verified identity.
- **Winnings only** (owner, 21 Nov 2026): a player may withdraw the cash balance less the deposits not yet played through (core `withdrawableAmount` over `remainingWagering`); deposited money is for betting. The server runs in licensed mode, where every real deposit (Chapa, telebirr, the SMS rail, a counter deposit) posts the ledger type `deposit`; a new way of crediting a deposit must post `deposit` too, or it would count as winnings.
- **Owner reports** (owner, 22 Nov 2026: "never make a mistake"; `docs/plans/owner-reports.md`): every figure comes from the ledger (core `summarizeReport`), periods in Ethiopian time are exact sums of their days, closed days are frozen in `report_days` (insert and read only), and every report runs five checks; a failed check alarms the owner. Never compute a report figure from anything but the ledger.
- **Manual deposits** (owner, 21 Nov 2026, O5): one admin (`deposits.credit`) credits a deposit that reached us but was not credited, with no second approval: once per provider transaction id, the player's own deposit as itself, ledger type `deposit`, audited, the owner alerted above ETB 5,000 (`packages/db/src/payments/manual-deposits.ts`).
- **Deposit claims** (G5.3, G6): a player's "My deposit did not arrive" never credits by itself; Back
  office → Money not credited suggests the player for money that arrived, and an admin credits it
  with the SMS credit or the manual deposit (`claimId` answers the claim in the same transaction)
  (`packages/db/src/payments/deposit-claims.ts`).
- **Withdrawal codes** (G4, O2): a player asks for cash at a shop in the app (the amount, held at
  once with every online rule); the 6-digit code alone, typed at any shop with player cash on, pays
  it. One use, keyed hash only, five wrong codes a day lock a shop's code entry, unused after 24
  hours the money goes back (`packages/db/src/cashier/withdrawal-codes.ts`).
- **Shop ticket payout code** (owner, 21 Nov 2026, O1): printed once on the customer's ticket at sale, stored only as a salted hash, never on a screen or a reprint; paying asks for it, five wrong ones lock the ticket until HQ unlocks or waives it (`packages/db/src/retail/payout-code.ts`).
- **Cashiers pay alone** (owner, 21 Nov 2026): a counter cash withdrawal or a winning shop ticket of any amount, with no supervisor, no HQ approval and no review for its size (exclusions, AML holds and settlement corrections still hold a withdrawal). Counter deposits keep the shop's supervisor threshold.
- **Fixtures:** SMS parsers and receipt readers are tested against `packages/core/src/smsparse.fixtures.ts` and `packages/payments/src/receipts/fixtures.ts`; a new message shape gets a scrubbed fixture and a test.
- **Alarms** on the SMS rail are `error` log lines with an `alarm` field (no metrics endpoint).

## Testing and docs

- **Tests:** vitest everywhere (fast-check for property tests); unit tests sit next to the code in `packages/core/src`, integration tests in each package's `test/` against a real Postgres; Playwright specs in `e2e/tests` (mobile Chromium, Pixel 5).
- **Before a push:** `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm format:check` all pass; the e2e suite for changes that touch a player or staff flow.
- **Read first:** `docs/architecture.md` (how the parts fit), `docs/build-plan.md` (phases and their state), `docs/deployment.md` (), `docs/compliance.md`, and `docs/runbooks/` (on-call procedures).

## Working with Claude Code (save tokens)

The account is on the Pro plan with a tight 5-hour limit, so always match the model and effort to the task:

- **Mechanical steps** (installs, running typecheck/lint/tests and reporting, listing or searching files,
  one-line edits): the `quick-task` agent (Haiku, low effort).
- **Routine, well-specified coding** (fixing reported type errors or failing tests, small features,
  straightforward refactors, docs): the `routine-coder` agent (Sonnet, medium effort).
- **Hard work** (design, migrations, the bet-placement / ledger / settlement money path, security, merge
  conflicts, reviewing agents' work): the main session on Opus, high effort.
- Run a single short command yourself when that is cheaper than starting an agent.
- At most two agents at a time; check usage between waves and stop starting new work near the 5-hour limit.
- Agents never commit; the main session verifies (typecheck, lint, tests) and commits only when asked.
- **After a 5-hour limit reset:** follow "After a 5-hour limit or a restart: the token budget" at
  the top of this file.
