-- mr-p-only matches (docs/plans/mr-p-board.md, phase 2): board competitions and teams of 'pissbett'.
-- mr-x (Hulusport) removed (owner, 11 Dec 2026): its price snapshots, its switch and its retired
-- match source go; its finished matches, competitions and teams stay (history and settled bets).
DELETE FROM "scrape_board_odds" WHERE "board" = 'hulusport';--> statement-breakpoint
DELETE FROM "settings" WHERE "key" = 'hulusport_pricing';--> statement-breakpoint
UPDATE "scrape_sources" SET "enabled" = false WHERE "adapter" = 'hulu';--> statement-breakpoint
DELETE FROM "service_status" WHERE "service" = 'mrx';--> statement-breakpoint
ALTER TABLE "scrape_board_competitions" DROP CONSTRAINT "scrape_board_competitions_board";--> statement-breakpoint
ALTER TABLE "scrape_board_odds" DROP CONSTRAINT "scrape_board_odds_board";--> statement-breakpoint
ALTER TABLE "scrape_board_teams" DROP CONSTRAINT "scrape_board_teams_board";--> statement-breakpoint
ALTER TABLE "scrape_board_competitions" ADD CONSTRAINT "scrape_board_competitions_board" CHECK ("scrape_board_competitions"."board" IN ('hulusport', 'narobet', 'pissbett'));--> statement-breakpoint
ALTER TABLE "scrape_board_odds" ADD CONSTRAINT "scrape_board_odds_board" CHECK ("scrape_board_odds"."board" IN ('narobet', 'pissbett'));--> statement-breakpoint
ALTER TABLE "scrape_board_teams" ADD CONSTRAINT "scrape_board_teams_board" CHECK ("scrape_board_teams"."board" IN ('hulusport', 'narobet', 'pissbett'));