#!/usr/bin/env bash
# The daily disk cleanup of the production server (owner, 30 Nov 2026: on 28 Nov the disk filled
# up, 36 GB of it Docker build leftovers, and the database stopped writing; the site was down).
# Cron runs it as root every night (/etc/cron.d/vamos-disk-cleanup, written by deploy-full.sh,
# which also runs it once after each deploy). Safe to run by hand at any time.
#
# It deletes:
#   - Docker's build cache not used for a day (a deploy rebuilds what it needs);
#   - the rollback images (vamos-*:before-<time>) of all but the last KEEP_DEPLOYS deploys;
#   - images nothing uses and nothing names (dangling);
#   - system logs above 200 MB, and the apt package cache;
#   - database dumps (BACKUP_DIR/db) and base backups (BACKUP_DIR/base) older than KEEP_DAYS,
#     always keeping the newest of each;
#   - WAL archive segments (the database's change archive, the `pgwal` volume, and their copies in
#     BACKUP_DIR/wal) older than KEEP_DAYS, never one a kept base backup still needs.
# It never touches the database or its volumes, the scraper archive (the evidence behind settled
# bets), the images of running containers, or any container.
#
# Usage: infra/scripts/disk-cleanup.sh
# Environment:
#   KEEP_DAYS=14                    owner, 30 Nov 2026
#   KEEP_DEPLOYS=2                  rollback image sets kept
#   BACKUP_DIR=/root/vamos-backups  where deploy-full.sh and backup.sh write
#   COMPOSE_PROJECT_NAME=vamos      finds the stack's Postgres container by its compose labels
set -euo pipefail

KEEP_DAYS="${KEEP_DAYS:-14}"
KEEP_DEPLOYS="${KEEP_DEPLOYS:-2}"
BACKUP_DIR="${BACKUP_DIR:-/root/vamos-backups}"
PROJECT="${COMPOSE_PROJECT_NAME:-vamos}"
[[ "$KEEP_DAYS" =~ ^[0-9]+$ && "$KEEP_DAYS" -ge 1 ]] || { echo "KEEP_DAYS must be 1 or more" >&2; exit 2; }
[[ "$KEEP_DEPLOYS" =~ ^[0-9]+$ && "$KEEP_DEPLOYS" -ge 1 ]] ||
  { echo "KEEP_DEPLOYS must be 1 or more" >&2; exit 2; }

log() { echo "[disk-cleanup $(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }
disk() { df -h / 2>/dev/null | tail -1 | awk '{print $3 " used, " $4 " free (" $5 ")"}'; }

log "start: $(disk)"

# 1. Docker: build cache, old rollback images, dangling images. A failure is logged, never fatal.
if command -v docker >/dev/null; then
  docker builder prune -af --filter until=24h >/dev/null 2>&1 || log "warning: the build cache prune failed"
  while read -r repo; do
    [[ -n "$repo" ]] || continue
    # Tags before-YYYYmmdd-HHMMSS sort by time; the newest KEEP_DEPLOYS stay.
    docker images --format '{{.Tag}}' "$repo" 2>/dev/null | grep -E '^before-[0-9]{8}-[0-9]{6}$' |
      sort -r | tail -n +"$((KEEP_DEPLOYS + 1))" | while read -r tag; do
        # Never forced: an image a container still uses is refused by Docker and stays.
        if docker rmi "$repo:$tag" >/dev/null 2>&1; then log "removed image $repo:$tag"; fi
      done || true
  done < <(docker images --format '{{.Repository}}' 2>/dev/null | grep -E '^vamos-' | sort -u || true)
  docker image prune -f >/dev/null 2>&1 || log "warning: the image prune failed"
else
  log "warning: docker not found"
fi

# 2. System logs and the package cache.
if command -v journalctl >/dev/null; then journalctl --vacuum-size=200M >/dev/null 2>&1 || true; fi
if command -v apt-get >/dev/null; then apt-get clean >/dev/null 2>&1 || true; fi

# 3. Backups older than KEEP_DAYS, the newest of each kind always kept.
now="$(date +%s)"
age_days() { echo $(((now - $(stat -c %Y "$1")) / 86400)); }
newest_of() { (($# > 0)) || return 0; ls -1t -- "$@" 2>/dev/null | grep -v '\.sha256$' | head -1 || true; }
prune_old() { # prune_old <kind> <files...>: deletes those older than KEEP_DAYS but the newest.
  local kind="$1" newest f
  shift
  newest="$(newest_of "$@")"
  for f in "$@"; do
    [[ -f "$f" && "$f" != *.sha256 && "$f" != "$newest" ]] || continue
    if (($(age_days "$f") > KEEP_DAYS)); then
      rm -f -- "$f" "$f.sha256"
      log "removed $kind $(basename "$f")"
    fi
  done
}
shopt -s nullglob
prune_old dump "$BACKUP_DIR"/db/vamos-*.dump*
prune_old base "$BACKUP_DIR"/base/base-*.tar*

# 4. The WAL archive: segments older than KEEP_DAYS, but never one the newest kept base backup
#    needs (a base backup older than KEEP_DAYS keeps every segment from a day before it on).
wal_days="$KEEP_DAYS"
base="$(newest_of "$BACKUP_DIR"/base/base-*.tar*)"
if [[ -n "$base" ]]; then
  base_age="$(age_days "$base")"
  ((base_age + 1 > wal_days)) && wal_days=$((base_age + 1))
fi
for f in "$BACKUP_DIR"/wal/*; do
  [[ -f "$f" ]] || continue
  if (($(age_days "$f") > wal_days)); then rm -f -- "$f"; fi
done
postgres="$(docker ps -q --filter "label=com.docker.compose.project=$PROJECT" \
  --filter label=com.docker.compose.service=postgres 2>/dev/null | head -1 || true)"
if [[ -n "$postgres" ]]; then
  removed="$(docker exec "$postgres" sh -c "find /backups/wal -maxdepth 1 -type f \
    \( -name '*.gz' -o -name '*.gz.tmp' \) -mtime +$wal_days -print -delete | wc -l" 2>/dev/null || echo failed)"
  log "WAL archive: ${removed} segment(s) older than $wal_days days removed"
else
  log "WAL archive: the Postgres container of $PROJECT is not running; skipped"
fi

log "done: $(disk)"
