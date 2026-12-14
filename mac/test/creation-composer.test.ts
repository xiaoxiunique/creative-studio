import { describe, expect, test } from "bun:test";
import { attachmentKind, canSend, carriesFiles, escapeCloses, shouldSend } from "../src/renderer/src/creation/composing";

describe("创作输入框", () => {
  test("组字时回车不发，Shift+回车换行", () => {
    expect(shouldSend({ key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 })).toBe(true);
    expect(shouldSend({ key: "Enter", shiftKey: false, isComposing: true, keyCode: 13 })).toBe(false);
    expect(shouldSend({ key: "Enter", shiftKey: false, isComposing: false, keyCode: 229 })).toBe(false);
    expect(shouldSend({ key: "Enter", shiftKey: true, isComposing: false, keyCode: 13 })).toBe(false);
    expect(shouldSend({ key: "a", shiftKey: false, isComposing: false, keyCode: 65 })).toBe(false);
  });

  // 只收 amux 上传接口认的类型（jpeg / png / mov / mp4 / m4v），别的它回 415
  test("只收图片和视频", () => {
    expect(attachmentKind("/x/a.MOV")).toBe("video");
    expect(attachmentKind("/x/a.heic")).toBeNull();
    expect(attachmentKind("/x/a.pdf")).toBeNull();
    expect(attachmentKind("/x/a.mp4")).toBe("video");
    expect(attachmentKind("/x/a.m4v")).toBe("video");
    expect(attachmentKind("/x/a.JPG")).toBe("image");
    expect(attachmentKind("/x/a.jpeg")).toBe("image");
    expect(attachmentKind("/x/a.png")).toBe("image");
    expect(attachmentKind("/x/png")).toBeNull();
    expect(attachmentKind("/x.mp4/a")).toBeNull();
  });

  // 照 CreationAttachmentTests 的 testUploadingBlocksSend / testAttachmentAloneCanBeSent、CreationChatTests 的 testEmptyDraftDoesNotSend
  test("没传完不能发，只有附件也能发，空的不发", () => {
    expect(canSend("改一下", [{ path: null }], false)).toBe(false);
    expect(canSend("改一下", [{ path: "/v/.cr/uploads/1.jpg" }], false)).toBe(true);
    expect(canSend("", [{ path: "/v/.cr/uploads/1.jpg" }], false)).toBe(true);
    expect(canSend("  \n ", [], false)).toBe(false);
    expect(canSend("改一下", [], true)).toBe(false);
  });

  // 照 CreationComposer.swift 的 canSend：只带了引用（片段、此刻）也能发
  test("只有引用也能发", () => {
    expect(canSend("", [], false, 1)).toBe(true);
    expect(canSend("", [], false, 0)).toBe(false);
    expect(canSend("", [{ path: null }], false, 1)).toBe(false);
  });

  // 拖进窗口的是文件才接（拖文字、链接不管），没人接的文件拖放也要拦下，免得主窗口跳到那个文件
  test("拖的是不是文件", () => {
    expect(carriesFiles(["Files"])).toBe(true);
    expect(carriesFiles(["text/uri-list", "Files"])).toBe(true);
    expect(carriesFiles(["text/plain"])).toBe(false);
    expect(carriesFiles([])).toBe(false);
  });
});

test("Esc 只在创作模式可见时关弹层（隐藏时按 Esc 不丢新项目里写的东西）", () => {
  const esc = { key: "Escape", isComposing: false };
  expect(escapeCloses(esc, true)).toBe(true);
  expect(escapeCloses(esc, false)).toBe(false);
  expect(escapeCloses({ key: "Escape", isComposing: true }, true)).toBe(false);
  expect(escapeCloses({ key: "Enter", isComposing: false }, true)).toBe(false);
  expect(escapeCloses(esc, true, true)).toBe(false);
});
