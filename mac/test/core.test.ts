// 纯逻辑测试：状态规则、各平台解析（用 iOS 版同一批真实接口脱敏样本）、Cookie 工具、MCP 路由与工具注册。
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { consecutiveErrors, deriveHealth, formatCount, needsAttention } from "../src/shared/health";
import type { SessionCheck } from "../src/shared/types";
import { cookieHeader, cookieSetDetails, cookieValue, parseCookieHeader, parseCookieInput, platformOfUrl } from "../src/main/browser/partition";
import { count } from "../src/main/platforms/common";
import * as xhsApi from "../src/main/platforms/xhs/api";
import * as xhs from "../src/main/platforms/xhs/adapter";
import * as douyin from "../src/main/platforms/douyin/adapter";
import * as xianyu from "../src/main/platforms/xianyu/client";
import * as channels from "../src/main/platforms/channels/adapter";
import * as channelsPublish from "../src/main/platforms/channels/publish";
import * as weibo from "../src/main/platforms/weibo/client";
import * as threads from "../src/main/platforms/threads/client";
import * as kuaishou from "../src/main/platforms/kuaishou/client";
import * as bilibili from "../src/main/platforms/bilibili/client";
import * as youtube from "../src/main/platforms/youtube/client";
import * as youtubePublish from "../src/main/platforms/youtube/publish";
import * as xiaomifeng from "../src/main/platforms/xiaomifeng/client";
import * as urs from "../src/main/platforms/xiaomifeng/urs";
import * as zuiyou from "../src/main/platforms/zuiyou/client";
import { clientName, routeOf } from "../src/main/mcp/server";
import { TOOLS, accountJSON, isVisible } from "../src/main/mcp/tools";
import douyinOverview from "./fixtures/douyin_data_overview.json";
import douyinProfile from "./fixtures/douyin_profile.json";
import douyinWorkList from "./fixtures/douyin_work_list.json";
import xhsPosted from "./fixtures/xhs_creator_posted.json";
import xianyuItems from "./fixtures/xianyu_item_list.json";

const check = (result: SessionCheck["result"]): SessionCheck => ({
  id: 1, accountId: "a", checkedAt: 0, result, method: "profile", detail: "", durationMs: 0, trigger: "auto",
});

describe("账号状态：只看最近一次检测", () => {
  test("最新结果决定状态，没检测过是 unchecked", () => {
    expect(deriveHealth([])).toBe("unchecked");
    expect(deriveHealth([check("expired"), check("ok")])).toBe("expired");
  });
  test("连续出错到 3 次才算需要处理", () => {
    const checks = [check("error"), check("error"), check("ok")];
    expect(consecutiveErrors(checks)).toBe(2);
    expect(needsAttention("error", 2)).toBe(false);
    expect(needsAttention("error", 3)).toBe(true);
    expect(needsAttention("verify", 0)).toBe(true);
    expect(needsAttention("ok", 0)).toBe(false);
  });
  test("数字展示", () => {
    expect(formatCount(12345)).toBe("1.2万");
    expect(formatCount(10000)).toBe("1万");
    expect(formatCount(999)).toBe("999");
    expect(formatCount(null)).toBe("—");
    expect(count("1.2万")).toBe(12000);
    expect(count("10+")).toBe(10);
  });
});

describe("小红书", () => {
  test("创作者列表的每条笔记都能解析", () => {
    const posts = (xhsPosted as any[]).map(xhs.postFromNote);
    expect(posts.every((p) => p && p.id && p.url && p.visibility && p.metrics.views !== undefined)).toBe(true);
  });
  test("发布时间是北京时间", () => {
    expect(xhsApi.publishedAt("2025-07-08 16:00")).toBe(1_751_961_600_000);
  });
  test("发布请求数据：定时为毫秒字符串，图文带 file_id", () => {
    const draft: xhs.NoteDraft = { title: "t", desc: "d", images: ["a.jpg"], video: null, isPrivate: true, postTime: 1_800_000_000_000, topics: [] };
    const data = xhs.noteData(draft, ["f1"], null) as any;
    expect(data.postTime).toBe("1800000000000");
    expect(data.isPrivate).toBe(true);
    expect(data.type).toBe("normal");
    expect(data.image_info.images[0].file_id).toBe("f1");
    expect(data.video_info).toBeNull();
    expect((xhs.noteData({ ...draft, postTime: null }, [], { fileId: "v", coverFileId: "c" }) as any).video_info.cover.file_id).toBe("c");
  });
  test("可见性请求参数按键排序、逗号原样", () => {
    expect(xhsApi.privacyPath("abc", true)).toBe("/web_api/sns/v1/note/privacy?note_id=abc&privacy=1&source=2&user_ids=");
    expect(xhsApi.siteFormEscape("jpg,webp avif")).toBe("jpg,webp%20avif");
    expect(xhsApi.jsonBody({ b: 1, a: { d: 1, c: 2 } })).toBe('{"a":{"c":2,"d":1},"b":1}');
  });
  test("视频笔记用上传许可的 file_id（同网页版），不是 x-ros-video-id", () => {
    const draft: xhs.NoteDraft = { title: "t", desc: "d", images: [], video: null, isPrivate: true, postTime: null, topics: [] };
    const v = (xhs.noteData(draft, [], { fileId: "spectrum/abc", coverFileId: "spectrum/cov" }) as any).video_info;
    expect(v.file_id).toBe("spectrum/abc");
    expect(v.fileid).toBe("spectrum/abc");
    expect(v.cover.fileid).toBe("spectrum/cov");
  });
  test("发布接口说没成功就报错，不当成功", () => {
    expect(() => xhs.noteIdFrom({ result: -9108, success: false, msg: "预上传视频文件不存在" })).toThrow("预上传视频文件不存在");
    expect(() => xhs.noteIdFrom({ success: true, data: {} })).toThrow("没有返回笔记 id");
    expect(xhs.noteIdFrom({ success: true, data: { id: "n1" } })).toBe("n1");
    expect(xhs.noteIdFrom({ result: 0, data: { note_id: "n2" } })).toBe("n2");
  });
  test("错误码判定", () => {
    expect(() => xhsApi.classify({ code: -100 })).toThrow("登录已失效");
    expect(() => xhsApi.classify({ code: 461 })).toThrow("安全验证");
    expect(() => xhsApi.classify({ code: 0 })).not.toThrow();
  });
});

describe("抖音", () => {
  test("用户资料（驼峰）", () => {
    const profile = douyin.profileFrom(douyinProfile as any)!;
    expect(profile.uid).toBe("2787958584776878");
    expect(profile.handle).toBe("xiaoxiunique");
    expect(profile.avatarUrl?.startsWith("https://")).toBe(true);
    expect(profile.extra.secUid).toBeTruthy();
    expect(profile.metrics).toEqual({ followers: 18, following: 76, likes_received: 32, posts: 5 });
  });
  test("作品列表", () => {
    const posts = (douyinWorkList as any[]).map(douyin.postFrom);
    expect(posts.every((p) => p && p.id && ["image", "video"].includes(p.type) && p.visibility)).toBe(true);
  });
  test("数据中心逐日指标", () => {
    const history = douyin.metricHistoryFrom(douyinOverview as any);
    const days = Object.keys(history).sort();
    expect(days[0]).toBe("2026-09-24");
    expect(days.length).toBe(7);
    expect(history["2026-09-26"].homepage_visits).toBe(1);
    expect(history["2026-09-30"].followers).toBe(18);
    expect(history["2026-09-30"].daily_views).toBe(0);
    expect(history["2026-09-30"].completion_rate_5s).toBeUndefined();
  });
  test("比率可能是带 % 的文本，未知指标跳过", () => {
    const day = douyin.metricHistoryFrom({ metrics: [
      { english_metric_name: "cover_click_ratio", trends: [{ date_time: "20261001", value: 0.052 }] },
      { english_metric_name: "completion_rate_5s", trends: [{ date_time: "20261001", value: "31.5%" }] },
      { english_metric_name: "unknown_metric", trends: [{ date_time: "20261001", value: 9 }] },
      { english_metric_name: "play_cnt", trends: [{ date_time: "20261001", value: "-" }] },
    ] })["2026-10-01"];
    expect(day.cover_click_rate).toBe(0.052);
    expect(day.completion_rate_5s).toBeCloseTo(0.315);
    expect(Object.keys(day).length).toBe(2);
  });
  test("页面请求判错：403 / 身份验证头 = 风控，status_code 8 = 失效", () => {
    expect(() => douyin.classify({ status: 403, decision: null, text: "" }, "/x")).toThrow("安全验证");
    expect(() => douyin.classify({ status: 200, decision: "verify", text: "{}" }, "/x")).toThrow("安全验证");
    expect(() => douyin.classify({ status: 200, decision: null, text: '{"status_code":8}' }, "/x")).toThrow("登录已失效");
    expect(douyin.classify({ status: 200, decision: null, text: '{"status_code":0,"a":1}' }, "/x").a).toBe(1);
  });
});

describe("闲鱼", () => {
  test("签名 = md5(token&t&appKey&data)", () => {
    expect(xianyu.sign("1700000000000", "tk", "{}")).toBe(new Bun.CryptoHasher("md5").update("tk&1700000000000&34839810&{}").digest("hex"));
    expect(xianyu.jsonString({ b: 1, a: [{ d: 1, c: 2 }] })).toBe('{"a":[{"c":2,"d":1}],"b":1}');
  });
  test("ret 判定", () => {
    expect(xianyu.isTokenExpired("FAIL_SYS_TOKEN_EXOIRED::令牌过期")).toBe(true);
    expect(xianyu.isLoginExpired("FAIL_SYS_SESSION_EXPIRED::Session过期")).toBe(true);
    expect(xianyu.isRisk("RGV587_ERROR::SM")).toBe(true);
  });
  test("商品列表：在售 / 已售、https 封面、价格", () => {
    const posts = (xianyuItems as any[]).map(xianyu.postFromCard);
    expect(posts.every((p) => p && p.type === "item" && p.coverUrl?.startsWith("https://") && p.extra.price && p.url?.includes("goofish.com/item"))).toBe(true);
    expect(posts.some((p) => p!.visibility === "sold")).toBe(true);
    expect(posts.some((p) => p!.visibility === "public")).toBe(true);
  });
  test("换发的 Cookie 合进 Cookie 串", () => {
    expect(xianyu.mergeSetCookies("a=1; _m_h5_tk=old", ["_m_h5_tk=new; Path=/; Domain=.goofish.com", "b=2; Path=/"])).toBe("a=1; _m_h5_tk=new; b=2");
  });
  test("订单：待发货判定、退款中不发货", () => {
    const order = xianyu.orderFrom({ commonData: { orderId: "o1", itemId: "i1", orderStatus: "等待你发货", inRefund: false }, priceVO: { buyNum: 2, totalPrice: "9.9" } })!;
    expect(order.needsShipping).toBe(true);
    expect(order.buyNum).toBe(2);
    expect(xianyu.orderFrom({ commonData: { orderId: "o2", orderStatus: "待发货", inRefund: true } })!.needsShipping).toBe(false);
  });
});

describe("视频号", () => {
  test("登录页要稳定后才算已登录", () => {
    const home = "视频号助手 首页 数据概览 账号设置 视频管理 昨日新增播放 952";
    expect(channels.isSignedInPage("/platform/home", home, 2)).toBe(true);
    expect(channels.isSignedInPage("/platform", home, 2)).toBe(true);
    expect(channels.isSignedInPage("/platform/home", home, 0)).toBe(false);
    expect(channels.isSignedInPage("/login.html", home, 2)).toBe(false);
    expect(channels.isSignedInPage("/platform/home", "", 2)).toBe(false);
  });
  test("从首页文字读出 ID / 昵称 / 视频数 / 关注者", () => {
    const profile = channels.profileFromText("\n\n\nyryic\n申请认证\n视频号ID:\nsphRznoGt5Z4ieP\n视频41\n关注者388\n昨日数据\n", "wx-1");
    expect(profile).toMatchObject({ uid: "wx-1", nickname: "yryic", handle: "sphRznoGt5Z4ieP", metrics: { posts: 41, followers: 388 } });
  });
  test("没存视频号 ID 的号按名字认：换了扫码的微信（wxuin 变了）还是它；读不出名字只要登录了就算", () => {
    const account = { nickname: "yryic", handle: null };
    expect(channels.isSameAccount(account, channels.profileFromText("\nyryic\n视频号ID:\nsphRznoGt5Z4ieP\n", "935171062"))).toBe(true);
    expect(channels.isSameAccount(account, channels.profileFromText("\nother\n视频号ID:\nsphRznoGt5Z4ieP\n", "125262727"))).toBe(false);
    expect(channels.isSameAccount(account, channels.profileFromText("视频号助手 首页", "125262727"))).toBe(true);
  });
  test("存了视频号 ID 的号按 ID 认：改了名还是它，同名的别的号不是；页面读不出 ID 时按名字", () => {
    const account = { nickname: "NOTOOOT", handle: "sphjS0totC9vKFQ" };
    const renamed = channels.profileFromText("\n看懂世界的一分钟\n视频号ID:\nsphjS0totC9vKFQ\n", "1");
    expect(channels.isSameAccount(account, renamed)).toBe(true);
    expect(channels.nameOf(account, renamed)).toBe("看懂世界的一分钟");
    const other = channels.profileFromText("\nNOTOOOT\n视频号ID:\nsphOther\n", "1");
    expect(channels.isSameAccount(account, other)).toBe(false);
    expect(channels.isSameAccount(account, channels.profileFromText("视频号助手 首页", "1"))).toBe(true);
    expect(channels.nameOf(account, channels.profileFromText("视频号助手 首页", "1"))).toBe("NOTOOOT");
  });
  test("作品列表（post_list）的一条读成作品", () => {
    const post = channelsPublish.postFrom({
      objectId: "export/abc", createTime: 1793704978, readCount: 86, likeCount: 2, commentCount: 1, forwardCount: 0, favCount: 1,
      visibleType: 1, desc: { description: "大一必修课 管钱\n#理财", shortTitle: [], media: [{ coverUrl: "https://c/1" }] },
    });
    expect(post).toMatchObject({
      id: "export/abc", type: "video", title: null, text: "大一必修课 管钱\n#理财", visibility: "public",
      publishedAt: 1793704978000, coverUrl: "https://c/1", metrics: { views: 86, likes: 2, comments: 1, favorites: 1 },
    });
    const titled = channelsPublish.postFrom({ objectId: "x", visibleType: 0, desc: { shortTitle: [{ shortTitle: "短标题六个字" }] } });
    expect(titled.title).toBe("短标题六个字");
    expect(titled.visibility).toBe("private");
  });
  test("短标题里网页不收的符号换成空格（逗号、感叹号…），留下书名号、引号、冒号、加号、问号、百分号", () => {
    expect(channelsPublish.cleanShortTitle("闯祸了，爸爸还爱我吗？")).toBe("闯祸了 爸爸还爱我吗？");
    expect(channelsPublish.cleanShortTitle("《三体》：100%+好看?!")).toBe("《三体》：100%+好看?");
    expect(channelsPublish.cleanShortTitle("“引号”、‘单引’ 都 行")).toBe("“引号” ‘单引’ 都 行");
    // 换完不够 6 个字就不填（短标题可选）
    expect(channelsPublish.cleanShortTitle("好，好！")).toBeNull();
    expect(channelsPublish.cleanShortTitle(null)).toBeNull();
  });
});

describe("Cookie 工具", () => {
  test("解析、同名只留第一个、去掉 Cookie: 前缀", () => {
    expect(parseCookieHeader("Cookie: a=1; b=x=y; a=2")).toEqual([{ name: "a", value: "1" }, { name: "b", value: "x=y" }]);
    expect(cookieValue("a=1; web_session=abc", "web_session")).toBe("abc");
  });
  test("拼 Cookie 串时更具体的域名优先", () => {
    const list = [{ name: "s", value: "root", domain: ".qq.com" }, { name: "s", value: "sub", domain: "channels.weixin.qq.com" }] as any;
    expect(cookieHeader(list)).toBe("s=sub");
  });
  test("粘贴：Cookie 串或扩展导出的 JSON，JSON 只留平台的域", () => {
    expect(parseCookieInput(" SID=a; SAPISID=b/c ", "youtube")).toEqual([{ name: "SID", value: "a" }, { name: "SAPISID", value: "b/c" }]);
    const exported = JSON.stringify([
      { name: "SAPISID", value: "s1", domain: ".youtube.com", path: "/", hostOnly: false, httpOnly: false, secure: true, expirationDate: 1830000000.5, sameSite: "unspecified" },
      { name: "SID", value: "g1", domain: ".google.com", path: "/", httpOnly: true, sameSite: "no_restriction" },
      { name: "__Host-3PLSID", value: "h", domain: "accounts.google.com", hostOnly: true, path: "/", sameSite: "None" },
      { name: "other", value: "x", domain: ".example.com" },
      { name: 1, value: "bad" },
    ]);
    expect(parseCookieInput(exported, "youtube")).toEqual([
      { name: "SAPISID", value: "s1", domain: ".youtube.com", path: "/", expirationDate: 1830000000.5, sameSite: "unspecified" },
      { name: "SID", value: "g1", domain: ".google.com", path: "/", httpOnly: true, sameSite: "no_restriction" },
      { name: "__Host-3PLSID", value: "h", domain: "accounts.google.com", hostOnly: true, path: "/", sameSite: "no_restriction" },
    ]);
    // B 站不收 google.com
    expect(parseCookieInput(exported, "bilibili")).toEqual([]);
    expect(parseCookieInput(JSON.stringify({ cookies: [{ name: "a", value: "1" }] }), "youtube")).toEqual([{ name: "a", value: "1" }]);
    expect(parseCookieInput("[not json", "youtube")).toEqual([]);
  });
  test("粘贴的 Cookie 写进分区的参数：默认域、hostOnly、__Host- 前缀", () => {
    const now = Date.parse("2026-11-05T00:00:00Z");
    expect(cookieSetDetails({ name: "SID", value: "a" }, "youtube", now)).toEqual({
      url: "https://www.youtube.com/", domain: ".youtube.com", name: "SID", value: "a", path: "/", secure: true,
      httpOnly: false, expirationDate: now / 1000 + 30 * 24 * 3600, sameSite: "no_restriction",
    });
    expect(cookieSetDetails({ name: "SID", value: "g", domain: ".google.com", httpOnly: true, expirationDate: 9 }, "youtube", now))
      .toMatchObject({ url: "https://google.com/", domain: ".google.com", httpOnly: true, expirationDate: 9 });
    const host = cookieSetDetails({ name: "__Host-3PLSID", value: "h", domain: "accounts.google.com", path: "/x" }, "youtube", now);
    expect(host).toMatchObject({ url: "https://accounts.google.com/", path: "/" });
    expect("domain" in host).toBe(false);
    expect("domain" in cookieSetDetails({ name: "__Host-GAPS", value: "h" }, "youtube", now)).toBe(false);
  });
});

describe("微博", () => {
  test("资料：粉丝 / 关注 / 微博数 / 累计获赞", () => {
    const profile = weibo.profileFromInfo({
      user: {
        idstr: "12345", screen_name: "测试号", avatar_large: "http://a/1.jpg",
        followers_count: 1200, friends_count: 34, statuses_count: 56,
        status_total_counter: { total_cnt: 7890 },
      },
    });
    expect(profile).toMatchObject({
      uid: "12345", nickname: "测试号", avatarUrl: "https://a/1.jpg",
      metrics: { followers: 1200, following: 34, posts: 56, likes_received: 7890 },
    });
  });
  test("微博列表：mid / 正文 / 时间 / 转评赞", () => {
    const post = weibo.postFrom({
      idstr: "5001", mblogid: "Pabc", created_at: "Wed Nov 04 12:00:00 +0800 2026",
      text_raw: "你好 <a>#话题#</a>", attitudes_count: 3, comments_count: 2, reposts_count: 1,
      user: { idstr: "12345" },
    });
    expect(post).toMatchObject({
      id: "5001", text: "你好 #话题#", url: "https://weibo.com/12345/Pabc",
      metrics: { likes: 3, comments: 2, shares: 1 },
    });
    expect(new Date(post.publishedAt!).getUTCFullYear()).toBe(2026);
  });
  test("allGroups 回推 uid", () => {
    expect(weibo.uidFromGroups({ groups: [{ group: [{ uid: 42 }] }] })).toBe("42");
    expect(weibo.uidFromGroups({ groups: [] })).toBeNull();
  });
});

describe("Threads", () => {
  test("jazoest 是 csrf 字符码之和", () => {
    expect(threads.jazoest("abc")).toBe("2294");
  });
  test("从首页 HTML 取 fb_dtsg / lsd / actorID", () => {
    const html = '"DTSGInitData",[],{"token":"NAFake"}\n"LSD",[],{"token":"lsd123"}\n"actorID":"999"';
    expect(threads.tokensFromHtml(html, "csrftoken=abc; ds_user_id=1")).toMatchObject({
      csrf: "abc", jazoest: "2294", fbDtsg: "NAFake", lsd: "lsd123", actorId: "999",
    });
    expect(threads.tokensFromHtml("<html>login</html>", "csrftoken=abc")).toBeNull();
  });
  test("帖子解析：正文、时间、点赞 / 回复 / 转发", () => {
    const post = threads.postFrom({
      pk: "7001", code: "Cabc", taken_at: 1792058667, like_count: 5,
      text_post_app_info: { direct_reply_count: 2, repost_count: 1, quote_count: 0 },
      caption: { text: "hello" },
      user: { username: "xiaoxi" },
      image_versions2: { candidates: [{ url: "http://img/1.jpg" }] },
    });
    expect(post).toMatchObject({
      id: "7001", text: "hello", type: "image", coverUrl: "https://img/1.jpg",
      url: "https://www.threads.com/@xiaoxi/post/Cabc", metrics: { likes: 5, comments: 2, shares: 1 },
    });
    expect(post.publishedAt).toBe(1792058667000);
  });
});

describe("快手", () => {
  test("作品解析：播放 / 点赞 / 评论", () => {
    const post = kuaishou.postFrom({
      photoId: "3xd8", title: "测试", uploadTime: 1793704978, playCount: 86,
      likeCount: 2, commentCount: 1, duration: 5000, coverUrl: "http://c/1.jpg",
    });
    expect(post).toMatchObject({
      id: "3xd8", type: "video", text: "测试", coverUrl: "http://c/1.jpg",
      metrics: { views: 86, likes: 2, comments: 1 },
    });
    expect(post.publishedAt).toBe(1793704978000);
  });
  test("创作者中心资料：昵称 / 粉丝 / 作品", () => {
    const profile = kuaishou.profileFromHome({ userName: "atom", fans: 17, follows: 3, photoCount: 31, liked: 318 }, "3369");
    expect(profile).toMatchObject({
      uid: "3369", nickname: "atom", handle: "atom",
      metrics: { followers: 17, following: 3, posts: 31, likes_received: 318 },
    });
  });
});

describe("哔哩哔哩", () => {
  test("稿件解析：BV 号、链接、状态、互动数", () => {
    const post = bilibili.postFrom({
      Archive: {
        aid: 114, bvid: "BV1xx411c7mD", title: "测试", desc: "简介", cover: "http://i0.hdslb.com/c.jpg",
        state: 0, state_desc: "已通过", ptime: 1793704978, ctime: 1793700000,
      },
      stat: { view: 86, like: 2, reply: 1, danmaku: 3, favorite: 4, coin: 5, share: 6 },
    });
    expect(post).toMatchObject({
      id: "BV1xx411c7mD", type: "video", title: "测试", text: "简介", coverUrl: "https://i0.hdslb.com/c.jpg",
      url: "https://www.bilibili.com/video/BV1xx411c7mD", visibility: "public",
      metrics: { views: 86, likes: 2, comments: 1, danmaku: 3, favorites: 4, coins: 5, shares: 6 },
      extra: { aid: "114", state: "0", stateDesc: "已通过" },
    });
    expect(post.publishedAt).toBe(1793704978000);
    expect(bilibili.postFrom({ Archive: { bvid: "BV1", state: 0, is_only_self: 1 } }).visibility).toBe("private");
    expect(bilibili.postFrom({ Archive: { bvid: "BV2", state: -30 } }).visibility).toBeNull();
  });
  test("nav 资料：未登录返回 null", () => {
    expect(bilibili.profileFromNav({ isLogin: true, mid: 3369, uname: "atom", face: "http://i0.hdslb.com/f.jpg" }, { follower: 17, following: 3 }))
      .toMatchObject({ uid: "3369", nickname: "atom", handle: "3369", avatarUrl: "https://i0.hdslb.com/f.jpg", metrics: { followers: 17, following: 3 } });
    expect(bilibili.profileFromNav({ isLogin: false, mid: 0 }, {})).toBeNull();
  });
  test("接口错误码映射", () => {
    expect(bilibili.unwrap({ code: 0, data: { a: 1 } }, "x")).toEqual({ a: 1 });
    expect(() => bilibili.unwrap({ code: -101, message: "账号未登录" }, "x")).toThrow("登录已失效");
    expect(() => bilibili.unwrap({ code: -352, message: "风控校验失败" }, "x")).toThrow("安全验证");
    expect(() => bilibili.unwrap({ code: 21070, message: "投稿过于频繁" }, "x")).toThrow("频繁");
    expect(() => bilibili.unwrap({ code: 21012, message: "标题过长" }, "投稿")).toThrow("投稿失败：标题过长");
  });
  test("投稿校验：标题、标签、定时", () => {
    const now = Date.parse("2026-11-05T00:00:00Z");
    const base = { title: "标题", desc: "", tags: ["#测试#", "测试", " 日常 "], publishAt: null };
    expect(bilibili.checkDraft(base, now)).toEqual(["测试", "日常"]);
    expect(() => bilibili.checkDraft({ ...base, title: " " }, now)).toThrow("标题");
    expect(() => bilibili.checkDraft({ ...base, title: "字".repeat(81) }, now)).toThrow("80");
    expect(() => bilibili.checkDraft({ ...base, tags: [] }, now)).toThrow("标签");
    expect(() => bilibili.checkDraft({ ...base, tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }, now)).toThrow("最多");
    expect(() => bilibili.checkDraft({ ...base, publishAt: now + 3600_000 }, now)).toThrow("2 小时");
    expect(() => bilibili.checkDraft({ ...base, publishAt: now + 16 * 24 * 3600_000 }, now)).toThrow("15 天");
    expect(bilibili.checkDraft({ ...base, publishAt: now + 3 * 3600_000 }, now)).toHaveLength(2);
  });
  test("投稿请求体：自制 / 转载、仅自己可见、定时", () => {
    const draft: bilibili.BilibiliDraft = {
      video: "/v.mp4", title: " 标题 ", desc: "d", tags: [], tid: 21, cover: null, source: null,
      visibility: "private", publishAt: null, dryRun: false,
    };
    const body = bilibili.submitBody(draft, ["a", "b"], "n2311abc", 99, "", "csrf1");
    expect(body).toMatchObject({
      copyright: 1, source: "", tid: 21, title: "标题", tag: "a,b", is_only_self: 1, no_reprint: 1, csrf: "csrf1",
      videos: [{ filename: "n2311abc", title: "", desc: "", cid: 99 }],
    });
    expect("dtime" in body).toBe(false);
    const repost = bilibili.submitBody({ ...draft, source: "https://x", visibility: "public", publishAt: 1793704978000 }, ["a"], "f", 1, "c", "t");
    expect(repost).toMatchObject({ copyright: 2, source: "https://x", is_only_self: 0, no_reprint: 0, dtime: 1793704978 });
  });
});

describe("YouTube", () => {
  test("Studio 的跳转：经 accounts.google.com 刷新登录要跟着走，停在 Google 登录页才算没登录", () => {
    const studio = "https://studio.youtube.com/";
    const passive = "https://accounts.google.com/ServiceLogin?service=youtube&passive=true&continue=x";
    expect(youtube.studioRedirect(studio, passive)).toEqual({ follow: passive });
    expect(youtube.studioRedirect(passive, "https://accounts.youtube.com/accounts/SetSID?ssdc=1")).toEqual({ follow: "https://accounts.youtube.com/accounts/SetSID?ssdc=1" });
    expect(youtube.studioRedirect("https://accounts.youtube.com/accounts/SetSID", "https://www.youtube.com/signin?next=%2F")).toEqual({ follow: "https://www.youtube.com/signin?next=%2F" });
    expect(youtube.studioRedirect(passive, "https://accounts.google.com/v3/signin/identifier?continue=x")).toBe("login");
    expect(youtube.studioRedirect(passive, "https://accounts.google.com/v3/signin/info/sessionexpired?continue=x")).toBe("login");
    expect(() => youtube.studioRedirect(studio, "https://www.youtube.com/create_channel?next=x")).toThrow("还没有 YouTube 频道");
    expect(() => youtube.studioRedirect(studio, "https://example.com/")).toThrow("example.com");
  });

  test("SAPISIDHASH：sha1(秒 + SAPISID + origin)，有 1P / 3P 就一起带", () => {
    const now = 1793700000_123;
    const sign = (value: string) => `1793700000_${createHash("sha1").update(`1793700000 ${value} https://studio.youtube.com`).digest("hex")}`;
    expect(youtube.sapisidHash("SID=x; SAPISID=abc/def", "https://studio.youtube.com", now)).toBe(`SAPISIDHASH ${sign("abc/def")}`);
    expect(youtube.sapisidHash("SAPISID=a; __Secure-1PAPISID=b; __Secure-3PAPISID=c", "https://studio.youtube.com", now))
      .toBe(`SAPISIDHASH ${sign("a")} SAPISID1PHASH ${sign("b")} SAPISID3PHASH ${sign("c")}`);
    expect(youtube.sapisidHash("__Secure-3PAPISID=c", "https://studio.youtube.com", now)).toStartWith(`SAPISIDHASH ${sign("c")}`);
    expect(youtube.sapisidHash("SID=x", "https://studio.youtube.com", now)).toBeNull();
  });
  test("Studio 页面的 ytcfg：合并多段、字符串里的括号不打断、没登录返回 null", () => {
    const html = `<script>ytcfg.set({"INNERTUBE_API_KEY":"AIzaKEY","LOGGED_IN":true,"NOTE":"a}); b {"});</script>`
      + `<script>window.x=1;ytcfg.set({"CHANNEL_ID":"UCabc","DELEGATED_SESSION_ID":"777","SESSION_INDEX":1,`
      + `"INNERTUBE_CONTEXT":{"client":{"clientName":62,"clientVersion":"1.20261103.01.00","hl":"zh-CN"},"user":{"lockedSafetyMode":false}}});</script>`;
    const config = youtube.studioConfigFrom(html)!;
    expect(config).toEqual({
      apiKey: "AIzaKEY", channelId: "UCabc", delegatedSessionId: "777", sessionIndex: "1",
      context: { client: { clientName: 62, clientVersion: "1.20261103.01.00", hl: "zh-CN" }, user: { lockedSafetyMode: false } },
    });
    expect(youtube.studioContext(config, "UCother").user).toEqual({
      lockedSafetyMode: false, onBehalfOfUser: "777", serializedDelegationContext: "",
      delegationContext: { externalChannelId: "UCother", roleType: { channelRoleType: "CREATOR_CHANNEL_ROLE_TYPE_OWNER" } },
    });
    expect(youtube.studioContext(config, "UCabc").client).toEqual(config.context.client);
    expect(youtube.studioConfigFrom(`ytcfg.set({"INNERTUBE_API_KEY":"k","LOGGED_IN":false});`)).toBeNull();
    expect(youtube.studioConfigFrom("<html>no config</html>")).toBeNull();
    expect(youtube.studioConfigFrom(`ytcfg.set({"INNERTUBE_API_KEY":"k"});`)).toMatchObject({ channelId: null, delegatedSessionId: null, sessionIndex: "0" });
  });
  test("频道资料：get_creator_channels → 名称、@handle、最大的头像、订阅 / 视频 / 观看数", () => {
    const profile = youtube.profileFromChannel({
      channelId: "UCdcUmdOxMrhRjKMw-BX19AA", title: "Niko Omilana", channelHandle: "@Niko",
      thumbnailDetails: { thumbnails: [{ url: "//yt3.ggpht.com/s88", width: 88 }, { url: "https://yt3.ggpht.com/s800", width: 800 }] },
      metric: { subscriberCount: "7700000", videoCount: "142", totalVideoViewCount: "650836435" },
    });
    expect(profile).toEqual({
      uid: "UCdcUmdOxMrhRjKMw-BX19AA", nickname: "Niko Omilana", handle: "@Niko", avatarUrl: "https://yt3.ggpht.com/s800",
      metrics: { followers: 7700000, posts: 142, views: 650836435 }, extra: { channelId: "UCdcUmdOxMrhRjKMw-BX19AA" },
    });
    // 隐藏了订阅数的频道没有 subscriberCount；handle 不带 @ 时补上
    expect(youtube.profileFromChannel({ channelId: "UC1", channelHandle: "atom", metric: { videoCount: "3" } }))
      .toMatchObject({ nickname: "atom", handle: "@atom", avatarUrl: null, metrics: { posts: 3 } });
    expect(youtube.profileFromChannel({})).toBeNull();
  });
  test("视频列表：可见性、时间、链接、互动数", () => {
    const post = youtube.postFrom({
      videoId: "dQw4w9WgXcQ", title: "标题", description: "说明", privacy: "VIDEO_PRIVACY_UNLISTED", status: "VIDEO_STATUS_PROCESSED",
      lengthSeconds: "212", timeCreatedSeconds: "1793700000", timePublishedSeconds: "1793704978",
      thumbnailDetails: { thumbnails: [{ url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg", width: 320 }] },
      metrics: { viewCount: "86", likeCount: "2", commentCount: "1" },
    });
    expect(post).toEqual({
      id: "dQw4w9WgXcQ", type: "video", title: "标题", text: "说明", coverUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", visibility: "unlisted", publishedAt: 1793704978000,
      metrics: { views: 86, likes: 2, comments: 1 }, extra: { status: "VIDEO_STATUS_PROCESSED", lengthSeconds: "212" },
    });
    expect(youtube.postFrom({ videoId: "aaaaaaaaaaa", privacy: "VIDEO_PRIVACY_PUBLIC" }).visibility).toBe("public");
    // 草稿还没有发布时间，用创建时间；没有缩略图用 i.ytimg.com 的默认图
    const draft = youtube.postFrom({ videoId: "bbbbbbbbbbb", privacy: "VIDEO_PRIVACY_PRIVATE", timeCreatedSeconds: "10", draftStatus: "DRAFT_STATUS_DRAFT" });
    expect(draft).toMatchObject({ visibility: "private", publishedAt: 10_000, coverUrl: "https://i.ytimg.com/vi/bbbbbbbbbbb/hqdefault.jpg", metrics: { views: 0 } });
    expect(draft.extra.draftStatus).toBe("DRAFT_STATUS_DRAFT");
    expect(youtube.postFrom({ videoId: "c", privacy: "VIDEO_PRIVACY_SOMETHING" }).visibility).toBeNull();
  });
  test("list_creator_videos 请求体：只看这个频道上传的、翻页", () => {
    const first = youtube.listVideosBody("UCabc", null);
    expect(first.filter.and.operands[0]).toEqual({ channelIdIs: { value: "UCabc" } });
    expect(first.order).toBe("VIDEO_ORDER_DISPLAY_TIME_DESC");
    expect("pageToken" in first).toBe(false);
    expect(youtube.listVideosBody("UCabc", "tok")).toMatchObject({ pageToken: "tok", pageSize: 30 });
  });
  test("接口错误映射", () => {
    expect(youtube.apiError(401, { error: { code: 401, status: "UNAUTHENTICATED", message: "x" } }, "读取").kind).toBe("loginRequired");
    expect(youtube.apiError(429, {}, "读取").kind).toBe("rateLimited");
    const denied = youtube.apiError(403, { error: { code: 403, message: "The caller does not have permission", status: "PERMISSION_DENIED" } }, "读取 YouTube 频道");
    expect(denied.kind).toBe("failed");
    expect(denied.message).toBe("读取 YouTube 频道失败：The caller does not have permission");
  });
  test("发布校验：标题、说明、标签合计、缩略图", () => {
    const base = { title: "标题", desc: "", tags: [" #shorts", "AI", "AI", "two words", ""], cover: null };
    expect(youtubePublish.checkDraft(base)).toEqual(["shorts", "AI", "two words"]);
    expect(youtubePublish.tagsLength(["shorts", "AI", "two words"])).toBe(6 + 2 + 11 + 2);
    expect(youtubePublish.tagsLength([])).toBe(0);
    expect(() => youtubePublish.checkDraft({ ...base, title: "  " })).toThrow("标题");
    expect(() => youtubePublish.checkDraft({ ...base, title: "字".repeat(101) })).toThrow("100");
    expect(youtubePublish.checkDraft({ ...base, title: "字".repeat(100) })).toHaveLength(3);
    expect(() => youtubePublish.checkDraft({ ...base, title: "a <b>" })).toThrow("<");
    expect(() => youtubePublish.checkDraft({ ...base, desc: "字".repeat(5001) })).toThrow("5000");
    expect(() => youtubePublish.checkDraft({ ...base, tags: ["a,b"] })).toThrow("逗号");
    // 9 字的标签 50 个 = 450 + 49 个逗号 = 499，再多一个就超
    const many = (n: number) => Array.from({ length: n }, (_, i) => `tag${String(i).padStart(6, "0")}`);
    expect(youtubePublish.checkDraft({ ...base, tags: many(50) })).toHaveLength(50);
    expect(() => youtubePublish.checkDraft({ ...base, tags: many(51) })).toThrow("500");
    expect(() => youtubePublish.checkDraft({ ...base, cover: "/tmp/c.webp" })).toThrow("jpg");
  });
  test("视频链接里的 id", () => {
    expect(youtubePublish.videoIdFromUrl("https://youtu.be/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youtubePublish.videoIdFromUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1")).toBe("dQw4w9WgXcQ");
    expect(youtubePublish.videoIdFromUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youtubePublish.videoIdFromUrl("https://studio.youtube.com/video/dQw4w9WgXcQ/edit")).toBe("dQw4w9WgXcQ");
    expect(youtubePublish.videoIdFromUrl(null)).toBeNull();
  });
});

describe("网易小蜜蜂", () => {
  test("凭据归一化：兼容嵌套 state，缺字段报错", () => {
    expect(xiaomifeng.normalizeState({ state: { token: "t", init_id: "i", main_account: "m" } })).toMatchObject({
      token: "t", init_id: "i", main_account: "m", ssn: "m", home_discover_fn: 1,
    });
    expect(() => xiaomifeng.normalizeState({ token: "t" })).toThrow();
  });
  test("资料 / 笔记解析", () => {
    const profile = xiaomifeng.profileFrom({
      userId: "u1", beeId: "bee1", nick: "小蜜", head: "http://a.jpg",
      followerCount: 10, followCount: 2, ugcCount: 3, praiseCount: 4,
    });
    expect(profile).toMatchObject({
      uid: "u1", nickname: "小蜜", handle: "bee1",
      metrics: { followers: 10, following: 2, posts: 3, likes_received: 4 },
    });
    const post = xiaomifeng.postFrom({
      recommendId: "WFC1", content: "正文", createTime: 1793704978,
      images: [{ url: "http://i/1.jpg" }], praiseCount: 5, commentCount: 2, shareCount: 1,
    });
    expect(post).toMatchObject({
      id: "WFC1", text: "正文", type: "image", coverUrl: "http://i/1.jpg",
      metrics: { likes: 5, comments: 2, shares: 1 },
    });
    expect(post.publishedAt).toBe(1793704978000);
  });
  test("账号头 AES-128-ECB 稳定", () => {
    expect(xiaomifeng.encryptB64("hello")).toBe("ILxb0Z3ZE9CougfUfdwSqA==");
  });
  test("URS SM4-CBC 与 Python / gmssl 向量一致", () => {
    const key = Buffer.from("0123456789abcdeffedcba9876543210", "hex");
    const iv = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex");
    expect(urs.sm4CbcEncrypt(key, iv, Buffer.from("hello")).toString("hex")).toBe("1342ad943c12b3c9ceb95e227b901d0b");
    expect(urs.sm4CbcEncrypt(key, iv, Buffer.from("")).toString("hex")).toBe("4b910651754b5553f10cfa0c8a09e9e5");
  });
  test("URS 外层：p1 小写 hex、p2 是 base64 的大写 hex、body 带 utid", () => {
    const request = urs.buildUrsRequest({ username: "13800000000" });
    expect(request.headers.p1).toMatch(/^[0-9a-f]+$/);
    expect(request.headers.p2).toMatch(/^[0-9A-F]+$/);
    expect(request.headers.p2.length).toBe(688);
    expect(request.headers.p3).toBe("onlined13bd301aea279ce10b088a6575d9441");
    expect(JSON.parse(request.body).utid).toBe(request.payload.appId);
  });
  test("URS 算力题：VDF 按题目 t 次平方并回报 t", async () => {
    const answer = await urs.solvePuzzle({
      hashFunc: "VDF_FUNCTION", sid: "sid", minTime: 0, maxTime: 100,
      args: { puzzle: "p", mod: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffc5", t: 3, x: "02" },
    });
    expect(JSON.parse(answer.compAns)).toMatchObject({ runTimes: 3, t: 3, x: "100" });
    expect(answer.compId).toBe("sid");
  });
  test("URS 成功判定", () => {
    expect(urs.ursOk({ result: "200" })).toBe(true);
    expect(urs.ursOk({ success: true })).toBe(true);
    expect(urs.ursOk({ result: "12037" })).toBe(false);
  });
  test("URS 加密响应可解密（真实 /sms/v1/login 样本）", () => {
    const response = urs.decryptUrsResponse({
      enc: true, success: true, result: "200",
      data: "REMOVED",
      key: "REMOVED",
      iv: "REMOVED",
    });
    expect(response._decrypted).toBe(true);
    expect(response.data).toMatchObject({ token: "yd_20000000ae34d04aafa96b149b304300b932de86", ssn: "yd.83b4e0224b00448d8" });
  });
});

describe("最右", () => {
  test("自定义初始值 MD5 与 Python SDK 一致", () => {
    expect(zuiyou.md5Custom(Buffer.from(""))).toBe("9fca460d7528a3412513aef27ee1d09c");
    expect(zuiyou.md5Custom(Buffer.from("hello"))).toBe("fff9e740cacd09ba6a1de40b9cf336be");
    expect(zuiyou.md5Custom(Buffer.from('{"a":1}'))).toBe("fb9a34a5338d083b73af277540118bdb");
  });
  test("凭据归一化与资料 / 动态解析", () => {
    const account = zuiyou.normalizeAccount({ key: "0".repeat(32), mid: 123, token: "t", sample: { h_m: 123 } });
    expect(account).toMatchObject({ mid: 123, token: "t" });
    const profile = zuiyou.profileFrom({
      member_info: { id: 123, name: "右友", zyid: "7270", fans: 8 }, posts: 2, gotlikes: 9, follows: 3,
    });
    expect(profile).toMatchObject({
      uid: "123", nickname: "右友", handle: "7270",
      metrics: { followers: 8, following: 3, posts: 2, likes_received: 9 },
    });
    const post = zuiyou.postFrom({ id: 456, content: "你好", ct: 1793704978, likes: 2, reviews: 1, share: 0 });
    expect(post).toMatchObject({ id: "456", text: "你好", metrics: { likes: 2, comments: 1, shares: 0 } });
    expect(post.publishedAt).toBe(1793704978000);
  });
});

describe("MCP", () => {
  test("端点路由", () => {
    expect(routeOf("/mcp")).toEqual({ matched: true, platform: null });
    expect(routeOf("/mcp/xianyu/")).toEqual({ matched: true, platform: "xianyu" });
    expect(routeOf("/mcp/channels")).toEqual({ matched: true, platform: "channels" });
    expect(routeOf("/mcp/weibo")).toEqual({ matched: true, platform: "weibo" });
    expect(routeOf("/mcp/toutiao")).toEqual({ matched: true, platform: "toutiao" });
    expect(routeOf("/mcp/threads")).toEqual({ matched: true, platform: "threads" });
    expect(routeOf("/mcp/kuaishou")).toEqual({ matched: true, platform: "kuaishou" });
    expect(routeOf("/mcp/bilibili")).toEqual({ matched: true, platform: "bilibili" });
    expect(routeOf("/mcp/youtube")).toEqual({ matched: true, platform: "youtube" });
    expect(routeOf("/mcp/xiaomifeng")).toEqual({ matched: true, platform: "xiaomifeng" });
    expect(routeOf("/mcp/zuiyou")).toEqual({ matched: true, platform: "zuiyou" });
    expect(routeOf("/other").matched).toBe(false);
    expect(clientName("claude-code/2.1.3 (external, cli)")).toBe("claude-code");
  });
  test("Swift Mac 版的工具都在，名字不变", () => {
    const names = new Set(TOOLS.map((t) => t.name));
    for (const name of [
      "list_accounts", "get_account", "check_session", "open_login", "import_cookie", "get_cookie", "remove_account",
      "xhs_list_notes", "xhs_publish_note", "xhs_set_note_visibility", "xhs_delete_note",
      "douyin_list_videos", "douyin_metrics_history", "douyin_publish", "douyin_set_visibility", "douyin_delete_video",
      "xianyu_list_items", "xianyu_list_orders", "xianyu_search", "xianyu_delist_item", "channels_get_overview",
    ]) expect(names.has(name)).toBe(true);
    for (const name of [
      "weibo_list_posts", "weibo_publish", "weibo_delete_post", "weibo_search", "weibo_comment",
      "toutiao_list_posts", "toutiao_publish",
      "threads_list_posts", "threads_publish", "threads_delete_post", "threads_search",
      "kuaishou_list_posts", "kuaishou_publish",
      "bilibili_list_posts", "bilibili_publish",
      "youtube_list_posts", "youtube_publish",
      "xiaomifeng_list_posts", "xiaomifeng_feed", "xiaomifeng_search", "xiaomifeng_publish",
      "xiaomifeng_comments", "xiaomifeng_comment", "xiaomifeng_like_note",
      "xiaomifeng_send_login_code", "xiaomifeng_login_code",
      "zuiyou_list_posts", "zuiyou_feed", "zuiyou_search", "zuiyou_publish",
      "zuiyou_set_visibility", "zuiyou_delete_post",
    ]) expect(names.has(name)).toBe(true);
    expect(names.size).toBe(TOOLS.length);
  });
  test("平台端点只有公共工具 + 该平台工具", () => {
    const at = (endpoint: any) => new Set(TOOLS.filter((t) => isVisible(t, endpoint)).map((t) => t.name));
    const channelsTools = at("channels");
    expect(channelsTools.has("check_session")).toBe(true);
    expect(channelsTools.has("browser_acquire_page")).toBe(true);
    expect(channelsTools.has("channels_get_overview")).toBe(true);
    expect(channelsTools.has("channels_publish")).toBe(true);
    expect(channelsTools.has("channels_list_posts")).toBe(true);
    expect(channelsTools.has("xhs_list_notes")).toBe(false);
    const weiboTools = at("weibo");
    expect(weiboTools.has("weibo_publish")).toBe(true);
    expect(weiboTools.has("weibo_list_posts")).toBe(true);
    expect(weiboTools.has("threads_publish")).toBe(false);
    const toutiaoTools = at("toutiao");
    expect(toutiaoTools.has("toutiao_publish")).toBe(true);
    expect(toutiaoTools.has("toutiao_list_posts")).toBe(true);
    expect(toutiaoTools.has("xhs_list_notes")).toBe(false);
    expect(at(null).size).toBe(TOOLS.length);
  });
  test("今日头条发布默认公开，draft: true 才存草稿", () => {
    const tool = TOOLS.find((t) => t.name === "toutiao_publish")!;
    expect(tool.summary!({ title: "一篇标题" })).toContain("发布头条文章");
    expect(tool.summary!({ title: "一篇标题", draft: true })).toContain("存头条草稿");
  });
  test("视频号发表默认声明原创，original: false 才不声明", () => {
    const tool = TOOLS.find((t) => t.name === "channels_publish")!;
    expect(Object.keys(tool.properties)).toContain("original");
    expect(channelsPublish.wantsOriginal({})).toBe(true);
    expect(channelsPublish.wantsOriginal({ original: true })).toBe(true);
    expect(channelsPublish.wantsOriginal({ original: false })).toBe(false);
  });
  test("YouTube 端点和发布工具：默认公开", () => {
    const names = new Set(TOOLS.filter((t) => isVisible(t, "youtube")).map((t) => t.name));
    expect(names.has("youtube_publish")).toBe(true);
    expect(names.has("youtube_list_posts")).toBe(true);
    expect(names.has("bilibili_publish")).toBe(false);
    const tool = TOOLS.find((t) => t.name === "youtube_publish")!;
    expect(tool.kind).toBe("write");
    expect(tool.required).toEqual(["video", "title"]);
    expect(tool.summary!({ title: "第一条视频" })).toStartWith("发布 YouTube 视频「第一条视频」（公开");
    expect(tool.summary!({ title: "t", visibility: "unlisted" })).toContain("不公开");
  });
  test("手机看得到账号续登录用哪个微信，也能读电脑上开着哪些微信", () => {
    const summary = { account: { id: "channels:1", platform: "channels", nickname: "家人", handle: "h", extra: { loginWechat: "wisdom" } },
      health: "ok", needsAttention: false, checks: [], metrics: {}, autoRenew: true } as any;
    expect(accountJSON(summary).loginWechat).toBe("wisdom");
    expect(accountJSON({ ...summary, account: { ...summary.account, extra: {} } }).loginWechat).toBeNull();
    const tool = TOOLS.find((t) => t.name === "list_wechats")!;
    expect(tool.kind).toBe("read");
    expect(tool.required).toEqual([]);
  });
  test("写工具都带确认说明", () => {
    expect(TOOLS.filter((t) => t.kind === "write").every((t) => typeof t.summary === "function")).toBe(true);
  });
  test("抖音发布收视频或图文", () => {
    const tool = TOOLS.find((t) => t.name === "douyin_publish")!;
    expect(Object.keys(tool.properties)).toContain("video");
    expect(tool.required).not.toContain("images");
    expect(tool.summary!({ video: "/tmp/a.mp4", desc: "一条视频" })).toStartWith("发布抖音视频「一条视频」（仅自己可见");
    expect(tool.summary!({ images: ["/tmp/a.png"], desc: "一组图", visibility: "public" })).toStartWith("发布抖音图文「一组图」（公开");
  });
});

test("帖子链接只认 http(s) 且主机属于某个平台", () => {
  expect(platformOfUrl("https://www.xiaohongshu.com/explore/abc")).toBe("xiaohongshu");
  expect(platformOfUrl("HTTPS://www.douyin.com/video/1")).toBe("douyin");
  expect(platformOfUrl("https://channels.weixin.qq.com/platform/post/list")).toBe("channels");
  expect(platformOfUrl("http://xiaohongshu.com/x")).toBe("xiaohongshu");
  expect(platformOfUrl("https://www.goofish.com/item?id=1")).toBe("xianyu");
  expect(platformOfUrl("https://evil.com/?u=https://www.douyin.com")).toBeNull();
  expect(platformOfUrl("https://douyin.com.evil.com/")).toBeNull();
  expect(platformOfUrl("https://notdouyin.com/")).toBeNull();
  expect(platformOfUrl("https://www.douyin.com@evil.com/")).toBeNull();
  expect(platformOfUrl("file:///etc/passwd")).toBeNull();
  expect(platformOfUrl("javascript:alert(1)")).toBeNull();
  expect(platformOfUrl("not a url")).toBeNull();
});
