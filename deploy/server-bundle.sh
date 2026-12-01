#!/usr/bin/env bash
# Pack the files that exist only on the album's server (they are in no database dump and no photo folder) into one
# archive, encrypted to the GPG public keys in a file, so the album can be rebuilt by somebody holding one of the
# matching private keys. deploy/safety-copy.sh runs it every night when SAFETY_COPY_BUNDLE_RECIPIENTS is set, and adds
# the result to the safety copy. docs/IF-STEPHEN-IS-UNAVAILABLE.md says who holds a key and how to open it.
#
#   deploy/server-bundle.sh /etc/photoalbum-bundle-recipients.asc /tmp/bundle.tar.gz.gpg
#
# What goes in, when it exists (SERVER_BUNDLE_PATHS, space-separated, replaces the list):
#   every PhotoAlbum* checkout's .env and docker-compose.override.yml beside APP_DIR (FORGET_KEY, SMTP, keys),
#   /etc/photoalbum-*, /etc/cron.d/photoalbum-*, /etc/logrotate.d/photoalbum*, /etc/sudoers.d/photoalbum*,
#   /etc/systemd/system/photoalbum-*, nginx's site files, and certbot's renewal settings (not its private keys:
#   a new certificate is one command, and a leaked key is worse than a missing one).
#
# Runs as root. Nothing unencrypted is written to disk.
set -euo pipefail

RECIPIENTS="${1:?say which file holds the public keys}"
OUT="${2:?say where to write the encrypted archive}"
: "${APP_DIR:?set APP_DIR, the live checkout}"
if [ ! -s "$RECIPIENTS" ]; then echo "!! $RECIPIENTS is empty or missing" >&2; exit 1; fi

SITES=$(dirname "$APP_DIR")
DEFAULT_PATHS="$SITES/PhotoAlbum*/.env $SITES/PhotoAlbum*/docker-compose.override.yml /etc/photoalbum-* /etc/cron.d/photoalbum-*
  /etc/logrotate.d/photoalbum* /etc/sudoers.d/photoalbum* /etc/systemd/system/photoalbum-* /etc/nginx/sites-available
  /etc/nginx/nginx.conf /etc/letsencrypt/renewal"
FILES=()
# shellcheck disable=SC2086 # the list is globbed on purpose
for f in ${SERVER_BUNDLE_PATHS:-$DEFAULT_PATHS}; do
  if [ -e "$f" ]; then FILES+=("$f"); fi
done
if [ "${#FILES[@]}" = 0 ]; then echo "!! none of the server's own files were found" >&2; exit 1; fi

# A keyring of its own, thrown away afterwards, holding only the recipients' public keys.
GNUPGHOME=$(mktemp -d)
export GNUPGHOME
trap 'rm -rf "$GNUPGHOME"' EXIT
gpg --batch --quiet --import "$RECIPIENTS"
RCPT=()
while read -r fpr; do RCPT+=(--recipient "$fpr"); done < <(gpg --batch --with-colons --list-keys | awk -F: '$1 == "pub" {p = 1; next} $1 == "fpr" && p {print $10; p = 0}')
if [ "${#RCPT[@]}" = 0 ]; then echo "!! no public keys in $RECIPIENTS" >&2; exit 1; fi

umask 077
tar -czf - --absolute-names "${FILES[@]}" |
  gpg --batch --yes --trust-model always --encrypt "${RCPT[@]}" --output "$OUT.partial"
mv "$OUT.partial" "$OUT"
echo "== server files: ${#FILES[@]} paths, encrypted to $((${#RCPT[@]} / 2)) keys =="
