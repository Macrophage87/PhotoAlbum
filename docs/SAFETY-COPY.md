# The safety copy in Glacier Deep Archive

Every night the album's server sends a copy of every photo, clip and scan, and a dump of the database, to Amazon S3
Glacier Deep Archive in another AWS region. Nothing changes for anyone using the album: the server keeps working
exactly as before, and the copy sits there for the day the server or its disk is lost, or someone deletes too much.

**It does not survive losing the AWS account.** The copy, the server and (with storage Option 2) the originals bucket
are all in the same account. An account that is closed, suspended over an unpaid card, or taken over by someone with
the root login takes every one of them at once: Object Lock does not outlive the account, and an admin may lift a
GOVERNANCE lock. [SECOND-COPY.md](SECOND-COPY.md) says how to keep one more copy outside it; do that too.

What is in the repository:

| File | What it is |
|---|---|
| [`infra/aws/safety-copy/safety-copy.yaml`](../infra/aws/safety-copy/safety-copy.yaml) | CloudFormation: the bucket, its lock and clean-up rules, and the server's permission to write to it |
| [`deploy/safety-copy.sh`](../deploy/safety-copy.sh) | The nightly job, run by cron on the server |
| [`deploy/safety-copy-restore.sh`](../deploy/safety-copy-restore.sh) | Getting everything back after a disaster |

This is separate from the local dumps of [DEPLOY.md §9](DEPLOY.md#9-backups), which are on the same disk as the
album and good for undoing a mistake quickly. Keep both.

## How it protects the photos

- **Another region.** The album's server runs on EC2. The bucket goes in a different region, so a regional outage
  cannot take both.
- **Locked.** S3 Object Lock keeps every version the job writes for 90 days (`LockDays`), whatever happens on the
  server. The server's role may add files and mark them deleted, but it is explicitly denied deleting a stored
  version, shortening a lock, reading files back out of the archive, or changing the bucket's settings. Someone who
  broke into the server could not erase the copy.
- **Versioned.** A photo the album deletes gets a delete marker in the copy; the file itself stays for 180 days
  (`KeepDeletedDays`) and then goes, so the copy does not keep a removed or forgotten photo for ever. A
  database dump is kept for 90 days (`DatabaseDumpDays`), then 180 more underneath a delete marker.
- **Checked before it mirrors.** The job refuses to run against a folder without the album's `.album-install-id`,
  and if the media suddenly has many fewer files than the night before (more than 10% and more than 100 files) it
  copies what is there but marks nothing deleted, and fails, so an unmounted drive is noticed instead of mirrored.
- **Encrypted** at rest (SSE-S3), reachable only over HTTPS, never public.

## With storage Option 2

When the album keeps older originals in S3 ([ORIGINALS-ON-S3.md](ORIGINALS-ON-S3.md), `STORAGE_DRIVER=tiered`), they are
no longer on the server's disk, so the job copies the originals bucket too. Nothing to configure: it reads
`STORAGE_DRIVER`, `ORIGINALS_S3_BUCKET`, `ORIGINALS_S3_PREFIX` and `AWS_REGION` from the instance's `.env`, and copies
S3 to S3 into `<prefix>/originals/` in Deep Archive, under the same guard against a sudden drop. The read permission
comes from Option 2's own policy on the same instance role. A restore puts those originals back in the media folder,
where the album finds them under either storage driver. Each original copied this way costs about $0.03 per GB once
(moving it between regions, plus Glacier Instant Retrieval's read fee), on top of the costs below.

What is **not** in it unless you set it up: `.env` (with `FORGET_KEY`, the mail password and the other keys), the nginx
site, the cron entries and this job's own settings. Step 8 below adds them, encrypted to keys held by family members;
without it, keep them where DEPLOY.md says, apart from the album.

## Telling the family

The album cannot see the nightly job, so once it is set up add `SAFETY_COPY_ENABLED=true` to the album's `.env` and
restart. The Privacy page then says that photos and the database are copied to Amazon, and that something deleted
stays in the copy for up to 180 days (a database dump, which holds names, email addresses and face data, up to 270)
and that nobody can shorten that. If you deploy the stack with other `KeepDeletedDays` or `DatabaseDumpDays`, change
the numbers at the top of `src/app/privacy/page.tsx` to match.

## What it costs

Approximate US list prices for a 500 GB album of about 125,000 photos (a 4 MB phone photo, with its two web copies,
is three files):

| | Cost |
|---|---|
| Keeping the copy | about **$0.50 a month** ($1 per TB) |
| Each new photo | about $0.0002 once (three uploads at $0.05 per 1,000), then $0.000004 a month |
| Sending the existing library the first time | about **$30 once**: $10 to move 500 GB between regions, $19 for ~375,000 uploads |
| A full recovery (Bulk, within 48 hours) | about $25: $1.25 to restore 500 GB, $9 in requests, $10 to move it back |
| A full recovery (Standard, within 12 hours) | about $60 |

Deep Archive charges for at least 180 days per file, so a photo deleted soon after it was copied still costs
180 days of storage: a fraction of a cent.

The first copy of a big library takes a few hours; the job holds a lock so the next night's run waits its turn.

## Setting it up

You need an AWS login allowed to create CloudFormation stacks, S3 buckets and IAM roles, and the AWS CLI on your own
computer (or CloudShell in the console).

**1. Pick the region.** Any region other than the server's: see the server's region in the EC2 console. For a server
in `us-east-1`, `us-west-2` is a good choice.

**2. Does the server have a role?** In the EC2 console, select the instance; **IAM Role** is on the Security tab.
Note its name. If it is empty, leave `WriterRoleName` out below and the stack makes one.

**3. Create the stack** in the backup region:

```bash
aws cloudformation deploy \
  --region us-west-2 \
  --stack-name photoalbum-safety-copy \
  --template-file infra/aws/safety-copy/safety-copy.yaml \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides WriterRoleName=the-role-from-step-2
aws cloudformation describe-stacks --region us-west-2 --stack-name photoalbum-safety-copy --query 'Stacks[0].Outputs'
```

The other parameters (`LockMode`, `LockDays`, `KeepDeletedDays`, `DatabaseDumpDays`, `BucketName`) have sensible
defaults; the template explains each. `LockMode=COMPLIANCE` makes the lock binding even on the account's root user,
and cannot be loosened afterwards: start with the default `GOVERNANCE`.

If the stack made the role (no `WriterRoleName`), attach it: EC2 console, the instance, **Actions → Security →
Modify IAM role**, choose the `InstanceProfile` from the outputs.

**4. Configure the server.** As root on the server, write `/etc/photoalbum-safety-copy.env` with the outputs:

```bash
sudo install -m 600 /dev/null /etc/photoalbum-safety-copy.env
sudo tee /etc/photoalbum-safety-copy.env > /dev/null <<'EOF'
APP_DIR=/cieply/sites/cieply.com/PhotoAlbum-live
SAFETY_COPY_BUCKET=the-BucketName-output
SAFETY_COPY_REGION=us-west-2
EOF
```

**5. Install the scripts and run it once by hand** and watch it (the first run sends the whole library). Root runs a
copy kept outside the checkout, so a change merged to the repository does not run as root on the server until you
have read it and installed it ([MONITORING.md](MONITORING.md), "Updating the installed scripts"):

```bash
sudo install -d -m 755 /usr/local/lib/photoalbum
sudo install -m 755 /cieply/sites/cieply.com/PhotoAlbum-live/deploy/{safety-copy.sh,server-bundle.sh,album-check.sh} /usr/local/lib/photoalbum/
sudo /usr/local/lib/photoalbum/safety-copy.sh
```

It ends with `== … done ==`. If AWS refuses it, the instance has no role yet or is not using it: check step 2 or 3.

**6. Run it every night:**

```bash
echo '15 4 * * * root /usr/local/lib/photoalbum/safety-copy.sh >> /var/log/photoalbum-safety-copy.log 2>&1' | sudo tee /etc/cron.d/photoalbum-safety-copy
sudo install -m 644 /cieply/sites/cieply.com/PhotoAlbum-live/deploy/logrotate/photoalbum /etc/logrotate.d/photoalbum
```

4:15 is after the local backup of DEPLOY.md §9. Only the live instance needs a copy; staging's data is a rehearsal.
The logrotate file keeps eight weeks of the log, compressed.

**7. Be told when it stops.** Make a free check at [healthchecks.io](https://healthchecks.io) (Period 1 day, Grace
6 hours, email to you and to a second family member), and put its address in the config:

```bash
echo 'SAFETY_COPY_PING_URL=https://hc-ping.com/your-check-uuid' | sudo tee -a /etc/photoalbum-safety-copy.env
```

The job reports its start, every failure at once (with healthchecks.io), and success at the end; a night that never
reports is emailed about after the grace time. Until the address is set, the copy is still made but every run ends as
failed and says why (`SAFETY_COPY_PING_URL=none` opts out, which is not advised).

**8. Put the server's own files in it too** (recommended). Each person who should be able to rebuild the album makes a
GPG key on their own computer (`gpg --quick-gen-key "Name <email>"`, then `gpg --armor --export email > name.asc`)
and sends you the `.asc` file; the private half never leaves them. On the server:

```bash
cat stephen.asc cousin.asc | sudo tee /etc/photoalbum-bundle-recipients.asc > /dev/null
echo 'SAFETY_COPY_BUNDLE_RECIPIENTS=/etc/photoalbum-bundle-recipients.asc' | sudo tee -a /etc/photoalbum-safety-copy.env
```

Every night [`deploy/server-bundle.sh`](../deploy/server-bundle.sh) packs both instances' `.env` and compose overrides,
`/etc/photoalbum-*`, the cron, logrotate, sudoers and systemd files, the nginx sites and certbot's renewal settings,
encrypts them to those keys, and the job puts them in `<prefix>/server-bundle/`. Opening one:
`gpg -d server-bundle-DATE.tar.gz.gpg | tar -xzf -` ([IF-STEPHEN-IS-UNAVAILABLE.md](IF-STEPHEN-IS-UNAVAILABLE.md)).

## Checking on it

```bash
sudo tail -n 20 /var/log/photoalbum-safety-copy.log
aws s3 cp s3://the-bucket/PhotoAlbum-live/last-success.json - --region us-west-2
```

`last-success.json` says when the last run finished and how many files and bytes it covered. The health check
([MONITORING.md](MONITORING.md)) also fails when it is more than 30 hours old.

If the log says the media shrank: look at whether the drive is mounted and the album looks right. If a lot really
was deleted, run once with `SAFETY_COPY_SHRINK_LIMIT=100` in front of the command.

## Getting everything back

Deep Archive files are not readable straight away. Each one is asked for, and S3 makes a readable copy within 48
hours (Bulk) or 12 hours (Standard). Run these on the new server, as a user with an admin's AWS credentials (the
server's own role is not allowed to restore), with `SAFETY_COPY_BUCKET`, `SAFETY_COPY_REGION` and
`SAFETY_COPY_PREFIX=PhotoAlbum-live` set:

```bash
deploy/safety-copy-restore.sh request              # RESTORE_TIER=Standard for 12 hours instead of 48
deploy/safety-copy-restore.sh status               # until "still waiting: 0"
deploy/safety-copy-restore.sh download /restore    # media into /restore/media, the newest dump beside it
```

Check what came back before using it (a few minutes; [RESTORE-DRILL.md](RESTORE-DRILL.md)):

```bash
deploy/restore-drill.sh /restore/db-*.sql.gz /restore/media /restore/last-success.json
```

Then follow DEPLOY.md §9, "To restore on a new server", with the dump from `/restore`. Put `.env` back first, with its
`FORGET_KEY` (from the server bundle, step 8, or wherever you keep it). The photos go into the new checkout's own
photos volume, owned by the album's user (uid 1000), with the volume asked of Docker rather than typed:

```bash
cd /cieply/sites/cieply.com/PhotoAlbum-live && docker compose create
sudo env APP_DIR="$PWD" deploy/safety-copy-restore.sh put-back /restore
```

`download` already gives the files to uid 1000; copying by hand with `cp -a` from a download made by an older copy of
the script would leave them root's, and every upload after the restore would fail: `put-back` sets the owner again.

### Going back further than last night

The bucket keeps older versions, so a photo deleted or a database from weeks ago (within the times above) can be
brought back too. List what there is, restore that version, then fetch it:

```bash
aws s3api list-object-versions --bucket the-bucket --prefix db/PhotoAlbum-live/ --region us-west-2
aws s3api restore-object --bucket the-bucket --key KEY --version-id VERSION --region us-west-2 \
  --restore-request '{"Days":7,"GlacierJobParameters":{"Tier":"Bulk"}}'
aws s3api get-object --bucket the-bucket --key KEY --version-id VERSION --region us-west-2 out.file
```

The media and the database belong together; restore both from the same night (see MOVE-MEDIA.md, "Photos are there
but the album does not know them").

## Changing or removing it

Change a parameter with the same `aws cloudformation deploy` command. Deleting the stack removes the role and the
policy but **keeps the bucket and everything in it**, on purpose. Emptying it takes an admin who may bypass a
GOVERNANCE lock, after each version's lock has run out under COMPLIANCE.
