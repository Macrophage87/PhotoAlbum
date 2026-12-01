# A copy outside the AWS account

Every copy of the photographs is in **one AWS account**: the server's disk, the originals bucket (storage Option 2)
and the locked safety copy in another region. Another region protects against a region going down. It does not
protect against losing the account, which takes all three at once:

- the card on the account expires or is cancelled and the bills go unpaid while the only admin is ill, away or has
  died; AWS suspends, then closes, the account;
- someone gets the account's root login or an admin's keys (a phished password, a leaked key). They can lift a
  GOVERNANCE lock, and delete everything;
- the account is closed by mistake, or by AWS after a dispute.

Object Lock does not outlive the account. So keep **one more copy that is not in it**, held by somebody other than
Stephen. Two ways, either is fine; the first is less work once set up, the second needs no AWS knowledge.

Whichever you choose, also, today: in the AWS console under **Account → Alternate contacts**, add a second family
member as the billing and security contact, and give the account a second payment card (Billing → Payment methods).

## Way 1: a second AWS account, owned by another family member

S3 copies every new photo into a bucket in their account by itself (replication), and nothing done in the album's
account can delete it.

1. The family member makes their own AWS account (their email, their card; a few dollars a month for a 500 GB album in
   Deep Archive) and turns on two-factor sign-in for its root user.
2. In their account, they make a bucket in a third region, with **Versioning** and **Object Lock** on (default
   retention: Governance, 90 days), and a bucket policy that lets the album's account write replicas into it. AWS's
   guide: "Configuring replication for buckets in different accounts" (S3 User Guide). The policy names the role
   created in step 3.
3. In the album's account, on the **safety-copy bucket**, Management → Replication rules → Create: destination "a
   bucket in another account", their bucket, "Change object ownership to destination bucket owner", storage class
   **Glacier Deep Archive**, and turn on "Replicate existing objects" (a one-off Batch Operations job) so the copy
   starts complete. Let the console create the IAM role.
4. A week later, they list their bucket (`aws s3 ls s3://their-bucket/PhotoAlbum-live/ --recursive --summarize`) and
   compare the count with `last-success.json` in the safety copy.

Delete markers are not replicated by default, so a photo deleted in the album stays in their copy; it is kept until
they delete it. They should do nothing else with the bucket, and keep their own login safe: this copy is only as safe
as their account.

## Way 2: a drive kept at somebody else's house

Twice a year, copy the album onto a USB drive and give it to a family member to keep, away from Stephen's house.

1. Buy a USB disk twice the size of the album (the Admin page shows the size; `sudo du -sh` of the photos folder on the
   server). An encrypted one is better; otherwise format it with LUKS or BitLocker and keep the password in the family
   password manager.
2. On a computer that can SSH to the server as Stephen's login (which has sudo), copy the **live photos** and the newest
   deploy dump onto the drive. The photos folder is the one `docker volume inspect photoalbum-live_photos` names
   (or the drive MOVE-MEDIA.md moved it to):

   ```bash
   rsync -a --info=progress2 --rsync-path="sudo rsync" stephen@server:/var/lib/docker/volumes/photoalbum-live_photos/_data/ /media/drive/photos/
   ssh stephen@server 'sudo sh -c "cat \$(ls -1 /cieply/sites/cieply.com/backups/PhotoAlbum-live/db-pre-deploy-*.sql.gz | tail -n 1)"' > /media/drive/db-$(date +%F).sql.gz
   ```

   (With storage Option 2 the older originals are in S3, not on the disk: add
   `aws s3 sync s3://<originals bucket>/live/ /media/drive/photos/`.)
3. Check it, with the drill, on that computer if it has Docker:
   `deploy/restore-drill.sh /media/drive/db-pre-deploy-….sql.gz /media/drive/photos`.
4. Put the drive's date on a label, give it to the family member, and take back the previous one to reuse next time.

A drive is offline: nothing that happens online can reach it. Its weakness is being six months old.

## What else must survive

Photos and the database are not enough to bring the album back. Also outside the account, with the same person:

- the encrypted server bundle (`.env` with `FORGET_KEY`, the nginx site; [SAFETY-COPY.md](SAFETY-COPY.md), step 8) and
  a private key that opens it;
- the logins: AWS root, the domain registrar, GitHub, the Google Play console and its upload keystore, the mail
  provider. See [IF-STEPHEN-IS-UNAVAILABLE.md](IF-STEPHEN-IS-UNAVAILABLE.md).
