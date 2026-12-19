# Nahubet – architecture

## Model and product scope

Nahubet is modelled on **Betika**, the East African sportsbook that operated in Ethiopia through Addis Telco. It was designed for mobile-money markets and low-bandwidth phones.

**What we take from Betika:**

- lite mobile layout: sport chips, highlights list with 1X2 buttons, "+N markets"
- floating betslip
- push-to-phone deposits
- a numeric **Game ID** per fixture, for SMS/USSD betting
- daily and weekly jackpots
- cash-out
- shareable booking codes

**What Nahubet adds:**

- its accumulator bonus ladder, with transparent terms
- Amharic and English, with Afaan Oromo and Tigrinya prepared
- a payout status tracker
- Ethiopian Premier League and CAF coverage
- regulator-ready compliance

**Excluded by policy:**

- casino, crash and virtual games
- crypto
- agent/cash channels
- payouts to third-party wallets

## Operating modes

|                       | `demo` (default)      | `licensed`                                          |
| --------------------- | --------------------- | --------------------------------------------------- |
| Money                 | Demo ETB (play money) | Real ETB                                            |
| Payments              | `mock` only           | Real providers (telebirr, CBE Birr, M-Pesa, Chapa…) |
| KYC / SMS / odds feed | mock                  | Real providers                                      |
| Startup               | Always allowed        | Refused unless all the conditions below are met     |

**Licensed-mode startup conditions:**

- regulator reporting is enabled
- real payment, KYC, SMS and feed providers are configured
- the tax configuration is confirmed

The guard is `licensedModeViolations()` in `packages/config/src/config.ts`. Both the API and the worker call `loadConfig()` at startup.

## Runtime topology

```
          ┌───────────────┐      ┌────────────────┐
 phones → │ apps/web (PWA)│      │ apps/admin     │ ← staff (RBAC + TOTP)
          └──────┬────────┘      └──────┬─────────┘
                 │ HTTPS (REST + SSE)    │
                 ▼                       ▼
          ┌─────────────────────────────────────┐
          │ apps/api (Fastify)                  │
          │ auth · wallet · catalog · betting · │
          │ payments · jackpots · admin · ussd  │
          └──────┬───────────────┬──────────────┘
                 │ SQL           │ pub/sub, queues, rate limits
                 ▼               ▼
          ┌────────────┐   ┌──────────┐
          │ PostgreSQL │   │  Redis   │
          └─────▲──────┘   └────▲─────┘
                │               │
          ┌─────┴───────────────┴──────────────┐
          │ apps/worker (BullMQ)               │
          │ feed ingest · live simulator ·     │
          │ settlement · payouts · SMS ·       │
          │ reconciliation · AML               │
          └────────────────────────────────────┘
          ┌────────────────────────────────────┐
          │ apps/scraper (data scraper)        │
          │ sources to gates to catalogue      │
          │ Redis locks, same database         │
          └────────────────────────────────────┘
```

The data scraper (`apps/scraper`) is a separate process. It collects fixtures and results from public sources and
changes the catalogue only through the existing services and the safety gates; see [scraper.md](scraper.md) and
[scraper-operations.md](scraper-operations.md).

## Core conventions

- **Money:** `bigint` **santim** (1 ETB = 100 santim) in code and `BIGINT` in SQL. The `pg` driver parses `int8` as `BigInt`. On the wire, amounts are decimal strings. Payouts are always rounded down.
- **Odds:** integer **milli** (1.85 → `1850`). The product of leg odds is computed in integer arithmetic.
- **Ledger:** double-entry.
  - Every money movement is one `ledger_transaction`, and its `ledger_entries` sum to zero.
  - Balances are cached on `ledger_accounts.balance` and changed only in the same database transaction as the entries, using a guarded `UPDATE … WHERE balance >= amount`.
  - A reconciliation job checks cached balances against the entry sums.
- **Outbox:** business events (bet placed or settled, deposit, payout, tax withheld) are written to `outbox_events` in the same transaction. The worker turns them into regulator reports, SMS and audit records.
- **Idempotency:** bet placement, deposits, payouts and provider webhooks each require an idempotency key, enforced by unique constraints.
- **Validation:** all API input is parsed with zod contracts from `packages/contracts` using `parseInput()`. Failures return `400 validation_error`.
- **Errors:** handlers throw `AppError` (`apps/api/src/lib/errors.ts`). Clients always receive `{ error: { code, message, details? } }`.
- **Real-time:** odds and score changes go over Server-Sent Events with compact deltas, which keeps traffic low on mobile networks.

## Business defaults

All of these are editable in the back office and must be confirmed with counsel before a licensed launch.

| Setting            | Default                                                               |
| ------------------ | --------------------------------------------------------------------- |
| Minimum stake      | 5 ETB                                                                 |
| Max legs per bet   | 40                                                                    |
| Max payout per bet | 500,000 ETB                                                           |
| Live bet delay     | 6 s                                                                   |
| Cash-out margin    | 5%                                                                    |
| Minimum age        | 21                                                                    |
| Winnings tax       | 20% of gross payout (rate, base and exemption threshold configurable) |
| Multi-bonus ladder | 3 legs 3% … 30 legs 200% on winnings; each leg ≥ 1.30; bonus capped   |
| Daily jackpot      | 9 games, 10 ETB per combination                                       |
| Weekly jackpot     | 13 games, 10 ETB per combination                                      |
| Cashback           | A lost multi gets stake back by its win odds (see "Cashback" below)   |

### Cash-out in the middle of a multi

Owner, 18 Dec 2026 (C3): "they bet 6 matches and win three of them and the other 3 matches will take
place after an hour so the system will calculate and they can cashout". An open bet's offer (core
`cashOutOffer`, `priceCashOut`) counts each leg as its selection decides it now: a won leg keeps its
placed odds, a void one counts 1.00, a lost one ends the offer, and a leg still to play is priced at
its selection's odds now while it can be bet on (otherwise no offer: `leg_suspended`; our matches
have no in-play prices, so the offer ends at kickoff). Less the margin (Settings → Cash-out, 5 %);
winnings tax as at settlement, on the bet's own tax terms; no multi bonus. Players
take it in My bets; shop tickets have no cash-out. A cashed-out bet is never settled again, so it
never gets cashback. Tested with the owner's example (100 ETB, 3 won at 1.50, 2.00, 1.80, 3 to
play: offer 478.80 ETB, 403.04 ETB paid) in core and `packages/db/test/betting-cashout.test.ts`.

### Cashback

Owner, 18 Dec 2026 (the document "Cash Back / ተመላሽ"). Fixed in code (core `CASHBACK_TIERS`,
`cashbackFor`), not a back office setting. A **multi** whose final status is `lost` gets cash back
by how many of its matches lost and by its **win odds**: the product of the odds of the legs that
won (the document's example: total odds 84, the lost leg at 2.40, 84 ÷ 2.40 = 35, so 1 × the stake).

| Lost by ONE (at least 5 matches) | Cashback   | Lost by TWO (at least 10 matches) | Cashback   |
| -------------------------------- | ---------- | --------------------------------- | ---------- |
| win odds 18 to under 42          | 1 × stake  | 80 to under 160                   | 1 × stake  |
| 42 to under 80                   | 2 × stake  | 160 to under 320                  | 2 × stake  |
| 80 to under 100                  | 3 × stake  | 320 to under 600                  | 3 × stake  |
| 100 to under 200                 | 4 × stake  | 600 to under 1,200                | 4 × stake  |
| 200 to under 400                 | 5 × stake  | 1,200 to under 2,500              | 5 × stake  |
| 400 and more                     | 10 × stake | 2,500 and more                    | 10 × stake |
| at most ETB 3,000                |            | at most ETB 5,000                 |            |

- Under the first band (18, or 80), three or more lost legs, singles, and bets that are not `lost`
  (won, void, cashed out, rejected, cancelled) get nothing. A band's lower edge pays (exactly 18.00
  is 1 ×); the bands compare the exact product of the integer odds, never floats.
- A void leg (odds 1.00) is neither won nor lost and does not count toward the 5 or 10 matches.
- Paid once every leg is decided (a multi is lost at its first lost leg; its cashback waits for the
  others), by settlement in the same database transaction: ledger type `cashback`, house_promotions
  to the player's cash (withdrawable, no wagering, no tax: it gives back stake, it is not winnings),
  once per bet (`bet_cashbacks`, keyed by the bet). A shop ticket's goes to retail payable: the
  ticket becomes payable and the cashier pays it at the counter like a winner (the same payout code),
  and it expires unpaid after the agent's expiry days like a winner.
- A result correction reverses the cashback held with a new posting and pays the new one (never an
  edit), with the settlement correction: blocked like it when the player no longer holds the money,
  and never taken back from a shop ticket already paid at the counter or expired.
- Owner reports show it on its own line (a promotion cost, like bonuses; not in the GGR).
- Owner's decisions (18 Dec 2026, the defaults confirmed): a band's lower edge pays; void legs do not
  count; a shop cashback not collected within the agent's expiry days goes to house revenue;
  cashback lowers neither an agent's weekly GGR (their commission) nor a player's net loss counted
  for loss limits (like bonuses).

## Testing

- `packages/core`: unit tests plus fast-check property tests (money invariants).
- `apps/api`, `apps/worker`: integration tests against a real PostgreSQL. `createTestDatabase()` creates a throwaway migrated database per test file.
- `e2e`: Playwright on a Pixel 5 profile against the running stack.
