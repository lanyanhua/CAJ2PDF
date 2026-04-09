#!/usr/bin/env bash
# 维护脚本：下载上游 Linux 安装包到 vendor 目录，用于刷新最小运行时依赖。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEB_URL="${CNKI_DEB_URL:-https://download.cnki.net/cnkiexpress/cnkiexpress_1.0.4_amd64.deb}"
OUT="${ROOT}/vendor/cnkiexpress.deb"

mkdir -p "$(dirname "$OUT")"
curl -fL "${DEB_URL}" -o "${OUT}"
echo "已保存: ${OUT}"
