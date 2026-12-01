# Being told when something stops

Most things that go wrong with the album are silent: a full disk, an expired mail password (then nobody can sign in,
the admin included), a certificate that did not renew, a background worker that died, a safety copy that has not run
for a week. Two checks, each free, tell the admin by email:

| | Runs | Sees | Tells |
|---|---|---|---|
| **The outside check**, `.github/workflows/uptime.yml` | on GitHub, every 30 minutes | the public address answers, the album's readiness answer, the certificate's days left | GitHub's "Run failed" email |
| **The server check**, `deploy/album-check.sh` | on the server, every 15 minutes | all of that, plus the containers, the last safety copy, free disk, the mail login, and whether root's installed scripts match the checkout | a healthchecks.io check: email at once on a failure, and when the checks stop arriving (the server is down) |

The safety copy reports to its own healthchecks.io check too ([SAFETY-COPY.md](SAFETY-COPY.md), step 7).

## The outside check

Nothing to install. Two things to know about GitHub's scheduled workflows:

- The failure email goes to whoever **last changed the `cron:` line** in `uptime.yml` (so change it yourself once:
  [OWNER-CHECKLIST.md](OWNER-CHECKLIST.md), step 12), and only if their GitHub
  notification settings send Actions emails (Settings → Notifications → Actions: "Notify me for failed workflows only").
  For a second person to be told as well, they change that line once in a pull request of their own (any harmless
  change to the minutes), or use the healthchecks.io check below, which can email several people.
- GitHub **turns the schedule off after 60 days with no commit** to the repository, and emails a warning first.
  Re-enable it under Actions → "Is the album up?" → Enable workflow.

To check another address (a move to a new domain), set the repository variable `LIVE_URL` (Settings → Secrets and
variables → Actions → Variables); the deploy workflow reads the same variable.

## The server check

As root on the server, once:

```bash
cd /cieply/sites/cieply.com/PhotoAlbum-live
sudo install -d -m 755 /usr/local/lib/photoalbum
sudo install -m 755 deploy/album-check.sh deploy/safety-copy.sh deploy/server-bundle.sh /usr/local/lib/photoalbum/
sudo install -m 644 deploy/systemd/photoalbum-check.service deploy/systemd/photoalbum-check.timer /etc/systemd/system/
sudo install -m 644 deploy/logrotate/photoalbum /etc/logrotate.d/photoalbum
```

Make a check at [healthchecks.io](https://healthchecks.io) (free): name "Album server check", **Period 15 minutes,
Grace 30 minutes**, and under Integrations add your email and a second family member's. Copy its ping address, then:

```bash
printf '%s\n' 'APP_DIR=/cieply/sites/cieply.com/PhotoAlbum-live' 'CHECK_PING_URL=https://hc-ping.com/your-check-uuid' | sudo tee /etc/photoalbum-check.env
sudo chmod 600 /etc/photoalbum-check.env
sudo /usr/local/lib/photoalbum/album-check.sh            # try it: every line should say OK
sudo systemctl daemon-reload && sudo systemctl enable --now photoalbum-check.timer
systemctl list-timers photoalbum-check.timer             # when it runs next
```

Without systemd, a cron line does the same: `echo '*/15 * * * * root /usr/local/lib/photoalbum/album-check.sh >> /var/log/photoalbum-check.log 2>&1' | sudo tee /etc/cron.d/photoalbum-check`.

For staging, a second config is not needed: the outside check and the live check cover what matters to the family.
If you want one anyway, run it with `CHECK_CONFIG=/etc/photoalbum-check-staging.env` holding staging's `APP_DIR`, its
own `CHECK_PING_URL` and `SAFETY_COPY_CHECK=off`.

## What each line means, and what to do

The output is one line per check: `OK`, `WARN` (look soon) or `FAIL` (look now). The email from healthchecks.io carries
the same lines.

| Line | FAIL means | First thing to do |
|---|---|---|
| `site` | the public address does not answer | `docker compose ps` in the live folder; `sudo systemctl status nginx`; DEPLOY.md, Troubleshooting |
| `ready` | the album answers but says it is unwell: `worker` (no background job has finished in 45 minutes: photos stay on the spinner), `queue`, `disk` (less free where the photos are than `MIN_FREE_DISK_MB`: unset, 2 GB or 5% of that disk, whichever is more; uploads are refused too), `storage` or `database` | `curl -s localhost:3004/api/health?ready=1`, then `docker compose logs --tail 100 app`; for `worker`, `docker compose restart app` |
| `containers` | a container stopped or Docker marks it unhealthy | `docker compose ps`, `docker compose logs --tail 100 <name>`, `docker compose up -d` |
| `certificate` | under 7 days left (WARN under 14; certbot renews at 30) | `sudo certbot renew`, then `sudo certbot renew --dry-run` to see why the timer failed; `sudo systemctl status certbot.timer` |
| `safety copy` | no run went through in 30 hours | `sudo tail -n 40 /var/log/photoalbum-safety-copy.log`; SAFETY-COPY.md, "Checking on it" |
| `disk` | under 5 GB or 10% free | DEPLOY.md, Troubleshooting, "Disk is filling up". A full disk stops Postgres, and the album with it |
| `mail` | the mail server refuses the album's login: **nobody can sign in** | the SMTP password in `.env` (an app password that was revoked or expired), then `docker compose up -d` |
| `scripts` (WARN) | the copies root runs differ from the checkout's | below |

## Updating the installed scripts

Root runs copies in `/usr/local/lib/photoalbum/`, so code merged to the repository does not run as root at night until
someone has looked at it. When the check says the copies differ, read the change, then install it:

```bash
cd /cieply/sites/cieply.com/PhotoAlbum-live
for f in /usr/local/lib/photoalbum/*.sh; do diff -u "$f" "deploy/$(basename "$f")"; done | less
sudo install -m 755 deploy/album-check.sh deploy/safety-copy.sh deploy/server-bundle.sh deploy/ssh-deploy-gate.sh /usr/local/lib/photoalbum/
```

(Install `ssh-deploy-gate.sh` only if it is already there, DEPLOY.md, "A deploy key that can only deploy".)

## Logs

Every container keeps at most five 20 MB log files (the compose file's `x-logging`), so container logs cannot fill the
disk. That applies to a container once it has been recreated with this compose file; the first deploy that brings it
recreates every container, the database included (a pause of a few seconds). The cron
jobs' own logs rotate weekly with `deploy/logrotate/photoalbum`, eight weeks kept.
