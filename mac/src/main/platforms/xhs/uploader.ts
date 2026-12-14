import { open, readFile, stat } from "node:fs/promises";
import { log } from "../../log";
import { PlatformError, request, sleep } from "../common";
import type { UploadPermit } from "./api";

/// 小红书素材上传（对照 Swift XhsUploader）：上传本身不签名，只带 X-Cos-Security-Token。
const ROS_HOST = "https://ros-upload.xiaohongshu.com";
const CHUNK = 5 * 1024 * 1024;

/** 上传一张图片，返回发布要用的 file_id（就是许可里的 fileId）。失败重试 3 次 */
export async function uploadImage(file: string, permit: UploadPermit): Promise<string> {
  const body = await readFile(file);
  let lastError: unknown = PlatformError.failed("图片上传失败");
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await request(`https://${permit.uploadAddr}/${permit.fileId}`, {
        method: "PUT", body,
        headers: { "X-Cos-Security-Token": permit.token, "Content-Type": "image/jpeg" },
        timeoutMs: 120_000,
      });
      if (!response.ok) throw PlatformError.failed(`图片上传失败（HTTP ${response.status}）`);
      return permit.fileId;
    } catch (error) {
      lastError = error;
      log.error("XhsUpload", `图片上传第 ${attempt} 次失败：${(error as Error).message}`);
      if (attempt < 3) await sleep(attempt * 2000);
    }
  }
  throw lastError;
}

/** 分片上传视频，返回发布要用的视频 file_id（上传许可里的 spectrum/…） */
export async function uploadVideo(file: string, permit: UploadPermit): Promise<string> {
  const url = `${ROS_HOST}/${permit.fileId}`;
  const token = { "X-Cos-Security-Token": permit.token };
  const start = await checked(await request(`${url}?uploads`, { method: "POST", headers: token }), "初始化");
  const uploadId = xmlValue("UploadId", await start.text());
  if (!uploadId) throw PlatformError.failed("视频上传初始化失败");

  const size = (await stat(file)).size;
  if (size === 0) throw PlatformError.failed("视频文件为空");
  const handle = await open(file, "r");
  const parts: Array<[number, string]> = [];
  let firstVideoId: string | null = null;
  try {
    for (let offset = 0, part = 1; offset < size; offset += CHUNK, part++) {
      const length = Math.min(CHUNK, size - offset);
      const chunk = Buffer.alloc(length);
      await handle.read(chunk, 0, length, offset);
      const response = await checked(await request(`${url}?partNumber=${part}&uploadId=${uploadId}`, {
        method: "PUT", body: chunk, headers: token, timeoutMs: 120_000,
      }), `分片 ${part}`);
      if (part === 1) firstVideoId = response.headers.get("x-ros-video-id");
      const etag = response.headers.get("etag");
      if (!etag) throw PlatformError.failed(`视频分片 ${part} 上传失败（没有 ETag）`);
      parts.push([part, etag]);
    }
  } finally {
    await handle.close();
  }
  let xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><CompleteMultipartUpload>';
  for (const [number, etag] of parts) {
    xml += `<Part><PartNumber>${number}</PartNumber><ETag>${etag.replaceAll('"', "&quot;")}</ETag></Part>`;
  }
  xml += "</CompleteMultipartUpload>";
  const completed = await checked(await request(`${url}?uploadId=${uploadId}`, {
    method: "POST", body: xml, headers: { ...token, "Content-Type": "application/xml" },
  }), "提交");
  // x-ros-video-id 只用来查转码；发布认的是许可里的 file_id，没有视频 id 说明没合成成功
  if (!completed.headers.get("x-ros-video-id") && !firstVideoId) throw PlatformError.failed("视频上传完成但没有返回视频 id");
  return permit.fileId;
}

async function checked(response: Response, step: string): Promise<Response> {
  if (response.ok) return response;
  const text = (await response.text()).slice(0, 200);
  log.error("XhsUpload", `${step} HTTP ${response.status}：${text}`);
  throw PlatformError.failed(`视频上传失败（${step}，HTTP ${response.status}）`);
}

export function xmlValue(tag: string, xml: string): string | null {
  const match = xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
  return match ? match[1] : null;
}
