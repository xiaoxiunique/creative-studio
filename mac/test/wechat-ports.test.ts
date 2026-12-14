import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { PlatformError } from "../src/main/platforms/common";
import { blockedPorts, loginWechat, QUICK_LOGIN_PORTS, routeNewLogin, routeQuickLogin } from "../src/main/wechatPorts";
import { fakePartitionPort } from "./fake-ports";

const owners = (entries: Array<[number, string]>) => async (port: number) =>
  new Map(entries).get(port) ?? null;

const blocks: Array<[string, number[]]> = [];
const original = fakePartitionPort.blockLocalWechat;
fakePartitionPort.blockLocalWechat = (partition, list) => { blocks.push([partition, list]); };
afterEach(() => { blocks.length = 0; });
afterAll(() => { fakePartitionPort.blockLocalWechat = original; });

describe("一台 Mac 开着几个微信时，快捷登录只连账号对应的那个", () => {
  test("网页按 14013、14014、14015、13013、13014、13015 的顺序找微信", () => {
    expect(QUICK_LOGIN_PORTS).toEqual([14013, 14014, 14015, 13013, 13014, 13015]);
  });

  test("挡掉其它端口，只留登着这个微信的那个", () => {
    const found = new Map<number, string | null>([[14013, "全占"], [14014, "wisdom"], [14015, null]]);
    expect(blockedPorts(found, "wisdom")).toEqual([14013, 14015, 13013, 13014, 13015]);
    expect(blockedPorts(found, "全占")).toEqual([14014, 14015, 13013, 13014, 13015]);
  });

  test("哪个端口上都没有这个微信：null", () => {
    expect(blockedPorts(new Map([[14013, "全占"]]), "wisdom")).toBeNull();
  });

  test("没存对应的微信：不挡（只开一个微信时照旧）", async () => {
    await routeQuickLogin({ partition: "persist:a", extra: {} } as never, owners([[14013, "全占"]]));
    expect(blocks).toEqual([["persist:a", []]]);
    expect(loginWechat({ extra: {} } as never)).toBeNull();
  });

  test("存了对应的微信：问一遍各端口登的是谁，挡掉别人的", async () => {
    const account = { partition: "persist:b", extra: { loginWechat: "wisdom" } } as never;
    await routeQuickLogin(account, owners([[14013, "全占"], [14014, "wisdom"]]));
    expect(blocks).toEqual([["persist:b", [14013, 14015, 13013, 13014, 13015]]]);
  });

  test("对应的微信没开或没登录：报错说清楚开着的是谁，不去点快捷登录", async () => {
    const account = { partition: "persist:c", extra: { loginWechat: "wisdom" } } as never;
    const error = await routeQuickLogin(account, owners([[14013, "全占"]])).catch((e) => e);
    expect(error).toBeInstanceOf(PlatformError);
    expect(error.message).toContain("wisdom");
    expect(error.message).toContain("全占");
    expect(blocks).toEqual([]);
  });
});

describe("给账号存授权用的微信", () => {
  test("存昵称（去掉两头空格），传空就清掉", async () => {
    const { store } = await import("../src/main/accounts/store");
    const account = await store.saveLogin("channels", { uid: "login-wechat", nickname: "家人的视频号", handle: null, avatarUrl: null, metrics: {}, extra: {} }, "persist:test-login-wechat");
    expect(loginWechat(store.setLoginWechat(account.id, " wisdom "))).toBe("wisdom");
    expect(loginWechat(store.account(account.id)!)).toBe("wisdom");
    expect(loginWechat(store.setLoginWechat(account.id, ""))).toBeNull();
  });
});

describe("添加新账号时也能指定用哪个微信快捷登录", () => {
  test("新登录的分区只连指定的微信", async () => {
    await routeNewLogin("p-new", "全占", owners([[14013, "wisdom"], [14014, "全占"], [14015, "小红书数据迁移工具"]]));
    expect(blocks).toEqual([["p-new", [14013, 14015, 13013, 13014, 13015]]]);
  });

  test("指定的微信没开着：报出开着的有哪些", async () => {
    await expect(routeNewLogin("p-new", "全占", owners([[14013, "wisdom"]]))).rejects.toThrow("开着的：wisdom");
  });
});
