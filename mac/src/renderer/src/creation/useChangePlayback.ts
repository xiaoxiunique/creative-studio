import { useEffect, useMemo, useState, type RefObject } from "react";
import { changedSegments, changePosition } from "./changes";
import type { CreationVersion } from "./types";

/** 只在视频播放期间检查边界。暂停后允许拖动、逐帧和引用未改动的任意时刻。 */
export function useChangePlayback(player: RefObject<HTMLVideoElement | null>, version?: CreationVersion, src?: string) {
  const changes = useMemo(() => changedSegments(version?.segments ?? []), [version]);
  const [source, setSource] = useState<string>();
  const enabled = !!src && source === src && changes.length > 0;
  useEffect(() => { setSource(undefined); }, [src]);
  useEffect(() => {
    const v = player.current;
    if (!v || !enabled) return;
    let frame = 0;
    const stop = () => cancelAnimationFrame(frame);
    const check = () => {
      stop();
      if (v.paused || v.ended) return;
      if (!v.seeking && v.readyState >= HTMLMediaElement.HAVE_METADATA) {
        const at = v.currentTime;
        const next = changePosition(changes, at, v.duration);
        if (next == null) {
          v.pause();
          return;
        }
        if (next !== at) v.currentTime = next;
      }
      frame = requestAnimationFrame(check);
    };
    // 最后一段结束后再点播放，回到第一处改动。
    const play = () => {
      if (v.duration && changePosition(changes, v.currentTime, v.duration) == null) v.currentTime = changes[0].t0;
      check();
    };
    v.addEventListener("play", play);
    v.addEventListener("pause", stop);
    check();
    return () => {
      stop();
      v.removeEventListener("play", play);
      v.removeEventListener("pause", stop);
    };
  }, [enabled, player, changes]);
  const toggle = (on: boolean) => {
    setSource(on ? src : undefined);
    const v = player.current;
    if (v && on && changes.length) {
      v.currentTime = changes[0].t0;
      void v.play().catch(() => {});
    }
  };
  return { changes, enabled, toggle };
}
