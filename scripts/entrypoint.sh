#!/bin/sh
set -e
# deploy/update.sh has normally applied the migrations already, in a one-off container while the previous version
# was still serving; then this finds nothing to do. A first start, or a `docker compose up` by hand, applies them here.
echo "[entrypoint] applying database migrations"
if ! ./node_modules/.bin/prisma migrate deploy; then
  echo "[entrypoint] a database migration failed, so the album is not starting. Nothing is lost: see docs/DEPLOY.md," >&2
  echo "[entrypoint] 'When a migration fails' (prisma migrate resolve), or roll back with deploy/update.sh's previous image." >&2
  exit 1
fi
echo "[entrypoint] starting server"
exec node server.js
