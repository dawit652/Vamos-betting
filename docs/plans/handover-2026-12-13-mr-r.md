# Handover, 13 Dec 2026: mr-r in place of mr-z (for the second Claude Code account)

Written at 91% of the first account's 5-hour limit. Plan and owner's decisions:
[mr-r-board.md](mr-r-board.md) (read its "Decisions" and "Next" first).

## Where the work is

- Worktree `C:\Users\dawit\Desktop\claude projects\vamos-mr-p-results`, branch **`claude/mr-r-board`**
  (pushed; this file's commit is its head), built on the server's branch `claude/mr-p-results`
  (`85bbd9fb`). Before every push:
  `git fetch origin live/nahubet-new-2026-11-15 && git merge-base --is-ancestor FETCH_HEAD HEAD`.
- The server runs `85bbd9fb`. The owner has the three deploy commands for this branch (below); ask
  whether they ran them and for the end of each output.
- Test database: start Docker Desktop
  (`C:\Users\dawit\AppData\Local\Programs\DockerDesktop\Docker Desktop.exe`), then
  `docker compose -f infra/docker-compose.yml up -d`; run tests with
  `DATABASE_URL=postgres://vamos:vamos@localhost:5433/vamos REDIS_URL=redis://localhost:6379`.

## Done and verified (typecheck and lint repo-wide; the touched tests green)

1. mr-r board `meribets` (reader `apps/scraper/src/tasks/meribets.ts`, adapter
   `packages/scraper/src/adapters/meribets.ts`), prices for our matches, mr-r-only matches, Feed panel
   "mr-r prices", agent tools (boards mr-p and mr-r, switches `mrr_*`), service `mrr`, migration 0095,
   `infra/scripts/install-mr-r.sh`, compose and env example (owner's yes).
2. mr-z removed; its leftover upcoming matches are suspended (`sweepRetiredBoardEvents`); its rows in
   `scrape_board_odds` stay (their results use the fixture ids there).
3. Takeover between boards (`takeOverWhy` / `moveBoardEvent`): a board takes another board's event of
   the same match when that board is switched off, stale, removed, or quotes fewer markets.
4. Results (`apps/scraper/src/tasks/board-results.ts`): each board's own score for its own matches
   (mr-r: `1H` + `2H`, `packages/scraper/src/adapters/meribets-results.ts`), mr-p and mr-r compared on
   shared matches (same score: 5 min; different: a person; one alone: 10 min), and the task runs
   without API-Football's key (`apiFootball: false`).

## Next, in this order (the money path: tests first, main session on Opus)

1. **DONE 13 Dec (second account): docs/scraper.md R17, migration 0096, `board-our-results.ts`,
   tests in `apps/scraper/test/board-our-results.test.ts` and `result.test.ts` (R17).**
   **Board results settle our own leagues' matches** (owner: yes, 13 Dec). Our results are decided by
   `decideResult` (`packages/scraper/src/gates/result.ts:217`), called in
   `apps/scraper/src/pipeline/promote-results.ts:189`; R6a (one upstream deciding alone) is near
   `result.ts:431`, R5a (score basis in cups) near `:371`. Feed mr-p's and mr-r's final scores of our
   matches in as two upstreams (their match ids: `scrape_board_odds` rows with `event_id` = our event),
   each allowed to decide alone after 10 minutes, the two agreeing after 5.
2. **DONE 13 Dec (branch `claude/board-our-leagues`): docs/scraper.md F8 (and B1, one-team links,
   merged before it). The boards are fixture sources of our leagues (`board-mrp-fixtures`,
   `board-mrr-fixtures`); fixture promotion makes the events. A match of a league we do not list with
   a team of ours (AEK in Greece's league) still lists nowhere: the owner's call.**
   **Board matches in our leagues are listed** (owner: yes): `syncBoard` in
   `apps/scraper/src/pipeline/board-events.ts` skips leagues in `ours` (`:292`) and matches with a team
   of ours (`:339`); make such a match a scraped event of ours (our competition and teams) when no
   source of ours lists it.
3. **Team logos for new teams, stored for good**: `apps/scraper/src/tasks/team-logos.ts` (needs the
   API-Football key, `:172`) and `packages/db/src/catalog/team-logos.ts` (64 px PNGs in `team_logos`);
   add board teams (logos from mr-p's data, e.g. finished-events `team1.logo`, or mr-r's), and run a
   full API-Football pass before the subscription ends.
4. When the owner says API-Football has stopped: give them the command to remove
   `SCRAPER_SECRET_API_FOOTBALL` from `/opt/nahubet-new/infra/.env.prod` and redeploy, and to switch
   off the API-Football sources in Back office → Feed.
5. One league both boards list can show twice (each board's own competition).

## The owner's deploy commands (already given; PowerShell)

1. `ssh -t root@13.140.208.4 "cd /opt/nahubet && git fetch origin +refs/heads/claude/mr-r-board:refs/remotes/origin/claude/mr-r-board && bash <(git show origin/claude/mr-r-board:infra/scripts/install-mr-r.sh) /opt/nahubet-new/infra/.env.prod vamos"`
2. `ssh -t root@13.140.208.4 "cd /opt/nahubet && git fetch origin claude/mr-r-board && (nohup bash -c 'ALLOW_DROPPED_SETTINGS=1 bash <(git show origin/claude/mr-r-board:infra/scripts/deploy-full.sh) claude/mr-r-board /opt/nahubet-new/infra/.env.prod vamos' > /root/deploy.log 2>&1 &) ; sleep 3 ; tail -f /root/deploy.log"`
3. `ssh root@13.140.208.4 "systemctl disable --now mr-z1; cd /opt/mr-z 2>/dev/null && docker compose down"`

After the deploy: check mr-r's counts and prices with the nahubet MCP (`admin_board_matches`,
board `mr-r`; `admin_service_health`) before the owner turns its switches on.

## Open with the owner

- Did the deploy run (the end of each output)?
- When does API-Football stop?
- Persijap U20 (12 Dec): its kickoff was an hour before ours; bets placed after 10:00 Addis time and
  its result (4-3, half time 1-3) wait for a person in the back office.
