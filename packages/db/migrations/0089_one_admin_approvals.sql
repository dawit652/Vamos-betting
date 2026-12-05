-- One admin alone (owner, 2 Dec 2026: "do not ask a second admin approval"): the admin who approved
-- a withdrawal may claim and pay its manual payout, and the admin who recorded an agent top-up or
-- take-back may approve it. Both stay audited under the person who acted (core payoutflow.ts,
-- packages/db/src/payments/manualpayouts.ts, packages/db/src/retail/topups.ts).
ALTER TABLE "payouts" DROP CONSTRAINT "payouts_manual_four_eyes";--> statement-breakpoint
ALTER TABLE "agent_topups" DROP CONSTRAINT "agent_topups_four_eyes";