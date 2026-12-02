#!/usr/bin/env bash
# A small health round for ONE Family Album instance, run every 15 minutes by a systemd timer or cron on its server
# (docs/MONITORING.md). Each line says OK, WARN or FAIL; any FAIL makes the run fail, and with CHECK_PING_URL set
# (a healthchecks.io check, free) the admin is emailed: at once on a failure, and when the checks stop arriving.
#
#   sudo /cieply/sites/cieply.com/PhotoAlbum-live/deploy/album-check.sh
#
# What it looks at:
#   site        the public address answers /api/health (through nginx and its certificate)
#   ready       /api/health?ready=1: the background worker has finished a job lately, the job queue, free space where
#               the photos are (the album's own readiness answer; skipped on a version without it)
#   containers  the instance's containers are running, and none is unhealthy
#   certificate days until the public address's certificate runs out (WARN under CERT_WARN_DAYS, FAIL under 7)
#   safety copy hours since the nightly copy last went through, and whether it tells anyone when it stops
#   disk        free space on the disks holding Docker, the photos and the deploy dumps
#   mail        the album's mail server accepts its login (nothing is sent)
#
# Settings come from the environment or /etc/photoalbum-check.env (CHECK_CONFIG to use another):
#   APP_DIR                the instance's checkout (required)
#   PUBLIC_URL             default: APP_URL from the instance's .env
#   CHECK_PING_URL         healthchecks.io address; /fail is added on a failure, with the report as the body
#   CERT_WARN_DAYS         default 14
#   SAFETY_COPY_MAX_HOURS  default 30; SAFETY_COPY_CHECK=off for an instance without one (staging)
#   DISK_MIN_GB            default 5, and DISK_MIN_PERCENT default 10: below either is a FAIL
#   MAIL_CHECK=off         to skip the mail login check
set -uo pipefail

CONFIG="${CHECK_CONFIG:-/etc/photoalbum-check.env}"
# shellcheck disable=SC1090 # a file of KEY=value lines the operator writes
if [ -f "$CONFIG" ]; then set -a; . "$CONFIG"; set +a; fi
: "${APP_DIR:?set APP_DIR, e.g. /cieply/sites/cieply.com/PhotoAlbum-live}"
CERT_WARN_DAYS="${CERT_WARN_DAYS:-14}"
SAFETY_COPY_MAX_HOURS="${SAFETY_COPY_MAX_HOURS:-30}"
DISK_MIN_GB="${DISK_MIN_GB:-5}"
DISK_MIN_PERCENT="${DISK_MIN_PERCENT:-10}"
cd "$APP_DIR" || exit 1

REPORT=()
FAILED=0
say() { # $1: OK|WARN|FAIL, $2: what, rest: detail
  local level=$1 what=$2
  shift 2
  REPORT+=("$(printf '%-5s %-12s %s' "$level" "$what" "$*")")
  if [ "$level" = FAIL ]; then FAILED=1; fi
}
env_value() { sed -n "s/^[[:space:]]*$1=//p" .env 2>/dev/null | tail -n 1 | tr -d "\"'"; }

PUBLIC_URL="${PUBLIC_URL:-$(env_value APP_URL)}"
PUBLIC_URL="${PUBLIC_URL%/}"

# site
if [ -z "$PUBLIC_URL" ]; then
  say FAIL site "no PUBLIC_URL, and no APP_URL in .env"
elif CODE=$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$PUBLIC_URL/api/health") && [ "$CODE" = 200 ]; then
  say OK site "$PUBLIC_URL answers"
else
  say FAIL site "$PUBLIC_URL/api/health answered ${CODE:-nothing}"
fi

# ready: the album's own fuller answer. Asked on the server's own port first (no proxy in the way), then publicly.
APP_PORT=$(env_value APP_PORT)
READY=
for base in "http://127.0.0.1:${APP_PORT:-3000}" "$PUBLIC_URL"; do
  [ -n "$base" ] || continue
  READY=$(curl -s -m 20 "$base/api/health?ready=1") && [ -n "$READY" ] && break
done
case "$READY" in
  *'"checks"'*)
    if [[ $READY =~ \"ok\":\ *true && ! $READY =~ \"problems\":\ *\[\ *\" ]]; then
      say OK ready "worker, queue and disk all well"
    else
      PROBLEMS=$(echo "$READY" | sed -n 's/.*"problems": *\[\([^]]*\)\].*/\1/p' | tr -d '" ')
      say FAIL ready "the album says: ${PROBLEMS:-not ready} (curl -s $PUBLIC_URL/api/health?ready=1)"
    fi
    ;;
  '') say FAIL ready "no answer from /api/health?ready=1" ;;
  *) say WARN ready "this version gives no readiness answer; the worker is judged by its container only" ;;
esac

# containers
STATES=$(docker compose ps --format '{{.Service}} {{.State}} {{.Health}}' 2>/dev/null)
if [ -z "$STATES" ]; then
  say FAIL containers "docker compose ps shows nothing running in $APP_DIR"
else
  BAD=$(echo "$STATES" | awk '$2 != "running" || $3 == "unhealthy" {printf "%s is %s %s; ", $1, $2, $3}')
  if ! grep -q '^app running' <<< "$STATES"; then BAD="app is not running; $BAD"; fi
  if [ -n "$BAD" ]; then say FAIL containers "$BAD"; else say OK containers "$(echo "$STATES" | awk '{print $1}' | paste -sd' ')"; fi
fi

# certificate
HOST=$(echo "$PUBLIC_URL" | sed -n 's#^https://\([^/:]*\).*#\1#p')
if [ -n "$HOST" ]; then
  END=$(echo | openssl s_client -connect "$HOST:443" -servername "$HOST" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
  if [ -z "$END" ]; then
    say FAIL certificate "could not read the certificate of $HOST"
  else
    DAYS=$((($(date -d "$END" +%s) - $(date +%s)) / 86400))
    if [ "$DAYS" -lt 7 ]; then say FAIL certificate "$HOST runs out in $DAYS days: sudo certbot renew, then see docs/MONITORING.md"
    elif [ "$DAYS" -lt "$CERT_WARN_DAYS" ]; then say WARN certificate "$HOST runs out in $DAYS days (certbot renews at 30)"
    else say OK certificate "$HOST good for $DAYS days"; fi
  fi
fi

# safety copy
if [ "${SAFETY_COPY_CHECK:-on}" != off ]; then
  SC_CONFIG="${SAFETY_COPY_CONFIG:-/etc/photoalbum-safety-copy.env}"
  # shellcheck disable=SC1090 # the safety copy's own settings file
  SC_PREFIX=$( (set -a; [ -f "$SC_CONFIG" ] && . "$SC_CONFIG"; echo "${SAFETY_COPY_PREFIX:-$(basename "$APP_DIR")}") 2>/dev/null)
  # shellcheck disable=SC1090
  SC_PING=$( (set -a; [ -f "$SC_CONFIG" ] && . "$SC_CONFIG"; echo "${SAFETY_COPY_PING_URL:-}") 2>/dev/null)
  RECEIPT="${SAFETY_COPY_STATE_DIR:-/var/lib/photoalbum-safety-copy}/$SC_PREFIX/last-success.json"
  if [ ! -f "$RECEIPT" ]; then
    say FAIL "safety copy" "no run has gone through yet ($RECEIPT missing); docs/SAFETY-COPY.md"
  else
    WHEN=$(sed -n 's/.*"finishedAt":"\([^"]*\)".*/\1/p' "$RECEIPT")
    AGE=$((($(date +%s) - $(date -d "$WHEN" +%s)) / 3600))
    if [ "$AGE" -gt "$SAFETY_COPY_MAX_HOURS" ]; then
      say FAIL "safety copy" "last went through $AGE hours ago ($WHEN): sudo tail -n 30 /var/log/photoalbum-safety-copy.log"
    else
      say OK "safety copy" "went through $AGE hours ago"
    fi
  fi
  if [ -z "$SC_PING" ]; then say WARN "safety copy" "SAFETY_COPY_PING_URL is not set in $SC_CONFIG"; fi
fi

# disk: where Docker keeps its data (Postgres and the photos volume, by default), the photos if they were moved, and
# the dumps beside the checkout
MEDIA=$(docker inspect "$(docker compose ps -q app 2>/dev/null | head -n 1)" \
  --format '{{range .Mounts}}{{if eq .Destination "/data/photos"}}{{.Source}}{{end}}{{end}}' 2>/dev/null) || MEDIA=
DOCKER_ROOT=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null) || DOCKER_ROOT=/var/lib/docker
SEEN=
for place in "$DOCKER_ROOT" "$MEDIA" "$(dirname "$APP_DIR")"; do
  [ -n "$place" ] && [ -e "$place" ] || continue
  read -r dev avail pct mount < <(df -Pk "$place" | awk 'NR == 2 {print $1, $4, 100 - $5, $6}')
  case " $SEEN " in *" $dev "*) continue ;; esac
  SEEN="$SEEN $dev"
  GB=$((avail / 1048576))
  if [ "$GB" -lt "$DISK_MIN_GB" ] || [ "$pct" -lt "$DISK_MIN_PERCENT" ]; then
    say FAIL disk "$mount has $GB GB ($pct%) free: docs/DEPLOY.md, 'Disk is filling up'"
  else
    say OK disk "$mount has $GB GB ($pct%) free"
  fi
done

# mail: the app's own settings and library, asked to log in and say hello, nothing sent
if [ "${MAIL_CHECK:-on}" != off ]; then
  if [ -z "$(env_value SMTP_HOST)" ]; then
    say WARN mail "SMTP_HOST is empty: sign-in links go only to the log"
  else
    # The same connection the album makes (src/lib/auth/email.ts), including its insistence on TLS, so a relay that
    # the album refuses to send through is a FAIL here too.
    # shellcheck disable=SC2016 # read inside the container
    if OUT=$(docker compose exec -T app node -e '
      const e = process.env, flag = (v) => ["1", "true", "yes", "on"].includes(String(v || "").toLowerCase());
      const h = e.SMTP_HOST.trim().toLowerCase().replace(/^\[|\]$/g, "");
      const local = h === "localhost" || h.endsWith(".localhost") || /^127\./.test(h) || h === "::1" || !/[.:]/.test(h);
      const secure = flag(e.SMTP_SECURE), requireTLS = !secure && (e.SMTP_REQUIRE_TLS ? flag(e.SMTP_REQUIRE_TLS) : !local);
      const t = require("nodemailer").createTransport({ host: e.SMTP_HOST, port: Number(e.SMTP_PORT || 587), secure, requireTLS,
        auth: e.SMTP_USER ? { user: e.SMTP_USER, pass: e.SMTP_PASS } : undefined, connectionTimeout: 15000 });
      t.verify().then(() => process.exit(0)).catch((err) => { console.log(err.message); process.exit(1); });' 2>&1); then
      say OK mail "$(env_value SMTP_HOST) accepts the album's login"
    else
      say FAIL mail "$(env_value SMTP_HOST): ${OUT:-no answer}. Nobody can sign in until this is fixed."
    fi
  fi
fi

# the root-run copies (docs/MONITORING.md) against the checkout's: a change merged since needs reviewing and installing
INSTALLED="${INSTALLED_SCRIPTS:-/usr/local/lib/photoalbum}"
if [ -d "$INSTALLED" ]; then
  STALE=
  for f in "$INSTALLED"/*.sh; do
    [ -f "$f" ] && [ -f "deploy/$(basename "$f")" ] || continue
    cmp -s "$f" "deploy/$(basename "$f")" || STALE="$STALE $(basename "$f")"
  done
  if [ -n "$STALE" ]; then say WARN scripts "the installed copy differs from the checkout's:$STALE (docs/MONITORING.md, 'Updating the installed scripts')"; fi
fi

TEXT=$(printf '%s\n' "${REPORT[@]}")
echo "== $(date -Is) $APP_DIR =="
echo "$TEXT"
if [ -n "${CHECK_PING_URL:-}" ]; then
  if [ "$FAILED" = 1 ]; then
    curl -fsS -m 10 --retry 3 -o /dev/null --data-raw "$TEXT" "${CHECK_PING_URL%/}/fail" || true
  else
    curl -fsS -m 10 --retry 3 -o /dev/null --data-raw "$TEXT" "$CHECK_PING_URL" || true
  fi
fi
exit "$FAILED"
