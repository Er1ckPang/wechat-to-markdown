#!/bin/sh
# Run as the NAS account that will own the archive, in the deployment directory.
set -eu
umask 077
uid=$(id -u)
gid=$(id -g)
if [ "$uid" = 0 ]; then
  echo "请用普通 NAS 登录账号运行 sh prepare.sh，不要加 sudo。" >&2
  exit 1
fi
if [ ! -s docker-compose.yml ] || [ ! -s deploy/fnos/seccomp.json ]; then
  echo "请先进入包含 docker-compose.yml 和 deploy/ 的解压目录。" >&2
  exit 1
fi
if [ -e .env ]; then
  if ! grep -qx "WX2MD_UID=$uid" .env || ! grep -qx "WX2MD_GID=$gid" .env; then
    echo "已保留原 .env。请检查 WX2MD_UID=$uid 与 WX2MD_GID=$gid 是否匹配当前账号。" >&2
    exit 1
  fi
else
  (set -C; printf 'WX2MD_UID=%s\nWX2MD_GID=%s\n' "$uid" "$gid" > .env)
fi
for dir in data archives logs; do
  mkdir -p "$dir"
  if [ ! -w "$dir" ] || [ ! -r "$dir" ] || [ ! -x "$dir" ]; then
    echo "当前用户没有 $dir/ 的读写权限，请在飞牛检查授权。" >&2
    exit 1
  fi
done
chmod 700 data logs
sock="$(pwd -P)/data/admin.sock"
if [ "$(printf %s "$sock" | wc -c)" -ge 104 ]; then
  echo "管理套接字路径过长，请使用更短的项目路径。" >&2
  exit 1
fi
printf '已准备好目录和 .env，UID=%s，GID=%s。\n' "$uid" "$gid"
printf '请在飞牛 Docker 的 Compose 页面选择此项目目录。默认使用局域网管理，请勿开放到公网。\n访问 http://NAS内网IPv4:17881/ ，首次设置码在 data/admin-setup.txt。仅使用 SSH 可改选 compose-ssh.yml。\n'
printf '可选的电脑端 SSH 访问命令（替换 NAS_IP）\nssh -N -o ExitOnForwardFailure=yes -L "127.0.0.1:17881:%s" %s@NAS_IP\n' "$sock" "$(id -un)"
