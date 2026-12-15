#!/usr/bin/env bash
# One-command installer: creates .env with a random DB password (first run) and starts xERP.
set -euo pipefail
cd "$(dirname "$0")"
command -v docker >/dev/null || { echo "Docker is required."; exit 1; }
if [ ! -f .env ]; then
  cp .env.example .env
  sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 24)/" .env
  echo "Created deploy/.env"
fi
docker compose up -d --build
echo "xERP is starting at http://localhost:$(grep ^HTTP_PORT .env | cut -d= -f2)"
