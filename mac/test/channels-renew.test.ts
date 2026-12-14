import { describe, expect, test } from "bun:test";
import { store } from "../src/main/accounts/store";
import { OtherWechatAccount, PlatformError } from "../src/main/platforms/common";
import { restoreCookies } from "../src/main/browser/partition";
import { confirmAccount } from "../src/main/platforms/channels/publish";
import { installPorts } from "../src/ports";
import { backFromWechat } from "../src/main/platforms/kuaishou/renew";
import { backFromWechat as toutiaoBackFromWechat, wechatNotBound } from "../src/main/platforms/toutiao/renew";
import { fakePagePort, fakePartitionPort, fakeSystemPort, installFakePorts } from "./fake-ports";
import { MAX_FAILURES, RENEW_AFTER_MS, RETRY_MS, canRenew, renewDue, renewOnExpiredCheck, renewsAhead } from "../src/main/platforms/channels/renewPolicy";

const HOUR = 3600_000;
const now = 1_800_000_000_000;
const fresh = { loginAt: now - HOUR, expired: false, failures: 0, lastFailureAt: null, locked: false, canUnlock: false };

describe("视频号自动续登录", () => {
  test("登录满 22 小时续，没满不续", () => {
    expect(RENEW_AFTER_MS).toBe(22 * HOUR);
    expect(renewDue({ ...fresh, loginAt: now - 22 * HOUR }, now)).toBe(true);
    expect(renewDue({ ...fresh, loginAt: now - 21.9 * HOUR }, now)).toBe(false);
  });

  test("已经失效马上续；不知道什么时候登录的只在失效时续", () => {
    expect(renewDue({ ...fresh, expired: true }, now)).toBe(true);
    expect(renewDue({ ...fresh, loginAt: null }, now)).toBe(false);
    expect(renewDue({ ...fresh, loginAt: null, expired: true }, now)).toBe(true);
  });

  test("没续成隔 30 分钟再试，连着 3 次不成就停", () => {
    expect(RETRY_MS).toBe(30 * 60_000);
    expect(MAX_FAILURES).toBe(3);
    const failed = { ...fresh, expired: true, failures: 1, lastFailureAt: now - 29 * 60_000 };
    expect(renewDue(failed, now)).toBe(false);
    expect(renewDue({ ...failed, lastFailureAt: now - 30 * 60_000 }, now)).toBe(true);
    expect(renewDue({ ...failed, failures: 3, lastFailureAt: now - 5 * HOUR }, now)).toBe(false);
  });

  test("锁屏时不续（授权助手点不动），解锁后照常", () => {
    expect(renewDue({ ...fresh, expired: true, locked: true }, now)).toBe(false);
    expect(renewDue({ ...fresh, loginAt: now - 23 * HOUR, locked: true }, now)).toBe(false);
    expect(renewDue({ ...fresh, expired: true, locked: false }, now)).toBe(true);
  });

  test("能自动解锁（存了 Mac 登录密码）时，锁屏也照常续", () => {
    expect(renewDue({ ...fresh, expired: true, locked: true, canUnlock: true }, now)).toBe(true);
    expect(renewDue({ ...fresh, loginAt: now - 23 * HOUR, locked: true, canUnlock: true }, now)).toBe(true);
    expect(renewOnExpiredCheck("expired", "auto", true, true)).toBe(true);
    expect(renewOnExpiredCheck("expired", "login", true, true)).toBe(false);
  });

  test("检测发现已退出登录、屏幕解锁着，就续一次（不管之前失败了几次）", () => {
    expect(renewOnExpiredCheck("expired", "auto", false, false)).toBe(true);
    expect(renewOnExpiredCheck("expired", "manual", false, false)).toBe(true);
    expect(renewOnExpiredCheck("expired", "auto", true, false)).toBe(false);
    expect(renewOnExpiredCheck("ok", "auto", false, false)).toBe(false);
    expect(renewOnExpiredCheck("error", "auto", false, false)).toBe(false);
    // 续登录自己记的那笔不再触发续登录
    expect(renewOnExpiredCheck("expired", "login", false, false)).toBe(false);
  });
});

describe("发布时发现视频号退出登录", () => {
  test("马上续一次，不等下一轮检测", async () => {
    const calls: string[] = [];
    installPorts({
      page: fakePagePort, partition: fakePartitionPort,
      system: {
        ...fakeSystemPort, screenLocked: () => true, canUnlockScreen: () => true,
        unlockScreen: async () => {
          calls.push("unlock");
          throw new Error("锁屏焦点不是密码框");
        },
      },
    });
    try {
      const account = await store.saveLogin("channels", { uid: "renew-on-publish", nickname: "续登录测试", handle: null, avatarUrl: null, metrics: {}, extra: {} }, "persist:test-renew");
      calls.length = 0;
      store.recordFailure(PlatformError.loginRequired(), account, "channels_publish");
      for (let i = 0; i < 50 && calls.length === 0; i++) await Bun.sleep(10);
      expect(calls).toEqual(["unlock"]);
    } finally {
      installFakePorts();
    }
  });
});

describe("快手自动续登录", () => {
  test("快手只在已经退出登录时续，不提前续（会话不会一天就作废，提前续会天天弹微信授权）", () => {
    expect(renewsAhead("channels")).toBe(true);
    expect(renewsAhead("kuaishou")).toBe(false);
    expect(canRenew("kuaishou")).toBe(true);
    expect(canRenew("douyin")).toBe(true);
    expect(canRenew("xiaohongshu")).toBe(false);
  });

  test("微信授权回来落在主站或直播站才去创作者中心，跳转途中和微信页不算", () => {
    expect(backFromWechat("https://www.kuaishou.com/")).toBe(true);
    expect(backFromWechat("https://www.kuaishou.com/new-reco")).toBe(true);
    expect(backFromWechat("https://live.kuaishou.com/")).toBe(true);
    expect(backFromWechat("https://www.kuaishou.com/thirdPart/wechat")).toBe(false);
    expect(backFromWechat("https://live.kuaishou.com/thirdPartLogin/wechat/?code=abc&state=ks_live_wechat")).toBe(false);
    expect(backFromWechat("https://open.weixin.qq.com/connect/qrconnect?appid=wx10b8eeb25dbe601f")).toBe(false);
    expect(backFromWechat("https://cp.kuaishou.com/profile")).toBe(false);
  });

  test("发布时发现快手退出登录，马上续一次", async () => {
    const calls: string[] = [];
    installPorts({
      page: fakePagePort, partition: fakePartitionPort,
      system: {
        ...fakeSystemPort, screenLocked: () => true, canUnlockScreen: () => true,
        unlockScreen: async () => {
          calls.push("unlock");
          throw new Error("锁屏焦点不是密码框");
        },
      },
    });
    try {
      const account = await store.saveLogin("kuaishou", { uid: "ks-renew-on-publish", nickname: "快手续登录测试", handle: null, avatarUrl: null, metrics: {}, extra: {} }, "persist:test-ks-renew");
      calls.length = 0;
      store.recordFailure(PlatformError.loginRequired(), account, "kuaishou_publish");
      for (let i = 0; i < 50 && calls.length === 0; i++) await Bun.sleep(10);
      expect(calls).toEqual(["unlock"]);
    } finally {
      installFakePorts();
    }
  });
});

describe("微博自动续登录", () => {
  test("微博也用微信续，只在已经退出登录时续", () => {
    expect(canRenew("weibo")).toBe(true);
    expect(renewsAhead("weibo")).toBe(false);
  });

  test("发布时发现微博退出登录，马上续一次", async () => {
    const calls: string[] = [];
    installPorts({
      page: fakePagePort, partition: fakePartitionPort,
      system: {
        ...fakeSystemPort, screenLocked: () => true, canUnlockScreen: () => true,
        unlockScreen: async () => {
          calls.push("unlock");
          throw new Error("锁屏焦点不是密码框");
        },
      },
    });
    try {
      const account = await store.saveLogin("weibo", { uid: "wb-renew-on-publish", nickname: "微博续登录测试", handle: null, avatarUrl: null, metrics: {}, extra: {} }, "persist:test-wb-renew");
      calls.length = 0;
      store.recordFailure(PlatformError.loginRequired(), account, "weibo_publish");
      for (let i = 0; i < 50 && calls.length === 0; i++) await Bun.sleep(10);
      expect(calls).toEqual(["unlock"]);
    } finally {
      installFakePorts();
    }
  });
});

describe("今日头条自动续登录", () => {
  test("头条也用微信续，只在已经退出登录时续", () => {
    expect(canRenew("toutiao")).toBe(true);
    expect(renewsAhead("toutiao")).toBe(false);
  });

  test("微信授权回来停在 SSO 中转页上才去创作中心；微信页和创作中心本身不算", () => {
    expect(toutiaoBackFromWechat("https://sso.toutiao.com/auth/login_success/?service=https%3A%2F%2Fmp.toutiao.com%2F&ticket=abc")).toBe(true);
    expect(toutiaoBackFromWechat("http://api.snssdk.com/auth/login_success/?code=abc&state=xyz")).toBe(true);
    expect(toutiaoBackFromWechat("https://open.weixin.qq.com/connect/qrconnect?appid=wx4dd648e754458dfe")).toBe(false);
    expect(toutiaoBackFromWechat("https://mp.toutiao.com/passport/auth/wap_login/?aid=1231")).toBe(false);
    expect(toutiaoBackFromWechat("https://mp.toutiao.com/profile_v4/index")).toBe(false);
  });

  test("微信没绑定头条号时，授权完会跳到绑手机号（注册）页", () => {
    expect(wechatNotBound("https://sso.toutiao.com/bind_mobile_index/?service=https://mp.toutiao.com/auth/page/regist")).toBe(true);
    expect(wechatNotBound("https://sso.toutiao.com/auth/login_success/?service=https%3A%2F%2Fmp.toutiao.com%2F")).toBe(false);
    expect(wechatNotBound("https://mp.toutiao.com/profile_v4/index")).toBe(false);
  });

  test("发布时发现头条退出登录，马上续一次", async () => {
    const calls: string[] = [];
    installPorts({
      page: fakePagePort, partition: fakePartitionPort,
      system: {
        ...fakeSystemPort, screenLocked: () => true, canUnlockScreen: () => true,
        unlockScreen: async () => {
          calls.push("unlock");
          throw new Error("锁屏焦点不是密码框");
        },
      },
    });
    try {
      const account = await store.saveLogin("toutiao", { uid: "tt-renew-on-publish", nickname: "头条续登录测试", handle: null, avatarUrl: null, metrics: {}, extra: {} }, "persist:test-tt-renew");
      calls.length = 0;
      store.recordFailure(PlatformError.loginRequired(), account, "toutiao_publish");
      for (let i = 0; i < 50 && calls.length === 0; i++) await Bun.sleep(10);
      expect(calls).toEqual(["unlock"]);
    } finally {
      installFakePorts();
    }
  });
});

describe("电脑上的微信不是这个号", () => {
  test("续登录登进来的是别的号，以后就不再用电脑上的微信续它（会挤掉电脑微信自己那个号的登录）", async () => {
    const calls: string[] = [];
    installPorts({
      page: { ...fakePagePort, withWorker: async () => { calls.push("renew"); throw new OtherWechatAccount("授权登进来的是「全占说」，不是「别人的号」"); } },
      partition: fakePartitionPort, system: { ...fakeSystemPort, screenLocked: () => false },
    });
    try {
      const account = await store.saveLogin("channels", { uid: "other-wechat", nickname: "别人的号", handle: null, avatarUrl: null, metrics: {}, extra: {} }, "persist:test-other-wechat");
      calls.length = 0;
      store.recordFailure(PlatformError.loginRequired(), account, "channels_publish");
      for (let i = 0; i < 50 && calls.length === 0; i++) await Bun.sleep(10);
      expect(calls).toEqual(["renew"]);
      await Bun.sleep(20);
      store.recordFailure(PlatformError.loginRequired(), account, "channels_publish");
      await Bun.sleep(100);
      expect(calls).toEqual(["renew"]);
      expect(store.summary(account.id)!.autoRenew).toBe(false);
      await store.remove(account.id);
    } finally {
      installFakePorts();
    }
  });

  test("自动续登录可以按账号关掉、再打开；不能续的平台没有这个开关", async () => {
    const calls: string[] = [];
    installPorts({
      page: { ...fakePagePort, withWorker: async () => { calls.push("renew"); throw PlatformError.failed("没续成"); } },
      partition: fakePartitionPort, system: { ...fakeSystemPort, screenLocked: () => false },
    });
    try {
      const account = await store.saveLogin("channels", { uid: "renew-switch", nickname: "开关测试", handle: null, avatarUrl: null, metrics: {}, extra: {} }, "persist:test-renew-switch");
      expect(store.summary(account.id)!.autoRenew).toBe(true);
      store.setAutoRenew(account.id, false);
      expect(store.summary(account.id)!.autoRenew).toBe(false);
      calls.length = 0;
      store.recordFailure(PlatformError.loginRequired(), account, "channels_publish");
      await Bun.sleep(100);
      expect(calls).toEqual([]);
      store.setAutoRenew(account.id, true);
      store.recordFailure(PlatformError.loginRequired(), account, "channels_publish");
      for (let i = 0; i < 50 && calls.length === 0; i++) await Bun.sleep(10);
      expect(calls).toEqual(["renew"]);
      await store.remove(account.id);
      const xhs = await store.saveLogin("xiaohongshu", { uid: "renew-switch-xhs", nickname: "小红书", handle: null, avatarUrl: null, metrics: {}, extra: {} }, "persist:test-renew-switch-xhs");
      expect(store.summary(xhs.id)!.autoRenew).toBeNull();
      await store.remove(xhs.id);
    } finally {
      installFakePorts();
    }
  });

  test("续登录没成，分区里的 Cookie 换回续之前的：原来那条写回，续登录新写的作废", async () => {
    const set: Array<{ name: string; value: string; expirationDate?: number; domain?: string; url: string }> = [];
    installPorts({
      page: fakePagePort, system: fakeSystemPort,
      partition: {
        ...fakePartitionPort,
        cookies: async () => [
          { name: "sessionid", value: "全占说的", domain: ".channels.weixin.qq.com", path: "/", hostOnly: false, secure: true, httpOnly: true, session: false, expirationDate: 2_000_000_000, sameSite: "no_restriction" },
          { name: "wxuin", value: "新的", domain: "channels.weixin.qq.com", path: "/", hostOnly: true, secure: true, httpOnly: false, session: false, expirationDate: 2_000_000_000, sameSite: "no_restriction" },
        ],
        setCookie: async (_p, d) => { set.push(d as never); },
      },
    });
    try {
      const before = [{ name: "sessionid", value: "wisdom的", domain: ".channels.weixin.qq.com", path: "/", hostOnly: false, secure: true, httpOnly: true, session: false, expirationDate: 1_900_000_000, sameSite: "no_restriction" as const }];
      await restoreCookies("persist:x", "weixin.qq.com", before);
      expect(set.find((c) => c.name === "sessionid")).toMatchObject({ value: "wisdom的", domain: ".channels.weixin.qq.com", url: "https://channels.weixin.qq.com/", expirationDate: 1_900_000_000 });
      const wxuin = set.find((c) => c.name === "wxuin")!;
      expect(wxuin.domain).toBeUndefined();
      expect(wxuin.url).toBe("https://channels.weixin.qq.com/");
      expect(wxuin.expirationDate! < Date.now() / 1000).toBe(true);
    } finally {
      installFakePorts();
    }
  });
});

describe("视频号后台页属于另一个号", () => {
  const partitionWith = { ...fakePartitionPort, cookies: async () => [
    { name: "sessionid", value: "s", domain: ".channels.weixin.qq.com", path: "/", hostOnly: false, secure: true, httpOnly: true, session: false },
    { name: "wxuin", value: "1", domain: ".channels.weixin.qq.com", path: "/", hostOnly: false, secure: true, httpOnly: false, session: false },
  ] } as typeof fakePartitionPort;
  const pageShowing = (name: string) => ({
    ...fakePagePort,
    url: () => "https://channels.weixin.qq.com/platform/home",
    evaluateExpression: async <T>() => `${name}\n视频号ID: sphAbc123\n视频 12\n关注者 34\n其它文字其它文字其它文字` as T,
  });
  const account = { id: "channels:w", platform: "channels", nickname: "wisdom3325", partition: "persist:w" } as never;

  test("读作品、发视频之前先认号：登着别的号就报错，不把别人的数据当成这个号的", async () => {
    installPorts({ page: pageShowing("全占说"), partition: partitionWith, system: fakeSystemPort });
    try {
      await expect(confirmAccount(account, {} as never)).rejects.toThrow("另一个视频号");
    } finally {
      installFakePorts();
    }
  });

  test("是这个号就照常往下走", async () => {
    installPorts({ page: pageShowing("wisdom3325"), partition: partitionWith, system: fakeSystemPort });
    try {
      await confirmAccount(account, {} as never);
    } finally {
      installFakePorts();
    }
  });
});
