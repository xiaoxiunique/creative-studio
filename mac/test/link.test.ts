import { describe, expect, test } from "bun:test";
import type { Cookie } from "../src/ports";
import { installPorts } from "../src/ports";
import { store } from "../src/main/accounts/store";
import { pushSession, receiveSession, startLinkServer, tailnetAddress, wireLinkPush } from "../src/main/link";
import { loadSettings, saveSettings } from "../src/main/settings";
import { restoreCookies } from "../src/main/browser/partition";
import { updateFeed } from "../src/main/updater";
import { fakePagePort, fakePartitionPort, fakeSystemPort, installFakePorts } from "./fake-ports";

const cookie = (name: string, value: string): Cookie => ({
  name, value, domain: ".channels.weixin.qq.com", path: "/", hostOnly: false, secure: true, httpOnly: true, session: false,
  expirationDate: 2_000_000_000, sameSite: "no_restriction",
} as Cookie);
const incoming = [cookie("sessionid", "s-new"), cookie("wxuin", "42")];

/** 分区里的 Cookie 按分区记，页面上显示的视频号名字固定为 shown */
function portsShowing(shown: string) {
  const jar = new Map<string, Cookie[]>();
  const set: Array<{ partition: string; name: string; value: string }> = [];
  installPorts({
    system: fakeSystemPort,
    partition: {
      ...fakePartitionPort,
      cookies: async (p) => jar.get(p) ?? [],
      setCookie: async (p, d) => {
        set.push({ partition: p, name: d.name!, value: d.value! });
        const list = (jar.get(p) ?? []).filter((c) => c.name !== d.name);
        if (d.value) list.push(cookie(d.name!, d.value));
        jar.set(p, list);
      },
    },
    page: {
      ...fakePagePort,
      url: () => "https://channels.weixin.qq.com/platform/home",
      evaluateExpression: async <T>() => `${shown}\n视频号ID: sphLink42\n视频 3\n关注者 5\n其它文字其它文字其它文字` as T,
    },
  });
  return { jar, set };
}

describe("另一台电脑同步登录", () => {
  test("Tailscale 地址是 100.64.0.0/10 里的 IPv4，别的网卡不算", () => {
    expect(tailnetAddress({
      en0: [{ address: "192.168.1.5", family: "IPv4", internal: false } as never],
      utun4: [{ address: "fd7a:115c::1", family: "IPv6", internal: false } as never, { address: "100.92.130.20", family: "IPv4", internal: false } as never],
    })).toBe("100.92.130.20");
    expect(tailnetAddress({ en0: [{ address: "100.200.1.1", family: "IPv4", internal: false } as never] })).toBeNull();
  });

  test("收到视频号的登录：写进一个新的浏览器环境，认出是这个号就存成这个账号", async () => {
    const { jar } = portsShowing("同步测试号");
    try {
      const account = await receiveSession({ platform: "channels", nickname: "同步测试号", cookies: incoming });
      expect(account.nickname).toBe("同步测试号");
      expect((jar.get(account.partition) ?? []).map((c) => `${c.name}=${c.value}`).sort()).toEqual(["sessionid=s-new", "wxuin=42"]);
      expect(store.summary(account.id)!.checks[0].detail).toContain("另一台电脑");
      await store.remove(account.id);
    } finally {
      installFakePorts();
    }
  });

  test("登进来的不是说好的那个号就不收，原来的账号不动", async () => {
    portsShowing("别的号");
    try {
      await expect(receiveSession({ platform: "channels", nickname: "同步测试号", cookies: incoming })).rejects.toThrow("别的号");
      expect(store.accounts().some((a) => a.nickname === "别的号" || a.nickname === "同步测试号")).toBe(false);
    } finally {
      installFakePorts();
    }
  });

  test("现在只收视频号", async () => {
    await expect(receiveSession({ platform: "douyin", nickname: "x", cookies: incoming })).rejects.toThrow("视频号");
  });

  test("另一台电脑带着令牌把登录推过来；没令牌的拒掉", async () => {
    portsShowing("推送测试号");
    const server = await startLinkServer({ host: "127.0.0.1", port: 0, token: "tok", updatesDir: "/nonexistent" });
    try {
      const url = `http://127.0.0.1:${server.port}`;
      const bad = await fetch(`${url}/link/session`, { method: "POST", body: "{}" });
      expect(bad.status).toBe(401);
      const r = await pushSession({ target: url, token: "tok" }, { platform: "channels", nickname: "推送测试号", cookies: incoming });
      expect(r.nickname).toBe("推送测试号");
      const id = store.accounts().find((a) => a.nickname === "推送测试号")!.id;
      await store.remove(id);
    } finally {
      server.close();
      installFakePorts();
    }
  });

  test("这台登录或续登录成功后，自动推给设置里的另一台电脑", async () => {
    portsShowing("自动推送号");
    const got: string[] = [];
    const target = Bun.serve({ port: 0, async fetch(req) {
      const body = await req.json() as { nickname: string; cookies: unknown[] };
      got.push(`${req.headers.get("authorization")} ${body.nickname}`);
      return Response.json({ accountId: "channels:remote", nickname: body.nickname });
    } });
    const before = loadSettings();
    saveSettings({ ...before, linkTarget: `http://127.0.0.1:${target.port}`, linkTargetToken: "tok2" });
    const unwire = wireLinkPush();
    try {
      await restoreCookies("persist:push-1", "weixin.qq.com", incoming);
      const account = await store.saveLogin("channels", { uid: "push-1", nickname: "自动推送号", handle: null, avatarUrl: null, metrics: {}, extra: {} }, "persist:push-1");
      for (let i = 0; i < 50 && !got.length; i++) await Bun.sleep(10);
      expect(got).toEqual(["Bearer tok2 自动推送号"]);
      await store.remove(account.id);
    } finally {
      unwire();
      saveSettings(before);
      target.stop();
      installFakePorts();
    }
  });
});

describe("自动更新从哪取", () => {
  const base = { checkIntervalHours: 6, notifyOnProblem: true, cdpPort: 9240, amuxUrl: "", amuxToken: "",
    linkListen: false, linkToken: "", linkTarget: "", linkTargetToken: "", lidAwake: false };
  test("设了另一台电脑就从它取，带它的令牌", () => {
    expect(updateFeed({ ...base, linkTarget: "http://100.92.130.20:8793/", linkTargetToken: "t" }, "100.1.1.1"))
      .toEqual({ url: "http://100.92.130.20:8793/link/updates", token: "t" });
  });
  test("自己开着接收端就从自己取；都没有就不自动更新", () => {
    expect(updateFeed({ ...base, linkListen: true, linkToken: "me" }, "100.92.130.20"))
      .toEqual({ url: "http://100.92.130.20:8793/link/updates", token: "me" });
    expect(updateFeed({ ...base, linkListen: true, linkToken: "me" }, null)).toBeNull();
    expect(updateFeed(base, "100.92.130.20")).toBeNull();
  });
});
