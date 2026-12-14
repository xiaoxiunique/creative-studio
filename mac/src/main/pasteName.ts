/**
 * 粘贴图片的临时文件名。纯函数，bun 测试里可直接引入（clipboard.ts 用）。
 */
import { basename, extname } from "node:path";

const EXT: Record<string, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "video/mp4": ".mp4", "video/quicktime": ".mov" };

/** 粘贴进来的图片（截图、网页上复制的）存成临时文件用的名字：`paste-<时间>-<原名>`，没扩展名按类型补 */
export function pasteFileName(name: string, type: string): string {
  const base = basename(name || "image").replace(/[^\p{L}\p{N}._-]+/gu, "_") || "image";
  const ext = extname(base) ? "" : (EXT[type] ?? ".png");
  return `paste-${Date.now()}-${base}${ext}`;
}
