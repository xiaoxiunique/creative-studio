#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

device=${1:?"用法: scripts/run-device.sh <iPhone UDID>"}
port=${SHIZHEN_PORT:-4410}
home=${SHIZHEN_HOME:-"$HOME/Library/Application Support/Shizhen"}

xcodegen generate
args=(-project Shizhen.xcodeproj -scheme Shizhen -configuration Debug -destination "platform=iOS,id=$device")
xcodebuild "${args[@]}" -quiet -allowProvisioningUpdates build
app=$(xcodebuild "${args[@]}" -showBuildSettings -json |
  jq -er '.[] | select(.target=="Shizhen") | .buildSettings | .TARGET_BUILD_DIR + "/" + .FULL_PRODUCT_NAME')

# Do not put the link in the build, argv or a backed-up directory.
umask 077
staging=$(mktemp -d)
trap 'rm -f "$staging/shizhen-device-pairing"; rmdir "$staging"' EXIT
curl --noproxy '*' --max-time 5 -fsS -H @- "http://127.0.0.1:$port/api/pairing" \
  <<<"Authorization: Bearer $(cat "$home/token")" | jq -er '.link | select(startswith("shizhen://pair?"))' > "$staging/shizhen-device-pairing" || {
  echo "请确认拾帧桌面端正在运行、端口为 $port，且 Mac 已连接 Tailscale。" >&2
  exit 1
}
xcrun devicectl device install app --device "$device" "$app"
xcrun devicectl device copy to --device "$device" --domain-type appDataContainer \
  --domain-identifier com.xiaoxiunique.shizhen --source "$staging/shizhen-device-pairing" \
  --destination tmp/shizhen-device-pairing
if result=$(xcrun devicectl device process launch --device "$device" --terminate-existing com.xiaoxiunique.shizhen 2>&1); then
  echo "拾帧已安装并启动。"
elif [[ "$result" == *"BSErrorCodeDescription = Locked"* || "$result" == *"reason: Locked"* ]]; then
  echo "拾帧已安装，解锁后直接打开即可。"
else
  echo "$result" >&2
  exit 1
fi
