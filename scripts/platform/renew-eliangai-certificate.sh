#!/usr/bin/env bash
# Keep the original deploy user's cron entry for both domain families.
set -euo pipefail
cd "$(dirname "$0")/../.."
export PATH=/usr/bin:/bin
exec /usr/bin/python3 scripts/platform/renew-certificates.py "$@"
