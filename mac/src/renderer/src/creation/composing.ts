/**
 * 创作输入框的纯规则：回车发送、收哪些附件、什么时候能发（照 CreationComposer.swift 的 ComposerModel）。
 * 不碰 DOM 和 React，bun 测试里可直接引入。
 */
import { uploadType, type AttachmentKind } from "@shared/uploads";

/** 回车且不按 Shift、不在组字（输入法选词时 `isComposing` 为真或 keyCode 是 229）才发 */
export function shouldSend(e: { key: string; shiftKey: boolean; isComposing: boolean; keyCode: number }): boolean {
  return e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229;
}

/**
 * 弹层（新建项目、选账号）的 Esc：监听挂在 window 上，创作模式隐藏时也收得到，
 * 所以只在创作可见（`active`）、不在组字、不在提交中才关
 */
export function escapeCloses(e: { key: string; isComposing: boolean }, active: boolean, busy = false): boolean {
  return e.key === "Escape" && active && !e.isComposing && !busy;
}

export type { AttachmentKind } from "@shared/uploads";

/** amux 上传接口只认 jpeg / png / mov / mp4 / m4v（别的回 415），别的类型不收 */
export function attachmentKind(file: string): AttachmentKind | null {
  return uploadType(file)?.kind ?? null;
}

/** 有字、有附件或有引用，附件都传完、不在发送中才能发；`path` 为 null 是还在传 */
export function canSend(text: string, attachments: { path: string | null }[], sending: boolean, quotes = 0): boolean {
  if (sending || attachments.some((a) => a.path == null)) return false;
  return text.trim() !== "" || attachments.length > 0 || quotes > 0;
}

/** 拖进来的是文件（`DataTransfer.types` 里有 "Files"）；拖文字、链接不算 */
export function carriesFiles(types: readonly string[]): boolean {
  return types.includes("Files");
}
