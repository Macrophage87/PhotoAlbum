# Rehearsing a restore

A backup nobody has restored is a hope. [`deploy/restore-drill.sh`](../deploy/restore-drill.sh) loads a database dump
into a throwaway Postgres (no network, its own scratch folder, removed afterwards) and checks the photographs against
it: every original the database knows is in the media folder, at the size it was uploaded, and with the sha256 the
album recorded when it came in (a sample, or all with `HASH_SAMPLE=all`). It changes nothing of the album. It ends with
`drill passed`, or a list of what is wrong.

Do the quick drill **every three months** and the full one **once a year**, and write the date and result in the table
at the bottom (in a pull request). Either can be done by anyone with SSH access and these pages.

## The quick drill: last night's dump against the live photos (minutes, free)

On the server, as root (`sudo -i` first):

```bash
cd /cieply/sites/cieply.com/PhotoAlbum-live
DUMP=$(ls -1 /cieply/sites/cieply.com/backups/PhotoAlbum-live/db-pre-deploy-*.sql.gz | tail -n 1)
MEDIA=$(docker inspect "$(docker compose ps -q app)" --format '{{range .Mounts}}{{if eq .Destination "/data/photos"}}{{.Source}}{{end}}{{end}}')
COMPARE_APP_DIR="$PWD" deploy/restore-drill.sh "$DUMP" "$MEDIA"
```

It proves the newest dump loads cleanly into a fresh Postgres, prints its table counts beside the running album's
(the running one has a little more: what was added since the dump), and that the photos on the disk match the database.
Originals that storage Option 2 has moved to S3 are counted and skipped here. It needs a few GB free in `/var/tmp`
(about twice the dump's size).

## The full drill: everything back from the safety copy (two days, about $25 for 500 GB)

This is the disaster: the server is gone. Do it on a **new, temporary** EC2 instance (or any Linux machine with Docker
and enough disk for the library), never on the album's server, with an AWS login that may restore (not the server's
role). Bulk retrieval takes up to 48 hours; the cost is in [SAFETY-COPY.md](SAFETY-COPY.md), "What it costs".

As root there too (`sudo -i`):

```bash
git clone https://github.com/Macrophage87/PhotoAlbum.git && cd PhotoAlbum
export SAFETY_COPY_BUCKET=<the bucket> SAFETY_COPY_REGION=us-east-2 SAFETY_COPY_PREFIX=PhotoAlbum-live
deploy/safety-copy-restore.sh request
deploy/safety-copy-restore.sh status                     # again the next day, until "still waiting: 0"
deploy/safety-copy-restore.sh download /restore
deploy/restore-drill.sh /restore/db-*.sql.gz /restore/media /restore/last-success.json
```

With the receipt given, the drill also checks the file count against what the copy said it held, and an original that
was only in S3 must have come back too. Then go one step further and start the album from it, as
[DEPLOY.md](DEPLOY.md) §9 "To restore on a new server" says (with a test `.env`: another `APP_URL`, `SMTP_HOST` empty
so nobody is emailed), sign in with the link from the log, and look at a few photos. Write down every step that was
unclear and fix the page. Then **terminate the instance and delete its volumes**: it holds a full copy of the family's
photographs and every member's address.

If the server bundle is set up ([SAFETY-COPY.md](SAFETY-COPY.md), step 8), open the newest one too, with your own
private key, to prove it can be: `gpg -d server-bundle-*.tar.gz.gpg | tar -tzf -` lists the files.

## Results

| Date | Drill | Who | Result | Notes |
|---|---|---|---|---|
| | | | | |
