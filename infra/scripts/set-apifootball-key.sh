#!/usr/bin/env bash
# Puts a new API-Football key in place (owner, 14 Dec 2026: "it should have the mechanism to insert
# the new subscription key"; docs/plans/apifootball-modes.md). On the server:
#
#   cd /opt/nahubet && bash infra/scripts/set-apifootball-key.sh [env file] [compose project]
#
# 1. asks for the key without showing it (never printed, logged or kept in the shell history);
# 2. checks it with API-Football's /status (outside the daily quota): the key must be accepted and
#    the subscription active (only the active flag and the end date are read);
# 3. writes SCRAPER_SECRET_API_FOOTBALL in the env file the deploys use (the old file kept as a
#    backup, both readable by root only);
# 4. recreates the scraper only (the one service that reads the key), from its current image.
# Nothing changes when a check fails. Then switch API-Football on: Back office -> Feed, source
# apifootball-bydate (or ask Claude: the agent key can).
set -euo pipefail

ENV_FILE="${1:-/opt/nahubet-new/infra/.env.prod}"
PROJECT="${2:-vamos}"
NAME=SCRAPER_SECRET_API_FOOTBALL
[[ -f infra/docker-compose.prod.yml ]] || { echo "run it from the Nahubet checkout: cd /opt/nahubet" >&2; exit 1; }
[[ -f "$ENV_FILE" ]] || { echo "env file not found: $ENV_FILE" >&2; exit 1; }
command -v python3 >/dev/null || { echo "python3 is needed" >&2; exit 1; }

read -r -s -p "Paste the new API-Football key, then press Enter (it is not shown): " KEY
echo
KEY="$(printf '%s' "$KEY" | tr -d '[:space:]')"
if [[ ! "$KEY" =~ ^[A-Za-z0-9]{20,64}$ ]]; then
  echo "That does not look like an API-Football key (20 to 64 letters and digits). Nothing changed." >&2
  exit 1
fi

# The key goes to curl in a file only root can read, never on a command line.
HEADERS="$(mktemp)"
trap 'rm -f "$HEADERS"' EXIT
chmod 600 "$HEADERS"
printf 'x-apisports-key: %s\n' "$KEY" >"$HEADERS"
if ! STATUS="$(curl -fsS --max-time 20 -H @"$HEADERS" https://v3.football.api-sports.io/status)"; then
  echo "API-Football did not answer. Nothing changed: try again in a minute." >&2
  exit 1
fi
CHECK="$(printf '%s' "$STATUS" | python3 -c '
import json, sys
d = json.load(sys.stdin)
if d.get("errors"):
    print("refused")
else:
    sub = (d.get("response") or {}).get("subscription") or {}
    print(("active " if sub.get("active") else "inactive ") + str(sub.get("end") or "unknown"))
')"
case "$CHECK" in
  refused) echo "API-Football refused this key. Nothing changed." >&2; exit 1 ;;
  inactive*) echo "API-Football knows this key but its subscription is not active (end: ${CHECK#inactive }). Nothing changed." >&2; exit 1 ;;
esac
END="${CHECK#active }"

BACKUP="$ENV_FILE.bak-$(date -u +%Y%m%dT%H%M%SZ)"
cp -p "$ENV_FILE" "$BACKUP"
chmod 600 "$BACKUP"
# The key goes to python on its standard input, never on a command line.
printf '%s' "$KEY" | python3 -c '
import os, sys
path, name = sys.argv[1], sys.argv[2]
key = sys.stdin.read()
mode = os.stat(path).st_mode & 0o777
out, done = [], False
for line in open(path).read().splitlines():
    if line.startswith(name + "="):
        if not done:
            out.append(name + "=" + key)
            done = True
        continue
    out.append(line)
if not done:
    out.append(name + "=" + key)
tmp = path + ".tmp"
with open(tmp, "w") as f:
    f.write("\n".join(out) + "\n")
os.chmod(tmp, mode)
os.replace(tmp, path)
' "$ENV_FILE" "$NAME"
unset KEY

export COMPOSE_FILE=infra/docker-compose.prod.yml COMPOSE_ENV_FILES="$ENV_FILE" COMPOSE_PROJECT_NAME="$PROJECT"
docker compose up -d --no-build --no-deps --force-recreate scraper
echo "Done: the new API-Football key is in place (subscription active until $END) and the scraper restarted with it."
echo "The old settings are kept in $BACKUP (delete it once all is well)."
echo "Next: switch API-Football on in Back office -> Feed (source apifootball-bydate), or ask Claude."
