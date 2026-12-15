import { correspondingTime } from "./changes";
import { versionNumber } from "./rules";
import type { CreationVersion } from "./types";

/** 版本列表按新到旧排列。引用有后续版本时看改后效果，编号断档就和最新版比。
 * 正在审最新版时仍用上一版作参照，避免两边放同一条片。 */
export function comparisonPair(versions: CreationVersion[], source: CreationVersion) {
  const latest = versions[0];
  if (!latest || versions.length < 2) return null;
  if (source.version === latest.version) return { left: versions[1], right: source };
  const n = versionNumber(source.version);
  const next = n == null ? undefined : versions.find(v => versionNumber(v.version) === n + 1);
  return { left: source, right: next ?? latest };
}

export function comparisonPoint(source: CreationVersion, at: number, target: CreationVersion, duration: number) {
  const mapped = source.version === target.version ? at : correspondingTime(at, source.segments, target.segments);
  return Number.isFinite(mapped) ? Math.min(duration, Math.max(0, mapped)) : 0;
}

/** 引用刚打开、播放器尚未读取到时长时，保留尚待执行的定位。 */
export function pauseForComparison(player: HTMLVideoElement | null, pending = 0) {
  player?.pause();
  return player && player.readyState >= 1 ? player.currentTime : pending;
}
