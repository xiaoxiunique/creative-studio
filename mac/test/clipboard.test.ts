import { describe, expect, test } from "bun:test";
import { pasteFileName } from "../src/main/pasteName";

describe("pasteFileName", () => {
  test("粘贴的图片存成临时文件的名字：保留扩展名，去掉路径和怪字符，没有扩展名按类型补", () => {
    expect(pasteFileName("image.png", "image/png")).toMatch(/^paste-\d+-image\.png$/);
    expect(pasteFileName("../../x.jpg", "image/jpeg")).toMatch(/^paste-\d+-x\.jpg$/);
    expect(pasteFileName("", "image/png")).toMatch(/^paste-\d+-image\.png$/);
    expect(pasteFileName("截图", "image/jpeg")).toMatch(/^paste-\d+-截图\.jpg$/);
  });
});
