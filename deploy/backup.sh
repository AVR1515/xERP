#!/usr/bin/env bash
# Usage: ./backup.sh [output-dir]  -> writes xerp-YYYYmmdd-HHMMSS.sql.gz
set -euo pipefail
cd "$(dirname "$0")"
OUT="${1:-./backups}"; mkdir -p "$OUT"
FILE="$OUT/xerp-$(date +%Y%m%d-%H%M%S).sql.gz"
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip > "$FILE"
echo "Backup written: $FILE"
