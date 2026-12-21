#!/bin/bash
# Unload and remove macOS launchd LaunchAgents created by install-launchd.sh.
set -euo pipefail

UID_NUM="$(id -u)"
for label in com.wx2md.server com.wx2md.sync-nas; do
  plist="$HOME/Library/LaunchAgents/${label}.plist"
  launchctl bootout "gui/${UID_NUM}/${label}" 2>/dev/null || launchctl unload "$plist" 2>/dev/null || true
  if [ -f "$plist" ]; then
    rm -f "$plist"
    printf '已移除 %s\n' "$label"
  fi
done
