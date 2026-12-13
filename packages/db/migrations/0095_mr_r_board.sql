ALTER TABLE "scrape_board_competitions" DROP CONSTRAINT "scrape_board_competitions_board";--> statement-breakpoint
ALTER TABLE "scrape_board_odds" DROP CONSTRAINT "scrape_board_odds_board";--> statement-breakpoint
ALTER TABLE "scrape_board_teams" DROP CONSTRAINT "scrape_board_teams_board";--> statement-breakpoint
ALTER TABLE "scrape_board_competitions" ADD CONSTRAINT "scrape_board_competitions_board" CHECK ("scrape_board_competitions"."board" IN ('hulusport', 'narobet', 'pissbett', 'meribets'));--> statement-breakpoint
ALTER TABLE "scrape_board_odds" ADD CONSTRAINT "scrape_board_odds_board" CHECK ("scrape_board_odds"."board" IN ('narobet', 'pissbett', 'meribets'));--> statement-breakpoint
ALTER TABLE "scrape_board_teams" ADD CONSTRAINT "scrape_board_teams_board" CHECK ("scrape_board_teams"."board" IN ('hulusport', 'narobet', 'pissbett', 'meribets'));