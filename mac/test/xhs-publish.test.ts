import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkDraft, noteIdOf, postTimeText, publishButtonPoint, type XhsDraft } from "../src/main/platforms/xhs/publish";

const dir = mkdtempSync(join(tmpdir(), "xhs-publish-"));
const file = (name: string, bytes = "x") => { const path = join(dir, name); writeFileSync(path, bytes); return path; };
const video = file("v.mp4");
const draft = (patch: Partial<XhsDraft> = {}): XhsDraft => ({
  title: "标题", desc: "", images: [], video, cover: null, isPrivate: false, postTime: null, dryRun: false, ...patch,
});

describe("小红书网页发布", () => {
  test("本地校验：标题 1–20 字、正文 ≤1000、要么视频要么 1–18 张图、文件要在、定时要晚于现在", () => {
    expect(() => checkDraft(draft())).not.toThrow();
    expect(() => checkDraft(draft({ title: "  " }))).toThrow("标题不能为空");
    expect(() => checkDraft(draft({ title: "字".repeat(21) }))).toThrow("标题不能超过 20 个字");
    expect(() => checkDraft(draft({ desc: "字".repeat(1001) }))).toThrow("正文不能超过 1000 个字");
    expect(() => checkDraft(draft({ video: null }))).toThrow("需要 images");
    expect(() => checkDraft(draft({ video: null, images: Array(19).fill(file("a.png")) }))).toThrow("图片最多 18 张");
    expect(() => checkDraft(draft({ cover: join(dir, "missing.png") }))).toThrow("找不到文件");
    expect(() => checkDraft(draft({ video: file("empty.mp4", "") }))).toThrow("文件是空的");
    expect(() => checkDraft(draft({ postTime: 1_000 }), 2_000)).toThrow("要晚于现在");
  });

  test("定时发布按北京时间写成「YYYY-MM-DD HH:mm」", () => {
    expect(postTimeText(Date.parse("2026-11-01T20:05:00+08:00"))).toBe("2026-11-01 20:05");
    expect(postTimeText(Date.parse("2026-12-31T16:30:00Z"))).toBe("2027-01-01 00:30");
  });

  test("「发布」在按钮条中线右边 72 px（120 宽、间距 24）", () => {
    expect(publishButtonPoint({ x: 280.5, y: 656, width: 680, height: 90 })).toEqual({ x: 692.5, y: 701 });
  });

  test("笔记 id 取 data.id 或 data.note_id", () => {
    expect(noteIdOf({ success: true, data: { id: "n1" } })).toBe("n1");
    expect(noteIdOf({ data: { note_id: "n2" } })).toBe("n2");
    expect(noteIdOf({ success: false })).toBeNull();
    expect(noteIdOf(null)).toBeNull();
  });
});
