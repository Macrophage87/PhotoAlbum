#!/usr/bin/env bash
# Nightly safety copy of ONE Family Album instance to S3 Glacier Deep Archive (docs/SAFETY-COPY.md).
#
# Run it as root from cron on the album's server, for the live instance:
#
#   15 4 * * * root /cieply/sites/cieply.com/PhotoAlbum-live/deploy/safety-copy.sh >> /var/log/photoalbum-safety-copy.log 2>&1
#
# Settings come from the environment or from /etc/photoalbum-safety-copy.env (SAFETY_COPY_CONFIG to use another):
#
#   APP_DIR               the instance's checkout, the folder its stack was started from
#   SAFETY_COPY_BUCKET    the bucket infra/aws/safety-copy made (its BucketName output)
#   SAFETY_COPY_REGION    that bucket's region, which is NOT the server's region
#   SAFETY_COPY_PREFIX    folder for this instance in the bucket; default: the checkout's folder name
#   MEDIA_SOURCE          the media root on this host; default: whatever the running app mounts at /data/photos
#                         (the photos volume, or the drive docs/MOVE-MEDIA.md moved it to)
#   SAFETY_COPY_SHRINK_LIMIT  percent; if the media has fewer files than last night by more than this (and by more
#                         than 100 files), nothing is marked deleted in the copy and the run fails, so a wrong or
#                         unmounted drive is noticed rather than mirrored (default 10)
#   SAFETY_COPY_PING_URL  a dead-man's-switch check (healthchecks.io or similar), fetched after a run that went
#                         through, so a night that is missed or fails is emailed about. Expected: without it the copy is
#                         still made, but the run ends in failure, saying so. SAFETY_COPY_PING_URL=none opts out.
#                         With a healthchecks.io address the job also reports its start (/start) and failures (/fail),
#                         so a failure is told at once rather than when the night is overdue.
#   SAFETY_COPY_BUNDLE_RECIPIENTS  optional; a file of GPG public keys. When set, the server-only files (.env and the rest,
#                         deploy/server-bundle.sh) are encrypted to those keys and added to the copy too.
#
# With storage Option 2 (STORAGE_DRIVER=tiered, docs/ORIGINALS-ON-S3.md), older originals are no longer on the disk
# but in the originals bucket. The job then copies that bucket too, reading ORIGINALS_S3_BUCKET, ORIGINALS_S3_PREFIX
# and AWS_REGION from the instance's .env; set SAFETY_COPY_ORIGINALS=off to skip it (not recommended).
#
# What it does, in order:
#   1. dump the database (checked for pg_dump's closing line, as deploy/update.sh does) and upload it to
#      db/<prefix>/db-<date>.sql.gz, where the bucket retires old dumps on its own,
#   2. with Option 2, copy the originals bucket to <prefix>/originals/, S3 to S3 (nothing passes through the server),
#      under the guard against a sudden drop below. This goes FIRST: an original that has left the disk is only in
#      that bucket, so it must be in the copy before step 3 marks the disk's old copy of it deleted,
#   3. mirror the media root to <prefix>/media/ with `aws s3 sync`, straight into DEEP_ARCHIVE; only new and changed
#      files are sent. Files the album deleted get a delete marker, and the bucket keeps the old version (and its
#      lock) for as long as the stack says. If step 2 failed, nothing is marked deleted and the run fails,
#   3b. with SAFETY_COPY_BUNDLE_RECIPIENTS, the encrypted bundle of server-only files,
#   4. write <prefix>/last-success.json (in S3 Standard, so it reads at once), which says when and how much.
#
# The server's role can add files and delete markers but cannot remove a stored version or lift its lock, so a
# mistake here (or someone on the server) cannot destroy what is already in the copy.
#
# AWS credentials come from the EC2 instance's role through the instance metadata service; the AWS CLI runs in a
# pinned container on the host network, so nothing has to be installed on the server and IMDSv2's default hop
# limit of 1 is enough.
set -euo pipefail
# Where this script is, before the cd below: its helper (server-bundle.sh) is beside it.
SELF_DIR=$(dirname "$(readlink -f "$0")")

CONFIG="${SAFETY_COPY_CONFIG:-/etc/photoalbum-safety-copy.env}"
# shellcheck disable=SC1090 # a file of KEY=value lines the operator writes
if [ -f "$CONFIG" ]; then set -a; . "$CONFIG"; set +a; fi

: "${APP_DIR:?set APP_DIR, e.g. /cieply/sites/cieply.com/PhotoAlbum-live}"
: "${SAFETY_COPY_BUCKET:?set SAFETY_COPY_BUCKET, the BucketName output of infra/aws/safety-copy}"
: "${SAFETY_COPY_REGION:?set SAFETY_COPY_REGION, the region the bucket is in}"
PREFIX="${SAFETY_COPY_PREFIX:-$(basename "$APP_DIR")}"
SHRINK_LIMIT="${SAFETY_COPY_SHRINK_LIMIT:-10}"
STATE_DIR="${SAFETY_COPY_STATE_DIR:-/var/lib/photoalbum-safety-copy}/$PREFIX"
# Pinned: 2.23+ sends the checksum S3 Object Lock requires on every upload.
AWS_CLI_IMAGE="${AWS_CLI_IMAGE:-amazon/aws-cli:2.31.0}"
DEST="s3://$SAFETY_COPY_BUCKET/$PREFIX"

if [ "$(id -u)" != 0 ]; then echo "!! run as root (it reads the media volume and talks to docker)" >&2; exit 1; fi
# Keep the dump and the state readable by root only: the dump holds every member's address and every name.
umask 077
mkdir -p "$STATE_DIR"

# One run at a time: the first copy of a big library takes hours and must not be joined by the next night's.
exec 9>"$STATE_DIR/lock"
if ! flock -n 9; then echo "== $(date -Is) a safety copy of $PREFIX is still running; skipping =="; exit 0; fi

cd "$APP_DIR"
echo "== $(date -Is) safety copy of $APP_DIR to $DEST ($SAFETY_COPY_REGION) =="

# Tell the dead-man's switch. healthchecks.io takes /start and /fail beside the plain address; other services are
# only sent the plain one, after a run that went through.
PING_URL="${SAFETY_COPY_PING_URL:-}"
ping_hc() { # $1: "" for success, /start, or /fail
  case "$PING_URL" in
    '' | none) return 0 ;;
    *hc-ping.com/* | *healthchecks.io/*) curl -fsS -m 10 --retry 3 -o /dev/null "${PING_URL%/}$1" || true ;;
    *) if [ -z "$1" ]; then curl -fsS -m 10 --retry 3 -o /dev/null "$PING_URL" || true; fi ;;
  esac
}
# shellcheck disable=SC2329 # called by the trap
on_exit() { if [ "$1" != 0 ]; then ping_hc /fail; fi; }
trap 'on_exit $?' EXIT
ping_hc /start
if [ -z "$PING_URL" ]; then
  echo "!! SAFETY_COPY_PING_URL is not set, so nobody is told when this job stops working. The copy is made, but this" >&2
  echo "!! run will end as failed until it is set (docs/SAFETY-COPY.md, step 7), or set to none to opt out." >&2
fi

# The CLI in a throwaway container. Extra arguments before `--` are docker options (mounts).
aws_in() {
  local opts=()
  while [ "$1" != -- ]; do opts+=("$1"); shift; done
  shift
  docker run --rm --network host -e AWS_REGION="$SAFETY_COPY_REGION" -e AWS_DEFAULT_REGION="$SAFETY_COPY_REGION" \
    -e AWS_ENDPOINT_URL -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_SESSION_TOKEN "${opts[@]}" "$AWS_CLI_IMAGE" "$@"
}

# Where the media is. Asked of the running app, so a move to another drive (docs/MOVE-MEDIA.md) is followed.
if [ -z "${MEDIA_SOURCE:-}" ]; then
  APP_CID=$(docker compose ps -q app)
  if [ -z "$APP_CID" ]; then echo "!! the app is not running here and MEDIA_SOURCE is not set" >&2; exit 1; fi
  MEDIA_SOURCE=$(docker inspect "$APP_CID" --format '{{range .Mounts}}{{if eq .Destination "/data/photos"}}{{.Source}}{{end}}{{end}}')
fi
if [ ! -f "$MEDIA_SOURCE/.album-install-id" ]; then
  # An empty or unmounted folder must never be taken for an album that deleted everything.
  echo "!! $MEDIA_SOURCE has no .album-install-id — not the album's media root, or not mounted; nothing copied" >&2
  exit 1
fi

# 1. the database
STAMP=$(date +%F)
DUMP="$STATE_DIR/db-$STAMP.sql.gz"
PARTIAL="$DUMP.partial"
rm -f "$STATE_DIR"/db-*.sql.gz "$STATE_DIR"/db-*.partial
if ! docker compose exec -T db sh -c 'exec pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip > "$PARTIAL"; then
  rm -f "$PARTIAL"; echo "!! pg_dump failed; nothing copied" >&2; exit 1
fi
TRAILER=$(gzip -cd "$PARTIAL" | tail -n 20) || TRAILER=
case "$TRAILER" in
  *'PostgreSQL database dump complete'*) mv "$PARTIAL" "$DUMP" ;;
  *) rm -f "$PARTIAL"; echo "!! the database dump is empty or truncated; nothing copied" >&2; exit 1 ;;
esac
DB_KEY="db/$PREFIX/db-$STAMP.sql.gz"
aws_in -v "$STATE_DIR:/state:ro" -- s3 cp "/state/$(basename "$DUMP")" "s3://$SAFETY_COPY_BUCKET/$DB_KEY" \
  --storage-class DEEP_ARCHIVE --no-progress --only-show-errors
DB_BYTES=$(stat -c %s "$DUMP")
rm -f "$DUMP"
echo "== database: $DB_KEY ($DB_BYTES bytes) =="

# Mirror into the copy with --delete, unless what is there now is far smaller than last night (by more than the
# limit and more than 100 files): then copy without marking anything deleted, and fail the run at the end.
SHRANK=0
delete_unless_shrunk() { # $1: name, $2: count now; sets DELETE
  local last
  DELETE=()
  last=$(cat "$STATE_DIR/last-count-$1" 2>/dev/null || echo 0)
  if [ "$last" -gt 0 ] && [ $((last - $2)) -gt 100 ] && [ $(($2 * 100)) -lt $((last * (100 - SHRINK_LIMIT))) ]; then
    echo "!! $1 has $2 files, last night $last: more than $SHRINK_LIMIT% fewer. Copying what is there, marking" >&2
    echo "!! nothing deleted. If that many really went, run once with SAFETY_COPY_SHRINK_LIMIT=100." >&2
    SHRANK=1
  else
    DELETE=(--delete)
  fi
}
# Older copies of this script kept the media count under another name.
if [ -f "$STATE_DIR/last-file-count" ] && [ ! -f "$STATE_DIR/last-count-media" ]; then
  mv "$STATE_DIR/last-file-count" "$STATE_DIR/last-count-media"
fi

# 2. Option 2's originals bucket, when the instance uses it
env_value() { # the value of $1 in the instance's .env, without quotes
  sed -n "s/^$1=//p" .env 2>/dev/null | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}
ORIG_FILES=0
ORIG_BYTES=0
ORIGINALS_FAILED=0
BUNDLE_FAILED=0
copy_originals() { # returns non-zero when the originals are not all in the copy
  local bucket prefix region src summary
  bucket=$(env_value ORIGINALS_S3_BUCKET)
  prefix=$(env_value ORIGINALS_S3_PREFIX)
  region=$(env_value AWS_REGION)
  if [ -z "$bucket" ] || [ -z "$region" ]; then
    echo "!! STORAGE_DRIVER=tiered but ORIGINALS_S3_BUCKET or AWS_REGION is empty in $APP_DIR/.env; originals not copied" >&2
    return 1
  fi
  src="s3://$bucket/$prefix"
  # `s3 ls` exits 1 when nothing is there yet (a fresh bucket); any other failure shows in the sync below.
  summary=$(aws_in -- s3 ls "$src" --recursive --summarize --region "$region" | tail -n 2) || true
  ORIG_FILES=$(echo "$summary" | sed -n 's/.*Total Objects: *//p')
  ORIG_BYTES=$(echo "$summary" | sed -n 's/.*Total Size: *//p')
  ORIG_FILES=${ORIG_FILES:-0}
  ORIG_BYTES=${ORIG_BYTES:-0}
  delete_unless_shrunk originals "$ORIG_FILES"
  # S3 copies server side, from the server's region into the copy's. Glacier Instant Retrieval reads at once.
  # --copy-props metadata-directive: copy the content type and metadata but not the object's tags, which would need
  # s3:GetObjectTagging on every file over the 8 MB multipart size (every clip and scan) and is not needed here.
  aws_in -- s3 sync "$src" "$DEST/originals/" --source-region "$region" "${DELETE[@]}" \
    --copy-props metadata-directive --storage-class DEEP_ARCHIVE --no-progress --only-show-errors || return 1
  echo "== originals in $src: $ORIG_FILES files, $ORIG_BYTES bytes =="
}
if [ "$(env_value STORAGE_DRIVER)" = tiered ] && [ "${SAFETY_COPY_ORIGINALS:-on}" != off ]; then
  if ! copy_originals; then
    ORIGINALS_FAILED=1
    echo "!! the originals bucket was not fully copied. The media below is copied, but nothing is marked deleted in it" >&2
    echo "!! tonight, since a file missing from the disk may be an original that is only in that bucket." >&2
  fi
fi

# 3. the media. With Option 2 a file leaves the disk when its original goes to the bucket, so marking it deleted
# here is only safe once step 2 went through.
FILES=$(find "$MEDIA_SOURCE" -type f | wc -l)
BYTES=$(du -sb "$MEDIA_SOURCE" | cut -f1)
delete_unless_shrunk media "$FILES"
if [ "$ORIGINALS_FAILED" = 1 ]; then DELETE=(); fi
aws_in -v "$MEDIA_SOURCE:/media:ro" -- s3 sync /media "$DEST/media/" "${DELETE[@]}" \
  --storage-class DEEP_ARCHIVE --no-progress --only-show-errors
echo "== media: $FILES files, $BYTES bytes =="

# 3b. the server-only files (.env, its FORGET_KEY and the rest), encrypted so only the keys' holders can read them
if [ -n "${SAFETY_COPY_BUNDLE_RECIPIENTS:-}" ]; then
  BUNDLE="$STATE_DIR/server-bundle-$STAMP.tar.gz.gpg"
  if APP_DIR="$APP_DIR" bash "$SELF_DIR/server-bundle.sh" "$SAFETY_COPY_BUNDLE_RECIPIENTS" "$BUNDLE"; then
    aws_in -v "$STATE_DIR:/state:ro" -- s3 cp "/state/$(basename "$BUNDLE")" "$DEST/server-bundle/$(basename "$BUNDLE")" \
      --storage-class DEEP_ARCHIVE --no-progress --only-show-errors
    echo "== server files: $DEST/server-bundle/$(basename "$BUNDLE") =="
  else
    echo "!! the server-files bundle could not be made" >&2
    BUNDLE_FAILED=1
  fi
  rm -f "$BUNDLE"
fi

if [ "$SHRANK" = 1 ] || [ "$ORIGINALS_FAILED" = 1 ] || [ "$BUNDLE_FAILED" = 1 ]; then exit 1; fi
echo "$FILES" > "$STATE_DIR/last-count-media"
if [ "$ORIG_FILES" -gt 0 ]; then echo "$ORIG_FILES" > "$STATE_DIR/last-count-originals"; fi

# 4. the receipt
printf '{"finishedAt":"%s","mediaFiles":%s,"mediaBytes":%s,"originalsFiles":%s,"originalsBytes":%s,"database":"%s","databaseBytes":%s}\n' \
  "$(date -Is)" "$FILES" "$BYTES" "$ORIG_FILES" "$ORIG_BYTES" "$DB_KEY" "$DB_BYTES" > "$STATE_DIR/last-success.json"
# Kept in S3 Standard (a few bytes) so it can be read without waiting on Deep Archive.
aws_in -v "$STATE_DIR:/state:ro" -- s3 cp /state/last-success.json "$DEST/last-success.json" \
  --storage-class STANDARD --no-progress --only-show-errors
if [ -z "$PING_URL" ]; then
  echo "== $(date -Is) copied, but failing: set SAFETY_COPY_PING_URL (or =none) in $CONFIG ==" >&2
  exit 3
fi
ping_hc ""
echo "== $(date -Is) done =="
