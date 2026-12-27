#!/usr/bin/env bash
# Проверка сервера «Созвона» после установки или переключения.
# Запуск на VPS:  sudo bash deploy/vps/check.sh
# Ничего не меняет — только читает настройки, службы и файлы.
set -uo pipefail

ENV_FILE=${ENV_FILE:-/etc/sozvon.env}
OK=0
FAIL=0
ok() { echo "  ✔ $*"; OK=$((OK + 1)); }
bad() { echo "  ✖ $*"; FAIL=$((FAIL + 1)); }
step() { printf '\n==> %s\n' "$*"; }

# Read a response header only when it occurs exactly once. Duplicate security
# headers can be interpreted differently by proxies and clients.
header_value() {
  local headers=$1 wanted=$2
  printf '%s\n' "$headers" | awk -v wanted="$(printf '%s' "$wanted" | tr '[:upper:]' '[:lower:]')" '
    { separator=index($0, ":"); if (separator && tolower(substr($0,1,separator-1))==wanted) { count++; value=substr($0,separator+1); sub(/^[[:space:]]+/,"",value); sub(/[[:space:]]+$/,"",value) } }
    END { if (count==1) print value; else exit 1 }
  '
}

check_header() {
  local headers=$1 name=$2 expected=$3 value
  if value=$(header_value "$headers" "$name") && [ "$(printf '%s' "$value" | tr '[:upper:]' '[:lower:]')" = "$(printf '%s' "$expected" | tr '[:upper:]' '[:lower:]')" ]; then
    ok "$name: $value"
  else
    bad "$name отсутствует, дублируется или имеет неверное значение (ожидали $expected)"
  fi
}

check_optional_update_manifest_headers() {
  local path=$1 label=$2 response status headers
  response=$(curl -sS --max-time 10 -D - -o /dev/null -w '\n__HTTP_STATUS__:%{http_code}' \
    "https://$DOMAIN$path" 2>/dev/null || true)
  status=$(printf '%s\n' "$response" | sed -n 's/^__HTTP_STATUS__://p' | tail -1)
  headers=$(printf '%s\n' "$response" | sed '/^__HTTP_STATUS__:/d')
  if [ "$status" = '404' ]; then
    ok "$label update feed не опубликован — пропускаю проверку заголовков"
    return
  fi
  if [ "$status" != '200' ]; then
    bad "$label update feed ответил ${status:-без ответа}, ожидали 200 или 404"
    return
  fi
  ok "$label update manifest доступен"
  check_header "$headers" 'X-Frame-Options' 'DENY'
  check_header "$headers" 'X-Content-Type-Options' 'nosniff'
  check_header "$headers" 'Referrer-Policy' 'no-referrer'
}

if [ ! -f "$ENV_FILE" ]; then
  echo "Нет файла настроек $ENV_FILE — сервер не установлен?"
  exit 1
fi
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

step 'Служба'
if systemctl is-active --quiet sozvon; then
  ok 'sozvon запущен'
else
  bad 'sozvon не работает (journalctl -u sozvon -n 50)'
fi
if systemctl cat sozvon 2>/dev/null | grep -q 'sozvon-go'; then
  ok 'реализация: Go (sozvon-go)'
else
  bad 'sozvon запускает не sozvon-go — посмотрите systemctl cat sozvon'
fi
backup_dir=${BACKUP_DIR:-/var/backups/sozvon}
data=${DATA_DIR:-/var/lib/sozvon}
api_inaccessible=$(systemctl show sozvon --property=InaccessiblePaths --value 2>/dev/null || true)
if printf '%s\n' "$api_inaccessible" | grep -Fq -- "$backup_dir"; then
  ok "API-сервис не видит локальные резервные копии $backup_dir"
else
  bad "API-сервис может видеть локальные резервные копии; в sozvon.service нужен InaccessiblePaths=$backup_dir"
fi
api_user=$(systemctl show sozvon --property=User --value 2>/dev/null || true)
backup_user=$(systemctl show sozvon-backup --property=User --value 2>/dev/null || true)
backup_unit=$(systemctl cat sozvon-backup 2>/dev/null || true)
api_unit=$(systemctl cat sozvon 2>/dev/null || true)
if [ "$api_user" = 'sozvon' ] && [ "$backup_user" = 'sozvon-backup' ] && [ "$api_user" != "$backup_user" ]; then
  ok 'API и резервное копирование работают под разными системными пользователями'
else
  bad "API/backup используют неверных или общих пользователей (API=${api_user:-?}, backup=${backup_user:-?})"
fi
if printf '%s\n' "$backup_unit" | grep -Fq "ReadOnlyPaths=$data" &&
   printf '%s\n' "$backup_unit" | grep -Fq "ReadWritePaths=$backup_dir" &&
   printf '%s\n' "$backup_unit" | grep -Fq 'PrivateNetwork=true' &&
   printf '%s\n' "$backup_unit" | grep -Fq 'RestrictAddressFamilies=AF_UNIX' &&
   printf '%s\n' "$backup_unit" | grep -Fq 'CapabilityBoundingSet=' &&
   ! printf '%s\n' "$backup_unit" | grep -Eq '^[[:space:]]*EnvironmentFile='; then
  ok 'backup ограничен чтением DATA_DIR, записью BACKUP_DIR и работает без сети, capabilities и секретов API'
else
  bad 'sozvon-backup.service должен быть изолирован сетью/capabilities, читать только DATA_DIR, писать BACKUP_DIR и не подключать EnvironmentFile'
fi
if printf '%s\n' "$api_unit" | grep -Fq 'SupplementaryGroups=sozvon-backup-read' &&
   printf '%s\n' "$api_unit" | grep -Fq 'ProtectProc=invisible' &&
   printf '%s\n' "$backup_unit" | grep -Fq 'ProtectProc=invisible'; then
  ok 'обе службы скрывают процессы других пользователей; API получает только группу чтения backup'
else
  bad 'в systemd units отсутствует изоляция процессов или backup-группа API'
fi
for unit in livekit coturn caddy; do
  if systemctl is-active --quiet "$unit"; then ok "$unit запущен"; else bad "$unit не работает"; fi
done
coturn_version=$(/usr/local/bin/turnserver --version 2>&1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1 || true)
if [ "$coturn_version" = '4.19.2' ]; then
  ok 'Coturn 4.19.2 (исправлен обход denied-peer-ip через IPv4-mapped IPv6)'
else
  bad 'Coturn не обновлён до закреплённой исправленной версии 4.19.2'
fi
for peer_range in \
  '::' \
  '::1' \
  'fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff' \
  'fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff' \
  'fec0::-feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff' \
  '::ffff:0.0.0.0-::ffff:255.255.255.255'; do
  if grep -Fxq "denied-peer-ip=$peer_range" /etc/turnserver.conf; then
    ok "Coturn блокирует внутренний IPv6 peer $peer_range"
  else
    bad "В ACL Coturn отсутствует запрет внутреннего peer $peer_range"
  fi
done
if systemctl cat coturn 2>/dev/null | grep -q '/usr/local/bin/turnserver'; then
  ok 'служба Coturn запускает закреплённый upstream-бинарник'
else
  bad 'служба Coturn запускает системный бинарник; проверьте systemctl cat coturn'
fi

step 'HTTP'
port=${PORT:-3000}
if curl -fsS --max-time 5 "http://127.0.0.1:$port/api/health" >/dev/null 2>&1; then
  ok "health на localhost:$port"
else
  bad "health на localhost:$port не отвечает"
fi
if [ -n "${DOMAIN:-}" ]; then
  health_response=$(curl -sS --max-time 10 -D - -o /dev/null -w '\n__HTTP_STATUS__:%{http_code}' \
    "https://$DOMAIN/api/health" 2>/dev/null || true)
  health_status=$(printf '%s\n' "$health_response" | sed -n 's/^__HTTP_STATUS__://p' | tail -1)
  health_headers=$(printf '%s\n' "$health_response" | sed '/^__HTTP_STATUS__:/d')
  if [ "$health_status" = '200' ]; then ok "health по https://$DOMAIN"; else bad "https://$DOMAIN/api/health ответил ${health_status:-без ответа}, ожидали 200"; fi
  check_header "$health_headers" 'X-Frame-Options' 'DENY'
  check_header "$health_headers" 'X-Content-Type-Options' 'nosniff'
  check_header "$health_headers" 'Referrer-Policy' 'no-referrer'
  check_optional_update_manifest_headers '/updates/win/latest.yml' 'Windows'
  check_optional_update_manifest_headers '/updates/mac/latest-mac.yml' 'macOS'
fi
if [ -n "${DOMAIN:-}" ] && curl -fsS --max-time 10 "https://$DOMAIN/livekit/" >/dev/null 2>&1; then
  ok "LiveKit через Caddy"
else
  if [ -n "${DOMAIN:-}" ]; then bad 'LiveKit через Caddy не отвечает'; fi
fi

step 'Публичный адрес и локальная привязка'
if [ -z "${DOMAIN:-}" ]; then
  bad 'DOMAIN не задан — HTTPS/CORS и публичный edge нельзя проверить'
else
  step 'CORS и заголовки безопасности'
  # The packaged Electron loadFile runtime sends API requests without Origin,
  # so a synthetic file:// preflight is not a desktop availability check.
  # Keep the real local WebView origin here; server-side file-origin support
  # remains covered by the application CORS unit tests.
  for origin in 'https://localhost'; do
    preflight=$(curl -sS --max-time 10 -D - -o /dev/null -w '\n__HTTP_STATUS__:%{http_code}' \
      -X OPTIONS "https://$DOMAIN/api/me" \
      -H "Origin: $origin" \
      -H 'Access-Control-Request-Method: GET' \
      -H 'Access-Control-Request-Headers: authorization, x-client-version, x-device-key' 2>/dev/null || true)
    status=$(printf '%s\n' "$preflight" | sed -n 's/^__HTTP_STATUS__://p' | tail -1)
    headers=$(printf '%s\n' "$preflight" | sed '/^__HTTP_STATUS__:/d')
    if [ "$status" = '204' ]; then ok "CORS preflight $origin отвечает 204"; else bad "CORS preflight $origin ответил ${status:-без ответа}, ожидали 204"; fi
    check_header "$headers" 'Access-Control-Allow-Origin' "$origin"
    allow_headers=$(header_value "$headers" 'Access-Control-Allow-Headers' 2>/dev/null || true)
    if [ -n "$allow_headers" ] && printf '%s\n' "$allow_headers" | awk '{n=split($0,a,","); for(i=1;i<=n;i++){gsub(/^[[:space:]]+|[[:space:]]+$/,"",a[i]); if(tolower(a[i])=="x-device-key") found=1}} END{exit !found}'; then
      ok "CORS $origin включает X-Device-Key"
    else
      bad "CORS $origin не включает X-Device-Key или заголовок дублируется"
    fi
    check_header "$headers" 'X-Frame-Options' 'DENY'
    check_header "$headers" 'X-Content-Type-Options' 'nosniff'
    check_header "$headers" 'Referrer-Policy' 'no-referrer'
  done
fi

step 'Данные и настройки'
if [ -d "$data" ]; then ok "каталог данных $data"; else bad "нет каталога данных $data"; fi
if [ -f "$data/sozvon.db" ]; then ok 'база sozvon.db на месте'; else bad "нет базы $data/sozvon.db"; fi
if [ -f "$data/secret.key" ]; then
  ok 'secret.key на месте (сессии и токены переживут перезапуск)'
  key_mode=$(stat -c '%a' "$data/secret.key" 2>/dev/null || echo '?')
  key_owner=$(stat -c '%U:%G' "$data/secret.key" 2>/dev/null || echo '?')
  if [ "$key_mode" = '600' ] && [ "${key_owner%%:*}" = 'sozvon' ]; then
    ok 'secret.key доступен только владельцу API (0600)'
  else
    bad "secret.key должен принадлежать sozvon и иметь 0600 (сейчас $key_owner, $key_mode)"
  fi
else
  bad 'нет secret.key — после перезапуска все сессии станут недействительными'
fi
if [ -f "$data/sozvon.db" ]; then
  db_mode=$(stat -c '%a' "$data/sozvon.db" 2>/dev/null || echo '?')
  db_owner=$(stat -c '%U:%G' "$data/sozvon.db" 2>/dev/null || echo '?')
  if [ "$db_mode" = '640' ] && [ "$db_owner" = 'sozvon:sozvon-backup-read' ]; then
    ok 'база доступна backup-группе только для чтения (0640)'
  else
    bad "sozvon.db должен принадлежать sozvon:sozvon-backup-read и иметь режим 0640 (сейчас $db_owner, $db_mode)"
  fi
fi
if [ -d "$data" ]; then
  data_mode=$(stat -c '%a' "$data" 2>/dev/null || echo '?')
  data_owner=$(stat -c '%U:%G' "$data" 2>/dev/null || echo '?')
  if [ "$data_mode" = '2750' ] && [ "$data_owner" = 'sozvon:sozvon-backup-read' ]; then
    ok 'каталог данных открыт backup-группе только для прохода/чтения (2750)'
  else
    bad "каталог данных должен принадлежать sozvon:sozvon-backup-read и иметь режим 2750 (сейчас $data_owner, $data_mode)"
  fi
fi
if [ -d "$backup_dir" ]; then
  backup_mode=$(stat -c '%a' "$backup_dir" 2>/dev/null || echo '?')
  backup_owner=$(stat -c '%U:%G' "$backup_dir" 2>/dev/null || echo '?')
  if [ "$backup_mode" = '700' ] && [ "${backup_owner%%:*}" = 'sozvon-backup' ]; then
    ok 'локальные копии закрыты от API и других пользователей (0700)'
  else
    bad "каталог копий должен принадлежать sozvon-backup и иметь 0700 (сейчас $backup_owner, $backup_mode)"
  fi
fi
mode=$(stat -c '%a' "$ENV_FILE" 2>/dev/null || echo '?')
if [ "$mode" = '640' ] || [ "$mode" = '600' ]; then ok "права на $ENV_FILE: $mode"; else bad "у $ENV_FILE права $mode, ждали 640"; fi

step 'Порты'
listeners=$(ss -lntH 2>/dev/null | awk -v suffix=":$port" 'substr($4,length($4)-length(suffix)+1)==suffix {print $4}')
if [ "$listeners" = "127.0.0.1:$port" ]; then
  ok "порт $port привязан только к 127.0.0.1"
elif [ -n "$listeners" ]; then
  bad "порт $port слушает на $listeners; ожидается только 127.0.0.1:$port"
else
  bad "порт $port не слушает"
fi
if ss -lnt 2>/dev/null | grep -q ':7880 '; then ok 'порт 7880 (LiveKit) слушает'; else bad 'порт 7880 (LiveKit) не слушает'; fi
if ss -lun 2>/dev/null | grep -q ':3478 '; then ok 'порт 3478/UDP (coturn) слушает'; else bad 'порт 3478/UDP (coturn) не слушает'; fi

step 'Резервные копии'
backups=$backup_dir
latest=$(find "$backups" -maxdepth 1 -name 'sozvon-*.db' -mmin -2880 2>/dev/null | sort | tail -1)
if [ -n "$latest" ]; then
  ok "свежая копия: $latest"
else
  bad "за двое суток нет копий в $backups (systemctl start sozvon-backup.service)"
fi

step 'Итог'
if [ "$FAIL" -eq 0 ]; then
  echo "  Всё в порядке: $OK проверок прошли."
  exit 0
fi
echo "  Проблем: $FAIL, успешных проверок: $OK."
echo '  Журналы: journalctl -u sozvon -n 100 --no-pager'
exit 1
