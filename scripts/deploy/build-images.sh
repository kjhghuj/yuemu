#!/usr/bin/env bash
# 在开发机或 CI 按目标平台构建阶段一的两个镜像，并生成可转存的归档和校验清单。
set -euo pipefail

usage() {
  cat <<'EOF'
用法：scripts/deploy/build-images.sh --platform <os/arch> [--output <目录>] [--force]

构建悦目助手完整栈的两个镜像（不包含数据库镜像）：
  yumu-web  根 Dockerfile，target yumu，含前台、管理后台和站点 Nginx
  yumu-api  backend/ 上下文，含 API、Worker 和 FFmpeg

要求工作树干净，以便镜像标签对应唯一提交。镜像标签为
<提交前 12 位>-<平台>，两个镜像均带 org.opencontainers.image.revision=<完整提交>。

参数：
  --platform <os/arch>  必填，例如 linux/amd64；以目标服务器为准
  --output <目录>       默认 <仓库>/dist/deploy；相对路径按调用时目录解析
  --force               允许覆盖本机已存在的同名标签和输出文件
  -h, --help            显示本帮助

输出（默认在 dist/deploy）：
  yumu-images-<tag>.tar            docker save 的两个镜像
  yumu-images-<tag>.tar.sha256     归档 SHA-256
  yumu-images-<tag>.manifest.json  提交、平台、镜像引用、镜像 ID 和摘要清单
  yumu-images-<tag>.release.env    合并进 backend/.env.production 的镜像引用

本脚本不会推送 Registry，也不会打印任何环境变量或配置内容。
EOF
}

fail() {
  printf '错误：%s\n' "$*" >&2
  exit 1
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    fail "未找到 sha256sum 或 shasum，无法生成校验清单。"
  fi
}

json_string_array() {
  local value=$1
  local line first=1
  if [[ -z "$value" ]]; then
    printf '[]'
    return
  fi
  printf '['
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    if (( first )); then
      first=0
    else
      printf ', '
    fi
    printf '"%s"' "$line"
  done <<< "$value"
  printf ']'
}

PLATFORM=""
OUTPUT_DIR=""
FORCE=0
while (($#)); do
  case "$1" in
    --platform)
      (($# >= 2)) || fail "--platform 缺少参数。"
      PLATFORM=$2
      shift 2
      ;;
    --platform=*)
      PLATFORM=${1#*=}
      shift
      ;;
    --output)
      (($# >= 2)) || fail "--output 缺少参数。"
      OUTPUT_DIR=$2
      shift 2
      ;;
    --output=*)
      OUTPUT_DIR=${1#*=}
      shift
      ;;
    --force)
      FORCE=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      usage >&2
      fail "未知参数：$1"
      ;;
  esac
done

[[ -n "$PLATFORM" ]] || { usage >&2; fail "必须通过 --platform 指定目标平台。"; }
[[ "$PLATFORM" =~ ^linux/[a-z0-9_]+$ ]] || fail "平台需形如 linux/amd64 或 linux/arm64。"

INVOCATION_DIR=$(pwd -P)
REPO_ROOT=$(git -C "$INVOCATION_DIR" rev-parse --show-toplevel 2>/dev/null) || fail "请在 Git 仓库内运行。"
cd "$REPO_ROOT"

if [[ -n "$(git status --porcelain)" ]]; then
  fail "工作树不干净。请先提交或清理改动，确保镜像对应一个明确的提交。"
fi

REVISION=$(git rev-parse --verify HEAD)
SHORT_REVISION=${REVISION:0:12}
TAG="${SHORT_REVISION}-${PLATFORM//\//-}"
WEB_IMAGE="yumu-web:${TAG}"
API_IMAGE="yumu-api:${TAG}"

if [[ -n "$OUTPUT_DIR" && "$OUTPUT_DIR" != /* ]]; then
  OUTPUT_DIR="${INVOCATION_DIR}/${OUTPUT_DIR}"
elif [[ -z "$OUTPUT_DIR" ]]; then
  OUTPUT_DIR="${REPO_ROOT}/dist/deploy"
fi
mkdir -p -- "$OUTPUT_DIR"
OUTPUT_DIR=$(cd "$OUTPUT_DIR" && pwd -P)
ARCHIVE="${OUTPUT_DIR}/yumu-images-${TAG}.tar"
CHECKSUM="${ARCHIVE}.sha256"
MANIFEST="${OUTPUT_DIR}/yumu-images-${TAG}.manifest.json"
RELEASE_ENV="${OUTPUT_DIR}/yumu-images-${TAG}.release.env"

command -v docker >/dev/null 2>&1 || fail "未找到 docker。"
docker info >/dev/null 2>&1 || fail "Docker 守护进程不可用。"
docker buildx version >/dev/null 2>&1 || fail "需要 Docker Buildx（docker buildx）。"

if (( ! FORCE )); then
  for image in "$WEB_IMAGE" "$API_IMAGE"; do
    if docker image inspect "$image" >/dev/null 2>&1; then
      fail "镜像标签已存在：${image}。确认要重新构建并覆盖时加 --force。"
    fi
  done
  if [[ -e "$ARCHIVE" || -e "$CHECKSUM" || -e "$MANIFEST" || -e "$RELEASE_ENV" ]]; then
    fail "输出文件已存在：${OUTPUT_DIR}/yumu-images-${TAG}*。确认覆盖时加 --force。"
  fi
fi

printf '提交：%s\n平台：%s\n标签：%s\n' "$REVISION" "$PLATFORM" "$TAG"
printf '构建 %s（根 Dockerfile，target yumu）...\n' "$WEB_IMAGE"
docker buildx build \
  --platform "$PLATFORM" \
  --target yumu \
  --label "org.opencontainers.image.revision=${REVISION}" \
  --label "org.opencontainers.image.version=${TAG}" \
  --tag "$WEB_IMAGE" \
  --load \
  .

printf '构建 %s（backend/ 上下文）...\n' "$API_IMAGE"
docker buildx build \
  --platform "$PLATFORM" \
  --file backend/Dockerfile \
  --label "org.opencontainers.image.revision=${REVISION}" \
  --label "org.opencontainers.image.version=${TAG}" \
  --tag "$API_IMAGE" \
  --load \
  backend

for image in "$WEB_IMAGE" "$API_IMAGE"; do
  built_revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")
  [[ "$built_revision" == "$REVISION" ]] || fail "${image} 的 OCI revision 不是 ${REVISION}。"
  built_platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")
  [[ "$built_platform" == "$PLATFORM" ]] || fail "${image} 的平台是 ${built_platform}，不是 ${PLATFORM}。"
done

docker save --output "$ARCHIVE" "$WEB_IMAGE" "$API_IMAGE"
ARCHIVE_SHA256=$(sha256_file "$ARCHIVE")
printf '%s  %s\n' "$ARCHIVE_SHA256" "$(basename "$ARCHIVE")" > "$CHECKSUM"

WEB_ID=$(docker image inspect --format '{{.Id}}' "$WEB_IMAGE")
API_ID=$(docker image inspect --format '{{.Id}}' "$API_IMAGE")
WEB_DIGESTS=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$WEB_IMAGE" | sed '/^$/d')
API_DIGESTS=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$API_IMAGE" | sed '/^$/d')

cat > "$MANIFEST" <<EOF
{
  "schema": 1,
  "source_revision": "${REVISION}",
  "platform": "${PLATFORM}",
  "image_tag": "${TAG}",
  "images": {
    "api": {
      "ref": "${API_IMAGE}",
      "id": "${API_ID}",
      "repo_digests": $(json_string_array "$API_DIGESTS")
    },
    "web": {
      "ref": "${WEB_IMAGE}",
      "id": "${WEB_ID}",
      "repo_digests": $(json_string_array "$WEB_DIGESTS")
    }
  },
  "archive": {
    "file": "$(basename "$ARCHIVE")",
    "sha256": "${ARCHIVE_SHA256}"
  }
}
EOF

cat > "$RELEASE_ENV" <<EOF
YUMU_API_IMAGE=${API_IMAGE}
YUMU_WEB_IMAGE=${WEB_IMAGE}
EOF

printf '\n完成。\n归档：%s\n校验：%s\n清单：%s\n镜像引用：%s\n' "$ARCHIVE" "$CHECKSUM" "$MANIFEST" "$RELEASE_ENV"
printf '将 release.env 的两行加入目标机 backend/.env.production，再用 docker load 导入归档。\n'
