#!/bin/bash
# Compatible with macOS Bash 3.2. Incremental rsync between Mac archives and a NAS target.
# Never uses --delete so both Mac and NAS retain complete dual backups.
set -euo pipefail

MODE="push"
if [ "${1:-}" = "--pull" ]; then
  MODE="pull"
  shift
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
APP_ROOT="${WX2MD_APP_ROOT:-$(cd "$SCRIPT_DIR/../.." && pwd -P)}"
SRC="${WX2MD_ARCHIVE_DIR:-$APP_ROOT/archives}"
DST="${WX2MD_NAS_TARGET:-${1:-}}"
LOG="${WX2MD_SYNC_LOG:-$APP_ROOT/logs/nas-sync.log}"
LOCKDIR="${WX2MD_SYNC_LOCK:-/tmp/wx2md-nas-sync.lock}"

if [ -z "$DST" ]; then
  printf '用法：WX2MD_NAS_TARGET="fnos-sync:/vol2/1000/Articles" bash %s [--pull]\n' "$0" >&2
  exit 1
fi

SRC="${SRC%/}/"
DST="${DST%/}/"

mkdir -p "$(dirname "$LOG")" "$SRC"

if ! mkdir "$LOCKDIR" 2>/dev/null; then
  exit 0
fi
trap 'rmdir "$LOCKDIR" 2>/dev/null || true' EXIT

if [ -f "$LOG" ] && [ "$(wc -c < "$LOG")" -gt 2097152 ]; then
  tail -n 500 "$LOG" > "${LOG}.tmp" && mv "${LOG}.tmp" "$LOG"
fi

if [ "$MODE" = "pull" ]; then
  OUT=$(/usr/bin/rsync -ai --ignore-existing --exclude='.staging/' --exclude='.DS_Store' "$DST" "$SRC" 2>&1) || {
    printf '[%s] PULL_ERROR: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$OUT" >> "$LOG"
    printf '%s\n' "$OUT" >&2
    exit 1
  }
  if [ -n "$OUT" ]; then
    printf '[%s] PULL_OK:\n%s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$OUT" >> "$LOG"
  fi
  exit 0
fi

if [ -n "$(find "$SRC" -mindepth 1 -maxdepth 1 ! -name '.staging' ! -name '.DS_Store' -print -quit)" ]; then
  OUT=$(/usr/bin/rsync -ai --exclude='.staging/' --exclude='.DS_Store' "$SRC" "$DST" 2>&1) || {
    printf '[%s] SYNC_ERROR: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$OUT" >> "$LOG"
    exit 1
  }
  if [ -n "$OUT" ]; then
    printf '[%s] SYNC_OK:\n%s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$OUT" >> "$LOG"
  fi
fi
