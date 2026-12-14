import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildPublishForm, checkDraft, classify, contentHtml, postFrom, postsPage, profileFromMedia,
  statsFromMerge, type ToutiaoDraft,
} from "../src/main/platforms/toutiao/client";
import { PlatformError } from "../src/main/platforms/common";

describe("今日头条：认人与统计", () => {
  test("media.id 是头条号，user.id 是用户 id；账号用 media.id", () => {
    const profile = profileFromMedia({
      code: 0,
      data: { media: { id: 85164444330, name: "小拾" }, user: { id: 7, screen_name: "小拾的号", https_avatar_url: "https://p3/x.jpg" } },
    });
    expect(profile).not.toBeNull();
    expect(profile!.uid).toBe("85164444330");
    expect(profile!.handle).toBe("85164444330");
    expect(profile!.nickname).toBe("小拾的号");
    expect(profile!.avatarUrl).toBe("https://p3/x.jpg");
    expect(profile!.extra.mediaId).toBe("85164444330");
  });

  test("没有 media 时退回 user.id", () => {
    const profile = profileFromMedia({ data: { user: { id: 9, screen_name: "小号" } } });
    expect(profile!.uid).toBe("9");
    expect(profile!.handle).toBeNull();
  });

  test("merge_v2 新版在 statistic.data，旧版直接在 statistic", () => {
    expect(statsFromMerge({ data: { statistic: { data: { total_subscribe_count: 1200, total_read_play_count: "3.4万", thread_count: 56 } } } }))
      .toEqual({ followers: 1200, views: 34000, posts: 56 });
    expect(statsFromMerge({ data: { statistic: { total_subscribe_count: 8, total_read_play_count: 90 } } }))
      .toEqual({ followers: 8, views: 90 });
  });
});

describe("今日头条：文章列表", () => {
  test("已发布和草稿分别给出公开 / 私有", () => {
    const published = postFrom({
      pgc_id: "111", title: "标题", abstract: "摘要", article_url: "https://www.toutiao.com/article/111/",
      publish_time: 1_700_000_000, go_detail_count_v2: 12, impression_count: 100, digg_count: 3, comment_count: 2,
    });
    expect(published).not.toBeNull();
    expect(published!.id).toBe("111");
    expect(published!.visibility).toBe("public");
    expect(published!.publishedAt).toBe(1_700_000_000_000);
    expect(published!.metrics).toEqual({ views: 12, impressions: 100, likes: 3, comments: 2 });

    const draft = postFrom({ pgc_id: 222, title: "草稿", is_draft: 1, create_time: 1_700_000_000 });
    expect(draft!.visibility).toBe("private");
    expect(draft!.url).toBe("https://mp.toutiao.com/profile_v4/graphic/publish?pgc_id=222");
  });

  test("新版响应是 data.content，total 用完就停翻页", () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ pgc_id: String(i), title: `第 ${i} 篇` }));
    const first = postsPage({ data: { content: items, total: 25 } }, 1);
    expect(first.posts).toHaveLength(20);
    expect(first.nextCursor).toBe("2");
    const last = postsPage({ data: { content: items.slice(0, 5), total: 25 } }, 2);
    expect(last.posts).toHaveLength(5);
    expect(last.nextCursor).toBeNull();
  });
});

describe("今日头条：正文与发布表单", () => {
  test("纯文本按空行分段并转义，HTML 原样保留", () => {
    expect(contentHtml("第一段\n还是第一段\n\n第二段 <tag>")).toBe("<p>第一段<br>还是第一段</p>\n<p>第二段 &lt;tag&gt;</p>");
    expect(contentHtml("<h2>标题</h2><p>正文</p>")).toBe("<h2>标题</h2><p>正文</p>");
  });

  test("save=1 发布、save=0 存草稿；封面进 pgc_feed_covers", () => {
    const draft: ToutiaoDraft = { title: "一篇标题", content: "正文", cover: null, draft: false, dryRun: false };
    const publicForm = buildPublishForm(draft, "85164444330", { url: "https://p3/x.jpg", uri: "tos/x", width: 960, height: 540 }, 1000);
    expect(publicForm.save).toBe("1");
    expect(publicForm.entrance).toBe("main");
    expect(publicForm.title_id).toBe("1000_85164444330");
    expect(publicForm.draft_form_data).toBe(JSON.stringify({ coverType: 2 }));
    expect(JSON.parse(publicForm.pgc_feed_covers)[0].uri).toBe("tos/x");

    const draftForm = buildPublishForm({ ...draft, draft: true }, "85164444330", null, 1000);
    expect(draftForm.save).toBe("0");
    expect(draftForm.entrance).toBe("");
    expect(draftForm.draft_form_data).toBe(JSON.stringify({ coverType: 3 }));
    expect(draftForm.pgc_feed_covers).toBe("[]");
  });

  test("标题 2–30 字，封面只收 jpg / png / webp", () => {
    const base: ToutiaoDraft = { title: "一", content: "正文", cover: null, draft: false, dryRun: false };
    expect(() => checkDraft(base)).toThrow(PlatformError);
    expect(() => checkDraft({ ...base, title: "一".repeat(31) })).toThrow(PlatformError);
    expect(() => checkDraft({ ...base, title: "正常标题" })).not.toThrow();

    const dir = mkdtempSync(join(tmpdir(), "toutiao-cover-"));
    const gif = join(dir, "cover.gif");
    writeFileSync(gif, "GIF89a");
    expect(() => checkDraft({ ...base, title: "正常标题", cover: gif })).toThrow(/只支持/);
    const png = join(dir, "cover.png");
    writeFileSync(png, "png");
    expect(() => checkDraft({ ...base, title: "正常标题", cover: png })).not.toThrow();
  });
});

describe("今日头条：响应判定", () => {
  const response = (text: string, status = 200) => ({ status, text });

  test("20100 是列表接口的正常标记", () => {
    expect(classify(response(JSON.stringify({ code: 20100, data: { content: [] } })), "/list")).toBeTruthy();
  });

  test("登录失效 / 安全验证分别归类", () => {
    expect(() => classify(response(JSON.stringify({ code: 100004, message: "登录已过期" })), "/x")).toThrow(PlatformError);
    try {
      classify(response(JSON.stringify({ code: 2222, message: "可信浏览器校验" })), "/x");
    } catch (error) {
      expect((error as PlatformError).kind).toBe("riskVerification");
    }
    try {
      classify(response(JSON.stringify({ code: 100004, message: "登录已过期" })), "/x");
    } catch (error) {
      expect((error as PlatformError).kind).toBe("loginRequired");
    }
  });

  test("跳登录页的 HTML 也算登录失效", () => {
    try {
      classify(response("<html>登录</html>"), "/x");
    } catch (error) {
      expect((error as PlatformError).kind).toBe("loginRequired");
    }
  });
});
