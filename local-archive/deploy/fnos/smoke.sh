#!/usr/bin/env bash
# Run from local-archive on a Linux Docker host with jq and curl.
set -Eeuo pipefail
trap 'echo "::error::NAS check failed at smoke.sh line $LINENO"' ERR
if [[ -e data || -e archives || -e logs || -e .env ]]; then
  echo 'Use a fresh checkout without existing runtime directories.' >&2
  exit 1
fi
mkdir -m 700 data archives logs
printf 'WX2MD_UID=%s\nWX2MD_GID=%s\n' "$(id -u)" "$(id -g)" > .env
docker compose config --quiet
version=$(jq -er .version package.json)
if [[ -n "${WX2MD_TEST_IMAGE_TAR:-}" ]]; then
  docker load -i "$WX2MD_TEST_IMAGE_TAR"
  if [[ "$WX2MD_TEST_IMAGE_TAR" == *-slim-amd64.tar ]]; then
    # Test the released tag with the same Compose configuration used on the NAS.
    sed -i "s|image: wx2md-local:$version$|image: wx2md-local:$version-slim|" docker-compose.yml
    version="$version-slim"
  fi
  docker image inspect "wx2md-local:$version" >/dev/null
else
  docker build -f deploy/fnos/Dockerfile -t "wx2md-local:$version" .
fi
docker compose up -d --wait
if ! doctor=$(docker compose exec -T wx2md node scripts/doctor.mjs --browser-only 2>&1); then
  echo "$doctor"
  # Keep the short check annotation readable when Playwright prints a long launch command.
  detail=$(printf '%s\n' "$doctor" | grep -v -E '<launching>|^  - <launched>' | tr '\n' ' ' | cut -c 1-1900)
  echo "::error::NAS Chromium startup failed $detail"
  docker compose exec -T wx2md sh -c 'uname -a; id; ls -ld /ms-playwright/*; cat /proc/self/attr/current || true'
  exit 1
fi
echo "$doctor"

api() {
  local route="$1"
  shift
  curl -fsS --max-time 8 --unix-socket data/admin.sock "http://127.0.0.1:17881${route}" "$@"
}
[[ "$(stat -c '%a' data/admin.sock)" = 700 ]]
api /health | jq -e '.nasMode and .app == "wx2md-local"'
lan=http://127.0.0.1:17881
test "$(curl -sS -o /dev/null -w '%{http_code}' "$lan/api/session")" = 401
test -s data/admin-setup.txt
test "$(stat -c '%a' data/admin-setup.txt)" = 600
test "$(docker inspect --format '{{.Name}}' wx2md-nas)" = /wx2md-nas
curl -fsS "$lan/auth/status" | jq -e '.setup and (.signedIn | not)'
test "$(curl -sS --unix-socket data/admin.sock -H 'Origin: https://example.test' -o /dev/null -w '%{http_code}' http://127.0.0.1:17881/api/session)" = 403
token=$(api /api/session | jq -er '.token')
auth=(-H "X-Wx2md-Token: ${token}")
api /api/config "${auth[@]}" -H 'Content-Type: application/json' --data '{"archiveDir":"/tmp/wrong","showBrowser":true,"screenshotScale":1,"formats":"full"}' |
  jq -e '.config.archiveDir == "/app/archives" and .config.showBrowser == false and .config.concurrency == "auto"'

job_id=$(api '/api/browser-import?filename=fixture.html&url=https%3A%2F%2Fmp.weixin.qq.com%2Fs%2Ffnos-container-test' "${auth[@]}" --data-binary @- <<'EOF' | jq -er '.job.id'
<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<link rel="canonical" href="https://mp.weixin.qq.com/s/fnos-container-test">
</head><body><main class="rich_media_area_primary_inner"><h1 id="activity-name">飞牛容器测试</h1>
<span id="js_name">测试公众号</span><div id="js_content"><h2>段落标题</h2>
<p>这是独立的测试正文，用来确认 Linux 容器能够完整生成本地归档。</p><p style="height:1350px">正文结尾</p></div></main></body></html>
EOF
)
for ((i=0; i<60; i++)); do
  state=$(api "/api/jobs/$job_id" "${auth[@]}" | jq -er '.status')
  [[ "$state" = pending || "$state" = processing ]] || break
  sleep 2
done
api /api/jobs "${auth[@]}" | jq --arg id "$job_id" '.jobs[] | select(.id == $id) | {status,error}'
if [[ "$state" != completed ]]; then
  echo "::error::NAS fixture status $state"
  exit 1
fi
metadata=$(find archives -name '*_metadata.json' -print -quit)
[[ -s "$metadata" ]]
jq -e '.screenshot_profiles.mobile.check.complete and .screenshot_profiles.desktop.check.complete' "$metadata"
for format in markdown html; do
  [[ -s "$(dirname "$metadata")/$(jq -er --arg key "$format" '.file_names[$key]' "$metadata")" ]]
done
for profile in mobile desktop; do
  [[ -s "$(dirname "$metadata")/$(jq -er --arg key "$profile" '.screenshot_profiles[$key].file' "$metadata")" ]]
done
docker compose kill -s SIGKILL wx2md
docker compose up -d --force-recreate --wait
token=$(api /api/session | jq -er '.token')
api "/api/jobs/$job_id" -H "X-Wx2md-Token: $token" | jq -e '.status == "completed"'
[[ -s "$metadata" ]]
