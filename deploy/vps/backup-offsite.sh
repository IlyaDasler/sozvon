#!/bin/bash
# Выгрузка локальных резервных копий в зашифрованный rclone crypt remote.
# Обычный S3 remote запрещён: в облако нельзя отправлять базу и вложения открытым текстом.
# Ключи доступа и пароль crypt remote лежат в /root/.config/rclone/rclone.conf.
# Пока конфигурации нет — просто выходим: сервер не должен ругаться из-за ненастроенной копии.
#
# Пример конфигурации для Selectel (панель: my.selectel.ru/storage → Продукты → S3 → Бакеты):
#
#   [sozvon]
#   type = s3
#   provider = Selectel
#   access_key_id = ...
#   secret_access_key = ...
#   region = ru-1
#   endpoint = https://s3.ru-1.storage.selcloud.ru
#
# Пул и адрес S3 API зависят от пула: ru-1 → s3.ru-1.storage.selcloud.ru,
# ru-3 → s3.ru-3.storage.selcloud.ru (docs.selectel.ru/s3/manage/domains/).
# Для Selectel нужен rclone 1.69 или новее и включённая Virtual-Hosted адресация в бакете.
set -uo pipefail

REMOTE="${OFFSITE_REMOTE:-sozvon-crypt:sozvon-backups}"
KEEP_DAYS="${OFFSITE_KEEP_DAYS:-14}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/sozvon}"
CONF="${RCLONE_CONFIG:-/root/.config/rclone/rclone.conf}"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

if [ ! -f "$CONF" ]; then
  log "нет $CONF — выгрузка не настроена, пропускаем"
  exit 0
fi
if ! command -v rclone >/dev/null 2>&1; then
  log "rclone не установлен при настроенном конфиге — выгрузка не выполнена"
  exit 1
fi

if [ ! -d "$BACKUP_DIR" ]; then
  log "нет локального каталога копий: $BACKUP_DIR"
  exit 1
fi
latest=$(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'sozvon-*.db' -mmin -2880 -print -quit 2>/dev/null)
if [ -z "$latest" ]; then
  log "нет свежего проверенного снимка базы в $BACKUP_DIR"
  exit 1
fi

REMOTE_NAME=${REMOTE%%:*}
if [ -z "$REMOTE_NAME" ] || [ "$REMOTE_NAME" = "$REMOTE" ]; then
  log "OFFSITE_REMOTE должен ссылаться на отдельный rclone crypt remote"
  exit 1
fi
REMOTE_PATH=${REMOTE#*:}
if [ -z "$REMOTE_PATH" ] || [ "$REMOTE_PATH" = "/" ] ||
  [[ "$REMOTE_PATH" = /* ]] || [[ "/$REMOTE_PATH/" == *"/../"* ]] || [[ "/$REMOTE_PATH/" == *"/./"* ]]; then
  log "OFFSITE_REMOTE должен указывать на отдельный каталог внутри crypt remote"
  exit 1
fi

# config show may reveal encrypted credentials to its stdout, so only the four
# non-secret crypt policy fields are allowed through this pipe and none is logged.
if ! rclone config show --config "$CONF" "$REMOTE_NAME" 2>/dev/null |
  awk -F ' = ' '
    $1 == "type" { type = $2 }
    $1 == "filename_encryption" { filename = $2 }
    $1 == "directory_name_encryption" { directory = $2 }
    $1 == "no_data_encryption" { no_data = $2 }
    END {
      if (type != "crypt" || (filename != "" && filename != "standard") ||
          directory == "false" || no_data == "true") exit 1
    }
  '; then
  log "выгрузка запрещена: $REMOTE_NAME должен быть crypt remote с шифрованием данных и имён"
  exit 1
fi

# Upload the full retained backup set (database snapshots and attachment/avatar files),
# excluding only in-progress atomic-copy artifacts.
if ! rclone copy --config "$CONF" --no-traverse --exclude '*.partial' "$BACKUP_DIR" "$REMOTE"; then
  log "зашифрованная выгрузка не удалась; локальные копии оставлены без изменений"
  exit 1
fi
log "зашифрованные локальные копии выгружены в $REMOTE"

# Старые копии в хранилище чистим, чтобы не рос счёт
rclone delete --config "$CONF" --min-age "${KEEP_DAYS}d" "$REMOTE" || log "не удалось почистить старые копии"
log "готово"
