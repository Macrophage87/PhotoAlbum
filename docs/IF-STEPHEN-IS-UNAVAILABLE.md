# If Stephen is unavailable

For the family member, or the helper they bring in, who has to look after the album when Stephen cannot. Read it once
now, while he can answer questions. It assumes nothing about computers beyond following steps carefully.

## First: nothing is urgent unless the album is down

The album runs by itself. Photos are copied every night to a locked archive. If the album works, the only things that
must not be missed are **the bills**: if the AWS account goes unpaid long enough, AWS closes it, and the server, the
photos and the archive go with it. Make sure the AWS bill and the domain renewal are paid (next section).

## What you need, and where it is

Stephen keeps these in his password manager; the family's emergency copy is with: ______________________ (fill in).

| What | Why |
|---|---|
| AWS root login (email, password, two-factor device) | pays for and runs everything: the server and every copy of the photos |
| Domain registrar login for cieply.com | the address; it expires if not renewed |
| GitHub login for the `Macrophage87` account | the album's code, and its automatic deploys |
| Google Play Console login, and the app's upload keystore and password | updates to the phone app |
| The mail provider's login (the account that sends sign-in emails) | without it, nobody can sign in |
| A private GPG key that opens the server bundle | `.env`: the album's own keys and passwords, needed to rebuild it |
| SSH key for the server | to log in to it |

Ask Stephen now to name a second person as **alternate billing and security contact** on the AWS account, and to give
that person their own GPG key in the server bundle ([SAFETY-COPY.md](SAFETY-COPY.md), step 8).

## Keeping it running

- **Bills:** AWS (monthly, by card), the domain (yearly). Update the card before it expires.
- **Emails from healthchecks.io or GitHub** saying a check failed: [MONITORING.md](MONITORING.md) lists what each one
  means and the first thing to do. Most are fixed by restarting the album (below).
- **Restarting the album:** log in to the server (`ssh` with the server key), then
  `cd /cieply/sites/cieply.com/PhotoAlbum-live && docker compose up -d`.
- **Updates:** none are needed for the album to keep working. Do not merge code changes you do not understand; every
  merge to `main` is deployed to the family's album automatically.

[SERVER.md](SERVER.md) describes the server: where everything is, what runs when, and the everyday commands.

## If the server is lost

Everything can be rebuilt from the safety copy, by someone who can follow [DEPLOY.md](DEPLOY.md) (a technically minded
friend or a paid helper, a day's work plus up to two days' waiting for the archive):

1. A new server: DEPLOY.md steps 1 to 6 (nginx, the same two folder names as in SERVER.md).
2. The server's own files from the newest server bundle in the safety-copy bucket (`PhotoAlbum-live/server-bundle/`),
   opened with a private key: `gpg -d server-bundle-DATE.tar.gz.gpg | tar -xzf -`. That gives back `.env` (with
   `FORGET_KEY`) and the nginx site.
3. The photos and database: [SAFETY-COPY.md](SAFETY-COPY.md), "Getting everything back", then DEPLOY.md §9 "To restore
   on a new server". [RESTORE-DRILL.md](RESTORE-DRILL.md) checks what came back.
4. Point cieply.com at the new server (the registrar's DNS settings).

If the AWS account itself is gone, the same steps work from the copy outside it ([SECOND-COPY.md](SECOND-COPY.md)), if
there is one.

## If the album should be closed down

Download everything first (the safety copy, or a copy of the photos folder), tell the family, then cancel the server.
The safety-copy bucket keeps everything locked for 90 days after the last night it ran, and then lets go of deleted
files over the following months; it can only be emptied by an admin after that.
