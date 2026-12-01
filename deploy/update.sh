#!/usr/bin/env bash
# Update ONE Family Album instance to a commit of its branch. Idempotent; the deploy workflows run it over SSH once
# CI has passed, and you can run it by hand on the server:
#
#   APP_DIR=/cieply/sites/cieply.com/PhotoAlbum BRANCH=staging APP_PORT=3005 bash deploy/update.sh
#
# DEPLOY_SHA (set by the workflows) pins the exact commit CI tested; without
# it the script takes the tip of origin/<branch>.
#
# The album keeps serving the family until the new version has been built and its migrations have gone in, and if
# the new version does not come up healthy the one before is put back by itself. In order:
#
#   1. `git fetch` as the checkout's owner and pick the commit; a DEPLOY_SHA
#      no longer on the branch, or older than a deployed commit that still
#      is, is skipped, so CI runs finishing out of order never roll the
#      instance back (a rewound branch is followed back),
#      then re-run this script as that commit has it, so a change to it
#      takes effect in the same deploy,
#   2. refuse to start when the disk is nearly full (MIN_FREE_GB), before anything changes,
#   3. `git reset --hard <commit>` (the branch is the source of truth; .env
#      and the compose override are untracked and survive the reset),
#   3b. make FORGET_KEY in .env if it has none (printed loudly: back it up), unless the database already
#      keeps forgotten names under one: then stop, for the original to be put back,
#   4. build the new images as <project>-app:next (and -ml:next) while the running version keeps serving, and fetch
#      the database image the compose file names; a failed build or fetch puts the checkout back and changes nothing
#      else,
#   5. dump the database to $BACKUP_DIR (one folder per instance), now, just before anything touches the database,
#      so the restore point has every upload made during the build; a failed or truncated dump stops the deploy.
#      Only the newest KEEP_DUMPS dumps are kept,
#   6. apply the new migrations in a one-off container while the old version is still serving. A migration whose
#      file says `-- deploy: stop-the-old-version-first` (one the old code cannot run against) stops the old
#      version first. A failed migration stops the deploy with the old version still running (or started again),
#      and says how to clear it (docs/DEPLOY.md, "When a migration fails"),
#   7. keep what ran as <project>-app:previous, make the new build :current, and `docker compose up -d`
#      (in-flight photo processing gets 45 s to finish). If that fails, step 8 still runs,
#   8. wait for /api/health where the port is published. If it never answers, put :previous back as :current and
#      the checkout back at the commit before, start that, and fail the deploy,
#   9. prune dangling images, the old shared image names once nothing uses them, and day-old build cache, and ask the
#      public address for /api/health, from the outside.
#
# Runs as a user with sudo (the deploy login), as root, or through deploy/ssh-deploy-gate.sh.
# shellcheck disable=SC2016 # the single-quoted sh -c scripts expand in the container or root's shell, on purpose
set -euo pipefail

: "${APP_DIR:?set APP_DIR, e.g. /cieply/sites/cieply.com/PhotoAlbum}"
: "${BRANCH:?set BRANCH, e.g. staging}"
: "${APP_PORT:?set APP_PORT, the host port from .env, e.g. 3005}"
INSTANCE=$(basename "$APP_DIR")
# One folder per instance, so a dump of staging can never be taken for one of live. A copy of this script from
# before that handed over the old shared folder; that is moved down into the instance's own.
BACKUP_DIR="${BACKUP_DIR:-$(dirname "$APP_DIR")/backups/$INSTANCE}"
if [ "$BACKUP_DIR" = "$(dirname "$APP_DIR")/backups" ]; then BACKUP_DIR="$BACKUP_DIR/$INSTANCE"; fi
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-180}"
KEEP_DUMPS="${KEEP_DUMPS:-5}"
MIN_FREE_GB="${MIN_FREE_GB:-6}"
PUBLIC_URL="${PUBLIC_URL:-}"

as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }
OWNER=$(stat -c %U "$APP_DIR")
as_owner() { if [ "$(id -un)" = "$OWNER" ]; then "$@"; else sudo -Hu "$OWNER" "$@"; fi; }

cd "$APP_DIR"
echo "== $APP_DIR: updating to origin/$BRANCH =="

# 1. which commit
as_owner git fetch origin "$BRANCH"
TARGET=$(as_owner git rev-parse "origin/$BRANCH")
if [ -n "${DEPLOY_SHA:-}" ]; then
  # Force-pushed away (so not in the fetch either): a later push has its own CI run and deploy. Any other git
  # error still fails the deploy.
  ON_BRANCH=0
  if as_owner git cat-file -e "$DEPLOY_SHA^{commit}" 2>/dev/null; then
    as_owner git merge-base --is-ancestor "$DEPLOY_SHA" "origin/$BRANCH" || ON_BRANCH=$?
  else
    ON_BRANCH=1
  fi
  if [ "$ON_BRANCH" = 1 ]; then
    echo "== $DEPLOY_SHA is no longer on origin/$BRANCH — nothing to do =="
    exit 0
  elif [ "$ON_BRANCH" != 0 ]; then
    echo "!! could not check $DEPLOY_SHA against origin/$BRANCH" >&2
    exit 1
  fi
  CURRENT=$(as_owner git rev-parse HEAD)
  # Older than the deployed commit: skip, unless the branch was rewound past what is deployed.
  if [ "$CURRENT" != "$DEPLOY_SHA" ] &&
    as_owner git merge-base --is-ancestor "$CURRENT" "origin/$BRANCH" &&
    as_owner git merge-base --is-ancestor "$DEPLOY_SHA" "$CURRENT"; then
    echo "== $DEPLOY_SHA is older than the deployed $CURRENT — nothing to do =="
    exit 0
  fi
  TARGET=$DEPLOY_SHA
fi

# The rest of the deploy is the target commit's own update.sh, not whatever the checkout had before; the guard
# stops that copy from doing this again. A copy from before this hand-over (a rollback) would reset to the branch
# tip and skip the dump checks, so this one carries on instead.
if [ -z "${UPDATE_SH_REEXEC:-}" ]; then
  SCRIPT=$(as_owner git show "$TARGET:deploy/update.sh" 2>/dev/null) || SCRIPT=
  if [[ $SCRIPT != *UPDATE_SH_REEXEC* ]]; then
    echo "== $TARGET's update.sh predates the hand-over — carrying on with this one =="
  else
    exec env UPDATE_SH_REEXEC=1 APP_DIR="$APP_DIR" BRANCH="$BRANCH" APP_PORT="$APP_PORT" BACKUP_DIR="$BACKUP_DIR" \
      HEALTH_TIMEOUT="$HEALTH_TIMEOUT" KEEP_DUMPS="$KEEP_DUMPS" MIN_FREE_GB="$MIN_FREE_GB" PUBLIC_URL="$PUBLIC_URL" \
      DEPLOY_SHA="$TARGET" bash -c "$SCRIPT" update.sh
  fi
fi
PREVIOUS_COMMIT=$(as_owner git rev-parse HEAD)

# 2. room on the disk, checked before anything changes. A deploy builds images (several GB of cache), writes a
# database dump, and some migrations rewrite a whole table; on 2026-09-19 a full disk took Postgres down.
free_gb() { as_root df -Pk "$1" 2>/dev/null | awk 'NR==2 {print int($4 / 1048576)}'; }
DOCKER_ROOT=$(as_root docker info --format '{{.DockerRootDir}}' 2>/dev/null) || DOCKER_ROOT=/var/lib/docker
as_root mkdir -p "$BACKUP_DIR"
for place in "$DOCKER_ROOT" "$BACKUP_DIR"; do
  FREE=$(free_gb "$place") || FREE=
  if [ -n "$FREE" ] && [ "$FREE" -lt "$MIN_FREE_GB" ]; then
    echo "!! only ${FREE} GB free on the disk holding $place (a deploy needs at least ${MIN_FREE_GB} GB)." >&2
    echo "!! Not deploying; nothing was changed and the album keeps running. Make room first (docs/DEPLOY.md," >&2
    echo "!! 'Disk is filling up'), then re-run this deploy." >&2
    exit 1
  fi
done

# 3. code
as_owner git reset --hard "$TARGET"
echo "== at $(as_owner git rev-parse --short HEAD) =="

# 3b. FORGET_KEY: the secret forgotten people's names are hashed under (docs/DEPLOY.md). Made once if .env has none.
# It is not in the database dumps above, so it has to be backed up with .env; lost or changed, names forgotten under
# it are no longer recognized, and forgetting and the AI helper pause until it is put back. `export FORGET_KEY=…`
# counts (compose reads it), and so does a key kept in the override file instead.
KEY_LINE='^[[:space:]]*(export[[:space:]]+)?FORGET_KEY='
NEED_KEY=
if as_root test -f .env && ! as_root grep -qE "${KEY_LINE}[^[:space:]]" .env; then
  if as_root grep -qs FORGET_KEY docker-compose.override.yml; then
    echo "!! .env has no FORGET_KEY, but docker-compose.override.yml names it: making none (make sure it holds the key)." >&2
  else
    NEED_KEY=1
  fi
fi
# Stopping here leaves the checkout at the new commit, but nothing is rebuilt, so the album keeps running as it was.
not_deployed() {
  echo "!! Not deployed: the checkout is at $(as_owner git rev-parse --short HEAD), but nothing was rebuilt and the album" >&2
  echo "!! keeps running its previous build. Once .env has the key, re-run this deploy (its deploy job in the CI run," >&2
  echo "!! or this script with the same variables)." >&2
  exit 1
}
if [ -n "$NEED_KEY" ]; then
  # A database that already keeps names under a key needs that key put back, never a new one. Ask it (step 4 starts
  # it anyway); to_jsonb, so a database from before the forget key, without those columns, reads as having none.
  KEPT=$(as_root docker compose up -d --wait db >/dev/null 2>&1 &&
    as_root docker compose exec -T db sh -c 'exec psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT to_regclass('"AppSetting"') IS NOT NULL AS has_setting, to_regclass('"ForgottenName"') IS NOT NULL AS has_names \gset
\if :has_setting
SELECT count(*) AS fingerprints FROM "AppSetting" s WHERE to_jsonb(s)->>'forgetKeyFingerprint' LIKE '1:%' \gset
\else
\set fingerprints 0
\endif
\if :has_names
SELECT count(*) AS v1_names FROM "ForgottenName" n WHERE (to_jsonb(n)->>'keyVersion')::int = 1 \gset
\else
\set v1_names 0
\endif
SELECT CASE WHEN :fingerprints + :v1_names > 0 THEN 'kept' ELSE 'none' END;
SQL
  ) || KEPT=
  case "$KEPT" in
    none) ;;
    kept)
      echo "!! $APP_DIR/.env has no FORGET_KEY, but its database already keeps forgotten names under one. Not making a" >&2
      echo "!! new key: put the original FORGET_KEY back in .env from its backup. Under any other key those names are" >&2
      echo "!! not recognized, and forgetting and the AI helper stay paused." >&2
      not_deployed
      ;;
    *)
      echo "!! $APP_DIR/.env has no FORGET_KEY, and the database could not be asked whether it keeps names under one." >&2
      echo "!! Not making a key blind: put the original back from its backup (or, if this album never had one, add" >&2
      echo "!! FORGET_KEY= with the output of openssl rand -base64 32)." >&2
      not_deployed
      ;;
  esac
  KEY=$(openssl rand -base64 32)
  # Handed over on stdin (printf is a bash builtin), never as an argument, so it shows in neither ps nor sudo's log.
  # Written in place (not replaced), so .env keeps its owner and mode.
  printf 'FORGET_KEY=%s\n' "$KEY" |
    as_root sh -c 'tmp=$(mktemp) && grep -vE "^[[:space:]]*(export[[:space:]]+)?FORGET_KEY=" .env > "$tmp"; cat >> "$tmp" && cat "$tmp" > .env && rm -f "$tmp"'
  unset KEY
  echo "!! made a new FORGET_KEY in $APP_DIR/.env. Back it up now, somewhere other than $BACKUP_DIR (the database dumps do not contain it)." >&2
fi
# The name Compose gives this instance (the folder's, lower case): its images are <project>-app and <project>-ml.
PROJECT=$(as_root docker compose config 2>/dev/null | sed -n 's/^name: *//p') || PROJECT=
if [ -z "$PROJECT" ]; then
  as_owner git reset -q --hard "$PREVIOUS_COMMIT"
  echo "!! docker compose could not read this instance's compose file (an older Docker Compose, before 2.20, does not" >&2
  echo "!! name images per instance). Not deployed; the album keeps running. 'docker compose config' says why." >&2
  exit 1
fi
image_of() { echo "$PROJECT-$1:$2"; }
have_image() { as_root docker image inspect "$1" >/dev/null 2>&1; }
# The services that are built here: app (the worker runs the same image) and, with the ml profile, ml.
BUILT=(app)
if grep -qx ml <<< "$(as_root docker compose config --services 2>/dev/null)"; then BUILT+=(ml); fi

# Puts the checkout back where it was, for a deploy that stops before anything ran. A commit from before images were
# named per instance would name the shared one again, so its compose file is not put back.
checkout_back() {
  as_owner git reset -q --hard "$PREVIOUS_COMMIT"
  if ! as_owner grep -q APP_IMAGE_TAG docker-compose.yml; then
    as_owner git checkout -q "$TARGET" -- docker-compose.yml
  fi
}

# 4. build, while the running version keeps serving
echo "== building $(image_of app next) =="
if ! as_root env APP_IMAGE_TAG=next GIT_SHA="$TARGET" docker compose build "${BUILT[@]}"; then
  checkout_back
  echo "!! the build failed. Not deployed: the album keeps running $(as_owner git rev-parse --short "$PREVIOUS_COMMIT") as before." >&2
  exit 1
fi
# The database image is pinned in the compose file and changes with it. Fetched now, so a registry that cannot be
# reached stops the deploy here, before the dump, the migrations or the swap, rather than halfway through the swap.
if ! as_root docker compose pull -q db; then
  checkout_back
  echo "!! could not fetch the database image the new version names (Docker Hub unreachable?). Not deployed: the" >&2
  echo "!! album keeps running $(as_owner git rev-parse --short "$PREVIOUS_COMMIT") as before. Re-run this deploy later." >&2
  exit 1
fi

RUNNING=
DUMP="(none: the album was not running)"
# Read whole before grep looks at it: under pipefail, grep -q leaving early can fail the pipeline it ends.
if grep -qx db <<< "$(as_root docker compose ps --status running --services 2>/dev/null)"; then RUNNING=1; fi

# 5. restore point, taken now so it holds everything up to the moment the database changes
if [ -n "$RUNNING" ]; then
  # Every member's email and every name in the album: readable by root only, including dumps from before that rule.
  as_root find "$BACKUP_DIR" -maxdepth 1 -name 'db-pre-deploy-*.sql.gz' -perm /077 -exec chmod 600 {} +
  # Named for the instance and to the second, so a quick redeploy never writes over the restore point of the one
  # before, and a dump is never mistaken for the other instance's.
  DUMP="$BACKUP_DIR/db-pre-deploy-$INSTANCE-$(date +%F-%H%M%S).sql.gz"
  # Written under a temporary name and renamed once checked, so a failed dump never sits there looking like a backup.
  PARTIAL="$DUMP.partial"
  # The container's own POSTGRES_USER/POSTGRES_DB, so a role or database renamed in .env is dumped too. pipefail
  # (set above) makes a failing pg_dump fail the pipeline instead of leaving gzip's empty file as "the backup".
  if ! as_root docker compose exec -T db sh -c 'exec pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip | as_root sh -c 'umask 077 && exec cat > "$1"' sh "$PARTIAL"; then
    as_root rm -f "$PARTIAL"
    checkout_back
    echo "!! pg_dump failed — not deploying without a restore point. The album keeps running as before." >&2
    exit 1
  fi
  # pg_dump writes this trailer last, so its presence means the dump ran to the end.
  TRAILER=$(as_root gzip -cd "$PARTIAL" | tail -n 20) || TRAILER=
  case "$TRAILER" in
    *'PostgreSQL database dump complete'*) ;;
    *)
      as_root rm -f "$PARTIAL"
      checkout_back
      echo "!! the database dump is empty or truncated — not deploying without a restore point. The album keeps running as before." >&2
      exit 1
      ;;
  esac
  as_root mv "$PARTIAL" "$DUMP"
  echo "== database dumped to $DUMP ($(as_root du -h "$DUMP" | cut -f1)) =="
  # Keep the newest few; every dump is a whole copy of the database on the same disk.
  as_root find "$BACKUP_DIR" -maxdepth 1 -name 'db-pre-deploy-*.sql.gz' -printf '%f\n' | sort -r | tail -n +"$((KEEP_DUMPS + 1))" |
    while read -r old; do as_root rm -f "$BACKUP_DIR/$old" && echo "== removed an old dump: $old =="; done
fi

# What runs now, kept as :previous to roll back to. Asked of the running container, so the first deploy after
# images were named per instance keeps the image the album really runs, whatever it was called.
for svc in "${BUILT[@]}"; do
  CID=$(as_root docker compose ps -q "$svc" 2>/dev/null | head -n 1) || CID=
  if [ -n "$CID" ]; then
    as_root docker tag "$(as_root docker inspect --format '{{.Image}}' "$CID")" "$(image_of "$svc" previous)"
  elif have_image "$(image_of "$svc" current)"; then
    as_root docker tag "$(image_of "$svc" current)" "$(image_of "$svc" previous)"
  fi
done

# 6. migrations, in a one-off container of the new image, with the old version still serving where that is safe
if [ -n "$RUNNING" ]; then
  STOP_FIRST=
  NEW_MIGRATIONS=$(as_owner git diff --name-only --diff-filter=A "$PREVIOUS_COMMIT" "$TARGET" -- 'prisma/migrations/*/migration.sql' 2>/dev/null) || NEW_MIGRATIONS=
  for m in $NEW_MIGRATIONS; do
    if grep -q -- '-- deploy: stop-the-old-version-first' "$m"; then STOP_FIRST=1; echo "== $m needs the old version stopped first =="; fi
  done
  if [ -n "$STOP_FIRST" ]; then
    as_root docker compose stop app
    if grep -qx worker <<< "$(as_root docker compose config --services 2>/dev/null)"; then as_root docker compose stop worker; fi
  fi
  echo "== applying database migrations =="
  if ! as_root env APP_IMAGE_TAG=next docker compose run --rm --no-deps -T --entrypoint ./node_modules/.bin/prisma app migrate deploy; then
    checkout_back
    if [ -n "$STOP_FIRST" ]; then
      # The first deploy after images were named per instance has no :current yet: start what was running.
      for svc in "${BUILT[@]}"; do
        if ! have_image "$(image_of "$svc" current)" && have_image "$(image_of "$svc" previous)"; then
          as_root docker tag "$(image_of "$svc" previous)" "$(image_of "$svc" current)"
        fi
      done
      as_root docker compose up -d --no-build || echo "!! could not start the old version again: docker compose ps, then docker compose up -d" >&2
    fi
    echo "!! A database migration failed. Not deployed: the album is running $(as_owner git rev-parse --short "$PREVIOUS_COMMIT"), as before." >&2
    echo "!! Prisma now records that migration as failed, and refuses every later deploy until it is cleared:" >&2
    echo "!! docs/DEPLOY.md, 'When a migration fails' (prisma migrate resolve). The restore point is $DUMP." >&2
    exit 1
  fi
fi

# 7. swap
for svc in "${BUILT[@]}"; do as_root docker tag "$(image_of "$svc" next)" "$(image_of "$svc" current)"; done
# A failure here (a container that will not start, a port taken, the database not turning healthy) must not end the
# script: the containers may be half replaced, and only step 8 puts the version before back.
if ! as_root docker compose up -d --no-build; then
  echo "!! 'docker compose up' failed (its message is above). Waiting to see whether the new version answers anyway;" >&2
  echo "!! if it does not, the version before is put back." >&2
fi

# 8. health, where the app's port is really published: APP_BIND may be a LAN address rather than loopback.
health_addr() {
  local addr
  addr=$(as_root docker compose port app 3000 2>/dev/null | head -n 1) || addr=
  case "$addr" in
    '' | *' '*) addr="127.0.0.1:$APP_PORT" ;;
    0.0.0.0:*) addr="127.0.0.1:${addr##*:}" ;;
    '[::]:'* | ':::'*) addr="[::1]:${addr##*:}" ;;
  esac
  echo "$addr"
}
wait_healthy() {
  local i addr
  for ((i = 0; i < HEALTH_TIMEOUT; i += 5)); do
    addr=$(health_addr)
    if curl -gfs -m 5 "http://$addr/api/health" >/dev/null 2>&1; then echo "$addr"; return 0; fi
    sleep 5
  done
  return 1
}

if ! ADDR=$(wait_healthy); then
  echo "!! the new version did not report healthy within ${HEALTH_TIMEOUT}s. Its last log lines:" >&2
  as_root docker compose logs --no-log-prefix --tail 40 app >&2 || true
  if have_image "$(image_of app previous)"; then
    echo "!! rolling back to $(as_owner git rev-parse --short "$PREVIOUS_COMMIT")" >&2
    for svc in "${BUILT[@]}"; do
      if have_image "$(image_of "$svc" previous)"; then as_root docker tag "$(image_of "$svc" previous)" "$(image_of "$svc" current)"; fi
    done
    checkout_back
    as_root docker compose up -d --no-build || true
    if ADDR=$(wait_healthy); then
      echo "!! Rolled back: the album is running $(as_owner git rev-parse --short "$PREVIOUS_COMMIT") again and answers at $ADDR." >&2
      echo "!! Migrations the new version applied stay applied; the old version normally runs on them (each migration" >&2
      echo "!! is meant to be backward compatible). If it does not, restore $DUMP: docs/DEPLOY.md, 'Rolling back'." >&2
    else
      echo "!! The rollback did not come up healthy either. The album is DOWN. docs/DEPLOY.md, 'Rolling back'." >&2
    fi
  else
    echo "!! No previous image to roll back to (a first start). The album is DOWN: docker compose logs app" >&2
  fi
  exit 1
fi

# 9. tidy up and look from outside
for svc in "${BUILT[@]}"; do as_root docker image rm "$(image_of "$svc" next)" >/dev/null 2>&1 || true; done
# The names every instance's images had before they were named per instance. `image prune` never removes a named
# image, so they would hold several GB for ever. Without -f Docker refuses while any container, running or stopped,
# of any instance still uses one, so the instance that has not deployed this version yet keeps its own.
for old in photoalbum:local photoalbum-ml:local; do
  if have_image "$old" && as_root docker image rm "$old" >/dev/null 2>&1; then echo "== removed the old image name $old =="; fi
done
as_root docker image prune -f >/dev/null
# Build cache is never reclaimed by `image prune`; every deploy adds a few GB, and on 2026-09-19 forty GB of
# it filled the data disk and took Postgres down. Keep only what the last day of builds can reuse.
as_root docker builder prune -a -f --filter until=24h >/dev/null
echo "== healthy at $ADDR at $(date -Is) =="

# The address the family uses, through nginx and its certificate: what the server answers to itself above says
# nothing about those. A failure here is reported, not rolled back (the new version is healthy; the proxy is not).
if [ -z "$PUBLIC_URL" ]; then
  PUBLIC_URL=$(as_root sed -n 's/^[[:space:]]*APP_URL=//p' .env 2>/dev/null | tail -n 1 | tr -d "\"'") || PUBLIC_URL=
fi
case "$PUBLIC_URL" in
  https://*)
    if curl -fsS -m 20 -o /dev/null "${PUBLIC_URL%/}/api/health"; then
      echo "== $PUBLIC_URL answers =="
    else
      echo "!! the new version is healthy on this server, but $PUBLIC_URL/api/health does not answer: check nginx and" >&2
      echo "!! its certificate (docs/DEPLOY.md, Troubleshooting)." >&2
      exit 1
    fi
    ;;
  *) echo "== no https APP_URL in .env, so the public address was not checked ==" ;;
esac
