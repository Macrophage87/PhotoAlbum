# The family's server, as it is

DEPLOY.md is a guide for any server. This page is the one cieply.com actually runs on, so that somebody other than
Stephen can find their way round it. The repository is public: account ids, bucket names and passwords are not written
here. They are in the encrypted server bundle ([SAFETY-COPY.md](SAFETY-COPY.md), step 8) and in Stephen's password
manager ([IF-STEPHEN-IS-UNAVAILABLE.md](IF-STEPHEN-IS-UNAVAILABLE.md)).

## The machine

| | |
|---|---|
| Where | AWS EC2, region **us-west-2**, Ubuntu, one instance (the EC2 console lists it) |
| AWS access from the server | the instance's IAM role (EC2 console → the instance → Security → IAM role), through the metadata service with IMDSv2 required and a hop limit of **2** (the app's containers need the second hop) |
| Proxy | **nginx**, with Let's Encrypt certificates from **certbot** (renewed by certbot's systemd timer) |
| Docker | Docker Engine and the Compose plugin from Docker's own apt repository; Compose 2.20 or later is needed |
| Other sites | other sites of cieply.com share the machine under `/cieply/sites/` |

## The two albums

| | Live | Staging |
|---|---|---|
| Address | https://cieply.com (www redirects to it) | https://dev.cieply.com |
| Checkout | `/cieply/sites/cieply.com/PhotoAlbum-live` | `/cieply/sites/cieply.com/PhotoAlbum` |
| Branch | `main` | `staging` |
| Port (127.0.0.1 only) | 3004 | 3005 |
| Compose project | `photoalbum-live` | `photoalbum` |
| Images | `photoalbum-live-app:current`, `:previous` | `photoalbum-app:current`, `:previous` |
| Volumes | `photoalbum-live_pgdata`, `photoalbum-live_photos`, … | `photoalbum_pgdata`, `photoalbum_photos`, … |
| Deploy dumps | `/cieply/sites/cieply.com/backups/PhotoAlbum-live/` | `/cieply/sites/cieply.com/backups/PhotoAlbum/` |
| Originals in S3 (Option 2) | prefix `live/` | prefix `staging/` |
| Safety copy | yes, nightly | no |

Each has its own `.env` (its own `FORGET_KEY`, `POSTGRES_PASSWORD`, SMTP settings and keys) and may have a
`docker-compose.override.yml` (for example a media folder on its own drive, [MOVE-MEDIA.md](MOVE-MEDIA.md)). Neither
file is in git.

Dumps written before deploys were split by instance are in `/cieply/sites/cieply.com/backups/` itself, named
`db-pre-deploy-<date>.sql.gz` without the instance: they cannot be told apart, so do not restore one without checking
it: load it with `deploy/restore-drill.sh FILE <that album's media folder>` and compare its table counts with each
album's (`COMPARE_APP_DIR=`). Once the new folders hold a few dumps each, move the old ones off the server or delete
them ([OWNER-CHECKLIST.md](OWNER-CHECKLIST.md)).

## What runs by itself

| What | Where it is set | Log |
|---|---|---|
| Deploys, on a push to `main` / `staging` once CI passes | `.github/workflows/deploy-*.yml`, over SSH to the deploy user | the GitHub Actions run |
| Safety copy, 04:15 | `/etc/cron.d/photoalbum-safety-copy`, settings in `/etc/photoalbum-safety-copy.env` | `/var/log/photoalbum-safety-copy.log` |
| Nightly database dump, 03:30 (if installed) | `/etc/cron.d/photoalbum-backup` | `/var/log/photoalbum-backup.log` |
| Health check, every 15 min | `photoalbum-check.timer` (systemd), settings in `/etc/photoalbum-check.env` | `journalctl -u photoalbum-check` |
| Certificate renewal | certbot's own timer (`systemctl list-timers`) | `journalctl -u certbot` |
| The album's own jobs (photo processing, clean-ups, digests) | inside the app container | `docker compose logs app` |

Root's scripts are installed copies in `/usr/local/lib/photoalbum/`, not the checkout's ([MONITORING.md](MONITORING.md),
"Updating the installed scripts").

## Getting in

SSH as Stephen's own login (key in his password manager), or AWS Systems Manager Session Manager from the AWS console
if it is enabled. The GitHub deploy key cannot be used to log in once it is restricted (DEPLOY.md, "A deploy key that
can only deploy").

## Everyday commands

```bash
cd /cieply/sites/cieply.com/PhotoAlbum-live
docker compose ps                                   # what is running, and healthy
docker compose logs --tail 100 app                  # the album's log
curl -s localhost:3004/api/health?ready=1; echo     # worker, queue, disk
sudo /usr/local/lib/photoalbum/album-check.sh       # the whole health round
df -h / /var/lib/docker                             # disk
sudo nginx -t && sudo systemctl reload nginx        # after editing /etc/nginx/sites-available/…
```
