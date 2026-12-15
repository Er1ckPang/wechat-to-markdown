#!/bin/sh
set -eu
# Read-only diagnostic, no configuration or credentials printed.
docker compose config --quiet
docker compose ps
if [ -z "$(docker compose ps -q wx2md)" ]; then
  echo "没有找到运行中的 wx2md。请核对飞牛项目名称是否为 wx2md-nas，或在容器终端运行 node scripts/doctor.mjs --browser-only。" >&2
  exit 1
fi
docker compose exec -T wx2md node deploy/fnos/health.mjs
docker compose exec -T wx2md node --no-warnings scripts/doctor.mjs --browser-only
echo "服务和 Chromium 自检通过。下一步请在管理页连接飞书并测试一篇文章。"
