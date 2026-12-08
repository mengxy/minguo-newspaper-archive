#!/bin/bash
set -euo pipefail

export TZ="${TZ:-Asia/Shanghai}"
export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

# Optional: load proxy environment variables if PROXY_ENV_SCRIPT is configured
if [ -n "${PROXY_ENV_SCRIPT:-}" ] && [ -f "$PROXY_ENV_SCRIPT" ]; then
  # shellcheck disable=SC1090
  source "$PROXY_ENV_SCRIPT"
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

LOCK_DIR="/tmp/bainian-daily-job.lock"
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  OLD_PID="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] Another daily-cron.sh instance (PID $OLD_PID) is running; exiting."
    exit 0
  fi
  rm -rf "$LOCK_DIR"
  mkdir "$LOCK_DIR"
fi
echo "$$" > "$LOCK_DIR/pid"
trap 'rm -rf "$LOCK_DIR"' EXIT

echo "=== [$(date '+%Y-%m-%d %H:%M:%S')] Starting daily job ==="
cd "$PROJECT_DIR"
node src/daily-job.js
echo "=== [$(date '+%Y-%m-%d %H:%M:%S')] Finished daily job ==="
