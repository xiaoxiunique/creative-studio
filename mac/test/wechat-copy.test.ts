import { describe, expect, test } from "bun:test";
import { buildCopy, COPY_NUMBERS, copyApp, copyId, copySteps, mountPoint, type CopyRunner } from "../src/main/wechatCopy";

const COPY_APP = copyApp(2);
const COPY_ID = copyId(2);

const HDIUTIL_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>system-entities</key><array>
<dict><key>dev-entry</key><string>/dev/disk9</string></dict>
<dict><key>dev-entry</key><string>/dev/disk9s1</string><key>mount-point</key><string>/Volumes/微信 WeChat</string></dict>
</array></dict></plist>`;

function fakeRunner(fail?: string) {
  const calls: string[] = [];
  const runner: CopyRunner = {
    run: async (cmd, args) => {
      calls.push([cmd.split("/").pop(), ...args].join(" "));
      if (fail && cmd.endsWith(fail)) throw new Error(`${fail} 失败`);
      return cmd.endsWith("hdiutil") && args[0] === "attach" ? HDIUTIL_PLIST : "";
    },
    download: async (_url, to) => { calls.push(`download ${to}`); },
    remove: async (path) => { calls.push(`remove ${path}`); },
  };
  return { calls, runner };
}

describe("微信副本：复制官方微信、改身份、本机重签", () => {
  test("最多两个副本（Mac 微信只在 14013、14014、14015 上开快捷登录，原来的加两个副本正好占满）", () => {
    expect(COPY_NUMBERS).toEqual([2, 3]);
    expect(copyApp(2)).toBe("/Applications/WeChat2.app");
    expect(copyId(2)).toBe("com.tencent.xinWeChat2");
    expect(copyApp(3)).toBe("/Applications/WeChat3.app");
    expect(copyId(3)).toBe("com.tencent.xinWeChat3");
  });

  test("第二个副本：换自己的位置和身份，不碰第一个", () => {
    const steps = copySteps("/Volumes/W", "/x/ent.plist", 3).map(([, args]) => args.join(" "));
    expect(steps[0]).toBe("/Volumes/W/WeChat.app /Applications/WeChat3.app");
    expect(steps[1]).toContain("com.tencent.xinWeChat3");
    expect(steps.join(" ")).not.toContain("WeChat2");
  });

  test("从挂载的安装包复制，改身份，去掉隔离属性，带权限重签再校验", () => {
    const steps = copySteps("/Volumes/微信 WeChat", "/x/ent.plist", 2).map(([cmd, args]) => [cmd.split("/").pop(), ...args].join(" "));
    expect(steps).toEqual([
      `ditto /Volumes/微信 WeChat/WeChat.app ${COPY_APP}`,
      `PlistBuddy -c Set :CFBundleIdentifier ${COPY_ID} ${COPY_APP}/Contents/Info.plist`,
      `codesign --force --deep --sign - --entitlements /x/ent.plist ${COPY_APP}`,
      `codesign --verify ${COPY_APP}`,
    ]);
  });

  test("从 hdiutil 的输出里找挂载点", () => {
    expect(mountPoint(HDIUTIL_PLIST)).toBe("/Volumes/微信 WeChat");
    expect(mountPoint("<plist></plist>")).toBeNull();
  });

  test("整套顺序：关掉旧副本、下载、挂载、换掉旧副本、重签、卸载、删安装包、打开", async () => {
    const { calls, runner } = fakeRunner();
    const statuses: string[] = [];
    await buildCopy(runner, 2, "/tmp/wechat.dmg", "/x/ent.plist", (s) => statuses.push(s));
    expect(calls).toEqual([
      `pkill -f ${COPY_APP}/Contents/MacOS/`,
      "download /tmp/wechat.dmg",
      "hdiutil attach -nobrowse -readonly -plist /tmp/wechat.dmg",
      `remove ${COPY_APP}`,
      `ditto /Volumes/微信 WeChat/WeChat.app ${COPY_APP}`,
      `PlistBuddy -c Set :CFBundleIdentifier ${COPY_ID} ${COPY_APP}/Contents/Info.plist`,
      `xattr -cr ${COPY_APP}`,
      `codesign --force --deep --sign - --entitlements /x/ent.plist ${COPY_APP}`,
      `codesign --verify ${COPY_APP}`,
      "hdiutil detach -quiet /Volumes/微信 WeChat",
      "remove /tmp/wechat.dmg",
      `open -n ${COPY_APP}`,
    ]);
    expect(statuses.at(-1)).toContain("打开");
  });

  test("重签失败：照样卸载安装包、删下载的文件，不打开，把错误抛出来", async () => {
    const { calls, runner } = fakeRunner("codesign");
    const error = await buildCopy(runner, 2, "/tmp/wechat.dmg", "/x/ent.plist", () => {}).catch((e) => e);
    expect(String(error)).toContain("codesign 失败");
    expect(calls).toContain("hdiutil detach -quiet /Volumes/微信 WeChat");
    expect(calls).toContain("remove /tmp/wechat.dmg");
    expect(calls.some((c) => c.startsWith("open"))).toBe(false);
  });

  test("没开着旧副本（pkill 找不到进程）、个别文件去不掉隔离属性：都不算失败", async () => {
    const { calls, runner } = fakeRunner();
    const flaky: CopyRunner = {
      ...runner,
      run: async (cmd, args) => {
        const out = await runner.run(cmd, args);
        if (cmd.endsWith("pkill") || cmd.endsWith("xattr")) throw new Error("exit 1");
        return out;
      },
    };
    await buildCopy(flaky, 2, "/tmp/wechat.dmg", "/x/ent.plist", () => {});
    expect(calls.at(-1)).toBe(`open -n ${COPY_APP}`);
  });
});
