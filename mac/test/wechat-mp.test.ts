import { describe, expect, test } from "bun:test";
import * as mp from "../src/main/platforms/wechat_mp/client";

const publishPage = {
  total_count: 4,
  publish_list: [
    {
      publish_type: 101,
      publish_info: JSON.stringify({
        type: 9,
        sent_info: { time: 1727533418 },
        appmsg_info: [{
          appmsgid: 2247483689, itemidx: 1, title: "YYDS", content_url: "https://mp.weixin.qq.com/s/aeSupR3AonPkp10sQY7mGA",
          read_num: 12, like_num: 3, share_num: 2, is_deleted: false,
          pic_cdn_url_16_9: "https://mmbiz.qpic.cn/a.jpeg",
        }],
        appmsgex: [{ aid: "2247483689_1", title: "YYDS", digest: "分享 9 个学习神器", cover: "https://mmbiz.qpic.cn/c.jpeg", create_time: 1727533416 }],
      }),
    },
    {
      publish_type: 101,
      publish_info: JSON.stringify({
        type: 9,
        sent_info: { time: 1727023337 },
        appmsg_info: [{ appmsgid: 2247483680, itemidx: 1, title: "已删", content_url: "https://mp.weixin.qq.com/s/x", is_deleted: true }],
        appmsgex: [{}],
      }),
    },
  ],
};

describe("微信公众号", () => {
  test("后台地址里的 token；登录页没有", () => {
    expect(mp.tokenOf("https://mp.weixin.qq.com/cgi-bin/home?t=home/index&lang=zh_CN&token=550200403")).toBe("550200403");
    expect(mp.tokenOf("https://mp.weixin.qq.com/")).toBeNull();
    expect(mp.tokenOf("https://open.weixin.qq.com/connect/qrconnect?token=1")).toBeNull();
  });

  test("user_tag 的 user_info + total_user_num：数字 id、昵称、微信号、关注用户", () => {
    const profile = mp.profileFromUserData({
      user_info: JSON.stringify({ nick_name: "全占的独立开发作品", fake_id: 3921769024, alias: "solodevs", user_name: "solodevs" }),
      total_user_num: "28",
    }, "https://wx.qlogo.cn/head.jpg");
    expect(profile).toMatchObject({
      uid: "3921769024", nickname: "全占的独立开发作品", handle: "solodevs", avatarUrl: "https://wx.qlogo.cn/head.jpg",
      metrics: { followers: 28 },
    });
  });

  test("发表记录：每篇文章一条，阅读 / 点赞 / 分享，删掉的不要", () => {
    const page = mp.postsFrom(publishPage, 0, 10);
    expect(page.posts).toHaveLength(1);
    expect(page.posts[0]).toMatchObject({
      id: "2247483689_1", title: "YYDS", text: "分享 9 个学习神器", url: "https://mp.weixin.qq.com/s/aeSupR3AonPkp10sQY7mGA",
      coverUrl: "https://mmbiz.qpic.cn/a.jpeg", publishedAt: 1727533418000,
      metrics: { views: 12, likes: 3, shares: 2 },
    });
    expect(page.nextCursor).toBeNull();
    expect(mp.postsFrom({ ...publishPage, total_count: 30 }, 0, 10).nextCursor).toBe("10");
    // 不带 list_ex 的列表里 appmsgex 是空的，摘要和封面在 appmsg_info 里
    const plain = mp.postsFrom({ total_count: 1, publish_list: [{ publish_info: JSON.stringify({
      sent_info: { time: 1 }, appmsg_info: [{ appmsgid: 1, itemidx: 1, title: "t", digest: "摘要", cover: "https://mmbiz.qpic.cn/c2.jpeg" }], appmsgex: [],
    }) }] }, 0, 10);
    expect(plain.posts[0]).toMatchObject({ text: "摘要", coverUrl: "https://mmbiz.qpic.cn/c2.jpeg" });
  });

  test("封面裁成 2.35:1 和 1:1，都取中间", () => {
    const [wide, square] = mp.coverCrops(1080, 1440);
    expect(wide.ratio).toBe("2.35_1");
    expect(wide.x1).toBe(0);
    expect(wide.x2).toBe(1);
    expect(wide.y2 - wide.y1).toBeCloseTo(1080 / 2.35 / 1440, 5);
    expect((wide.y1 + wide.y2) / 2).toBeCloseTo(0.5, 5);
    expect(square).toMatchObject({ ratio: "1_1", x1: 0, x2: 1, y1: 0.125, y2: 0.875 });
    const [tall] = mp.coverCrops(4000, 1000);
    expect(tall.y1).toBe(0);
    expect(tall.y2).toBe(1);
    expect(tall.x2 - tall.x1).toBeCloseTo(2350 / 4000, 5);
  });

  test("草稿表单：标题、正文、摘要、作者、封面；纯文本按空行分段", () => {
    const form = mp.buildDraftForm(
      { title: " 标题 ", content: "第一段\n\n第二段 <b>", author: "全占", digest: null },
      {
        fileId: "100000044", original: "https://mmbiz.qpic.cn/o.png",
        crops: [{ ratio: "2.35_1", url: "https://mmbiz.qpic.cn/w.jpg", fileId: 45, x1: 0, y1: 0.3, x2: 1, y2: 0.7 },
          { ratio: "1_1", url: "https://mmbiz.qpic.cn/s.jpg", fileId: 46, x1: 0, y1: 0.125, x2: 1, y2: 0.875 }],
      },
    );
    expect(form.title0).toBe("标题");
    expect(form.content0).toBe("<p>第一段</p>\n<p>第二段 &lt;b&gt;</p>");
    expect(form.author0).toBe("全占");
    expect(form.auto_gen_digest0).toBe("1");
    expect(form.fileid0).toBe("100000044");
    expect(form.cdn_url0).toBe("https://mmbiz.qpic.cn/w.jpg");
    expect(form.cdn_235_1_url0).toBe("https://mmbiz.qpic.cn/w.jpg");
    expect(form.cdn_1_1_url0).toBe("https://mmbiz.qpic.cn/s.jpg");
    expect(form.cdn_url_back0).toBe("https://mmbiz.qpic.cn/o.png");
    expect(JSON.parse(form.crop_list0).crop_list.map((c: any) => c.file_id)).toEqual([45, 46]);
    expect(form.count).toBe("1");
    expect(form.need_open_comment0).toBe("1");
    const plain = mp.buildDraftForm({ title: "t", content: "<p>已有 HTML</p>", author: null, digest: "摘要" }, null);
    expect(plain.content0).toBe("<p>已有 HTML</p>");
    expect(plain.digest0).toBe("摘要");
    expect(plain.auto_gen_digest0).toBe("0");
    expect(plain.cdn_url0).toBe("");
  });

  test("正文里的本机图片：找出来，换成上传后的地址", () => {
    const html = '<p>a</p><img src="/tmp/x/1.png" style="w"><img src="https://mmbiz.qpic.cn/a.jpg"><img alt="b" src="file:///tmp/x/2.jpg"><img src="/tmp/x/1.png">';
    expect(mp.localImages(html)).toEqual(["/tmp/x/1.png", "/tmp/x/2.jpg"]);
    const out = mp.withImageUrls(html, { "/tmp/x/1.png": "https://mmbiz.qpic.cn/1.png", "/tmp/x/2.jpg": "https://mmbiz.qpic.cn/2.jpg" });
    expect(out).toBe('<p>a</p><img src="https://mmbiz.qpic.cn/1.png" style="w"><img src="https://mmbiz.qpic.cn/a.jpg"><img alt="b" src="https://mmbiz.qpic.cn/2.jpg"><img src="https://mmbiz.qpic.cn/1.png">');
  });

  test("校验：正文里的本机图片要存在、格式对", () => {
    const base = { title: "标题", content: "", author: null, digest: null, cover: null, publish: false, notify: true, dryRun: false };
    expect(() => mp.checkDraft({ ...base, content: '<img src="/nope/1.png">' })).toThrow("/nope/1.png");
    expect(() => mp.checkDraft({ ...base, content: `<img src="${import.meta.path}">` })).toThrow("jpg");
  });

  test("校验：标题 1–64 字；发表要封面；摘要 120 字内", () => {
    const base = { title: "标题", content: "正文", author: null, digest: null, cover: null, publish: false, notify: true, dryRun: false };
    expect(() => mp.checkDraft(base)).not.toThrow();
    expect(() => mp.checkDraft({ ...base, title: "" })).toThrow("标题");
    expect(() => mp.checkDraft({ ...base, title: "字".repeat(65) })).toThrow("64");
    expect(() => mp.checkDraft({ ...base, content: " " })).toThrow("正文");
    expect(() => mp.checkDraft({ ...base, publish: true })).toThrow("封面");
    expect(() => mp.checkDraft({ ...base, digest: "字".repeat(121) })).toThrow("120");
    expect(() => mp.checkDraft({ ...base, cover: "/tmp/x.txt" })).toThrow("封面");
  });
});
