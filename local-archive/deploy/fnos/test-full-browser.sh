#!/bin/sh
# Separate, disposable instance of the already loaded wx2md image. No app data or ports.
set -eu
if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
  echo "用法：sh test-full-browser.sh 项目目录 chrome-linux64目录 [微信文章链接]" >&2
  exit 2
fi
uid=$(id -u)
gid=$(id -g)
if [ "$uid" = 0 ]; then echo "请用普通 NAS 账号执行，勿给整个脚本加 sudo。" >&2; exit 2; fi
project=$(cd "$1" && pwd -P)
browser=$(cd "$2" && pwd -P)
localdir=$(cd "$(dirname "$0")" && pwd -P)
helper="$localdir/browser-assist.mjs"
if [ ! -r "$helper" ]; then helper="$localdir/../../scripts/browser-assist.mjs"; fi
profile="$project/deploy/fnos/seccomp.json"
if [ ! -r "$profile" ] || [ ! -r "$helper" ] || [ ! -x "$browser/chrome" ]; then
  echo "缺少 deploy/fnos/seccomp.json、browser-assist.mjs 或可执行的 chrome。请检查路径与执行权限。" >&2
  exit 2
fi
case "$browser" in /|"$project"|"$project/data"|"$project/archives"|"$project/logs") echo "请使用独立的 chrome-linux64 目录。" >&2; exit 2;; esac
case "$browser$helper" in *,*) echo "测试目录请勿包含逗号。" >&2; exit 2;; esac
docker_local() {
  if [ -w /var/run/docker.sock ]; then docker --host unix:///var/run/docker.sock "$@"
  else sudo docker --host unix:///var/run/docker.sock "$@"; fi
}
image=wx2md-local:1.8.1-p-slim
docker_local image inspect "$image" >/dev/null
target=--smoke
network=none
if [ "$#" -eq 3 ]; then
  case "$3" in https://mp.weixin.qq.com/s/*|https://mp.weixin.qq.com/s\?*) target="$3";network=bridge;;
    *) echo '只接受公众号文章链接。' >&2;exit 2;; esac
fi
docker_local run --rm --init --pull=never --network="$network" \
  --read-only --cap-drop=ALL --security-opt no-new-privileges:true \
  --security-opt "seccomp=$profile" --user "$uid:$gid" \
  --memory=1g --cpus=1 --pids-limit=256 --shm-size=256m \
  --tmpfs /tmp:rw,nosuid,nodev,mode=1777,size=256m \
  --mount "type=bind,source=$browser,target=/test-chrome,readonly" \
  --mount "type=bind,source=$helper,target=/browser-assist.mjs,readonly" \
  --workdir /app --entrypoint node "$image" --no-warnings /browser-assist.mjs probe "$target" /test-chrome/chrome
