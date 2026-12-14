#!/usr/bin/env bash
# 打一个新版本：版本号 0.1.<提交数>，出 .app 和自动更新用的 zip + latest-mac.yml，
# 拷进本机薯薯的 updates 目录；开着「接收另一台电脑」的薯薯（本机和另一台电脑）几小时内自己更新。
# 用法：scripts/release.sh（在要发布的那个提交上跑；工作区要干净，版本号才对得上提交）
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -n "$(git status --porcelain -- src native package.json electron-builder.yml)" ]; then
  echo "有没提交的改动，先提交再发布" >&2
  exit 1
fi
VERSION="0.1.$(git rev-list --count HEAD)"
echo "版本 ${VERSION}（$(git rev-parse --short HEAD)）"
bun run build:native
bunx electron-vite build
bunx electron-builder --publish never -c.extraMetadata.version="$VERSION"
DEST="$HOME/Library/Application Support/shushu-desktop/updates"
mkdir -p "$DEST"
cp release/latest-mac.yml "release/shushu-$VERSION-arm64-mac.zip" "$DEST"/
cp release/shushu-"$VERSION"-arm64-mac.zip.blockmap "$DEST"/ 2>/dev/null || true
# 旧版本的包留最近 3 个
ls -t "$DEST"/shushu-*-mac.zip | tail -n +4 | while read -r f; do rm -f "$f" "$f.blockmap"; done
echo "已放进 $DEST"
