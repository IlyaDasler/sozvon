#!/usr/bin/env bash
set -euo pipefail

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
setup="$repo_dir/deploy/vps/setup.sh"
check="$repo_dir/deploy/vps/check.sh"
caddyfile="$repo_dir/deploy/Caddyfile"
compose="$repo_dir/deploy/docker-compose.yml"

# Renamed production branch must also work in old single-branch deployments.
grep -Fq 'SOZVON_BRANCH=${SOZVON_BRANCH:-master}' "$setup"
grep -Fq 'fetch -q origin "refs/heads/$SOZVON_BRANCH:refs/remotes/origin/$SOZVON_BRANCH"' "$setup"
grep -Fq 'compare/$TAG...master?' "$repo_dir/deploy/vps/sozvon-web-sync"

# Docker and VPS must keep the same response-header policy; Caddy's pass-through
# reverse-proxy shortcut would preserve duplicate or conflicting backend values.
grep -Fq '{$DOMAIN} {' "$caddyfile"
for rule in \
  '-Strict-Transport-Security' \
  '>Strict-Transport-Security "max-age=31536000; includeSubDomains"' \
  '-X-Frame-Options' \
  '>X-Frame-Options "DENY"' \
  '-X-Content-Type-Options' \
  '>X-Content-Type-Options "nosniff"' \
  '-Referrer-Policy' \
  '>Referrer-Policy "no-referrer"'; do
  grep -Fq -- "$rule" "$caddyfile"
  grep -Fq -- "$rule" "$setup"
done
grep -Fq 'caddy run --config /etc/caddy/Caddyfile --adapter caddyfile' "$compose"
grep -Fq './Caddyfile:/etc/caddy/Caddyfile:ro' "$compose"
grep -Fq 'DOMAIN: ${DOMAIN:?Set DOMAIN in deploy/.env to enable HTTPS}' "$compose"

grep -Fq 'rclone-current-linux-$rclone_arch.deb' "$setup"
grep -Fq 'pkg_arch=$(dpkg-deb -f "$rclone_pkg" Architecture)' "$setup"
grep -Fq 'rclone_pkg=$(mktemp /tmp/rclone-XXXXXX.deb)' "$setup"
grep -Fq 'trap '\''rm -f "${rclone_pkg:-}"'\'' EXIT' "$setup"
grep -Fq 'if [ -f /root/.config/rclone/rclone.conf ] && ! rclone_ok; then' "$setup"
grep -Fq 'ProtectSystem=strict' "$setup"
grep -Fq 'InaccessiblePaths=$BACKUP_DIR' "$setup"
grep -Fq 'InaccessiblePaths' "$check"
grep -Fq 'ProtectHome=read-only' "$setup"
grep -Fq 'NoNewPrivileges=true' "$setup"
grep -Fq 'useradd --system --home /nonexistent --no-create-home --shell /usr/sbin/nologin --gid sozvon-backup-read sozvon-backup' "$setup"
grep -Fq 'User=sozvon-backup' "$setup"
grep -Fq 'for folder in files avatars banners wallpapers; do' "$setup"
grep -Fq 'ExecStart=/usr/bin/flock -w 3600 $BACKUP_DIR /usr/local/bin/sozvon-backup' "$setup"
grep -Fq 'ExecStart=/usr/bin/flock -w 3600 $BACKUP_DIR $APP_DIR/deploy/vps/backup-offsite.sh' "$setup"
grep -Fq 'Group=sozvon-backup-read' "$setup"
grep -Fq 'ReadOnlyPaths=$DATA_DIR' "$setup"
grep -Fq 'ReadWritePaths=$BACKUP_DIR' "$setup"
grep -Fq 'realpath -m -- "$DATA_DIR"' "$setup"
grep -Fq 'realpath -m -- "$BACKUP_DIR"' "$setup"
grep -Fq 'DATA_DIR и BACKUP_DIR должны быть раздельными обычными каталогами' "$setup"
grep -Fq 'PrivateNetwork=true' "$setup"
grep -Fq 'RestrictAddressFamilies=AF_UNIX' "$setup"
grep -Fq 'CapabilityBoundingSet=' "$setup"
grep -Fq 'SupplementaryGroups=sozvon-backup-read' "$setup"
grep -Fq 'ProtectProc=invisible' "$setup"
grep -Fq 'SOZVON_BACKUP_READ_GROUP=1' "$setup"
grep -Fq 'systemctl stop sozvon-backup.timer sozvon-backup.service' "$setup"
grep -Fq 'chown sozvon:sozvon "$DATA_DIR/secret.key"' "$setup"
grep -Fq 'chmod 600 "$DATA_DIR/secret.key"' "$setup"
grep -Fq 'ReadWritePaths=/var/backups/sozvon /var/cache/sozvon-offsite' "$setup"
grep -Fq $'\t\t-X-Frame-Options' "$setup"
grep -Fq $'\t\t>X-Frame-Options "DENY"' "$setup"
grep -Fq 'if (count==1) print value; else exit 1' "$check"
grep -Fq "check_header \"\$headers\" 'X-Frame-Options' 'DENY'" "$check"
grep -Fq "for origin in 'https://localhost'; do" "$check"
! grep -Fq "for origin in 'https://localhost' 'file://' 'file://localhost'" "$check"
grep -Fq 'Access-Control-Request-Headers: authorization, x-client-version, x-device-key' "$check"
grep -Fq 'CORS $origin не включает X-Device-Key или заголовок дублируется' "$check"
grep -Fq 'health_response=$(curl -sS --max-time 10 -D - -o /dev/null' "$check"
grep -Fq 'check_header "$health_headers" '\''X-Frame-Options'\'' '\''DENY'\''' "$check"
grep -Fq "check_optional_update_manifest_headers '/updates/win/latest.yml' 'Windows'" "$check"
grep -Fq "check_optional_update_manifest_headers '/updates/mac/latest-mac.yml' 'macOS'" "$check"
grep -Fq 'API и резервное копирование работают под разными системными пользователями' "$check"
grep -Fq 'обе службы скрывают процессы других пользователей' "$check"
grep -Fq 'secret.key доступен только владельцу API (0600)' "$check"
grep -Fq 'база доступна backup-группе только для чтения (0640)' "$check"
grep -Fq 'каталог данных открыт backup-группе только для прохода/чтения (2750)' "$check"

# Exercise the exact read-only header parser used by check.sh. Proxies may
# append duplicate values, so an expected value is valid only when unique.
eval "$(sed -n '/^header_value() {/,/^}/p' "$check")"
eval "$(sed -n '/^check_header() {/,/^}/p' "$check")"
eval "$(sed -n '/^check_optional_update_manifest_headers() {/,/^}/p' "$check")"
single_header=$(header_value $'x-frame-options: DENY\n' 'X-Frame-Options')
[[ "$single_header" == 'DENY' ]]
if header_value $'X-Frame-Options: DENY\nX-Frame-Options: DENY\n' 'X-Frame-Options' >/dev/null; then
  echo 'header parser accepted duplicate identical security headers' >&2
  exit 1
fi
if header_value $'X-Frame-Options: SAMEORIGIN\nX-Frame-Options: DENY\n' 'X-Frame-Options' >/dev/null; then
  echo 'header parser accepted conflicting security headers' >&2
  exit 1
fi
if header_value $'Referrer-Policy: no-referrer\n' 'X-Frame-Options' >/dev/null; then
  echo 'header parser accepted a missing security header' >&2
  exit 1
fi

ok() { :; }
MOCK_BAD=0
bad() { MOCK_BAD=$((MOCK_BAD + 1)); }
MOCK_STATUS=200
MOCK_HEADERS=$'X-Frame-Options: DENY\nX-Content-Type-Options: nosniff\nReferrer-Policy: no-referrer'
curl() { printf '%s\n__HTTP_STATUS__:%s\n' "$MOCK_HEADERS" "$MOCK_STATUS"; }
DOMAIN='updates.example.test'
check_optional_update_manifest_headers '/updates/win/latest.yml' 'Windows'
[[ "$MOCK_BAD" -eq 0 ]]

MOCK_BAD=0
MOCK_HEADERS=$'X-Frame-Options: SAMEORIGIN\nX-Frame-Options: DENY\nX-Content-Type-Options: nosniff\nReferrer-Policy: no-referrer'
check_optional_update_manifest_headers '/updates/win/latest.yml' 'Windows'
[[ "$MOCK_BAD" -eq 1 ]]

MOCK_BAD=0
MOCK_STATUS=404
MOCK_HEADERS=''
check_optional_update_manifest_headers '/updates/mac/latest-mac.yml' 'macOS'
[[ "$MOCK_BAD" -eq 0 ]]

MOCK_BAD=0
MOCK_STATUS=503
check_optional_update_manifest_headers '/updates/mac/latest-mac.yml' 'macOS'
[[ "$MOCK_BAD" -eq 1 ]]

echo 'VPS setup isolates local backups from the API, pins rclone architecture, confines offsite backup, and enforces unique security headers'
