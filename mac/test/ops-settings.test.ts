import { describe, expect, test } from "bun:test";
import { applyForm, copyPlatforms, formOf } from "../src/renderer/src/ops/settings";
import { toOpsItem, toTopic } from "../src/renderer/src/ops/types";

const topic = toTopic({
  name: "quanzhanshuo", product: "全占说", template: "p-1", voice: "xuezhang", perDay: 4, positioning: "一口气讲清楚",
  accounts: [{ platform: "douyin", accountId: "douyin:a", nickname: "全占说" }],
  slots: { weekday: ["08:00", "12:00", "17:30"], weekend: ["10:30"] }, shortSlots: { weekday: ["08:00"], weekend: [] }, categories: ["国际局势", "真假之谜"],
  autoPublish: true, planAt: "18:00", explore: 1, minSamples: 4, productPath: "/code/x", diskMinGb: 50,
  minMinutes: 1, method: "儿童英语情景对话",
});
const accounts = [
  { platform: "douyin", accountId: "douyin:a", nickname: "全占说", status: "ok", statusLabel: "", selectable: true },
  { platform: "channels", accountId: "channels:b", nickname: "全占说视频号", status: "ok", statusLabel: "", selectable: true },
];

describe("选题设置", () => {
  test("表单原样回填", () => {
    const f = formOf(topic);
    expect(f.accounts).toEqual({ douyin: "douyin:a" });
    expect(f.weekday).toBe("08:00、12:00、17:30");
    expect(f.categories).toBe("国际局势、真假之谜");
    expect(f.perDay).toBe("4");
  });

  test("保存时换账号、带上昵称，没改的字段原样带回", () => {
    const f = { ...formOf(topic), accounts: { douyin: "", channels: "channels:b" }, weekday: "12:00, 20:00 21:45", perDay: "3" };
    const t = applyForm(topic, f, accounts);
    expect(t.accounts).toEqual([{ platform: "channels", accountId: "channels:b", nickname: "全占说视频号" }]);
    expect(t.slots.weekday).toEqual(["12:00", "20:00", "21:45"]);
    expect(t.perDay).toBe(3);
    expect(t.autoPublish).toBe(true);
    expect(t.productPath).toBe("/code/x");
    expect(t.diskMinGb).toBe(50);
    expect(t.minMinutes).toBe(1);
    expect(t.method).toBe("儿童英语情景对话");
    expect(t.shortSlots).toEqual({ weekday: ["08:00"], weekend: [] });
    expect(t.name).toBe("quanzhanshuo");
  });

  test("账号列表里暂时没有的号，保留原来的昵称", () => {
    const t = applyForm(topic, formOf(topic), []);
    expect(t.accounts).toEqual(topic.accounts);
  });
});

describe("一条要填哪些平台的文案", () => {
  const item = toOpsItem({ id: "d#1", copy: { douyin: { title: "a", desc: "" }, xiaohongshu: { title: "b", desc: "" } }, posts: {} });
  test("跟着选题现在的账号；新加的平台也给空的让你填", () => {
    const t = { ...topic, accounts: [...topic.accounts, { platform: "channels", accountId: "channels:b", nickname: "" }] };
    expect(copyPlatforms(item, t)).toEqual(["douyin", "channels"]);
  });
  test("已经在发或发过的平台一直显示", () => {
    const sent = toOpsItem({ ...item, posts: { xiaohongshu: { status: "posted" } } });
    expect(copyPlatforms(sent, topic)).toEqual(["douyin", "xiaohongshu"]);
  });
});
