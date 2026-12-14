/** amux 上传接口收的文件类型（别的回 415）：界面挑附件和主进程上传都按这一份，纯函数 */

export type AttachmentKind = "image" | "video";

const UPLOADS: Record<string, { kind: AttachmentKind; contentType: string }> = {
  jpg: { kind: "image", contentType: "image/jpeg" },
  jpeg: { kind: "image", contentType: "image/jpeg" },
  png: { kind: "image", contentType: "image/png" },
  mov: { kind: "video", contentType: "video/quicktime" },
  mp4: { kind: "video", contentType: "video/mp4" },
  m4v: { kind: "video", contentType: "video/x-m4v" },
};

/** 按扩展名（不分大小写）看 amux 收不收；不收返回 null */
export function uploadType(file: string): { kind: AttachmentKind; contentType: string } | null {
  const name = file.slice(file.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return Object.hasOwn(UPLOADS, ext) ? UPLOADS[ext] : null;
}
