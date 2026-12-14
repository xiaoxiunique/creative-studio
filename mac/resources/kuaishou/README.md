# 快手创作者中心 `__NS_sig3`

`cp_sig3_plugin.cjs` / `sig3-cli.cjs` 来自逆向仓库 `web/crawler_kuaishou_profile`（`cp_sig3_plugin.cjs` 原样，`cp_sig3_cli.cjs` 改名为 `sig3-cli.cjs`）。

签名算法是 `md5(compact JSON body)` 再过插件里的 `$encode`（JS VM）。主进程用 `ELECTRON_RUN_AS_NODE=1` 启动自己执行 `sig3-cli.cjs`，stdin 传待签名字符串，stdout 回 `{"ok":true,"sig":"…"}`；不需要用户装 Node。

站点发版后签名 VM 可能变化，用逆向仓库的 `check_updates.py` 看资产基线，更新时把这两个文件一起换掉。
