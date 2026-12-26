#!/usr/bin/env bash
# 只读采样包装器。实际逻辑在 collect-baseline.py；需要主机有 Python 3。
set -euo pipefail

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

if command -v python3 >/dev/null 2>&1; then
  exec python3 "${SCRIPT_DIR}/collect-baseline.py" "$@"
fi
if command -v python >/dev/null 2>&1; then
  exec python "${SCRIPT_DIR}/collect-baseline.py" "$@"
fi

printf '错误：需要 Python 3 才能运行只读基线采集脚本。\n' >&2
exit 127
