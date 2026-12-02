#!/usr/bin/env bash
# The only thing the GitHub deploy key may do on the server: deploy a commit of `main` or `staging` with
# deploy/update.sh. Installed as root's (outside any checkout) and named as the key's forced command in the deploy
# user's ~/.ssh/authorized_keys, so whatever the runner sends, this runs instead (docs/DEPLOY.md, "A deploy key that
# can only deploy"):
#
#   command="sudo -n /usr/local/lib/photoalbum/ssh-deploy-gate.sh",restrict ssh-ed25519 AAAA… photoalbum-actions
#
# It reads one line from what the runner asked to run (SSH_ORIGINAL_COMMAND), which the deploy workflows send:
#
#   # photoalbum-deploy branch=main sha=<40 hex digits>
#
# and nothing else from it. Where each branch's checkout is comes from /etc/photoalbum-deploy.conf (root's), one
# line per branch:
#
#   main     /cieply/sites/cieply.com/PhotoAlbum-live  3004
#   staging  /cieply/sites/cieply.com/PhotoAlbum       3005
#
# update.sh then deploys that commit only if it is on origin/<branch>, as it always does; a stolen key can make the
# server deploy what is already on the branch, and nothing more.
set -euo pipefail

CONF="${DEPLOY_GATE_CONFIG:-/etc/photoalbum-deploy.conf}"
REQUEST="${SSH_ORIGINAL_COMMAND:-}"
if [[ ! $REQUEST =~ photoalbum-deploy\ branch=([a-z]+)\ sha=([0-9a-f]{40}) ]]; then
  echo "!! this key can only deploy: expected '# photoalbum-deploy branch=<branch> sha=<commit>'" >&2
  exit 1
fi
BRANCH=${BASH_REMATCH[1]}
SHA=${BASH_REMATCH[2]}
read -r APP_DIR APP_PORT < <(awk -v b="$BRANCH" '$1 == b {print $2, $3}' "$CONF") || true
if [ -z "${APP_DIR:-}" ] || [ -z "${APP_PORT:-}" ]; then
  echo "!! $CONF names no checkout for branch $BRANCH" >&2
  exit 1
fi
if [ ! -d "$APP_DIR/.git" ]; then
  echo "The $BRANCH instance is not set up yet ($APP_DIR) — skipping. See docs/DEPLOY.md."
  exit 0
fi

# One deploy at a time on this server, whichever branch (the workflows queue too; this is for runs by hand).
exec 9>/run/photoalbum-deploy.lock
flock -w 3600 9

echo "== deploying $SHA to $APP_DIR ($BRANCH) =="
exec env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root \
  APP_DIR="$APP_DIR" BRANCH="$BRANCH" APP_PORT="$APP_PORT" DEPLOY_SHA="$SHA" bash "$APP_DIR/deploy/update.sh"
