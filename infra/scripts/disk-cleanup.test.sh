#!/usr/bin/env bash
# Tests infra/scripts/disk-cleanup.sh against a stub `docker` (no Docker, journald or apt needed):
# rollback images beyond the last two deploys go and an image in use stays, backups older than
# KEEP_DAYS go but the newest stays, the WAL archive keeps what a kept base backup needs, and the
# scraper archive is never touched.
#
# Usage: bash infra/scripts/disk-cleanup.test.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/bin" "$WORK/pgwal" "$WORK/backups/db" "$WORK/backups/wal" "$WORK/backups/scraper"

# The stub answers the calls disk-cleanup.sh makes and records the ones that delete something.
cat >"$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
case "$1 ${2:-}" in
  "builder prune") echo "builder prune $*" >>"$FAKE_LOG" ;;
  "image prune") echo "image prune" >>"$FAKE_LOG" ;;
  "ps -q") echo pg1 ;;
  "rmi "*)
    # An image a container still uses is refused, as Docker does without --force.
    [[ "$2" == vamos-api:before-20261101-000000 ]] && exit 1
    echo "rmi $2" >>"$FAKE_LOG"
    ;;
  "images --format")
    if [[ "$3" == '{{.Repository}}' ]]; then
      printf '%s\n' vamos-api vamos-api vamos-web mrz-api postgres
    else
      case "${4:-}" in
        vamos-api) printf '%s\n' local before-20261124-164457 before-20261120-100000 \
          before-20261101-000000 before-20261102-000000 ;;
        vamos-web) printf '%s\n' local before-20261124-164457 ;;
      esac
    fi
    ;;
  "exec pg1")
    shift 2
    [[ "$1" == sh && "$2" == -c ]] || { echo "stub docker: exec $*" >&2; exit 1; }
    exec sh -c "${3//\/backups\/wal/$FAKE_WAL}"
    ;;
  *) echo "stub docker: unexpected $*" >&2; exit 1 ;;
esac
STUB
chmod +x "$WORK/bin/docker"
# No journald, apt or real docker on this PATH: the script skips what is missing.
export PATH="$WORK/bin:/usr/bin:/bin" FAKE_LOG="$WORK/docker.log" FAKE_WAL="$WORK/pgwal"
export BACKUP_DIR="$WORK/backups" KEEP_DAYS=14 KEEP_DEPLOYS=2
: >"$FAKE_LOG"

aged() { # aged <days> <file>: creates the file with that age
  printf 'x' >"$2"
  touch -d "$1 days ago" "$2"
}
fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# Dumps: two old, one recent, each with its checksum.
for d in 20 16 2; do
  aged "$d" "$WORK/backups/db/vamos-d$d.dump"
  aged "$d" "$WORK/backups/db/vamos-d$d.dump.sha256"
done
# The WAL archive and its copies: old and new segments, an old temp file.
aged 20 "$WORK/pgwal/000000010000000000000001.gz"
aged 1 "$WORK/pgwal/000000010000000000000009.gz"
aged 20 "$WORK/pgwal/000000010000000000000002.gz.tmp"
aged 20 "$WORK/backups/wal/000000010000000000000001.gz"
aged 1 "$WORK/backups/wal/000000010000000000000009.gz"
# The scraper archive is never pruned, however old.
aged 400 "$WORK/backups/scraper/scraper-old.tar.gz"

# 1. A run: old images and backups go, the rest stays.
bash "$ROOT/infra/scripts/disk-cleanup.sh" >"$WORK/out.txt" 2>&1 || {
  cat "$WORK/out.txt" >&2
  fail "the cleanup failed"
}
grep -qx 'rmi vamos-api:before-20261102-000000' "$FAKE_LOG" || fail "an old rollback image stayed"
grep -q 'rmi vamos-api:before-20261124-164457\|rmi vamos-api:before-20261120-100000' "$FAKE_LOG" &&
  fail "a rollback image of the last two deploys was removed"
grep -q 'rmi vamos-web' "$FAKE_LOG" && fail "the only rollback image of web was removed"
grep -q 'rmi .*local\|rmi mrz\|rmi postgres' "$FAKE_LOG" && fail "an image outside the rollback tags was removed"
grep -q '^builder prune .*until=24h' "$FAKE_LOG" || fail "the build cache was not pruned"
grep -q '^image prune' "$FAKE_LOG" || fail "dangling images were not pruned"
[[ ! -e "$WORK/backups/db/vamos-d20.dump" && ! -e "$WORK/backups/db/vamos-d20.dump.sha256" ]] ||
  fail "a dump older than 14 days stayed"
[[ ! -e "$WORK/backups/db/vamos-d16.dump" ]] || fail "a dump of 16 days stayed"
[[ -e "$WORK/backups/db/vamos-d2.dump" && -e "$WORK/backups/db/vamos-d2.dump.sha256" ]] ||
  fail "a recent dump was removed"
[[ ! -e "$WORK/pgwal/000000010000000000000001.gz" && ! -e "$WORK/pgwal/000000010000000000000002.gz.tmp" ]] ||
  fail "an old WAL segment stayed in the archive"
[[ -e "$WORK/pgwal/000000010000000000000009.gz" ]] || fail "a recent WAL segment was removed"
[[ ! -e "$WORK/backups/wal/000000010000000000000001.gz" && -e "$WORK/backups/wal/000000010000000000000009.gz" ]] ||
  fail "the WAL copies were not pruned by age"
[[ -e "$WORK/backups/scraper/scraper-old.tar.gz" ]] || fail "the scraper archive was touched"
grep -q 'WAL archive: 2 segment(s) older than 14 days removed' "$WORK/out.txt" ||
  fail "the WAL count is not logged: $(cat "$WORK/out.txt")"

# 2. Only old dumps: the newest stays, whatever its age.
rm -f "$WORK/backups/db/"*
aged 40 "$WORK/backups/db/vamos-a.dump"
aged 30 "$WORK/backups/db/vamos-b.dump"
bash "$ROOT/infra/scripts/disk-cleanup.sh" >/dev/null 2>&1 || fail "the second run failed"
[[ ! -e "$WORK/backups/db/vamos-a.dump" ]] || fail "an older dump stayed"
[[ -e "$WORK/backups/db/vamos-b.dump" ]] || fail "the newest dump was removed"

# 3. A base backup of 30 days (the newest kept) keeps every WAL segment from a day before it on.
mkdir -p "$WORK/backups/base"
aged 30 "$WORK/backups/base/base-old.tar"
aged 20 "$WORK/pgwal/000000010000000000000003.gz"
aged 40 "$WORK/pgwal/000000010000000000000000.gz"
bash "$ROOT/infra/scripts/disk-cleanup.sh" >/dev/null 2>&1 || fail "the third run failed"
[[ -e "$WORK/backups/base/base-old.tar" ]] || fail "the newest base backup was removed"
[[ -e "$WORK/pgwal/000000010000000000000003.gz" ]] || fail "a segment the base backup needs was removed"
[[ ! -e "$WORK/pgwal/000000010000000000000000.gz" ]] || fail "a segment older than the base backup stayed"

# 4. Nonsense settings are refused before anything is deleted.
if KEEP_DAYS=0 bash "$ROOT/infra/scripts/disk-cleanup.sh" >/dev/null 2>&1; then
  fail "KEEP_DAYS=0 was accepted"
fi

echo "disk-cleanup.test.sh: all passed"
