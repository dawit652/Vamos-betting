-- mr-r (meribets) in place of mr-z (Narobet) (owner, 13 Dec 2026; docs/plans/mr-r-board.md): the board
-- CHECKs take 'meribets'; mr-z's switches and its service row go (no more "mr-z down" alerts). Its
-- price rows stay (the results of its matches left are looked up by their API-Football fixture id),
-- and so do its finished matches, competitions and teams.
DELETE FROM "settings" WHERE "key" IN ('narobet_pricing', 'narobet_events');--> statement-breakpoint
DELETE FROM "service_status" WHERE "service" = 'mrz';--> statement-breakpoint
ALTER TABLE "scrape_board_competitions" DROP CONSTRAINT "scrape_board_competitions_board";--> statement-breakpoint
ALTER TABLE "scrape_board_odds" DROP CONSTRAINT "scrape_board_odds_board";--> statement-breakpoint
ALTER TABLE "scrape_board_teams" DROP CONSTRAINT "scrape_board_teams_board";--> statement-breakpoint
ALTER TABLE "scrape_board_competitions" ADD CONSTRAINT "scrape_board_competitions_board" CHECK ("scrape_board_competitions"."board" IN ('hulusport', 'narobet', 'pissbett', 'meribets'));--> statement-breakpoint
ALTER TABLE "scrape_board_odds" ADD CONSTRAINT "scrape_board_odds_board" CHECK ("scrape_board_odds"."board" IN ('narobet', 'pissbett', 'meribets'));--> statement-breakpoint
ALTER TABLE "scrape_board_teams" ADD CONSTRAINT "scrape_board_teams_board" CHECK ("scrape_board_teams"."board" IN ('hulusport', 'narobet', 'pissbett', 'meribets'));