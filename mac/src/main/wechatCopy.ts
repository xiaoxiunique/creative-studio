/// 微信副本：复制一份官方微信、改身份（Bundle ID）在本机重签，就能和原来的微信同时开着，登家人的号；最多两个副本，
/// 因为 Mac 微信只在 14013、14014、14015 上开快捷登录要的本机服务（占满了就不开），原来的加两个副本正好三个。
/// 续登录时按账号存的授权微信（wechatPorts）只让它的页面连对应的那个。
/// 用官网最新安装包做（App Store 版可能旧，新登录会提示「客户端版本太低」）；聊天数据在 ~/Library/Containers/<身份>/，重做副本不丢。
/// 微信升级后副本不跟着升，提示版本太低时在设置页「用最新版重做」。命令走 CopyRunner（实现见 shell/wechat-copy），这里只管顺序。

export const COPY_NUMBERS = [2, 3];
export const copyApp = (n: number) => `/Applications/WeChat${n}.app`;
export const copyId = (n: number) => `com.tencent.xinWeChat${n}`;
export const DMG_URL = "https://dldir1v6.qq.com/weixin/Universal/Mac/WeChatMac.dmg";

export interface CopyRunner {
  /** 跑命令，返回标准输出；退出码不是 0 抛错 */
  run(cmd: string, args: string[]): Promise<string>;
  download(url: string, to: string, onProgress?: (percent: number) => void): Promise<void>;
  /** rm -rf */
  remove(path: string): Promise<void>;
}

/** 从挂好的安装包复制出副本、改身份、带权限重签再校验（不含去隔离属性：个别文件去不掉也不要紧，单独跑） */
export function copySteps(mount: string, entitlements: string, n: number): Array<[string, string[]]> {
  const app = copyApp(n);
  return [
    ["/usr/bin/ditto", [`${mount}/WeChat.app`, app]],
    ["/usr/libexec/PlistBuddy", ["-c", `Set :CFBundleIdentifier ${copyId(n)}`, `${app}/Contents/Info.plist`]],
    ["/usr/bin/codesign", ["--force", "--deep", "--sign", "-", "--entitlements", entitlements, app]],
    ["/usr/bin/codesign", ["--verify", app]],
  ];
}

/** hdiutil attach -plist 输出里的挂载点 */
export function mountPoint(plist: string): string | null {
  return plist.match(/<key>mount-point<\/key>\s*<string>([^<]+)<\/string>/)?.[1] ?? null;
}

/** 下载官网最新安装包做第 n 个副本（已有就换掉），做完打开；onStatus 报进度 */
export async function buildCopy(runner: CopyRunner, n: number, dmg: string, entitlements: string, onStatus: (text: string) => void): Promise<void> {
  const app = copyApp(n);
  onStatus("关掉开着的副本");
  await runner.run("/usr/bin/pkill", ["-f", `${app}/Contents/MacOS/`]).catch(() => {});
  try {
    onStatus("下载官网最新版微信");
    await runner.download(DMG_URL, dmg, (p) => onStatus(`下载官网最新版微信 ${p}%`));
    const mount = mountPoint(await runner.run("/usr/bin/hdiutil", ["attach", "-nobrowse", "-readonly", "-plist", dmg]));
    if (!mount) throw new Error("安装包挂载不上");
    try {
      onStatus("复制并重签副本");
      await runner.remove(app);
      const [ditto, plist, ...sign] = copySteps(mount, entitlements, n);
      for (const [cmd, args] of [ditto, plist]) await runner.run(cmd, args);
      await runner.run("/usr/bin/xattr", ["-cr", app]).catch(() => {});
      for (const [cmd, args] of sign) await runner.run(cmd, args);
    } finally {
      await runner.run("/usr/bin/hdiutil", ["detach", "-quiet", mount]).catch(() => {});
    }
  } finally {
    await runner.remove(dmg);
  }
  onStatus("做好了，正在打开副本");
  await runner.run("/usr/bin/open", ["-n", app]);
}
