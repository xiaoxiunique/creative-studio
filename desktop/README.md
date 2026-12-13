# 拾帧桌面端

## 在 Mac 上运行

### 先跑到第一条视频

需要 Bun、Node.js 22.12+ 和一个能在终端使用的助手（Claude Code、Codex 或 bp）。例如在装有 Homebrew 的 Mac 上，按需安装缺少的工具：

```sh
brew install oven-sh/bun/bun node ffmpeg
brew install --cask codex
codex login
codex login status
```

在启动拾帧的同一终端检查 `bun -v`、`node -v` 和助手登录状态。仅在 Mac 制作视频无需 iPhone、Tailscale 或转写模型。首次安装依赖和下载 Electron 需要网络。

从仓库根目录执行（安装脚本按锁文件安装 `desktop/`、`desktop/ui/` 和 `engine/` 三处依赖，不安装系统工具）：

```sh
./scripts/setup.sh
cd desktop
bun run app
```

启动命令会先构建页面，无需另开服务。首次运行应看到「你想让谁看到什么？」。如果命令成功退出却没出现新窗口，先用 ⌘Q 退出已有拾帧，再重试：**更换端口或目录不会绕开单实例限制**。只关窗口不会退出。⌘Q 只停止客户端自己启动的服务。

如需隔离试用，**用下面的命令替代**上面的 `bun run app`，在 `desktop/` 下执行。使用空目录和空闲端口，看到终端显示 `http://127.0.0.1:4430` 后再操作。

```sh
SHIZHEN_HOME=/tmp/shizhen-clone-home SHIZHEN_PORT=4430 bun run app
```

### 继续制作视频

- 本地剪辑与渲染：`brew install ffmpeg imagemagick`，确认 `ffmpeg`、`ffprobe`、`magick` 可用，并准备中文字体。本机 Vision 识别还需 Xcode 命令行工具（`xcode-select --install`）。
- 语音转写（Apple Silicon）：安装 uv 后执行 `uv tool install mlx-whisper`，用 `mlx_whisper --help` 检查 PATH。首次转写可能下载模型。

制作视频时，左侧栏「设置」上方显示实时进度。切换项目或路人模式后仍可查看；点击卡片直接打开对应作品，多条任务可切换。制作完成或中断后，卡片保留五分钟，点开即可查看作品。

## 第一次创作和修改

1. 在「创作空间」写下需求，可拖入视频、照片、截图、录音，或从「添加素材」按顺序选择已有素材和随记。点「开始创作」就会提交给项目选定的助手。
2. 有偏好直接说，例如「保持横屏，保留现场声，不加音乐」。不需要先定稿、录制或选择模板。在线配音只应传合成文本。Fish 使用 `engine/.env` 中的 `FISH_API_KEY`，Edge 需要 `uvx`；也可以用 Mac 本地声音。
3. 在作品中看片。可以用 @ 引用片段、框选画面、拖选时间或点击批注「按这条改」。继续发送要求会追加新版，原版保留，可对比或切回。
4. 「作品资产」查看素材和时间段，「创作记录」追溯版本。可单独设置封面，再准备发布包。

助手在 `works/<作品 ID>/agent/` 读 `AGENTS.md`、`request.json`、`materials/index.json`。修改时 `previous/` 是用户当前选中的版本；每次交付 `out/video.mp4` 和 `out/shots.json`，校验成功后保存为独立的 `vN.mp4`。首版和修改使用同一工作目录。

## 账号与发布

侧栏「设置」上方是「账号」。添加账号会打开登录窗口：网页登录或粘贴 Cookie；视频号、快手、微博等网页上支持微信扫码，电脑微信开着时也可以点「微信快捷登录」，再在微信里点「允许」。拾帧没有移植薯薯的微信授权自动确认助手，所以这一步需要本人确认。

「从薯薯导入」只读打开 `~/Library/Application Support/shushu-desktop/shushu.sqlite`，列出薯薯里六个平台的账号，把选中的账号分区复制到拾帧的 `Partitions/`，再按新分区重新检测。不会修改或删除薯薯的数据；复制时建议先退出薯薯，避免它还在写分区。薯薯里已经失效的账号导入后仍会显示失效，需要重新登录。

每个账号一个持久的 Electron 浏览器分区，开发时不清数据、不注入 Cookie；登录、检测和发布都在同一个浏览器环境里。账号列表显示有效 / 失效 / 检测中、上次检测时间和详情；检测默认每 6 小时跑一次，也可以在账号页手动检测、重新登录或移除。Cookie 和登录态留在分区目录，不进数据库、不写日志。

发布在作品页的「发布包」里进行：视频、封面、标题、正文和话题由当前版本生成；勾选账号后由 Mac 上传。选中抖音账号时可以选择「仅自己可见」或「公开」，只影响这次发到抖音的作品。同一版本、同一账号不重复发布；上传超时先记成「待核对」，到平台确认后才能显式重试。项目设置里的「定稿后自动发布到」默认关闭，只有正式版生成成功才触发，草稿不会发。发布记录（版本、账号、平台、时间、结果、链接）写入 SQLite，切换版本后仍能查到。

账号和发布需要 Electron：只跑 `bun run server` 时，账号页和发布按钮会显示「发布需要打开桌面客户端」，不会假装成功。本机账号服务只监听 127.0.0.1，口令写在数据目录的 `publish-bridge.json`（0600）。浏览器分区在数据目录的 `Partitions/` 下，备份时一起复制。

## 本机数据与配对

- 数据默认保存在 `~/Library/Application Support/Shizhen`，可用 `SHIZHEN_HOME` 指定绝对路径。口令文件 `token`、配对二维码和私人素材不要提交或分享。
- 默认端口为 4410，可用 `SHIZHEN_PORT=4411 bun run app` 指定其他端口。不要让多个进程写同一个数据目录。
- Electron 连接本机回环地址。手机只使用 Tailscale：先让 Mac 和 iPhone 加入同一个 Tailscale 网络，再用[原生 iOS 客户端](../ios/README.md)扫描「设置 → 连上手机」的二维码。服务从 PATH 或 /Applications/Tailscale.app 查找 Tailscale 命令，未连接时只在本机运行，不回退到 Wi-Fi 地址。
- `SHIZHEN_WHISPER_MODEL` 指定本地语音转写模型。

### 保存了什么

Mac 本机服务通过 `bun:sqlite` 直接访问数据目录的 `shizhen.sqlite`，启用 WAL。每条记录占一行，复杂字段沿用接口的 JSON 结构；项目归属、素材上传 ID 和任务状态等常用查询有索引。生成脚本时，作品与选题状态在同一个事务提交。媒体文件不入库。

| 位置 | 内容 |
| --- | --- |
| `freeplay-id` | 路人模式的本地标识，供两端关联素材、作品与待上传文件。备份时与数据库一起保留，不在项目表建记录 |
| `projects` 表 | 项目、目标、受众、来源、触发方式、助手与模型、审核和交付设置 |
| `materials` 表、`materials/` | 素材归属、文字、时间、去重 ID 和原始文件 |
| `material_scans` 表 | 本机 OCR 文字、物品类别、抽帧时间、时长及原件指纹。替换原件后再查会重建，删除素材记录时级联删除 |
| `topics` 表 | 选题、理由、引用的素材、使用状态 |
| `works`、`conversation_turns` 表 | 需求、所选素材 ID、当前版本、对话及画面引用 |
| `accounts`、`publications` 表 | 账号资料、分区名、登录状态与检测时间；发布版本、账号、平台、结果、链接 |
| `versions`、`comments` 表 | 版本、父版本、素材引用、片段描述和起止时间、视频路径、批注 |
| `works/<作品 ID>/` | 口播、各版本 MP4、制作工作目录、按版本保存的 `cover-vN.jpg` 和最近的 `publish.json`（包含版本号、目标平台） |
| `Partitions/acct-*` | 每个账号的浏览器分区（Cookie、localStorage、平台安全密钥）。不要手动清空 |
| `jobs` 表 | 任务状态、关联 ID、时间、错误和每项最近 300 行日志。取消保留任务记录，不产生版本 |

首次启动将五个旧 JSON 集合一起导入，成功后记录在 `migrations`。第二次迁移从作品中拆出版本和批注，第三次新增本机素材识别缓存表。原文件保留为迁移前快照，之后不再读写。导入遇到损坏的 JSON 或重复 ID 会整批回滚，修复提示中的源文件再重新启动。后续升级请在 `server/db.ts` 的迁移列表末尾追加步骤。

备份时先退出客户端并停止独立运行的服务，再复制整个数据目录（包括媒体和可能存在的 `-wal`、`-shm` 文件）。还原到原路径，部分视频路径是绝对路径。旧 JSON 不含迁移后的修改，不能替代当前备份。

当前项目选择在客户端 `localStorage`，创作空间未提交的想法在 `sessionStorage`；审片页未提交的修改意见不持久化。浏览器调试时手动输入的口令保存在 `localStorage`，Electron 通过预加载桥获取本机口令。

iPhone 将配对信息存入钥匙串，项目列表和当前选择存入 UserDefaults；待上传文件及 JSON 清单保存在 App 的 `Application Support/Uploads/`，上传成功后移除。作品与版本以 Mac 为准。

### 制作中断

重启后不会自动调用模型。打开作品继续提交需求即可。失败或取消不会新增版本，已经交付的成片仍可查看。设置里的渲染缓存清理针对旧版渲染目录，不删除新作品的工作目录。

## 开发

`bun test` 运行服务、时间轴及渲染测试；`bun run build:ui` 检查类型并打包；在 `ui/` 下执行 `bun run lint`。也可分别运行 `bun run server` 和 `bun run dev:ui`；Vite 默认代理到 4410，浏览器调试需粘贴本机口令。
