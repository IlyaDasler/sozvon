#!/usr/bin/env bash
# Optional integration test. Only disposable local storage and a random test password.
set -euo pipefail
# Do not inherit any rclone remotes, options or credentials from the user.
for name in "${!RCLONE_@}"; do unset "$name"; done
script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/backup-offsite.sh"
umask 077
work=$(mktemp -d)
work=$(cd "$work" && pwd)
trap 'rm -rf "$work"' EXIT
cd "$work"
export BACKUP_DIR=backups OFFSITE_REMOTE='testcrypt:snapshots' RCLONE_CONFIG=./test.conf OFFSITE_KEEP_DAYS=14
# Relative paths also work under Git Bash without rewriting rclone filter patterns.
export MSYS2_ARG_CONV_EXCL='*' TMPDIR=.
mkdir -p backups/{files,avatars,banners,wallpapers} encrypted
touch "$RCLONE_CONFIG"
printf '[testcrypt]\ntype = crypt\nremote = ./encrypted\npassword = %s\n' \
  "$(openssl rand -hex 24 | rclone obscure -)" > "$RCLONE_CONFIG"
file=files/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
banner=banners/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.gif
wall=wallpapers/cccccccccccccccccccccccccccccccc.png
avatar=avatars/dddddddddddddddddddddddddddddddd.webp
expired=files/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
snapshot=sozvon-2026-01-02-00-00-00.123456789.db
obsolete=sozvon-2025-01-02-00-00-00.123456789.db
for name in "$file" "$banner" "$wall" "$avatar" "$expired" "$snapshot" "$obsolete" files/.temp.partial secret.key; do
  printf "test:%s" "$name" >"backups/$name"
done
touch -t 202001010100 "backups/$file" "backups/$expired" "backups/$obsolete"
bash "$script"
rclone copy "$OFFSITE_REMOTE" first
for name in "$file" "$banner" "$wall" "$avatar" "$expired" "$snapshot" "$obsolete"; do
  cmp "backups/$name" "first/$name"
done
[[ ! -e first/files/.temp.partial && ! -e first/secret.key ]]
rm "backups/$expired" "backups/$obsolete"
bash "$script"
rclone copy "$OFFSITE_REMOTE" second
[[ ! -e "second/$expired" && ! -e "second/$obsolete" ]]
for name in "$file" "$banner" "$wall" "$avatar" "$snapshot"; do
  cmp "backups/$name" "second/$name"
done
echo 'Local crypt round-trip and selective retention passed'
