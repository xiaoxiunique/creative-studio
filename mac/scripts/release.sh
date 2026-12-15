#!/usr/bin/env bash
# 打一个新版本：版本号 0.1.<提交数>，出 .app 和自动更新用的 zip + latest-mac.yml，
# 拷进本机拍板的 updates 目录。
# 用法：scripts/release.sh（在要发布的那个提交上跑；工作区要干净，版本号才对得上提交）
set -euo pipefail
cd "$(dirname "$0")/.."
# 前端从仓库根目录加载平台图标，build:native 也会重新编译 Rust 后端。
changes=$(git status --porcelain -- src native resources build/icon.icns package.json bun.lock \
  electron-builder.yml electron.vite.config.ts tsconfig.json \
  ../shared/PlatformLogos.xcassets ../server/src ../server/Cargo.toml ../server/Cargo.lock)
if [ -n "$changes" ]; then
  printf '以下构建文件有未提交的改动，请先提交再发布\n%s\n' "$changes" >&2
  exit 1
fi
VERSION="0.1.$(git rev-list --count HEAD)"
echo "版本 ${VERSION}（$(git rev-parse --short HEAD)）"
bun run build:native
bunx electron-vite build
bunx electron-builder --publish never -c.extraMetadata.version="$VERSION"
DEST="$HOME/Library/Application Support/shizhen-mac/updates"
mkdir -p "$DEST"
cp release/latest-mac.yml "release/shizhen-$VERSION-arm64-mac.zip" "$DEST"/
cp release/shizhen-"$VERSION"-arm64-mac.zip.blockmap "$DEST"/ 2>/dev/null || true
# 旧版本的包留最近 3 个
ls -t "$DEST"/shizhen-*-mac.zip | tail -n +4 | while read -r f; do rm -f "$f" "$f.blockmap"; done
echo "已放进 $DEST"
