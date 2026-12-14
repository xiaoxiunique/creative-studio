/**
 * 成片某一刻的一帧，给「引用此刻」当截图（照 FrameGrab.swift：长边不超过 1080，JPEG 质量 0.7）。
 * 另开一个不显示的 video 按 CORS 取片子（主进程给 amux 的创作媒体补了 CORS 头），画到画布上再读出来。
 * 取不到（读不出像素、解码失败、超时）给 null：引用照样发，只是不带截图，AI 按时间自己去看。
 */
const LONGEST_SIDE = 1080;
const TIMEOUT_MS = 10_000;

export async function grabFrame(src: string, at: number): Promise<string | null> {
  const video = document.createElement("video");
  video.crossOrigin = "anonymous";
  video.muted = true;
  video.preload = "auto";
  const once = (event: "loadeddata" | "seeked") =>
    new Promise<void>((resolve, reject) => {
      video.addEventListener(event, () => resolve(), { once: true });
      video.addEventListener("error", () => reject(new Error("视频读不出来")), { once: true });
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("超时")), TIMEOUT_MS); });
  try {
    const loaded = once("loadeddata");
    video.src = src;
    await Promise.race([loaded, timeout]);
    const seeked = once("seeked");
    video.currentTime = at;
    await Promise.race([seeked, timeout]);
    const scale = Math.min(1, LONGEST_SIDE / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.7);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    video.removeAttribute("src");
    video.load();
  }
}
