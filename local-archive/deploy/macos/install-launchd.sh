#!/bin/bash
# Install macOS launchd LaunchAgents for always-on wx2md (optional LAN UI + NAS dual-backup sync).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
APP_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd -P)"
NODE_BIN="${WX2MD_NODE_BIN:-$(command -v node || true)}"
BROWSER="${WX2MD_BROWSER:-chrome}"
ENABLE_LAN="${WX2MD_LAN:-1}"
LAN_PORT="${WX2MD_LAN_PORT:-17881}"
NAS_TARGET="${WX2MD_NAS_TARGET:-}"
SYNC_INTERVAL="${WX2MD_SYNC_INTERVAL:-30}"

usage() {
  cat <<'EOF'
用法：bash deploy/macos/install-launchd.sh [选项]

选项：
  --node <路径>         指定 Node.js 22.13+ 可执行文件路径
  --browser <通道>      指定浏览器通道（默认 chrome；可选 auto / chrome / msedge / chromium）
  --no-lan              仅本机 127.0.0.1:17880 访问，不启用局域网密码管理端口
  --lan-port <端口>     局域网管理端口（默认 17881）
  --nas-target <目标>   启用自动同步到 NAS，例如 fnos-sync:/vol2/1000/Articles
  --interval <秒>       NAS 兜底同步间隔秒数（默认 30）
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --node) NODE_BIN="$2"; shift 2 ;;
    --browser) BROWSER="$2"; shift 2 ;;
    --no-lan) ENABLE_LAN="0"; shift ;;
    --lan-port) LAN_PORT="$2"; shift 2 ;;
    --nas-target) NAS_TARGET="$2"; shift 2 ;;
    --interval) SYNC_INTERVAL="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) printf '未知参数：%s\n' "$1" >&2; usage >&2; exit 1 ;;
  esac
done

if [ "$(uname -s)" != "Darwin" ]; then
  printf '此脚本仅适用于 macOS。\n' >&2
  exit 1
fi

if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  for candidate in "$HOME/wx2md-runtime/node/bin/node" /opt/homebrew/opt/node@24/bin/node /usr/local/opt/node@24/bin/node /opt/homebrew/opt/node@22/bin/node /usr/local/opt/node@22/bin/node /opt/homebrew/bin/node /usr/local/bin/node; do
    if [ -x "$candidate" ]; then
      NODE_BIN="$candidate"
      break
    fi
  done
fi

if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  printf '未找到可用的 Node.js（需要 22.13+），请通过 --node 指定。\n' >&2
  exit 1
fi

NODE_DIR="$(dirname "$NODE_BIN")"
mkdir -p "$APP_ROOT/data" "$APP_ROOT/archives" "$APP_ROOT/logs" "$HOME/Library/LaunchAgents"
chmod +x "$SCRIPT_DIR/sync-to-nas.sh" "$SCRIPT_DIR/uninstall-launchd.sh"

SERVER_PLIST="$HOME/Library/LaunchAgents/com.wx2md.server.plist"
cat > "$SERVER_PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.wx2md.server</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>--no-warnings</string>
    <string>${APP_ROOT}/src/server.mjs</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${APP_ROOT}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${NODE_DIR}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>LANG</key>
    <string>zh_CN.UTF-8</string>
    <key>TZ</key>
    <string>Asia/Shanghai</string>
    <key>WX2MD_BROWSER</key>
    <string>${BROWSER}</string>
    <key>WX2MD_LAN</key>
    <string>${ENABLE_LAN}</string>
    <key>WX2MD_LAN_PORT</key>
    <string>${LAN_PORT}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${APP_ROOT}/logs/server.out.log</string>
  <key>StandardErrorPath</key>
  <string>${APP_ROOT}/logs/server.err.log</string>
</dict>
</plist>
PLIST

UID_NUM="$(id -u)"
reload_agent() {
  local label="$1"
  local plist="$2"
  launchctl bootout "gui/${UID_NUM}/${label}" 2>/dev/null || launchctl unload "$plist" 2>/dev/null || true
  if ! launchctl bootstrap "gui/${UID_NUM}" "$plist" 2>/dev/null; then
    launchctl load -w "$plist"
  fi
}

reload_agent "com.wx2md.server" "$SERVER_PLIST"
printf '已启动常驻服务 com.wx2md.server（本机 http://127.0.0.1:17880'
if [ "$ENABLE_LAN" = "1" ]; then
  printf '，局域网管理端口 %s，首次设置码见 data/admin-setup.txt' "$LAN_PORT"
fi
printf '）。\n'

if [ -n "$NAS_TARGET" ]; then
  SYNC_PLIST="$HOME/Library/LaunchAgents/com.wx2md.sync-nas.plist"
  cat > "$SYNC_PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.wx2md.sync-nas</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${SCRIPT_DIR}/sync-to-nas.sh</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>WX2MD_APP_ROOT</key>
    <string>${APP_ROOT}</string>
    <key>WX2MD_ARCHIVE_DIR</key>
    <string>${APP_ROOT}/archives</string>
    <key>WX2MD_NAS_TARGET</key>
    <string>${NAS_TARGET}</string>
  </dict>
  <key>WatchPaths</key>
  <array>
    <string>${APP_ROOT}/archives</string>
  </array>
  <key>StartInterval</key>
  <integer>${SYNC_INTERVAL}</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${APP_ROOT}/logs/nas-sync.log</string>
  <key>StandardErrorPath</key>
  <string>${APP_ROOT}/logs/nas-sync.log</string>
</dict>
</plist>
PLIST
  reload_agent "com.wx2md.sync-nas" "$SYNC_PLIST"
  printf '已启用自动双备份同步 com.wx2md.sync-nas -> %s（每 %s 秒兜底 + 目录变更触发）。\n' "$NAS_TARGET" "$SYNC_INTERVAL"
fi
