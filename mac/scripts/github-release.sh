#!/usr/bin/env bash
# 用本机的 Developer ID 证书签名打包，再把 zip 发成 GitHub Release（v0.1.<提交数>）。
# 证书只在本机钥匙串里，不进 CI。未公证：别人下载后第一次打开要右键「打开」。
# 用法：scripts/github-release.sh（在要发布的那个提交上跑，先推送到 GitHub）
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/release.sh
VERSION="0.1.$(git rev-list --count HEAD)"
ZIP="release/shizhen-$VERSION-arm64-mac.zip"
codesign --verify --deep --strict release/mac-arm64/拍板.app
gh release create "v$VERSION" "$ZIP#拍板-$VERSION-arm64-mac.zip" \
  --target "$(git rev-parse HEAD)" \
  --title "拍板 $VERSION" \
  --notes "Apple 芯片，macOS 14 及以上。已用 Developer ID 签名，未公证：解压后第一次打开请右键选「打开」。"
