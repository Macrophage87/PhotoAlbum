# What only the owner can do

The repository does everything it can by itself. These steps need Stephen's hands: the server, AWS, or GitHub's
settings. **Most important first.** Each is short; tick it off here in a pull request, or just keep the list.

## Before merging this release to `main`

- [ ] **1. Add the `DEPLOY_HOST_FINGERPRINT` secret.** Deploys now refuse to run without it. On the server:

  ```bash
  ssh-keygen -l -f /etc/ssh/ssh_host_ed25519_key.pub | cut -d ' ' -f2
  ```

  GitHub → the repository → Settings → Secrets and variables → Actions → New repository secret:
  name `DEPLOY_HOST_FINGERPRINT`, value the `SHA256:…` line it printed.

- [ ] **2. Check Docker Compose is 2.20 or later** on the server (images are now named per instance, which needs it):

  ```bash
  docker compose version
  ```

  If older: `sudo apt update && sudo apt install --only-upgrade docker-compose-plugin`.

- [ ] **3. Free disk.** The deploy now refuses to start with under 6 GB free:

  ```bash
  df -h / /var/lib/docker
  ```

After the merge, watch the "Deploy production" job in Actions. It builds while the album keeps serving, so expect
the album to pause for under a minute. The first deploy also recreates the database container (a few seconds).

## Stop silent failures (this week)

- [ ] **4. AWS account: a second contact and a second card.** Losing the account loses every copy of the photos
  ([SECOND-COPY.md](SECOND-COPY.md)). AWS console → your name (top right) → Account → **Alternate contacts**: add a
  family member for Billing and Security. Billing → **Payment methods**: add a second card.

- [ ] **5. Install the root scripts, the safety-copy cron line and log rotation** (root runs copies outside the
  checkout):

  ```bash
  cd /cieply/sites/cieply.com/PhotoAlbum-live
  sudo install -d -m 755 /usr/local/lib/photoalbum
  sudo install -m 755 deploy/safety-copy.sh deploy/server-bundle.sh deploy/album-check.sh /usr/local/lib/photoalbum/
  echo '15 4 * * * root /usr/local/lib/photoalbum/safety-copy.sh >> /var/log/photoalbum-safety-copy.log 2>&1' | sudo tee /etc/cron.d/photoalbum-safety-copy
  sudo install -m 644 deploy/logrotate/photoalbum /etc/logrotate.d/photoalbum
  ```

- [ ] **6. Safety-copy alert.** At healthchecks.io (free) make a check "Album safety copy", Period **1 day**, Grace
  **6 hours**, emails to you and one other family member. Then:

  ```bash
  echo 'SAFETY_COPY_PING_URL=https://hc-ping.com/PASTE-UUID' | sudo tee -a /etc/photoalbum-safety-copy.env
  ```

  Until this is set, every nightly run still copies but reports failure.

- [ ] **7. Server health check every 15 minutes.** At healthchecks.io make a second check "Album server", Period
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

- [ ] **8. GitHub emails for failed workflows.** github.com → your avatar → Settings → Notifications → Actions:
  "Notify me for failed workflows only", email on. Then Actions → "Is the album up?" → Run workflow, once, and check
  it is green.

- [ ] **9. Protect the repository.** GitHub → Settings → Password and authentication: two-factor on (and for anyone
  else with write access). Repository → Settings → Branches → Add rule for `main`, and again for `staging`: "Require a
  pull request before merging", "Require status checks to pass" with **`test`** and **`docker`**. Settings → Code
  security: turn on **Dependabot alerts** and **Dependabot security updates**.

## Make the album survivable (this month)

- [ ] **10. A copy outside the AWS account.** Pick Way 1 (a second account owned by a family member, replication) or
  Way 2 (a USB drive kept at their house, twice a year): [SECOND-COPY.md](SECOND-COPY.md).

- [ ] **11. Put the server's own files in the safety copy, encrypted.** You and one family member each run
  `gpg --quick-gen-key "Name <email>"` and `gpg --armor --export email > name.asc` on your own computers; copy the
  `.asc` files to the server, then:

  ```bash
  cat stephen.asc cousin.asc | sudo tee /etc/photoalbum-bundle-recipients.asc > /dev/null
  echo 'SAFETY_COPY_BUNDLE_RECIPIENTS=/etc/photoalbum-bundle-recipients.asc' | sudo tee -a /etc/photoalbum-safety-copy.env
  ```

  The next morning, `sudo grep 'server files' /var/log/photoalbum-safety-copy.log` should show a line.

- [ ] **12. Fill in [IF-STEPHEN-IS-UNAVAILABLE.md](IF-STEPHEN-IS-UNAVAILABLE.md)**: who holds the emergency copy of the
  logins (AWS root, registrar, GitHub, Play Console with the upload keystore, mail provider, server SSH key). Give that
  person the page.

- [ ] **13. Run the quick restore drill** ([RESTORE-DRILL.md](RESTORE-DRILL.md)), and write the result in its table.
  Book the full drill (about $25, two days) for a quiet month this year.

## Tighten (when there is time)

- [ ] **14. Restrict the deploy key to deploying.** [DEPLOY.md](DEPLOY.md), "A deploy key that can only deploy":
  a `photoalbum-deploy` user, the gate script, one sudoers line, the key's forced command, then change the
  `DEPLOY_USER` secret and remove the key from the old user. Test by re-running the last "Deploy staging" job.

- [ ] **15. If the Option 2 stack (`album-originals`) already exists**, apply its new read-only permission for the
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

- [ ] **16. Tidy old backups.** Old deploy dumps of both instances, mixed, in the shared folder, and any full photo
  tarballs from the old local-backup script:

  ```bash
  ls -la /cieply/sites/cieply.com/backups/ | head; sudo du -sh /cieply/sites/cieply.com/backups/
  sudo find / -xdev -name 'photos-*.tgz' -size +100M 2>/dev/null
  ```

  Once the new per-instance folders hold a few dumps each and the safety copy is running, delete the old
  `db-pre-deploy-20*.sql.gz` files directly in `backups/` and the `photos-*.tgz` tarballs. If the old
  `~/backup-album.sh` cron line still exists (`sudo crontab -l -u album; crontab -l`), replace it with the database-only
  script of [DEPLOY.md](DEPLOY.md) §9.

- [ ] **17. Merge `main` into `staging` before any release with a migration**, and let staging deploy first: staging is
  only a rehearsal when it runs what live is about to.
