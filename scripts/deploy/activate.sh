#!/usr/bin/env bash
# 仅由服务器上的受限部署账号调用。依次读取提交、两个镜像摘要和临时拉取凭据。
set -euo pipefail
umask 077
cd /opt/yuemu
read -r revision
read -r api
read -r web
[[ $revision =~ ^[a-f0-9]{40}$ && $api =~ ^sha256:[a-f0-9]{64}$ && $web =~ ^sha256:[a-f0-9]{64}$ ]]

exec 9>.deploy.lock
flock 9
check_main() {
  local head
  head=$(curl -fsS -H 'Cache-Control: no-cache' https://api.github.com/repos/kjhghuj/yuemu/git/ref/heads/main | jq -er '.object.sha')
  [[ $head =~ ^[a-f0-9]{40}$ ]]
  if [[ $head != "$revision" ]]; then
    echo "main 已变化，跳过旧提交 $revision"
    exit 0
  fi
}
check_main
export DOCKER_CONFIG
DOCKER_CONFIG=$(mktemp -d /run/yuemu-docker.XXXXXXXX)
trap 'rm -f "$DOCKER_CONFIG/config.json"; rmdir --ignore-fail-on-non-empty "$DOCKER_CONFIG"' EXIT
docker login ghcr.io -u kjhghuj --password-stdin
api="ghcr.io/kjhghuj/yuemu-api@$api"
web="ghcr.io/kjhghuj/yuemu-web@$web"
for image in "$api" "$web"; do
  docker pull --quiet "$image"
  [[ $(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image") == "$revision" ]]
done
rm -f "$DOCKER_CONFIG/config.json"
check_main

compose=(docker compose -p yuemu --env-file .env.production --profile web)
if "${compose[@]}" --profile worker ps --services --status running | grep -qx worker; then
  echo "Worker 正在运行，需一并安排订单服务升级" >&2
  exit 1
fi
release=$(mktemp -d "releases/$revision.XXXXXXXX")
cp -p .env.production "$release/previous.env"
"${compose[@]}" exec -T db pg_dump -Fc -U yumu yumu > "$release/yumu.dump"
"${compose[@]}" exec -T db pg_restore --list < "$release/yumu.dump" > /dev/null
sed -e '/^YUMU_SKIP_MIGRATIONS=/d' \
    -e "s|^YUMU_API_IMAGE=.*|YUMU_API_IMAGE=$api|" \
    -e "s|^YUMU_WEB_IMAGE=.*|YUMU_WEB_IMAGE=$web|" .env.production > "$release/next.env"
grep -Fxq "YUMU_API_IMAGE=$api" "$release/next.env"
grep -Fxq "YUMU_WEB_IMAGE=$web" "$release/next.env"

start() {
  "${compose[@]}" up --wait --pull never --no-deps api web
}
verify() {
  local port
  port=$("${compose[@]}" port web 3000) || return 1
  local site="http://127.0.0.1:${port##*:}"
  curl -fsS "$site/api/v1/environment" | jq -e --arg mode "$1" \
    '.environment == "production" and ($mode == "rollback" or .managed_models == true)' >/dev/null &&
    curl -fsS "$site/api/v1/health" -o /dev/null &&
    curl -fsS "$site/canvas" | grep -q '<title>悦目助手</title>' &&
    curl -fsS "$site/admin/jobs" | grep -q '<title>悦目助手管理后台</title>'
}

# 只恢复上版应用。已提交的迁移或新订单不能用旧库自动覆盖。
rollback() {
  trap - HUP INT TERM
  echo "发布检查失败，恢复上一版镜像" >&2
  # 旧镜像不认识已提交的新迁移。重建旧版容器时也要跳过，下一次发布再清除此标记。
  sed '/^YUMU_SKIP_MIGRATIONS=/d' "$release/previous.env" > "$release/rollback.env"
  printf '\nYUMU_SKIP_MIGRATIONS=1\n' >> "$release/rollback.env"
  mv "$release/rollback.env" .env.production
  if ! start || ! verify rollback; then
    echo "上一版应用未通过检查，请人工核对服务和数据库兼容性" >&2
    exit 1
  fi
  echo "已恢复上一版应用，数据库保留当前版本" >&2
  exit 1
}
trap rollback HUP INT TERM
mv "$release/next.env" .env.production
start && verify deploy || rollback
trap - HUP INT TERM
printf '%s\n' "$revision" > REVISION
echo "已部署 $revision"
