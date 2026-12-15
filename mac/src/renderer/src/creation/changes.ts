import type { CreationSegment } from "./types";

/** 片段可能不按时间排列。没有有效时间码、未标改动的段不参与跳播。 */
export function changedSegments(segments: CreationSegment[]) {
  return segments.filter(s => (s.change === "new" || s.change === "changed")
    && s.t0 >= 0 && s.dur > 0 && Number.isFinite(s.t0 + s.dur)).sort((a, b) => a.t0 - b.t0);
}

/** 保留成片原有的时间轴，引用、逐帧和版本对比仍指向原视频的对应时刻。 */
export function changePosition(changes: CreationSegment[], time: number, duration: number) {
  const next = changes.find(s => s.t0 < duration && time < s.t0 + s.dur);
  if (!next) return null;
  return Math.max(time, next.t0);
}
