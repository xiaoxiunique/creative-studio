# 拾帧 · iPhone

原生 SwiftUI 客户端，最低 iOS 18。手机收素材、录口播、审片，Mac 负责制作。手机通过 Tailscale 连接 Mac，不需要同一 Wi-Fi。当前 Mac 使用 `notmac-mini.tail73e096.ts.net`，沿用桌面服务端口。旧配对中的本机地址会自动迁移，其他电脑的配对不受影响。系统解析没有返回 Tailscale IPv4 时，App 向 Tailscale DNS 查询同一域名，仅采用其网段内的结果，不修改系统 DNS。

## 构建前准备

桌面端独立运行时可跳过本页。构建 iOS 端需安装完整 Xcode（仅命令行工具不够），首次打开完成组件安装；`xcode-select -p` 应指向 Xcode 内的 `Contents/Developer`。安装 XcodeGen 和配对工具：`brew install xcodegen jq`。终端命令从仓库的 `ios/` 目录执行。

模拟器测试无需连接 Mac 服务或真机。先在 Xcode 安装 iOS 模拟器运行时，用 `xcrun simctl list devices available` 查看机型；若没有 iPhone 17，把下方命令中的名称替换为已安装的 iOS 18+ 机型。

## 真机快速试用

Mac 和 iPhone 连接同一 Tailscale 网络，在 Mac 打开拾帧。首次用 Xcode 配对 iPhone 并启用开发者模式。解锁手机，从 `creative-studio/ios/` 执行：

```sh
./scripts/run-device.sh "YOUR_IPHONE_UDID"
```

把 `YOUR_IPHONE_UDID` 替换为 Xcode「Devices and Simulators」里对应手机的 Identifier。默认端口为 4410。如果桌面端使用了自定义端口或目录，先在配对终端中 `export SHIZHEN_PORT=4430 SHIZHEN_HOME=/tmp/shizhen-clone-home`（按实际值替换），模拟器配对也一样。

脚本构建、签名并安装 Debug 版，通过开发设备连接把这台 Mac 的配对链接放入 App 私有临时目录。锁屏时解锁后点开拾帧即可。首次启动会把配对保存到本机钥匙串，删除临时文件。链接不写入工程或安装包。后续从桌面图标打开、Xcode 或 Agent Port 覆盖安装都会沿用配对。换电脑或端口后重新执行脚本即可。

## Xcode 手动运行

1. 在 Mac 上启动 Tailscale，按[桌面端说明](../desktop/README.md)运行拾帧。在「设置 → 连上手机」确认已显示配对码。
2. 安装 Xcode 和 XcodeGen。在 `creative-studio/ios/` 运行：

   ```sh
   xcodegen generate
   xcodebuild -project Shizhen.xcodeproj -scheme Shizhen \
     -destination 'platform=iOS Simulator,name=iPhone 17' test
   open Shizhen.xcodeproj
   ```

3. 真机运行：在 Xcode 选择 `Shizhen` Scheme 和已配对的 iPhone，按 ⌘R 安装并启动。项目沿用 Agent Port 的开发团队，使用自动签名和独立的 `com.xiaoxiunique.shizhen` 标识。首次运行需在 Xcode 登录团队账号并在手机开启开发者模式。切换团队请修改 `project.yml` 中的 `DEVELOPMENT_TEAM` 后重新生成工程。
4. 在 iPhone 上连接与 Mac 相同的 Tailscale 网络，用拾帧扫描桌面端配对码。配对口令保存在本机钥匙串。

模拟器使用 Mac 的网络，没有摄像头。先打开 App，在 Mac 终端执行以下命令传入桌面端生成的配对链接（需 jq，端口与桌面一致）：

```sh
port=${SHIZHEN_PORT:-4410}
link=$(curl -fsS -H "Authorization: Bearer $(cat "${SHIZHEN_HOME:-$HOME/Library/Application Support/Shizhen}/token")" \
  "http://127.0.0.1:$port/api/pairing" | jq -er .link) && xcrun simctl openurl booted "$link"
unset link
```

## 体验

- 点左上角切换到「路人模式」。点「换一个」抽灵感，点「用这个想法聊聊」把灵感填进输入框，修改后再发送。连过新版 Mac 后，离线也能换灵感，制作视频需要电脑在线。
- 选择项目后，在对话里直接发文字、链接、照片、视频或语音。相册可按顺序混选，发送前可移除附件。点一下麦克风开始录音，再点一下停止并转成文字；点「取消」丢弃录音。
- 文字草稿按项目保存在本机，尚未发送的附件只在当前会话暂存。点发送后离线消息进入本地队列，App 在前台恢复连接后自动补传。在「我 → 待同步」查看所有项目的待发消息，失败时可以重试或删除。草稿不计入待同步。
- 在对话区向左滑或点「作品」，打开一条作品。点标题旁的版本号，可切换版本或打开「作品资产」。选一条分镜或入镜记录可跳回审片台，原片与音视频从 Mac 按需读取。
- 在已同步的消息下点「制作视频」，或在「素材」里点「选择」按顺序多选，再写下需求。确认助手的制作提议后，点「开始制作」就会交给 Mac。制作时可以离开页面或取消任务。
- 点助手的口播稿看全文、调字号，打开提词器录制。录完可回看、重录，写下剪辑要求后发送给助手，或只把录像附加到输入框。
- 审片时点分段定位，点「播本段」单独预览。点 ⓘ 查看转写和标注。可添加批注，或点「改第 N 段」引用当前画面，关闭引用则修改整片。每次成功交付都会新增版本。回到作品对话，在「剪辑说明」里点时间可直接查看该版本的对应画面。
- 作品详情、审片和发布共用固定底栏：50 pt 起的胶囊按钮，右侧唯一实心主操作，左侧浅底次操作；删除、丢弃等单独确认。「准备发布」整理封面、成片和文案，存到相册不会发布，选好账号并确认发布才会让 Mac 上传。
- 「我」可检查连接地址、待同步数量和制作模型。更换 Mac 或端口后重新扫码。请勿分享二维码、配对链接或口令。
