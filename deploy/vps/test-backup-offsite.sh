#!/usr/bin/env bash
set -euo pipefail

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
script="$repo_dir/deploy/vps/backup-offsite.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

mkdir -p "$tmp/bin" "$tmp/backups/files" "$tmp/backups/avatars"
touch "$tmp/rclone.conf" "$tmp/backups/sozvon-2026-11-27-04-00-00.db"
touch "$tmp/backups/files/attachment-id" "$tmp/backups/files/.sozvon-file-in-progress.partial"

cat > "$tmp/bin/rclone" <<'MOCK_RCLONE'
#!/usr/bin/env bash
set -euo pipefail
case "$1" in
  config)
    printf '[sozvon-crypt]\ntype = %s\nfilename_encryption = %s\ndirectory_name_encryption = %s\nno_data_encryption = %s\n' \
      "${MOCK_TYPE:-crypt}" "${MOCK_FILENAME:-standard}" "${MOCK_DIRECTORY:-true}" "${MOCK_NO_DATA:-false}"
    ;;
  copy)
    printf '%s\n' "$*" >> "$MOCK_LOG"
    if [[ "$*" == *"/sozvon-*.db"* ]]; then
      [[ "${FAIL_AT:-}" != database ]]
    else
      [[ "${FAIL_AT:-}" != media ]]
    fi
    ;;
  lsf)
    printf '%s\n' "$*" >> "$MOCK_LOG"
    cat "$MOCK_OLD"
    [[ "${FAIL_AT:-}" != list ]]
    ;;
  delete)
    printf '%s\n' "$*" >> "$MOCK_LOG"
    while [[ $# -gt 0 && "$1" != --files-from-raw ]]; do shift; done
    cat "$2" > "$MOCK_DELETED"
    [[ "${FAIL_AT:-}" != delete ]]
    ;;
  *)
    echo "unexpected rclone command: $*" >&2
    exit 2
    ;;
esac
MOCK_RCLONE
chmod +x "$tmp/bin/rclone"

export PATH="$tmp/bin:$PATH"
export MOCK_LOG="$tmp/rclone.log"
export BACKUP_DIR="$tmp/backups"
export OFFSITE_REMOTE='sozvon-crypt:sozvon-backups'
export RCLONE_CONFIG="$tmp/rclone.conf"
BASH_BIN=$(command -v bash)

if PATH='/usr/bin:/bin' BACKUP_DIR="$BACKUP_DIR" RCLONE_CONFIG="$RCLONE_CONFIG" "$BASH_BIN" "$script" >"$tmp/missing-rclone.log" 2>&1; then
  echo 'configured offsite backup reported success without rclone' >&2
  exit 1
fi
grep -q 'rclone не установлен при настроенном конфиге' "$tmp/missing-rclone.log"

if MOCK_TYPE=s3 bash "$script" >"$tmp/plain.log" 2>&1; then
  echo 'plain S3 remote was accepted' >&2
  exit 1
fi
if grep -q '^copy ' "$MOCK_LOG" 2>/dev/null; then
  echo 'plain S3 remote received backup data' >&2
  exit 1
fi

if OFFSITE_REMOTE='sozvon-crypt:' bash "$script" >"$tmp/root-path.log" 2>&1; then
  echo 'crypt remote root was accepted for upload and retention' >&2
  exit 1
fi
if grep -Eq '^(copy|delete) ' "$MOCK_LOG" 2>/dev/null; then
  echo 'crypt remote root was used for upload or retention' >&2
  exit 1
fi
if OFFSITE_REMOTE='sozvon-crypt:../other-backups' bash "$script" >"$tmp/traversal-path.log" 2>&1; then
  echo 'crypt remote parent traversal was accepted for upload and retention' >&2
  exit 1
fi
if grep -Eq '^(copy|delete) ' "$MOCK_LOG" 2>/dev/null; then
  echo 'crypt remote parent traversal was used for upload or retention' >&2
  exit 1
fi

if MOCK_NO_DATA=true bash "$script" >"$tmp/no-encryption.log" 2>&1; then
  echo 'crypt remote with data encryption disabled was accepted' >&2
  exit 1
fi
if grep -q '^copy ' "$MOCK_LOG" 2>/dev/null; then
  echo 'unencrypted crypt remote received backup data' >&2
  exit 1
fi

if MOCK_FILENAME=off bash "$script" >"$tmp/plain-names.log" 2>&1; then
  echo 'crypt remote with plaintext filenames was accepted' >&2
  exit 1
fi
if grep -q '^copy ' "$MOCK_LOG" 2>/dev/null; then
  echo 'crypt remote with plaintext filenames received backup data' >&2
  exit 1
fi

export MOCK_OLD="$tmp/old"
export MOCK_DELETED="$tmp/deleted"
export OFFSITE_KEEP_DAYS=14
kept=files/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
touch "$BACKUP_DIR/$kept"
cat > "$tmp/expected" <<'EXPIRED'
sozvon-2025-01-02-00-00-00.123456789.db
files/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
banners/cccccccccccccccccccccccccccccccc.gif
EXPIRED
cat "$tmp/expected" > "$MOCK_OLD"
printf '%s\n' "$kept" 'sozvon-2026-11-27-04-00-00.db' 'other/notes' 'avatars/../important' 'files/foreign' >> "$MOCK_OLD"

for stage in media database list; do
  : > "$MOCK_LOG"
  if FAIL_AT="$stage" bash "$script" >"$tmp/failure.log" 2>&1; then
    echo "ignored $stage failure" >&2
    exit 1
  fi
  if grep -q '^delete ' "$MOCK_LOG"; then exit 1; fi
  case "$stage" in
    media) [[ $(wc -l < "$MOCK_LOG") -eq 1 ]] ;;
    database) [[ $(wc -l < "$MOCK_LOG") -eq 2 ]] ;;
    list) [[ $(wc -l < "$MOCK_LOG") -eq 3 ]] ;;
  esac
done
if OFFSITE_KEEP_DAYS=0 bash "$script" >"$tmp/retention.log" 2>&1; then exit 1; fi
: > "$MOCK_LOG"
bash "$script" >"$tmp/crypt.log" 2>&1
mapfile -t calls < "$MOCK_LOG"
[[ ${#calls[@]} -eq 4 ]]
[[ ${calls[0]} == "copy "*"--filter - *.partial"*"--filter - ** $BACKUP_DIR $OFFSITE_REMOTE" ]]
for folder in files avatars banners wallpapers; do
  [[ ${calls[0]} == *"--filter + /$folder/*"* ]]
done
[[ ${calls[1]} == "copy "*"--include /sozvon-*.db $BACKUP_DIR $OFFSITE_REMOTE" ]]
[[ ${calls[2]} == "lsf "*"--min-age 14d "* ]]
[[ ${calls[3]} == "delete "*"--files-from-raw "* ]]
cmp "$tmp/expected" "$MOCK_DELETED"
if FAIL_AT=delete bash "$script" >"$tmp/delete.log" 2>&1; then exit 1; fi
: > "$MOCK_LOG"
printf '%s\n' "$kept" > "$MOCK_OLD"
bash "$script" >"$tmp/kept.log" 2>&1
if grep -q '^delete ' "$MOCK_LOG"; then exit 1; fi
echo 'offsite backup checks encryption, scoped paths, media before databases, failures and safe retention'
