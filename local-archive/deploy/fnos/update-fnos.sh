#!/bin/sh
# Run in the original offline Compose project after the save queue is idle.
set -eu
umask 077
bundle=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
test -f docker-compose.yml && test -f .env && test -d data || { echo '请先切换到原飞牛 Compose 项目目录'; exit 1; }
old=$(awk '$1=="image:" {print $2}' docker-compose.yml)
case "$old" in
  wx2md-local:1.6.1-p|wx2md-local:1.6.1-p-slim|wx2md-local:1.6.1-p-delta|wx2md-local:1.6.0-p|wx2md-local:1.6.0-p-slim|wx2md-local:1.6.0-p-delta) ;;
  wx2md-local:@VERSION@-delta) echo '当前已经是目标版本'; exit 0 ;;
  *) echo "该更新包适用于 v1.6.0.p 和 v1.6.1.p 离线版、Slim 或增量版，当前为 $old"; exit 1 ;;
esac
new=wx2md-local:@VERSION@-delta
docker image inspect "$old" >/dev/null
docker compose config --quiet
if grep -Eq '^[[:space:]]*(ports|environment|container_name):' docker-compose.yml; then
  echo '检测到自定义端口、容器名或环境变量。请按飞牛指南原地升级，保留原自定义设置。'
  exit 1
fi
if docker container inspect wx2md-nas >/dev/null 2>&1; then
  echo '已有同名容器 wx2md-nas，请确认用途后按指南更新原项目。'
  exit 1
fi
case "${WX2MD_LAN:-1}" in
  1) echo '将开启局域网管理 17881。请确认使用可信局域网。仅用 SSH 请在命令前加 WX2MD_LAN=0。';;
  0) echo '将保留仅 SSH 管理。';;
  *) echo 'WX2MD_LAN 仅支持 0 或 1'; exit 1;;
esac
(cd "$bundle" && sha256sum -c SHA256SUMS >/dev/null)
docker build --pull=false --network=none --build-arg "BASE=$old" -t "$new" -f "$bundle/Dockerfile.delta" "$bundle"
docker run --rm --network none "$new" node --no-warnings --input-type=module -e "import './src/archive.mjs';import './src/tools.mjs';import './src/feishu.mjs';import './src/store.mjs'"
docker run --rm --init --network none --cap-drop ALL --security-opt no-new-privileges \
  --security-opt "seccomp=$bundle/seccomp.json" --shm-size 512m "$new" node scripts/doctor.mjs --browser-only
[ "${1:-}" != --check ] || { echo '增量镜像构建检查通过，未切换运行版本'; exit 0; }
backup=".updates/$(date +%Y%m%d-%H%M%S)"
mkdir -p .updates
mkdir "$backup"
cp docker-compose.yml "$backup/docker-compose.yml"
profile=deploy/fnos/seccomp-@VERSION@.json
if [ -e "$profile" ]; then
  cmp "$bundle/seccomp.json" "$profile"
else
  cp "$bundle/seccomp.json" "$profile"
fi
awk -v image="$new" -v profile="$profile" -v lan="${WX2MD_LAN:-1}" '
  /^    image: / {
    print "    container_name: wx2md-nas"
    print "    image: " image
    if (lan==1) {
      print "    environment:"
      print "      WX2MD_LAN: \"1\""
      print "    ports:"
      print "      - \"${WX2MD_BIND_IP:-0.0.0.0}:17881:17881\""
    }
    next
  }
  {sub(/seccomp=deploy\/fnos\/seccomp[^ ]*\.json/,"seccomp=" profile);print}
' docker-compose.yml > "$backup/next.yml"
grep -Fqx "    image: $new" "$backup/next.yml"
grep -Fq "seccomp=$profile" "$backup/next.yml"
docker compose -f "$backup/next.yml" --project-directory "$(pwd)" --env-file .env config --quiet
rollback(){
  trap - EXIT INT TERM
  echo '更新未通过，恢复原 Compose 和镜像。'
  cp "$backup/docker-compose.yml" docker-compose.yml
  docker compose up -d --no-build --pull never wx2md
  exit 1
}
trap rollback EXIT INT TERM
docker compose stop wx2md
tar --exclude=admin.sock --exclude=tool-cache -cf "$backup/data.tar" data
cp "$backup/next.yml" docker-compose.yml
docker compose up -d --no-build --pull never --wait --wait-timeout 100 wx2md
sh check.sh
trap - EXIT INT TERM
echo "升级成功，原配置及数据快照在 $backup。"
