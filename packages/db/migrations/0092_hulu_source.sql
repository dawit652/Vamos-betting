-- mr-hulu as a match source (owner, 8 Dec 2026; docs/scraper.md R15): the Hulusport reader writes the
-- kickoffs and teams of the matches it links to our own events as observations of source 'hulusport'
-- (adapter 'hulu': written by that task, never fetched), so they count as a second, independent
-- upstream next to API-Football. The reader makes that source row itself, switched off, on its
-- first run; a person presses Enable in Back office -> Feed.
ALTER TABLE "scrape_sources" DROP CONSTRAINT "scrape_sources_adapter";--> statement-breakpoint
ALTER TABLE "scrape_sources" ADD CONSTRAINT "scrape_sources_adapter" CHECK ("scrape_sources"."adapter" IN ('openfootball', 'generic-json', 'generic-html', 'therundown', 'theoddsapi', 'apifootball', 'hulu'));
