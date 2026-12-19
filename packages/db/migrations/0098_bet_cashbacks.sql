ALTER TYPE "public"."ledger_transaction_type" ADD VALUE 'cashback';--> statement-breakpoint
CREATE TABLE "bet_cashbacks" (
	"bet_id" uuid PRIMARY KEY NOT NULL,
	"amount" bigint NOT NULL,
	"multiplier" integer NOT NULL,
	"win_odds_milli" bigint NOT NULL,
	"lost_legs" integer NOT NULL,
	"counted_legs" integer NOT NULL,
	"revision" integer NOT NULL,
	"status" text NOT NULL,
	"paid_at" timestamp with time zone,
	"paid_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bet_cashbacks_amount_positive" CHECK ("bet_cashbacks"."amount" > 0),
	CONSTRAINT "bet_cashbacks_multiplier" CHECK ("bet_cashbacks"."multiplier" IN (1, 2, 3, 4, 5, 10)),
	CONSTRAINT "bet_cashbacks_lost_legs" CHECK ("bet_cashbacks"."lost_legs" IN (1, 2)),
	CONSTRAINT "bet_cashbacks_counted_legs" CHECK ("bet_cashbacks"."counted_legs" >= 5),
	CONSTRAINT "bet_cashbacks_revision_positive" CHECK ("bet_cashbacks"."revision" >= 1),
	CONSTRAINT "bet_cashbacks_status_valid" CHECK ("bet_cashbacks"."status" IN ('credited', 'owed', 'paid', 'expired', 'reversed'))
);
--> statement-breakpoint
ALTER TABLE "bet_cashbacks" ADD CONSTRAINT "bet_cashbacks_bet_id_bets_id_fk" FOREIGN KEY ("bet_id") REFERENCES "public"."bets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bet_cashbacks" ADD CONSTRAINT "bet_cashbacks_paid_by_admin_users_id_fk" FOREIGN KEY ("paid_by") REFERENCES "public"."admin_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bet_cashbacks_status_idx" ON "bet_cashbacks" USING btree ("status");--> statement-breakpoint
-- A cashback is a money record: the app changes its status, it never removes one.
REVOKE DELETE, TRUNCATE ON "bet_cashbacks" FROM vamos_app;
