#!/usr/bin/env bash
set -euo pipefail

archive=/srv/dineflow-report-archive
mountpoint -q "$archive" || { echo "Encrypted archive volume is not mounted." >&2; exit 1; }
: "${DINEFLOW_RETENTION_DB_PASSWORD:?load the dedicated retention password}"
[[ "$DINEFLOW_RETENTION_DB_PASSWORD" =~ ^[a-fA-F0-9]{48,}$ ]] || {
  echo "Expected a hex-encoded retention password." >&2
  exit 1
}

mode=(--retention)
case "${1:-}" in
  "") ;;
  --dry-run) mode+=(--dry-run) ;;
  --restore-drill) mode=(--retention-restore-drill) ;;
  *) echo "Usage: $0 [--dry-run|--restore-drill]" >&2; exit 2 ;;
esac

cd "$(dirname "$0")/.."
export ConnectionStrings__DefaultConnection="Host=postgres;Port=5432;Database=dineflow_db;Username=dineflow_retention;Password=$DINEFLOW_RETENTION_DB_PASSWORD"

docker compose -f docker-compose.prod.yml --env-file .env.prod run --rm --no-deps \
  --user "$(id -u):$(id -g)" \
  -e ConnectionStrings__DefaultConnection \
  -e ReportRetention__ArchiveDestination=/report-archive \
  -v "$archive:/report-archive" \
  backend "${mode[@]}"
