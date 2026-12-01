#!/usr/bin/env bash
# Runs deploy/update.sh against a pretend server: a real git checkout of a throwaway repository, with `docker`, `curl`
# and `sudo` replaced by stand-ins that keep their state in files. Checks the paths that matter when something goes
# wrong: a failed build, a database image that cannot be fetched, a failed migration, a swap that fails part-way and a
# new version that never gets healthy (both rolled back), and a good deploy.
#
#   bash deploy/tests/update-sh.test.sh
#
# Needs git and bash only; nothing real is started. CI runs it (ci.yml, "deploy scripts and compose file").
set -euo pipefail

REPO_ROOT=$(cd "$(dirname "$0")/../.." && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
PASSED=0
FAILED=0

# The stand-ins. State: $FAKE/tags (name=id), $FAKE/running (the image the app runs), $FAKE/calls (every call).
FAKE="$WORK/fake"
mkdir -p "$FAKE/bin"
cat > "$FAKE/bin/docker" <<'EOF'
#!/usr/bin/env bash
echo "docker $*" >> "$FAKE/calls"
tag_of() { sed -n "s|^$1=||p" "$FAKE/tags" | tail -n 1; }
set_tag() { grep -v "^$1=" "$FAKE/tags" > "$FAKE/tags.new" || true; echo "$1=$2" >> "$FAKE/tags.new"; mv "$FAKE/tags.new" "$FAKE/tags"; }
if [ "$1" = compose ]; then
  shift
  case "$1" in
    config)
      if [ "${2:-}" = --services ]; then printf 'db\napp\n'; else printf 'name: photoalbum-live\nservices:\n'; fi ;;
    build)
      [ "${FAKE_BUILD_RC:-0}" = 0 ] || exit "$FAKE_BUILD_RC"
      set_tag "photoalbum-live-app:${APP_IMAGE_TAG:-current}" sha256:new ;;
    ps)
      case "$*" in
        *--services*) printf 'db\napp\n' ;;
        *-q*app*) echo cid-app ;;
      esac ;;
    exec)
      case "$*" in *pg_dump*) printf 'CREATE TABLE x();\n-- PostgreSQL database dump complete\n' ;; esac ;;
    run)
      [ "${FAKE_MIGRATE_RC:-0}" = 0 ] || exit "$FAKE_MIGRATE_RC"
      echo "migrated with $(tag_of "photoalbum-live-app:${APP_IMAGE_TAG:-current}")" >> "$FAKE/migrations" ;;
    pull)
      [ "${FAKE_PULL_RC:-0}" = 0 ] || exit "$FAKE_PULL_RC" ;;
    up)
      # A swap that fails part-way: the old containers are gone and the new ones never started.
      if [ "${FAKE_UP_FAILS_NEW:-}" = 1 ] && [ "$(tag_of photoalbum-live-app:current)" = sha256:new ]; then : > "$FAKE/running"; exit 1; fi
      tag_of photoalbum-live-app:current > "$FAKE/running" ;;
    port) echo "127.0.0.1:3004" ;;
    stop) echo stopped >> "$FAKE/stops" ;;
    logs) echo "pretend log line" ;;
  esac
  exit 0
fi
case "$1" in
  info) echo "$FAKE" ;;
  inspect) echo sha256:old ;;
  tag) set_tag "$3" "$(tag_of "$2" || true)"; [ -n "$(tag_of "$3")" ] || set_tag "$3" "$2" ;;
  image)
    case "$2" in
      inspect) [ -n "$(tag_of "$3")" ] ;;
      rm) grep -v "^$3=" "$FAKE/tags" > "$FAKE/tags.new" || true; mv "$FAKE/tags.new" "$FAKE/tags" ;;
    esac ;;
esac
exit 0
EOF
cat > "$FAKE/bin/curl" <<'EOF'
#!/usr/bin/env bash
# Healthy unless nothing runs, or the app runs the new image and the test says the new image is broken.
[ -s "$FAKE/running" ] || exit 7
if [ "$(cat "$FAKE/running" 2>/dev/null)" = sha256:new ] && [ "${FAKE_NEW_BROKEN:-}" = 1 ]; then exit 7; fi
exit 0
EOF
printf '#!/usr/bin/env bash\nexec "$@"\n' > "$FAKE/bin/sudo"
printf '#!/usr/bin/env bash\nexit 0\n' > "$FAKE/bin/sleep"
chmod +x "$FAKE/bin/"*

# A repository with two commits: the one deployed now, and the one to deploy (with this checkout's update.sh).
git init -q --bare "$WORK/origin.git"
git clone -q "$WORK/origin.git" "$WORK/src" 2>/dev/null
(
  cd "$WORK/src"
  git config user.email t@example.com && git config user.name test
  git checkout -q -b main
  mkdir -p deploy prisma/migrations/1_first
  cp "$REPO_ROOT/deploy/update.sh" deploy/update.sh
  cp "$REPO_ROOT/docker-compose.yml" docker-compose.yml
  echo 'CREATE TABLE a();' > prisma/migrations/1_first/migration.sql
  git add -A && git commit -qm old && git push -q origin main
  mkdir -p prisma/migrations/2_second
  echo 'ALTER TABLE a ADD b int;' > prisma/migrations/2_second/migration.sql
  git add -A && git commit -qm new && git push -q origin main
)
OLD=$(git -C "$WORK/src" rev-parse HEAD~1)
NEW=$(git -C "$WORK/src" rev-parse HEAD)

run_case() { # $1: name; the rest: env for the deploy. Sets OUT and RC.
  local name=$1
  shift
  rm -rf "$WORK/sites" "$FAKE/tags" "$FAKE/running" "$FAKE/calls" "$FAKE/migrations" "$FAKE/stops"
  mkdir -p "$WORK/sites"
  git clone -q "$WORK/origin.git" "$WORK/sites/PhotoAlbum-live"
  git -C "$WORK/sites/PhotoAlbum-live" reset -q --hard "$OLD"
  printf 'APP_URL=http://localhost:3004\nFORGET_KEY=abc\n' > "$WORK/sites/PhotoAlbum-live/.env"
  printf 'photoalbum-live-app:current=sha256:old\nphotoalbum:local=sha256:old\n' > "$FAKE/tags"
  echo sha256:old > "$FAKE/running"
  CASE=$name
  set +e
  OUT=$(env PATH="$FAKE/bin:$PATH" FAKE="$FAKE" APP_DIR="$WORK/sites/PhotoAlbum-live" BRANCH=main APP_PORT=3004 \
    DEPLOY_SHA="$NEW" HEALTH_TIMEOUT=10 MIN_FREE_GB=0 UPDATE_SH_REEXEC=1 "$@" bash "$REPO_ROOT/deploy/update.sh" 2>&1)
  RC=$?
  set -e
}
check() { # $1: description, then a command that must succeed
  local what=$1
  shift
  if "$@"; then PASSED=$((PASSED + 1)); else FAILED=$((FAILED + 1)); echo "FAIL [$CASE] $what"; echo "$OUT" | sed 's/^/    /'; fi
}
head_is() { [ "$(git -C "$WORK/sites/PhotoAlbum-live" rev-parse HEAD)" = "$1" ]; }
running_is() { [ "$(cat "$FAKE/running")" = "$1" ]; }
dumps() { find "$WORK/sites/backups/PhotoAlbum-live" -name 'db-pre-deploy-PhotoAlbum-live-*.sql.gz' 2>/dev/null | wc -l; }

run_case "good deploy"
check "succeeds" [ "$RC" = 0 ]
check "runs the new image" running_is sha256:new
check "checkout at the new commit" head_is "$NEW"
check "one dump, in the instance's own folder" [ "$(dumps)" = 1 ]
check "migrated with the new image before the swap" grep -q 'migrated with sha256:new' "$FAKE/migrations"
check "old version not stopped for a compatible migration" [ ! -f "$FAKE/stops" ]
check "keeps the old image as previous" grep -q '^photoalbum-live-app:previous=sha256:old$' "$FAKE/tags"
check "removes the old shared image name once unused" bash -c "! grep -q '^photoalbum:local=' '$FAKE/tags'"
check "the dump comes after the build" awk '/compose build/ {b = NR} /pg_dump/ {d = NR} END {exit !(b && d && b < d)}' "$FAKE/calls"
check "the database image is fetched before the dump" awk '/compose pull/ {p = NR} /pg_dump/ {d = NR} END {exit !(p && d && p < d)}' "$FAKE/calls"

run_case "build fails" FAKE_BUILD_RC=1
check "fails" [ "$RC" != 0 ]
check "old version still running" running_is sha256:old
check "checkout back at the old commit" head_is "$OLD"
check "no dump taken" [ "$(dumps)" = 0 ]

run_case "migration fails" FAKE_MIGRATE_RC=1
check "fails" [ "$RC" != 0 ]
check "old version still running" running_is sha256:old
check "checkout back at the old commit" head_is "$OLD"
check "says how to clear it" grep -q 'migrate resolve' <<< "$OUT"
check "never swapped" bash -c "! grep -q 'compose up' '$FAKE/calls'"

run_case "database image cannot be fetched" FAKE_PULL_RC=1
check "fails" [ "$RC" != 0 ]
check "old version still running" running_is sha256:old
check "checkout back at the old commit" head_is "$OLD"
check "no dump taken" [ "$(dumps)" = 0 ]
check "never migrated" [ ! -f "$FAKE/migrations" ]
check "never swapped" bash -c "! grep -q 'compose up' '$FAKE/calls'"
check "says why" grep -q 'could not fetch the database image' <<< "$OUT"

run_case "the swap itself fails" FAKE_UP_FAILS_NEW=1
check "fails" [ "$RC" != 0 ]
check "says the swap failed" grep -q "'docker compose up' failed" <<< "$OUT"
check "rolled back to the old image" running_is sha256:old
check "checkout back at the old commit" head_is "$OLD"
check "says it rolled back" grep -q 'Rolled back' <<< "$OUT"

run_case "new version never healthy" FAKE_NEW_BROKEN=1
check "fails" [ "$RC" != 0 ]
check "rolled back to the old image" running_is sha256:old
check "checkout back at the old commit" head_is "$OLD"
check "says it rolled back" grep -q 'Rolled back' <<< "$OUT"

# A migration marked as one the old code cannot run against stops the old version first.
(
  cd "$WORK/src"
  printf -- '-- deploy: stop-the-old-version-first\nALTER TABLE a DROP b;\n' > prisma/migrations/2_second/migration.sql
  git commit -qam "new, breaking" && git push -q origin main
)
NEW=$(git -C "$WORK/src" rev-parse HEAD)
run_case "breaking migration"
check "succeeds" [ "$RC" = 0 ]
check "stopped the old version before migrating" [ -f "$FAKE/stops" ]

# Old dumps beyond KEEP_DUMPS go.
run_case "pruning" KEEP_DUMPS=2
mkdir -p "$WORK/sites/backups/PhotoAlbum-live"
for d in 2026-01-01 2026-01-02 2026-01-03; do : > "$WORK/sites/backups/PhotoAlbum-live/db-pre-deploy-PhotoAlbum-live-$d-000000.sql.gz"; done
run_case_keep() {
  CASE="pruning"
  set +e
  OUT=$(env PATH="$FAKE/bin:$PATH" FAKE="$FAKE" APP_DIR="$WORK/sites/PhotoAlbum-live" BRANCH=main APP_PORT=3004 \
    DEPLOY_SHA="$NEW" HEALTH_TIMEOUT=10 MIN_FREE_GB=0 UPDATE_SH_REEXEC=1 KEEP_DUMPS=2 bash "$REPO_ROOT/deploy/update.sh" 2>&1)
  RC=$?
  set -e
}
git -C "$WORK/sites/PhotoAlbum-live" reset -q --hard "$OLD"
run_case_keep
check "keeps only the newest two" [ "$(dumps)" = 2 ]
check "the newest is today's" bash -c "ls '$WORK/sites/backups/PhotoAlbum-live' | sort | tail -n 1 | grep -q \"$(date +%F)\""

echo "update.sh: $PASSED passed, $FAILED failed"
[ "$FAILED" = 0 ]
