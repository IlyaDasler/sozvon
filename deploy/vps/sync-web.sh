#!/usr/bin/env bash
# Выкладывает текущий веб-клиент из репозитория в Caddy root.
# Запускать на сервере после обновления кода/перед релизом:
#   sudo /opt/sozvon/deploy/vps/sync-web.sh
# или с явным путём к renderer:
#   sudo ./sync-web.sh ./client/renderer
set -euo pipefail

SOURCE=${1:-"$(cd "$(dirname "$0")/../.." && pwd)/client/renderer"}
WEB_ROOT=${WEB_ROOT:-/opt/sozvon-web}

exec 9>/run/sozvon-web-sync.lock
flock -w 30 9
python3 "$(dirname "$0")/web-release.py" "$SOURCE" "$WEB_ROOT"
