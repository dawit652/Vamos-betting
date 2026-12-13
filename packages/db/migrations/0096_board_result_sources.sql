-- The boards' final scores of our own matches (owner, 13 Dec 2026: "yes to both, use board results for
-- our leagues too", as API-Football's subscription ends; docs/scraper.md R17): the board results task
-- writes mr-p's and mr-r's confirmed scores of the matches of ours they list as result observations of
-- two sources of adapter 'board' (written by that task, never fetched), so the result rules weigh them
-- like any other source. The task makes each source row itself, switched on, on its first pass with
-- that board configured; Back office -> Feed can switch either off at any time.
ALTER TABLE "scrape_sources" DROP CONSTRAINT "scrape_sources_adapter";--> statement-breakpoint
ALTER TABLE "scrape_sources" ADD CONSTRAINT "scrape_sources_adapter" CHECK ("scrape_sources"."adapter" IN ('openfootball', 'generic-json', 'generic-html', 'therundown', 'theoddsapi', 'apifootball', 'hulu', 'board'));
