# Corrections to the server handoff notes

The handoff notes written for the server session on 2026-11-13 (`STORAGE-HANDOFF.md`, `STORAGE-VERIFY.md`,
`WWW-CERT-STEPS*.md`) are kept outside the repository and not edited. Where they and this repository now disagree,
**this page wins**. Read it next to them.

## No plain `docker compose up -d` in a folder until this release is deployed there

STORAGE-HANDOFF B3 and B5 (and DEPLOY.md's troubleshooting table, before this release) end with
`docker compose up -d` after editing `.env`. Until this release, staging and live built the **same image name**
(`photoalbum:local`), so whichever deployed last owned it, and that command in the live folder could start
**staging's code**, run staging's migrations on the family's database, and bake in staging's map settings.

- **Before** this release has been deployed to a folder: there, use `docker compose up -d --build` (builds that
  folder's own checkout; a few minutes), never plain `up -d`.
- **After** (`grep -q APP_IMAGE_TAG docker-compose.yml && echo new` in the folder prints `new`, and `docker compose ps` shows
  `photoalbum-live-app:current` in live, `photoalbum-app:current` in staging): plain `docker compose up -d` is safe,
  because each folder's images are named after it.

So B5's last line becomes, for now:

```bash
docker compose up -d --build && curl -fsS localhost:3004/api/health && echo
```

and B3's (staging, port 3005) likewise.

## The safety copy runs an installed copy, and must report

- A2, A3 and STORAGE-VERIFY §1 run `/cieply/sites/cieply.com/PhotoAlbum-live/deploy/safety-copy.sh` from the checkout,
  as root. Install it outside the checkout and point the cron line there instead
  ([SAFETY-COPY.md](SAFETY-COPY.md), steps 5 and 6):
  `/usr/local/lib/photoalbum/safety-copy.sh`.
- "Optional: … `SAFETY_COPY_PING_URL`" is no longer optional: without it every run still copies but ends as failed.
  SAFETY-COPY.md step 7.
- The order of a run changed: with Option 2, `== originals in … ==` now comes **before** `== media: … ==`.
- The Option 2 stack (`album-originals`) gained a read-only permission for the safety copy (`s3:GetObjectTagging`).
  If B1 was run before this release, run B1's `aws cloudformation deploy` line once more to apply it.

## Volume names (B6)

Confirmed: live's photos volume is `photoalbum-live_photos`, staging's `photoalbum_photos`. MOVE-MEDIA.md now says so.
B6's last bullet ("update the DEPLOY.md §9 local backup script to read the new folder") no longer applies: the
local backup keeps database dumps only, and the photos' copy is the safety copy, which follows the app's mount.

## Deploy dumps moved

`deploy/update.sh` now writes its dumps to `/cieply/sites/cieply.com/backups/<instance>/` (`PhotoAlbum-live`,
`PhotoAlbum`), named with the instance, and keeps the newest five. The old ones in `/cieply/sites/cieply.com/backups/`
itself cannot be told apart by name; see [SERVER.md](SERVER.md).

## The certificate

The server runs nginx, so `WWW-CERT-STEPS-NGINX.md` is the one that applies; `WWW-CERT-STEPS.md` (Caddy) does not.
Certificate expiry is now watched ([MONITORING.md](MONITORING.md)).

## Manual deploy command (A1)

Still right: `APP_DIR=/cieply/sites/cieply.com/PhotoAlbum-live BRANCH=main APP_PORT=3004 bash deploy/update.sh`. The
script now builds before it stops anything, and rolls back by itself; DEPLOY.md, "How a deploy runs".
