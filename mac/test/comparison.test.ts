import { expect, test } from "bun:test";
import { comparisonPair, comparisonPoint, pauseForComparison } from "../src/renderer/src/creation/comparison";
import { frameQuote, quoteTarget } from "../src/renderer/src/creation/rules";
import type { CreationVersion } from "../src/renderer/src/creation/types";

function version(version: string, t0 = 4, dur = 4, id = "s2"): CreationVersion {
  return { version, created: "", note: "", outputs: [version + ".mp4"], images: [], docs: [], final: false,
    segments: [{ id, change: "changed", t0, dur }] };
}

const [v1, v2, v3, v4] = ["v001", "v002", "v003", "v004"].map(id => version(id));
const versions = [v4, v3, v2, v1];

test("点击第 2 版 6.4 秒引用后，对比第 2、3 版，元数据未到也记住引用时间", () => {
  const target = quoteTarget(frameQuote("v002", "v002.mp4", 6.4), versions)!;
  const source = versions.find(v => v.version === target.version)!;
  const pair = comparisonPair(versions, source)!;
  expect(pair).toEqual({ left: v2, right: v3 });
  const at = pauseForComparison(null, target.at);
  expect(comparisonPoint(source, at, pair.left, 16)).toBe(6.4);
  expect(comparisonPoint(source, at, pair.right, 16)).toBe(6.4);
});

test("待我处理或引用后继续播放，打开时暂停并用实际位置，含手动拖回零秒", () => {
  let paused = false;
  const player = { readyState: 1, currentTime: 7.25, pause() { paused = true; } } as HTMLVideoElement;
  expect(pauseForComparison(player, 6.4)).toBe(7.25);
  expect(paused).toBe(true);
  player.currentTime = 0;
  expect(pauseForComparison(player, 6.4)).toBe(0);
  expect(comparisonPair(versions, v4)).toEqual({ left: v3, right: v4 });
  expect(comparisonPair([v4, v2, v1], v2)).toEqual({ left: v2, right: v4 });
  expect(comparisonPair([v1], v1)).toBeNull();
});

test("按同一段的相对位置双向对齐，未标改动的段也能对齐", () => {
  const longer = version("v003", 7, 8);
  longer.segments[0].change = "same";
  expect(comparisonPoint(v2, 6.4, longer, 20)).toBeCloseTo(11.8);
  expect(comparisonPoint(longer, 11.8, v2, 16)).toBeCloseTo(6.4);
  expect(comparisonPoint(v2, 4, longer, 20)).toBe(7);
  expect(comparisonPoint(v2, 8, longer, 20)).toBe(8);
});

test("对不上、时间码无效时停在同一秒，短片不越过片尾", () => {
  for (const other of [version("v003", 1, 3, "other"), version("v003", 5, 0), version("v003", NaN)]) {
    expect(comparisonPoint(v2, 6.4, other, 16)).toBe(6.4);
    expect(comparisonPoint(v2, 6.4, other, 5)).toBe(5);
  }
  expect(comparisonPoint(v2, 6.4, version("v003", 7, 8), 10)).toBe(10);
});
