-- A board's own match list as a fixture source (owner, 8 Dec 2026: "make mr-hulu a second match feed
-- source for comparison"): adapter 'board', written by the board's reader, never fetched by the
-- runner. The source row itself (mr-x, disabled) is made by the reader (ensureBoardSource).
ALTER TABLE "scrape_sources" DROP CONSTRAINT "scrape_sources_adapter";--> statement-breakpoint
ALTER TABLE "scrape_sources" ADD CONSTRAINT "scrape_sources_adapter" CHECK ("scrape_sources"."adapter" IN ('openfootball', 'generic-json', 'generic-html', 'therundown', 'theoddsapi', 'apifootball', 'board'));