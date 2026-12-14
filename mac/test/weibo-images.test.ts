import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkImagesDraft, IMAGES_MAX, uploadedPid } from "../src/main/platforms/weibo/publishVideo";

const dir = mkdtempSync(join(tmpdir(), "weibo-img-"));
const img = (name: string) => { const p = join(dir, name); writeFileSync(p, "x"); return p; };
const draft = (images: string[], text = "小红书注销前先备份") => ({ text, images, isPrivate: true, dryRun: false });

test("images: one to nine existing pictures with some text", () => {
  expect(() => checkImagesDraft(draft([img("a.png"), img("b.jpg")]))).not.toThrow();
  expect(IMAGES_MAX).toBe(9);
  expect(() => checkImagesDraft(draft([]))).toThrow("至少一张");
  expect(() => checkImagesDraft(draft(Array.from({ length: 10 }, (_, i) => img(`${i}.png`))))).toThrow("最多 9 张");
  expect(() => checkImagesDraft(draft([join(dir, "missing.png")]))).toThrow("找不到图片");
  expect(() => checkImagesDraft(draft([img("clip.mp4")]))).toThrow("不是图片");
  expect(() => checkImagesDraft(draft([img("c.png")], "  "))).toThrow("正文不能为空");
});

test("an upload counts once picupload says ret true and gives a pid", () => {
  expect(uploadedPid({ ret: true, pic: { rotated: false, pid: "0082AECDgy1ijvq6a9xnej30u0140aec" } })).toBe("0082AECDgy1ijvq6a9xnej30u0140aec");
  expect(uploadedPid({ ret: false, msg: "too big" })).toBeNull();
  expect(uploadedPid({})).toBeNull();
});
