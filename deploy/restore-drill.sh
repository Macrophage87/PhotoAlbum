#!/usr/bin/env bash
# Rehearse bringing the album back, without touching it: load a database dump into a throwaway Postgres, then check
# the photographs against it — every original the database knows is there, at the size it was uploaded, and (for a
# sample, or all) with the same sha256 the album recorded when it came in. Nothing of the album is changed.
# docs/RESTORE-DRILL.md says when and how to run it.
#
#   deploy/restore-drill.sh DUMP.sql.gz MEDIA_DIR [last-success.json]
#
#   DUMP.sql.gz        a dump from deploy/update.sh, the nightly local dump, or the safety copy
#   MEDIA_DIR          the media root: what the album mounts at /data/photos (photos/<id>/original.*), e.g. the
#                      /restore/media that deploy/safety-copy-restore.sh downloads, or a live volume read-only
#   last-success.json  the safety copy's receipt; given, the file count is checked against it, and an original that
#                      the album had moved to S3 (storage Option 2) must be in MEDIA_DIR too
#
#   COMPARE_APP_DIR    a running instance's checkout (e.g. /cieply/sites/cieply.com/PhotoAlbum-live): its table counts
#                      are printed beside the restored ones
#   HASH_SAMPLE        how many originals to checksum (default 300; "all" for every one)
#   SCRATCH_DIR        where the throwaway database lives (default: a new folder under /var/tmp, removed afterwards)
#   PG_IMAGE           the Postgres image (default: the one docker-compose.yml pins)
#   DRILL_DB_USER      the role the dump was made by (default photoalbum)
#
# Exit 0 when everything checked out; 1 with the reasons listed when anything did not.
set -euo pipefail

DUMP="${1:?say which dump: $0 DUMP.sql.gz MEDIA_DIR [last-success.json]}"
MEDIA="${2:?say where the media root is: $0 DUMP.sql.gz MEDIA_DIR [last-success.json]}"
RECEIPT="${3:-}"
HERE=$(cd "$(dirname "$0")/.." && pwd)
PG_IMAGE="${PG_IMAGE:-$(sed -n 's/^ *image: *\(pgvector\/pgvector:[^ ]*\).*/\1/p' "$HERE/docker-compose.yml" | head -n 1)}"
PG_IMAGE="${PG_IMAGE:-pgvector/pgvector:pg16}"
DB_USER="${DRILL_DB_USER:-photoalbum}"
HASH_SAMPLE="${HASH_SAMPLE:-300}"
MEDIA=$(cd "$MEDIA" && pwd)
if [ ! -s "$DUMP" ]; then echo "!! $DUMP is missing or empty" >&2; exit 1; fi

FAILS=()
fail() { FAILS+=("$*"); echo "!! $*" >&2; }

MADE_SCRATCH=
if [ -z "${SCRATCH_DIR:-}" ]; then SCRATCH_DIR=$(mktemp -d /var/tmp/photoalbum-drill.XXXXXX); MADE_SCRATCH=1; fi
NAME="photoalbum-drill-$$"
LIST=$(mktemp)
cleanup() {
  rm -f "$LIST"
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  # The container's files are Postgres's, so they are removed from inside one.
  if [ -n "$MADE_SCRATCH" ]; then
    docker run --rm -v "$SCRATCH_DIR:/s" --entrypoint sh "$PG_IMAGE" -c 'rm -rf /s/* /s/.[!.]*' >/dev/null 2>&1 || true
    rmdir "$SCRATCH_DIR" 2>/dev/null || true
  fi
}
trap cleanup EXIT

echo "== $(date -Is) restore drill: $DUMP + $MEDIA (scratch database in $SCRATCH_DIR) =="
# No network at all: the drill database can reach nothing and nothing can reach it.
docker run -d --name "$NAME" --network none -e POSTGRES_USER="$DB_USER" -e POSTGRES_PASSWORD=drill -e POSTGRES_DB=photoalbum \
  -v "$SCRATCH_DIR:/var/lib/postgresql/data" "$PG_IMAGE" >/dev/null
for _ in $(seq 1 60); do
  if docker exec "$NAME" pg_isready -q -U "$DB_USER" -d photoalbum 2>/dev/null; then break; fi
  sleep 2
done
psql_drill() { docker exec -i "$NAME" psql -XAtq -v ON_ERROR_STOP=1 -U "$DB_USER" -d photoalbum "$@"; }

# 1. the dump loads, all of it, without a single error
START=$(date +%s)
if gzip -cd "$DUMP" | psql_drill >/dev/null; then
  echo "== the dump loaded in $(($(date +%s) - START)) s =="
else
  fail "the dump did not load cleanly (the first error is above)"
fi

# 2. what is in it, table by table, beside the running album's own counts when asked
COUNTS_SQL="SELECT format('SELECT %L, count(*) FROM public.%I', tablename, tablename) FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY tablename \gexec"
RESTORED=$(echo "$COUNTS_SQL" | psql_drill -F'|') || RESTORED=
if [ -z "$RESTORED" ]; then fail "no tables in the restored database"; fi
LIVE=
if [ -n "${COMPARE_APP_DIR:-}" ]; then
  LIVE=$(cd "$COMPARE_APP_DIR" && echo "$COUNTS_SQL" |
    docker compose exec -T db sh -c 'exec psql -XAtq -F"|" -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"') ||
    { fail "could not read the counts of $COMPARE_APP_DIR"; LIVE=; }
fi
printf '%-32s %12s %12s\n' table restored "${COMPARE_APP_DIR:+running}"
while IFS='|' read -r table n; do
  [ -n "$table" ] || continue
  live=$(echo "$LIVE" | awk -F'|' -v t="$table" '$1 == t {print $2}')
  printf '%-32s %12s %12s\n' "$table" "$n" "$live"
done <<< "$RESTORED"
if [ -n "$LIVE" ]; then
  while IFS='|' read -r table n; do
    [ -n "$table" ] || continue
    if ! echo "$RESTORED" | grep -q "^$table|"; then fail "table $table is in the running album but not in the dump"; fi
    if [ "$table" = Photo ] && [ "$n" -gt 0 ] && [ "$(echo "$RESTORED" | awk -F'|' '$1 == "Photo" {print $2}')" = 0 ]; then
      fail "the dump has no photos, the running album has $n"
    fi
  done <<< "$LIVE"
fi

# 3. the photographs: every original the database has, on the disk, at its size; a sample checksummed
HAS_COPY=$(psql_drill -c "SELECT to_regclass('\"OriginalCopy\"') IS NOT NULL" 2>/dev/null) || HAS_COPY=f
if [ "$HAS_COPY" = t ]; then OFFLOADED='(oc."photoId" IS NOT NULL)'; JOIN='LEFT JOIN "OriginalCopy" oc ON oc."photoId" = p.id'; else OFFLOADED='false'; JOIN=''; fi
psql_drill -F'|' -c "SELECT p.\"originalPath\", p.\"sizeBytes\", coalesce(p.\"contentHash\", ''), $OFFLOADED FROM \"Photo\" p $JOIN
  WHERE p.status = 'READY' AND p.kind <> 'EXTERNAL_VIDEO' AND p.\"originalPath\" NOT IN ('', 'pending')" > "$LIST" 2>/dev/null ||
  fail "could not list the originals from the restored database"
TOTAL=$(wc -l < "$LIST")
MISSING=0 OFFLOADED_AWAY=0 WRONG_SIZE=0 HASHED=0 WRONG_HASH=0
if [ "$HASH_SAMPLE" = all ]; then EVERY=1; else EVERY=$(( TOTAL / (HASH_SAMPLE > 0 ? HASH_SAMPLE : 1) )); [ "$EVERY" -ge 1 ] || EVERY=1; fi
i=0
while IFS='|' read -r rel size hash offloaded; do
  i=$((i + 1))
  f="$MEDIA/$rel"
  if [ ! -f "$f" ]; then
    if [ "$offloaded" = t ] && [ -z "$RECEIPT" ]; then OFFLOADED_AWAY=$((OFFLOADED_AWAY + 1)); continue; fi
    MISSING=$((MISSING + 1)); [ "$MISSING" -le 10 ] && echo "   missing: $rel" >&2
    continue
  fi
  if [ "$(stat -c %s "$f")" != "$size" ]; then
    WRONG_SIZE=$((WRONG_SIZE + 1)); [ "$WRONG_SIZE" -le 10 ] && echo "   wrong size: $rel" >&2
    continue
  fi
  if [ -n "$hash" ] && [ $((i % EVERY)) = 0 ] && { [ "$HASH_SAMPLE" = all ] || [ "$HASHED" -lt "$HASH_SAMPLE" ]; }; then
    HASHED=$((HASHED + 1))
    if [ "$(sha256sum "$f" | cut -d' ' -f1)" != "$hash" ]; then
      WRONG_HASH=$((WRONG_HASH + 1)); [ "$WRONG_HASH" -le 10 ] && echo "   checksum differs: $rel" >&2
    fi
  fi
done < "$LIST"
echo "== originals: $TOTAL in the database; missing $MISSING, wrong size $WRONG_SIZE, checksummed $HASHED, checksum differs $WRONG_HASH =="
if [ "$OFFLOADED_AWAY" -gt 0 ]; then echo "== $OFFLOADED_AWAY originals are in S3 (storage Option 2), not in $MEDIA: not checked here =="; fi
[ "$MISSING" = 0 ] || fail "$MISSING originals the database knows are not in $MEDIA"
[ "$WRONG_SIZE" = 0 ] || fail "$WRONG_SIZE originals have another size than when they were uploaded"
[ "$WRONG_HASH" = 0 ] || fail "$WRONG_HASH originals have another checksum than when they were uploaded"
[ "$TOTAL" -gt 0 ] || [ "${ALLOW_EMPTY:-}" = 1 ] || fail "the database lists no originals at all"

# 4. the install marker, without which the restored album will not clean anything up (DEPLOY.md §9)
[ -f "$MEDIA/.album-install-id" ] || fail "$MEDIA has no .album-install-id (copied without dot files?)"

# 5. the safety copy's own count of what it held
if [ -n "$RECEIPT" ]; then
  WANT=$(sed -n 's/.*"mediaFiles":\([0-9]*\).*/\1/p' "$RECEIPT")
  HAVE=$(find "$MEDIA" -type f | wc -l)
  echo "== files: $HAVE restored; the copy's receipt says the disk had ${WANT:-?} (plus any originals from S3) =="
  if [ -n "$WANT" ] && [ "$HAVE" -lt "$WANT" ]; then fail "only $HAVE files restored, the receipt says $WANT"; fi
fi

if [ "${#FAILS[@]}" = 0 ]; then
  echo "== $(date -Is) drill passed =="
else
  echo "== $(date -Is) drill FAILED: ${#FAILS[@]} problems ==" >&2
  printf '   - %s\n' "${FAILS[@]}" >&2
  exit 1
fi
