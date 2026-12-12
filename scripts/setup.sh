#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
command -v bun >/dev/null || { echo '请先安装 Bun，确认 bun -v 可用。' >&2; exit 1; }
node -e 'const [major, minor] = process.versions.node.split(".").map(Number);
  process.exit(major > 22 || (major === 22 && minor >= 12) ? 0 : 1)' ||
  { echo '需要 Node.js 22.12+，请检查 node -v。' >&2; exit 1; }

for dir in desktop desktop/ui engine; do
  echo "安装依赖：$dir"
  (cd "$dir" && bun install --frozen-lockfile)
done
