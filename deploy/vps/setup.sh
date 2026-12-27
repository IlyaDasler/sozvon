#!/usr/bin/env bash
# Установка сервера «Созвон» на VPS с Ubuntu без Docker: Go + coturn + LiveKit + systemd.
# Docker Hub ограничивает доступ с российских IP, поэтому всё ставится из репозиториев Ubuntu.
#
#   curl -fsSL https://raw.githubusercontent.com/IlyaDasler/sozvon/master/deploy/vps/setup.sh | sudo bash
#   или: sudo INVITE_CODE=код bash deploy/vps/setup.sh
#   Для stage используйте отдельный тестовый сервер с собственными данными и ключами.
#   (база, настройки и секреты сохраняются при повторном запуске)
#
# Повторный запуск обновляет код и сохраняет базу, код приглашения и секреты.
set -euo pipefail

REPO=https://github.com/IlyaDasler/sozvon.git
APP_DIR=/opt/sozvon
DATA_DIR=/var/lib/sozvon
ENV_FILE=/etc/sozvon.env
export DEBIAN_FRONTEND=noninteractive
SOZVON_BRANCH=${SOZVON_BRANCH:-master}

log() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }

# На 1 ГБ памяти сборка/серверу может не хватить без подкачки
if ! swapon --show | grep -q /swapfile; then
  log 'Добавляю файл подкачки 1 ГБ'
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

log 'Ставлю пакеты'
apt-get update -qq
apt-get install -y -qq coturn git ufw caddy build-essential cmake pkg-config libssl-dev libevent-dev libsqlite3-dev >/dev/null

log "Скачиваю код (ветка $SOZVON_BRANCH)"
if [ -d "$APP_DIR/.git" ]; then
  # A single-branch installation can still track only the old branch name.
  git -C "$APP_DIR" fetch -q origin "refs/heads/$SOZVON_BRANCH:refs/remotes/origin/$SOZVON_BRANCH"
  git -C "$APP_DIR" checkout -q "$SOZVON_BRANCH" 2>/dev/null ||
    git -C "$APP_DIR" checkout -q -b "$SOZVON_BRANCH" "origin/$SOZVON_BRANCH"
  git -C "$APP_DIR" reset -q --hard "origin/$SOZVON_BRANCH"
else
  git clone -q -b "$SOZVON_BRANCH" "$REPO" "$APP_DIR"
fi
# --- Go-сервер: собирается из той же ветки, что и остальной код ---
GO_BIN=/usr/local/bin/sozvon-go
BACKUP_BIN=/usr/local/bin/sozvon-backup
MAILTEST_BIN=/usr/local/bin/sozvon-mailtest
log 'Готовлю Go-сервер'
  arch=$(dpkg --print-architecture)
  case "$arch" in
    amd64|arm64) ;;
    *) echo "Архитектура $arch не поддерживается"; exit 1 ;;
  esac
  tmp=$(mktemp -d)
  log 'Собираю Go-бинарники из выбранной ветки (версия Go берётся из go.mod)'
  if ! command -v go >/dev/null 2>&1; then
    apt-get install -y -qq golang-go >/dev/null || { echo 'Go поставить не удалось'; rm -rf "$tmp"; exit 1; }
  fi
  ( cd "$APP_DIR/server-go" &&
    CGO_ENABLED=0 GOTOOLCHAIN=auto go build -trimpath -ldflags '-s -w' -o "$tmp/sozvon-go" . &&
    CGO_ENABLED=0 GOTOOLCHAIN=auto go build -trimpath -ldflags '-s -w' -o "$tmp/sozvon-backup" ./cmd/backup &&
    CGO_ENABLED=0 GOTOOLCHAIN=auto go build -trimpath -ldflags '-s -w' -o "$tmp/sozvon-mailtest" ./cmd/mailtest ) || {
      echo 'Сборка Go-сервера не удалась'; rm -rf "$tmp"; exit 1; }
  install -m 755 "$tmp/sozvon-go" "$GO_BIN"
  install -m 755 "$tmp/sozvon-backup" "$BACKUP_BIN"
  install -m 755 "$tmp/sozvon-mailtest" "$MAILTEST_BIN"
  rm -rf "$tmp"
  log "Go-сервер установлен: $GO_BIN"

# Load saved paths before applying the backup-read group to an existing data dir.
[ -f "$ENV_FILE" ] && set -a && . "$ENV_FILE" && set +a
BACKUP_DIR=/var/backups/sozvon
if [ -z "$DATA_DIR" ] || [ "${DATA_DIR#/}" = "$DATA_DIR" ] || [ "$DATA_DIR" = '/' ] ||
   [ "$(realpath -m -- "$DATA_DIR")" != "$DATA_DIR" ] || [ -L "$DATA_DIR" ]; then
  echo "DATA_DIR должен быть выделенным абсолютным каталогом без символьных ссылок: $DATA_DIR"; exit 1
fi
if [ -L "$BACKUP_DIR" ] || [ "$(realpath -m -- "$BACKUP_DIR")" != "$BACKUP_DIR" ] || [ "$DATA_DIR" = "$BACKUP_DIR" ] ||
   [[ "$DATA_DIR" == "$BACKUP_DIR"/* ]] || [[ "$BACKUP_DIR" == "$DATA_DIR"/* ]]; then
  echo "DATA_DIR и BACKUP_DIR должны быть раздельными обычными каталогами; BACKUP_DIR не может быть символьной ссылкой"; exit 1
fi

getent group sozvon-backup-read >/dev/null 2>&1 || groupadd --system sozvon-backup-read
id sozvon >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin sozvon
id sozvon-backup >/dev/null 2>&1 || useradd --system --home /nonexistent --no-create-home --shell /usr/sbin/nologin --gid sozvon-backup-read sozvon-backup
usermod --gid sozvon-backup-read sozvon-backup
# Stop both readers/writers while ownership and SQLite sidecar permissions are migrated.
systemctl stop sozvon.service 2>/dev/null || true
systemctl stop sozvon-backup.timer sozvon-backup.service 2>/dev/null || true
mkdir -p "$DATA_DIR"
chown sozvon:sozvon-backup-read "$DATA_DIR"
chmod 2750 "$DATA_DIR"

# Existing data is migrated to owner-write/group-read so only the dedicated
# backup account can read SQLite and user media. Keep secret.key owner-only.
backup_group_file() {
  local path=$1
  if [ -e "$path" ] || [ -L "$path" ]; then
    if [ ! -f "$path" ] || [ -L "$path" ] || [ "$(stat -c '%h' "$path")" != 1 ]; then
      echo "Небезопасный файл базы для backup-группы: $path"; exit 1
    fi
    chown sozvon:sozvon-backup-read "$path"
    chmod 640 "$path"
  fi
}
for suffix in '' -wal -shm -journal; do backup_group_file "$DATA_DIR/sozvon.db$suffix"; done
if [ -e "$DATA_DIR/secret.key" ] || [ -L "$DATA_DIR/secret.key" ]; then
  if [ ! -f "$DATA_DIR/secret.key" ] || [ -L "$DATA_DIR/secret.key" ] || [ "$(stat -c '%h' "$DATA_DIR/secret.key")" != 1 ]; then
    echo "Небезопасный файл ключа авторизации: $DATA_DIR/secret.key"; exit 1
  fi
  chown sozvon:sozvon "$DATA_DIR/secret.key"
  chmod 600 "$DATA_DIR/secret.key"
fi
for folder in files avatars banners wallpapers; do
  path="$DATA_DIR/$folder"
  if [ -e "$path" ] || [ -L "$path" ]; then
    if [ ! -d "$path" ] || [ -L "$path" ]; then
      echo "Небезопасный каталог пользовательских файлов: $path"; exit 1
    fi
    if find "$path" ! -type d ! -type f -print -quit | grep -q . ||
       find "$path" -type f -links +1 -print -quit | grep -q .; then
      echo "В каталоге пользовательских файлов найдены ссылки или специальные файлы: $path"; exit 1
    fi
    find "$path" -type d -exec chown sozvon:sozvon-backup-read {} +
    find "$path" -type d -exec chmod 2750 {} +
    find "$path" -type f -exec chown sozvon:sozvon-backup-read {} +
    find "$path" -type f -exec chmod 640 {} +
  fi
done

# Настройки: сохраняем прежние значения при повторном запуске
PUBLIC_IP=${PUBLIC_IP_OVERRIDE:-$(ip -4 route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}')}
TURN_SECRET=${TURN_SECRET:-$(openssl rand -hex 32)}
# Пустой INVITE_CODE= в настройках означает «регистрация без кода» — его не перезаписываем
INVITE_CODE=${INVITE_CODE-$(tr -dc 'abcdefghjkmnpqrstuvwxyz23456789' </dev/urandom | head -c 8)}
# Домен для HTTPS. Если своего нет — бесплатный адрес sslip.io, который сам указывает на IP сервера
DOMAIN=${DOMAIN:-${PUBLIC_IP//./-}.sslip.io}
# Медиасервер LiveKit для больших комнат: ключ и секрет, которыми наш сервер подписывает пропуска
LIVEKIT_API_KEY=${LIVEKIT_API_KEY:-sozvon}
LIVEKIT_API_SECRET=${LIVEKIT_API_SECRET:-$(openssl rand -hex 32)}

log 'Записываю настройки'
umask 077
cat > "$ENV_FILE" <<EOF
PORT=3000
LISTEN_ADDR=127.0.0.1:3000
DATA_DIR=$DATA_DIR
WEB_DIR=$APP_DIR/client/renderer
PUBLIC_IP=$PUBLIC_IP
DOMAIN=$DOMAIN
PUBLIC_URL=https://$DOMAIN
INVITE_CODE=$INVITE_CODE
TURN_SECRET=$TURN_SECRET
STUN_URLS=stun:$PUBLIC_IP:3478
TURN_URLS=turn:$PUBLIC_IP:3478?transport=udp,turn:$PUBLIC_IP:3478?transport=tcp
YANDEX_CLIENT_ID=${YANDEX_CLIENT_ID:-}
YANDEX_CLIENT_SECRET=${YANDEX_CLIENT_SECRET:-}
SMTP_HOST=${SMTP_HOST:-}
SMTP_PORT=${SMTP_PORT:-465}
SMTP_USER=${SMTP_USER:-}
SMTP_PASS=${SMTP_PASS:-}
SMTP_FROM=${SMTP_FROM:-}
LIVEKIT_URL=wss://$DOMAIN/livekit
LIVEKIT_API_URL=http://127.0.0.1:7880
LIVEKIT_API_KEY=$LIVEKIT_API_KEY
LIVEKIT_API_SECRET=$LIVEKIT_API_SECRET
EOF
chmod 640 "$ENV_FILE" && chgrp sozvon "$ENV_FILE"
umask 022

log 'Настраиваю TURN (coturn)'
# Ubuntu's coturn package is currently older than the IPv4-mapped IPv6 ACL fix.
# Keep the package for its service account/unit, but build the pinned upstream
# release to /usr/local and point the service at that binary.
COTURN_VERSION=4.19.2
COTURN_COMMIT=6356fe1079ebfc78a115c726e31498b33087b202
installed_coturn_version=$(/usr/local/bin/turnserver --version 2>&1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1 || true)
if [ "$installed_coturn_version" != "$COTURN_VERSION" ]; then
  coturn_tmp=$(mktemp -d)
  git clone -q --depth 1 --branch "$COTURN_VERSION" https://github.com/coturn/coturn.git "$coturn_tmp/src"
  actual_coturn_commit=$(git -C "$coturn_tmp/src" rev-parse HEAD)
  if [ "$actual_coturn_commit" != "$COTURN_COMMIT" ]; then
    echo "Coturn source revision mismatch: expected $COTURN_COMMIT, got $actual_coturn_commit"
    rm -rf "$coturn_tmp"
    exit 1
  fi
  cmake -S "$coturn_tmp/src" -B "$coturn_tmp/build" -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/usr/local
  cmake --build "$coturn_tmp/build" --parallel 2
  cmake --install "$coturn_tmp/build"
  rm -rf "$coturn_tmp"
fi
installed_coturn_version=$(/usr/local/bin/turnserver --version 2>&1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1 || true)
if [ "$installed_coturn_version" != "$COTURN_VERSION" ]; then
  echo "The patched Coturn $COTURN_VERSION binary is not installed; refusing to start TURN with the vulnerable distro version"
  exit 1
fi
mkdir -p /etc/systemd/system/coturn.service.d
cat > /etc/systemd/system/coturn.service.d/sozvon.conf <<'EOF'
[Service]
ExecStart=
ExecStart=/usr/local/bin/turnserver -c /etc/turnserver.conf
EOF
systemctl daemon-reload
cat > /etc/turnserver.conf <<EOF
listening-port=3478
fingerprint
use-auth-secret
static-auth-secret=$TURN_SECRET
realm=sozvon
external-ip=$PUBLIC_IP
min-port=49160
max-port=49200
no-tls
no-multicast-peers
simple-log
syslog
# Не даём использовать TURN для доступа во внутренние сети
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
# Block local IPv6 targets and mapped IPv4 as defense in depth.
denied-peer-ip=::
denied-peer-ip=::1
denied-peer-ip=fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=fec0::-feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=::ffff:0.0.0.0-::ffff:255.255.255.255
EOF
chmod 640 /etc/turnserver.conf && chgrp turnserver /etc/turnserver.conf 2>/dev/null || true
[ -f /etc/default/coturn ] && sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn
systemctl enable -q coturn && systemctl restart coturn

# Официальная сборка с GitHub; суммы — из checksums.txt этого выпуска, вписаны сюда заранее
LIVEKIT_VERSION=1.13.11
declare -A LIVEKIT_SHA256=(
  [amd64]=1e9ee90ca301e1842b2887fc77cb122759756a9c8aeb4334ee91de3325ec43fb
  [arm64]=2af6ce091d6b3c79d1677f8ff1bbb91a8007f40b2325c059b52d38383c0830b6
)
if ! /usr/local/bin/livekit-server --version 2>/dev/null | grep -q " $LIVEKIT_VERSION\$"; then
  log "Ставлю медиасервер LiveKit $LIVEKIT_VERSION"
  arch=$(dpkg --print-architecture)
  [ -n "${LIVEKIT_SHA256[$arch]:-}" ] || { echo "LiveKit для $arch не предусмотрен"; exit 1; }
  tmp=$(mktemp -d)
  curl -fsSL -o "$tmp/livekit.tar.gz" "https://github.com/livekit/livekit/releases/download/v$LIVEKIT_VERSION/livekit_${LIVEKIT_VERSION}_linux_$arch.tar.gz"
  echo "${LIVEKIT_SHA256[$arch]}  $tmp/livekit.tar.gz" | sha256sum -c --quiet - || { echo 'Сумма LiveKit не совпала — не ставлю'; rm -rf "$tmp"; exit 1; }
  tar -xzf "$tmp/livekit.tar.gz" -C "$tmp" livekit-server
  install -m 755 "$tmp/livekit-server" /usr/local/bin/livekit-server
  rm -rf "$tmp"
fi
id livekit >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin livekit
umask 077
cat > /etc/livekit.yaml <<EOF
# Медиасервер LiveKit: сигналы — через Caddy (https://$DOMAIN/livekit), звук и видео — UDP 50000–50200 или TCP 7881
port: 7880
rtc:
  tcp_port: 7881
  port_range_start: 50000
  port_range_end: 50200
  use_external_ip: false
  node_ip: $PUBLIC_IP
keys:
  $LIVEKIT_API_KEY: $LIVEKIT_API_SECRET
room:
  empty_timeout: 60
logging:
  level: info
EOF
chmod 640 /etc/livekit.yaml && chgrp livekit /etc/livekit.yaml
umask 022
cat > /etc/systemd/system/livekit.service <<EOF
[Unit]
Description=LiveKit media server for Sozvon
After=network-online.target
Wants=network-online.target

[Service]
User=livekit
Group=livekit
ExecStart=/usr/local/bin/livekit-server --config /etc/livekit.yaml
Restart=always
RestartSec=3
LimitNOFILE=65536
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable -q livekit && systemctl restart livekit

log 'Настраиваю сервис «Созвон»'
mkdir -p "$BACKUP_DIR" && chown sozvon-backup:sozvon-backup-read "$BACKUP_DIR" && chmod 700 "$BACKUP_DIR"
cat > /etc/systemd/system/sozvon.service <<EOF
[Unit]
Description=Sozvon voice chat server (Go)
After=network-online.target
Wants=network-online.target

[Service]
User=sozvon
Group=sozvon
EnvironmentFile=$ENV_FILE
WorkingDirectory=/opt
ExecStart=/usr/local/bin/sozvon-go
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ProtectProc=invisible
UMask=0027
SupplementaryGroups=sozvon-backup-read
Environment=SOZVON_BACKUP_READ_GROUP=1
ReadWritePaths=$DATA_DIR
InaccessiblePaths=$BACKUP_DIR

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable -q sozvon && systemctl restart sozvon

log 'Настраиваю ежедневную резервную копию'
cat > /etc/systemd/system/sozvon-backup.service <<EOF
[Unit]
Description=Sozvon daily backup

[Service]
Type=oneshot
User=sozvon-backup
Group=sozvon-backup-read
Environment=DATA_DIR=$DATA_DIR
Environment=BACKUP_DIR=$BACKUP_DIR
Environment=BACKUP_KEEP_DAYS=14
WorkingDirectory=/opt
ExecStart=/usr/bin/flock -w 3600 $BACKUP_DIR /usr/local/bin/sozvon-backup
NoNewPrivileges=true
PrivateNetwork=true
RestrictAddressFamilies=AF_UNIX
PrivateDevices=true
CapabilityBoundingSet=
RestrictSUIDSGID=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ProtectProc=invisible
ReadOnlyPaths=$DATA_DIR
ReadWritePaths=$BACKUP_DIR
EOF
cat > /etc/systemd/system/sozvon-backup.timer <<EOF
[Unit]
Description=Sozvon daily backup

[Timer]
OnCalendar=*-*-* 04:00:00
RandomizedDelaySec=15min
Persistent=true

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable -q --now sozvon-backup.timer

log 'Настраиваю зашифрованную выгрузку копий в объектное хранилище'
# rclone нужен для S3-совместимого хранилища; скрипт принимает только crypt remote.
# S3 credentials и crypt пароль лежат в /root/.config/rclone/rclone.conf
# и в репозиторий не попадают. Пока файла нет, служба просто пишет в журнал, что выгрузка не настроена
# Selectel требует rclone 1.69+, а в репозиториях Ubuntu лежит старее — ставим свежий с сайта rclone
rclone_ok() {
  local have
  have=$(rclone version 2>/dev/null | awk '/^rclone v/{print $2; exit}')
  [ -n "$have" ] && [ "$(printf '%s\n%s\n' 1.69 "$have" | sort -V | head -1)" = "1.69" ]
}
if ! rclone_ok; then
  rclone_arch=$(dpkg --print-architecture)
  case "$rclone_arch" in
    amd64|arm64) ;;
    *) log "Неизвестная архитектура для rclone: $rclone_arch"; exit 1 ;;
  esac
  rclone_pkg=$(mktemp /tmp/rclone-XXXXXX.deb)
  trap 'rm -f "${rclone_pkg:-}"' EXIT
  if curl -fsSL -o "$rclone_pkg" "https://downloads.rclone.org/rclone-current-linux-$rclone_arch.deb"; then
    pkg_arch=$(dpkg-deb -f "$rclone_pkg" Architecture)
    if [ "$pkg_arch" != "$rclone_arch" ]; then
      rm -f "$rclone_pkg"
      log "Архитектура пакета rclone ($pkg_arch) не совпадает с сервером ($rclone_arch)"
      exit 1
    fi
    dpkg -i "$rclone_pkg" >/dev/null 2>&1 || { apt-get -f install -y -qq >/dev/null 2>&1; dpkg -i "$rclone_pkg" >/dev/null 2>&1; }
  fi
  rm -f "$rclone_pkg"
  rclone_pkg=
  trap - EXIT
  rclone_ok || log 'rclone 1.69+ поставить не удалось — зашифрованная выгрузка будет недоступна'
fi
if [ -f /root/.config/rclone/rclone.conf ] && ! rclone_ok; then
  log 'Настроен rclone config, но подходящая версия rclone недоступна — не включаю фиктивное offsite резервирование'
  exit 1
fi
if [ -f /root/.config/rclone/rclone.conf ]; then
  chmod 700 /root/.config/rclone
  chmod 600 /root/.config/rclone/rclone.conf
fi
chmod +x "$APP_DIR/deploy/vps/backup-offsite.sh" 2>/dev/null || true
cat > /etc/systemd/system/sozvon-offsite.service <<EOF
[Unit]
Description=Sozvon: зашифрованная выгрузка резервных копий и медиа
After=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/bin/flock -w 3600 $BACKUP_DIR $APP_DIR/deploy/vps/backup-offsite.sh
Nice=10
UMask=0077
Environment=HOME=/var/cache/sozvon-offsite
Environment=RCLONE_CONFIG=/root/.config/rclone/rclone.conf
CacheDirectory=sozvon-offsite
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
ReadWritePaths=/var/backups/sozvon /var/cache/sozvon-offsite
EOF
cat > /etc/systemd/system/sozvon-offsite.timer <<EOF
[Unit]
Description=Sozvon: ежедневная зашифрованная выгрузка резервных копий и медиа
[Timer]
OnCalendar=*-*-* 04:30:00
Persistent=true
RandomizedDelaySec=300
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
# По умолчанию выгрузка выключена: нужен настроенный rclone crypt remote и ключи.
if [ -f /root/.config/rclone/rclone.conf ]; then
  systemctl enable -q --now sozvon-offsite.timer
else
  log 'Зашифрованная выгрузка не настроена — таймер выключен (настройте sozvon-crypt и включите sozvon-offsite.timer)'
fi

log "Настраиваю HTTPS для $DOMAIN (Caddy сам получит и будет продлевать сертификат Let's Encrypt)"
cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
	encode gzip
	# Одна серверная политика: заменяем возможные значения от backend/провайдера,
	# чтобы в ответе не оставались конфликтующие дубли security headers.
	header {
		-Strict-Transport-Security
		>Strict-Transport-Security "max-age=31536000; includeSubDomains"
		-X-Frame-Options
		>X-Frame-Options "DENY"
		-X-Content-Type-Options
		>X-Content-Type-Options "nosniff"
		-Referrer-Policy
		>Referrer-Policy "no-referrer"
	}
	# Медиасервер LiveKit: приложения подключаются к wss://$DOMAIN/livekit
	handle_path /livekit/* {
		reverse_proxy 127.0.0.1:7880
	}
	handle {
		reverse_proxy 127.0.0.1:3000
	}
}
EOF
systemctl enable -q caddy && systemctl reload-or-restart caddy

log 'Настраиваю брандмауэр'
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
# Приложения старше 2.0 отключены: сервер снаружи только через HTTPS (Caddy)
ufw delete allow 3000/tcp >/dev/null 2>&1 || true
ufw allow 3478 >/dev/null
ufw allow 49160:49200/udp >/dev/null
# LiveKit: звук и видео больших комнат
ufw allow 7881/tcp >/dev/null
ufw allow 50000:50200/udp >/dev/null
ufw --force enable >/dev/null

for i in $(seq 1 20); do
  curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1 && break
  sleep 0.5
done
curl -fsS http://127.0.0.1:3000/api/health >/dev/null || { journalctl -u sozvon -n 30 --no-pager; exit 1; }

for i in $(seq 1 60); do
  curl -fsS "https://$DOMAIN/api/health" >/dev/null 2>&1 && break
  sleep 2
done
curl -fsS "https://$DOMAIN/api/health" >/dev/null || { echo 'HTTPS не поднялся:'; journalctl -u caddy -n 20 --no-pager; exit 1; }
# LiveKit отвечает через Caddy (корень его HTTP — «OK»)
curl -fsS "https://$DOMAIN/livekit/" >/dev/null || { echo 'LiveKit не отвечает:'; journalctl -u livekit -n 30 --no-pager; exit 1; }

log 'Готово'
echo "  Адрес сервера:     https://$DOMAIN"
echo "  Код приглашения:   ${INVITE_CODE:-не нужен (регистрация открыта)}"
echo "  Сервер:            Go (server-go)"
echo "  Ветка:             $SOZVON_BRANCH"
echo "  Настройки и ключи: $ENV_FILE (после правки: systemctl restart sozvon)"
echo "  Журнал:            journalctl -u sozvon -f"
echo "  Проверка:          sudo bash $APP_DIR/deploy/vps/check.sh"
echo "  Инструкция:        $APP_DIR/docs/vps-handover.md"
