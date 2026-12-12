# 快手创作者中心 __NS_sig3 签名

原样复制自薯薯桌面版 `apps/shushu-desktop/resources/kuaishou/`（2026-12-13）：

- `cp_sig3_plugin.cjs`：签名 VM
- `sig3-cli.cjs`：从标准输入读 compact JSON，输出 `{ok, sig}`

拾帧在 Electron 主进程用 `ELECTRON_RUN_AS_NODE=1` 启动 `sig3-cli.cjs`。不要改成运行时引用薯薯目录。
