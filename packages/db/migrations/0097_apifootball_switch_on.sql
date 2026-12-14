-- The owner's switch defaults for this deploy (owner, 14 Dec 2026: "configure a default setting by
-- switching on and off buttons you can fix it the coming deploy"; docs/plans/apifootball-modes.md):
-- API-Football is subscribed again (renewed 14 Dec 2026), so its switch, the source
-- `apifootball-bydate`, is on: board matches settle on API-Football's score, mr-z's matches get their
-- results and our leagues their fixtures. It was found off on 14 Dec 2026 at 12:45 UTC (its last run
-- 11:38 UTC, about when most "API-Football odds" sources listed under it were switched off). Every
-- other switch stays as the owner set it; Back office -> Feed can switch this one off again.
UPDATE "scrape_sources" SET "enabled" = true, "updated_at" = now() WHERE "id" = 'apifootball-bydate' AND "enabled" = false;
