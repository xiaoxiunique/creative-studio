import { useEffect, useRef, type RefObject } from 'react';

/** 量相邻视频帧的媒体时间差。跳转和掉帧会拉大间隔，只取最小值。 */
export function useFrameRate(videoRef: RefObject<HTMLVideoElement | null>, src?: string) {
  const fps = useRef<number | null>(null);
  useEffect(() => {
    fps.current = null;
    const video = videoRef.current;
    if (!video || !("requestVideoFrameCallback" in video)) return;
    let lastTime: number | null = null;
    let minGap = Infinity;
    let handle = 0;
    const onFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
      if (!video.paused && lastTime != null && meta.mediaTime > lastTime) {
        minGap = Math.min(minGap, meta.mediaTime - lastTime);
        if (minGap > 1 / 241) fps.current = Math.round(1 / minGap);
      }
      lastTime = meta.mediaTime;
      handle = video.requestVideoFrameCallback(onFrame);
    };
    handle = video.requestVideoFrameCallback(onFrame);
    return () => video.cancelVideoFrameCallback(handle);
  }, [src, videoRef]);

  return fps;
}
