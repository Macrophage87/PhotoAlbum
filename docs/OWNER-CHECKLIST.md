# What only the owner can do

The repository does everything it can by itself. These steps need Stephen's hands: the server, AWS, or GitHub's
settings. **Most important first.** Each is short; tick it off here in a pull request, or just keep the list.

## Before merging this release to `main`

Do these in order, on the server unless a step says GitHub. Each command block can be pasted as it is.

- [ ] **1. Add the `DEPLOY_HOST_FINGERPRINT` secret.** Deploys now refuse to run without it. On the server:

  ```bash
  ssh-keygen -l -f /etc/ssh/ssh_host_ed25519_key.pub | cut -d ' ' -f2
  ```

  GitHub → the repository → Settings → Secrets and variables → Actions → New repository secret:
  name `DEPLOY_HOST_FINGERPRINT`, value the `SHA256:…` line it printed.

  If the deploy after the merge fails saying the fingerprint does not match, the server offered GitHub its other kind
  of key. Run `ssh-keygen -l -f /etc/ssh/ssh_host_ecdsa_key.pub | cut -d ' ' -f2`, put that `SHA256:…` line in the
  same secret instead (Update), and press "Re-run jobs" on the failed run.

- [ ] **2. Check Docker Compose is 2.20 or later** on the server (images are now named per instance, which needs it):

  ```bash
  docker compose version
  ```

  If older: `sudo apt update && sudo apt install --only-upgrade docker-compose-plugin`.

- [ ] **3. Free disk.** The deploy refuses to start with under 6 GB free. After it, the album also refuses uploads
  once less than 5% of the photos' disk is free (and never less than 2 GB). Check both:

  ```bash
  cd /cieply/sites/cieply.com/PhotoAlbum-live
  PHOTOS=$(sudo docker inspect "$(sudo docker compose ps -q app)" --format '{{range .Mounts}}{{if eq .Destination "/data/photos"}}{{.Source}}{{end}}{{end}}')
  sudo df -h / /var/lib/docker "$PHOTOS"
  ```

  - Every line must show **6G or more** under `Avail`. If not, make room first (DEPLOY.md, "Disk is filling up").
  - The last line is the photos' disk. Its `Use%` must be **94% or less**. If it is more and you cannot free room,
    keep the old 2 GB limit instead of the 5%:

    ```bash
    echo 'MIN_FREE_DISK_MB=2048' | sudo tee -a /cieply/sites/cieply.com/PhotoAlbum-live/.env
    ```

- [ ] **4. Let the Privacy page say the safety copy runs.** The Privacy page can now be read by anyone, and it says the
  nightly Amazon copy is "not switched on here" unless `.env` says it is. Check the copy runs:

  ```bash
  sudo tail -n 3 /var/log/photoalbum-safety-copy.log
  ```

  If the last line reads `== <last night's date> … done ==`, the copy runs; then:

  ```bash
  echo 'SAFETY_COPY_ENABLED=true' | sudo tee -a /cieply/sites/cieply.com/PhotoAlbum-live/.env
  ```

  Nothing needs restarting: the deploy starts the album again with it. If the log is missing or old, skip this step
  and do step 9 first ([SAFETY-COPY.md](SAFETY-COPY.md)); add the line once the copy runs, then run
  `cd /cieply/sites/cieply.com/PhotoAlbum-live && sudo docker compose up -d`.

- [ ] **5. Make sure sign-in emails will still go out.** The album now refuses to send a sign-in link over a mail
  connection that is not encrypted. Every well-known mail service is fine; a mail relay of your own may not be. Ask
  the mail server the way the new version will (nothing is sent):

  ```bash
  cd /cieply/sites/cieply.com/PhotoAlbum-live
  sudo docker compose exec -T app node -e 'const e = process.env; const s = e.SMTP_SECURE === "true";
  require("nodemailer").createTransport({ host: e.SMTP_HOST, port: Number(e.SMTP_PORT || 587), secure: s, requireTLS: !s,
    auth: e.SMTP_USER ? { user: e.SMTP_USER, pass: e.SMTP_PASS } : undefined }).verify()
    .then(() => console.log("OK: nothing to do"), (err) => console.log("NOT OK: " + err.message))'
  ```

  - `OK: nothing to do`: go on to step 6.
  - `NOT OK` with `TLS` or `STARTTLS` in the message: the mail server offers no encryption. Keep sending the old way:

    ```bash
    echo 'SMTP_REQUIRE_TLS=false' | sudo tee -a /cieply/sites/cieply.com/PhotoAlbum-live/.env
    ```

  - `NOT OK` with anything else (a password, a timeout): sign-in emails are failing already. Fix the `SMTP_` lines in
    `.env` first.
  - If `SMTP_HOST` is empty in `.env` (links go to the log), skip this step.

- [ ] **6. Give the album its own key for television links.** It signs the addresses a television opens a slideshow
  with. Without it the Admin page shows an amber notice asking for it. Make one (it is never shown on screen):

  ```bash
  echo "LINK_SIGNING_KEY=$(openssl rand -base64 32)" | sudo tee -a /cieply/sites/cieply.com/PhotoAlbum-live/.env > /dev/null
  sudo grep -c '^LINK_SIGNING_KEY=' /cieply/sites/cieply.com/PhotoAlbum-live/.env
  ```

  The second command must print `1`. It takes effect with the deploy; a slideshow on a television at that moment
  stops, and is started again from the phone. Keep a copy of `.env` where you keep `FORGET_KEY` (step 15 puts it in
  the safety copy, encrypted). When staging has this release, do the same in `/cieply/sites/cieply.com/PhotoAlbum`
  (it makes a different key, as it should), then `cd /cieply/sites/cieply.com/PhotoAlbum && sudo docker compose up -d`.

## Right after the merge

- [ ] **7. Watch the deploy.** GitHub → Actions → the "CI" run of the merge → its "deploy-production / Update the live instance" job. It builds while
  the album keeps serving, so expect the album to pause for under a minute. The first deploy also recreates the
  database container (a few seconds). When it is green:
  - open the album's Admin page: "Is everything working?" shows no problem, and there is no amber notice about
    `LINK_SIGNING_KEY`;
  - open the Privacy page: it says the photos are copied to Amazon (if you did step 4);
  - sign out and sign in again, to see the email arrive.

  If it failed on the fingerprint, see step 1. Any other failure leaves the album running the version before; the
  job's log says why.

  From the next Monday, Dependabot opens pull requests with updates for the website, the app and the server's
  images. Each one runs the tests like any change. **Merging one into `main` deploys the live album, and an `android`
  one also publishes a new app to Google Play**, so merge them one at a time, on a quiet day, staging first.

## Stop silent failures (this week)

- [ ] **8. AWS account: a second contact and a second card.** Losing the account loses every copy of the photos
  ([SECOND-COPY.md](SECOND-COPY.md)). AWS console → your name (top right) → Account → **Alternate contacts**: add a
  family member for Billing and Security. Billing → **Payment methods**: add a second card.

- [ ] **9. Install the root scripts, the safety-copy cron line and log rotation** (root runs copies outside the
  checkout):

  ```bash
  cd /cieply/sites/cieply.com/PhotoAlbum-live
  sudo install -d -m 755 /usr/local/lib/photoalbum
  sudo install -m 755 deploy/safety-copy.sh deploy/server-bundle.sh deploy/album-check.sh /usr/local/lib/photoalbum/
  echo '15 4 * * * root /usr/local/lib/photoalbum/safety-copy.sh >> /var/log/photoalbum-safety-copy.log 2>&1' | sudo tee /etc/cron.d/photoalbum-safety-copy
  sudo install -m 644 deploy/logrotate/photoalbum /etc/logrotate.d/photoalbum
  ```

- [ ] **10. Safety-copy alert.** At healthchecks.io (free) make a check "Album safety copy", Period **1 day**, Grace
  **6 hours**, emails to you and one other family member. Then:

  ```bash
  echo 'SAFETY_COPY_PING_URL=https://hc-ping.com/PASTE-UUID' | sudo tee -a /etc/photoalbum-safety-copy.env
  ```

  Until this is set, every nightly run still copies but reports failure.

- [ ] **11. Server health check every 15 minutes.** At healthchecks.io make a second check "Album server", Period
  **15 minutes**, Grace **30 minutes**, same emails. Then:

  ```bash
  cd /cieply/sites/cieply.com/PhotoAlbum-live
  printf '%s\n' 'APP_DIR=/cieply/sites/cieply.com/PhotoAlbum-live' 'CHECK_PING_URL=https://hc-ping.com/PASTE-UUID' | sudo tee /etc/photoalbum-check.env
  sudo chmod 600 /etc/photoalbum-check.env
  sudo install -m 644 deploy/systemd/photoalbum-check.service deploy/systemd/photoalbum-check.timer /etc/systemd/system/
  sudo systemctl daemon-reload && sudo systemctl enable --now photoalbum-check.timer
  sudo /usr/local/lib/photoalbum/album-check.sh
  ```

  Every line of the last command should say OK (or WARN with a reason). [MONITORING.md](MONITORING.md) says what each
  means.

- [ ] **12. GitHub emails for failed workflows.** github.com → your avatar → Settings → Notifications → Actions:
  "Notify me for failed workflows only", email on. Then Actions → "Is the album up?" → Run workflow, once, and check
  it is green.

  That proves the check works, but not that its emails reach you: GitHub sends the failure emails of a scheduled check
  only to the person who last changed its timing, and that was not you. Change it once, on github.com: the repository
  → `.github/workflows/uptime.yml` → the pencil (Edit) → in the line `- cron: "7,37 * * * *"` change `7,37` to `8,38`
  (if the numbers differ, add one to each) → Commit changes → "Create a new branch for this commit and start a pull
  request" → Propose changes → Create pull request, and merge it once its checks are green. Merging deploys the same version again; that is harmless.

- [ ] **13. Protect the repository.** GitHub → Settings → Password and authentication: two-factor on (and for anyone
  else with write access). Repository → Settings → Branches → Add rule for `main`, and again for `staging`: "Require a
  pull request before merging", "Require status checks to pass" with **`test`** and **`docker`**. Settings → Code
  security: turn on **Dependabot alerts** and **Dependabot security updates**.

## Make the album survivable (this month)

- [ ] **14. A copy outside the AWS account.** Pick Way 1 (a second account owned by a family member, replication) or
  Way 2 (a USB drive kept at their house, twice a year): [SECOND-COPY.md](SECOND-COPY.md).

- [ ] **15. Put the server's own files in the safety copy, encrypted.** You and one family member each run
  `gpg --quick-gen-key "Name <email>"` and `gpg --armor --export email > name.asc` on your own computers; copy the
  `.asc` files to the server, then:

  ```bash
  cat stephen.asc cousin.asc | sudo tee /etc/photoalbum-bundle-recipients.asc > /dev/null
  echo 'SAFETY_COPY_BUNDLE_RECIPIENTS=/etc/photoalbum-bundle-recipients.asc' | sudo tee -a /etc/photoalbum-safety-copy.env
  ```

  The next morning, `sudo grep 'server files' /var/log/photoalbum-safety-copy.log` should show a line.

- [ ] **16. Fill in [IF-STEPHEN-IS-UNAVAILABLE.md](IF-STEPHEN-IS-UNAVAILABLE.md)**: who holds the emergency copy of the
  logins (AWS root, registrar, GitHub, Play Console with the upload keystore, mail provider, server SSH key). Give that
  person the page.

- [ ] **17. Run the quick restore drill** ([RESTORE-DRILL.md](RESTORE-DRILL.md)), and write the result in its table.
  Book the full drill (about $25, two days) for a quiet month this year.

## Tighten (when there is time)

- [ ] **18. Restrict the deploy key to deploying.** [DEPLOY.md](DEPLOY.md), "A deploy key that can only deploy":
  a `photoalbum-deploy` user, the gate script, one sudoers line, the key's forced command, then change the
  `DEPLOY_USER` secret and remove the key from the old user. Test by re-running the last "Deploy staging" job.

- [ ] **19. If the Option 2 stack (`album-originals`) already exists**, apply its new read-only permission for the
  safety copy, in CloudShell (us-west-2):

  ```bash
  curl -fsSLO https://raw.githubusercontent.com/Macrophage87/PhotoAlbum/main/infra/option2-tiered-originals/template.yaml
  aws cloudformation deploy --region us-west-2 --template-file template.yaml --stack-name album-originals --capabilities CAPABILITY_NAMED_IAM --parameter-overrides InstanceRoleName=Cieply-S3-EC2
  ```

  Then, once staging has `STORAGE_DRIVER=tiered` and has offloaded a few originals (handoff B4), and **before** live
  gets it, prove the nightly copy of the originals bucket works, with one run by hand for staging (it stays in the
  locked bucket for 90 days under `staging-test/`, a few cents; no cron line for it):

  ```bash
  sudo sh -c "grep -E '^SAFETY_COPY_(BUCKET|REGION)=' /etc/photoalbum-safety-copy.env > /root/sc-staging.env"
  printf '%s\n' 'APP_DIR=/cieply/sites/cieply.com/PhotoAlbum' 'SAFETY_COPY_PREFIX=staging-test' 'SAFETY_COPY_PING_URL=none' | sudo tee -a /root/sc-staging.env
  sudo env SAFETY_COPY_CONFIG=/root/sc-staging.env /usr/local/lib/photoalbum/safety-copy.sh
  ```

  It should print `== originals in s3://… ==` before `== media … ==` and end with `done`.

- [ ] **20. Tidy old backups.** Old deploy dumps of both instances, mixed, in the shared folder, and any full photo
  tarballs from the old local-backup script:

  ```bash
  ls -la /cieply/sites/cieply.com/backups/ | head; sudo du -sh /cieply/sites/cieply.com/backups/
  sudo find / -xdev -name 'photos-*.tgz' -size +100M 2>/dev/null
  ```

  Once the new per-instance folders hold a few dumps each and the safety copy is running, delete the old
  `db-pre-deploy-20*.sql.gz` files directly in `backups/` and the `photos-*.tgz` tarballs. If the old
  `~/backup-album.sh` cron line still exists (`sudo crontab -l -u album; crontab -l`), replace it with the database-only
  script of [DEPLOY.md](DEPLOY.md) §9.

  Old image names: once both live and staging have deployed this release, the deploy removes the images both used to
  share (`photoalbum:local`, `photoalbum-ml:local`, several GB) by itself. Check:

  ```bash
  sudo docker image ls | grep -E '^photoalbum(-ml)? +local '
  ```

  It should print nothing. If it still prints a line after both have deployed, `cd` into each folder in turn and check
  `sudo docker compose ps` lists images ending in `-app:current`; then
  `sudo docker image rm photoalbum:local photoalbum-ml:local` (Docker refuses, changing nothing, if anything still
  uses them).

- [ ] **21. Merge `main` into `staging` before any release with a migration**, and let staging deploy first: staging is
  only a rehearsal when it runs what live is about to.
