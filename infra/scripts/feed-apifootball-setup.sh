#!/usr/bin/env bash
# Adds or updates the API-Football sources on the production server, from this checkout (owner,
# 30 Nov 2026: The Odds API's bought credits ended about 27 Nov, so our leagues lost their prices
# and left the Today and Upcoming lists; docs/plans/feed-gaps-2026-11-23.md, E1 and E2):
#   - the fixtures and results of our leagues (docs/scraper-plan/data/source-apifootball-ours.json:
#     Premier League to Süper Lig, the Champions, Europa and Conference Leagues, Belgium, Switzerland,
#     the Saudi Pro League (owner, 5 Dec 2026) and the rest; 3 days back to 10 days ahead, so the
#     next European matchday is listed a week before; owner, 2 Dec 2026. The 3 days back matter: a
#     source can confirm a kickoff only once it lists a match that ended 50 hours ago
#     (docs/scraper-plan/kickoff-safety.md, "fresh"), and with 1 day back no match ever opened by
#     itself);
#   - the pre-match odds of each league (docs/scraper-plan/data/apifootball-odds/*.json, 25 files).
# A source is saved switched off: press Enable on each in Back office → Feed, then switch on "Use
# API-Football prices" there. Running it again only updates the sources (their switch stays).
#
# Usage, on the server after the deploy: cd /opt/nahubet && bash infra/scripts/feed-apifootball-setup.sh
# Environment (the deploy's defaults):
#   COMPOSE_FILE=infra/docker-compose.prod.yml COMPOSE_PROJECT_NAME=vamos
#   COMPOSE_ENV_FILES=/opt/nahubet-new/infra/.env.prod
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
export COMPOSE_FILE="${COMPOSE_FILE:-infra/docker-compose.prod.yml}"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-vamos}"
export COMPOSE_ENV_FILES="${COMPOSE_ENV_FILES:-/opt/nahubet-new/infra/.env.prod}"

files=(docs/scraper-plan/data/source-apifootball-ours.json docs/scraper-plan/data/apifootball-odds/*.json)
saved=0
failed=0
for file in "${files[@]}"; do
  [[ -f "$file" ]] || { echo "missing: $file" >&2; failed=$((failed + 1)); continue; }
  if docker compose run --rm --no-deps -T -v "$PWD/$file:/in/source.json:ro" scraper \
    node dist/cli.js sources upsert --file /in/source.json; then
    saved=$((saved + 1))
  else
    echo "failed: $file" >&2
    failed=$((failed + 1))
  fi
done
echo "API-Football sources: $saved saved, $failed failed."
echo "Next, in Back office → Feed: press Enable on each API-Football source, then"
echo "'Use API-Football prices'. Switch The Odds API sources off (their credits have ended)."
((failed == 0))
