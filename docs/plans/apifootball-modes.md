# API-Football on or off: two ways of running (owner, 14 Dec 2026)

Owner: "i will subscribe API-Football but make a plan when subscribed and switched on it handle in the
most efficient way, when unsubscribed and switched off / telegram alert off and mr-p and mr-r to
handle by themselves efficiently". Branch `claude/apifootball-modes`, built on the server's
`claude/board-our-leagues` (3c7421d8). Before every push:
`git fetch origin live/nahubet-new-2026-11-15 && git merge-base --is-ancestor FETCH_HEAD HEAD`.

**The switch** is the feed source `apifootball-bydate` (Back office → Feed, or the agent key's
`admin_switch_set` on that source). On = subscribed. Off = the boards run everything. The server's
key (`SCRAPER_SECRET_API_FOOTBALL`) may stay in place either way.

## On (subscribed)

- API-Football lists our leagues' matches (exact kickoffs, confirmed with a second voice at once),
  gives results (alone after 10 minutes, with a board or football-data.org after 5), checks the
  boards' own matches' scores (R14, R16) and fetches team logos.
- mr-p and mr-r price matches (the better board), add their own leagues' matches and are more
  voices on kickoffs and results. API-Football's odds sources stay off: the boards price.
- The payment reminder: Telegram 5 days before the end date (unchanged).
- **API-Football follows the boards' new matches** (owner, 14 Dec 2026: "API-Football needs to
  adapt to new mr-r and mr-p matches results every time"): every 2 minutes the board results pass
  takes each mr-p or mr-r match still waiting for a result, new ones included, reads API-Football's
  whole list of that day's matches (every league) and finds the match by its teams and kickoff; its
  score then settles alone after 10 minutes, or after 5 with the board's own score agreeing (R14,
  R16), and a different score asks a person. A match API-Football does not have is decided by the
  board's own score (R16). The boards' matches of our leagues (F8) are our matches: API-Football's
  by-date source gives their results like any other, once their league is mapped (a new league
  name asks once in Feed → Review, unknown names; the agent key can map it).

## Off (unsubscribed)

1. **No API-Football request and no API-Football alert.** The board results pass, the team logos
   and the payment reminder ask API-Football nothing; Service health shows API-Football "off", its
   old outage is forgotten, and no "down" or renewal message goes to Telegram. (Done in this branch.)
2. **Match lists:** mr-p and mr-r list our leagues' matches (F8, already live). A match a board
   prices counts as listed, so it is never reported missing (F5) nor cancelled as unlisted (G2).
   (Done in this branch.)
3. **Kickoffs:** the boards' fixture sources confirm kickoffs (C1: mr-p and mr-r agree; C2: one
   unchanged for 24 hours) once each is known, about 2 days after it first listed a finished match
   (from about 16 Dec). Nothing to change.
4. **Results:** a board's final score of our match decides alone after 10 minutes with nothing
   against it (R6a/R17, live); two of mr-p, mr-r and football-data.org agreeing settle after 5.
5. **Nothing at stake, nobody asked** (both modes): a result question about a match on which no
   bet is still open (and no jackpot round depends on it, R23) never goes to a person and closes by itself (D1 widened
   from "nobody ever bet" to "nothing at stake"; the Telegram overdue alert follows it). Stuck board
   matches are still cancelled only when nobody ever bet (voiding markets of settled bets is never
   done). (Done in this branch.)

## Switching

- **A new key** (owner, 14 Dec 2026: "it should have the mechanism to insert the new subscription
  key"): on the server, `cd /opt/nahubet && bash infra/scripts/set-apifootball-key.sh`. It asks
  for the key without showing it, checks it with API-Football (accepted, subscription active, its
  end date), writes it in the env file the deploys use (the old file kept as a backup) and restarts
  the scraper only. A refused key or an inactive subscription changes nothing. The same account
  renewed keeps its key: nothing to enter.
- **Subscribing again:** pay (and enter the key if it changed), then turn `apifootball-bydate` on
  (and nothing else). The next passes use API-Football again; its health starts clean.
- **Unsubscribing:** turn `apifootball-bydate` off before or on the end date. From then on nothing
  calls API-Football and nothing about it reaches Telegram.
- **Found off by mistake (14 Dec 2026, 12:45 UTC, last run 11:38 UTC)**, an hour after the renewal,
  about when most "API-Football odds" sources listed under it were switched off: every board match
  then waited for the board's own score. Migration 0097 switches it on once at the next deploy (the
  owner's "default setting", nothing else changed), and Back office → Feed now shows it in bold as
  "the API-Football switch" and asks before switching it off.

## Left for later

- A half-time disagreement with the same final score holds the whole match (R3): settle the
  full-time markets and hold only the half-time ones.
- mr-z's old matches (1 to 12 Dec) without a score: 8 still hold an open bet; enter their scores
  (agent key `admin_result_set`) after checking official sources. The rest close by item 5.
