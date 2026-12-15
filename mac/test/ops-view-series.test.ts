import { describe, expect, test } from "bun:test";
import { viewAxis, viewCount, viewIndex, viewWeek } from "../src/renderer/src/ops/viewSeries";

const today = new Date(2026, 11, 15, 18, 0);

describe("运营概览按公开作品的发布日期比较播放量", () => {
  test("同一刻度保留两个账号峰值和总量的真实差距", () => {
    const channels = viewWeek([10035, 22231, 17189, 35069, 24645, 9780, 15709], today);
    const douyin = viewWeek([8666, 19199, 14845, 30286, 21284, 8446, 13566], today);
    const axis = viewAxis(Math.max(channels.max, douyin.max));
    expect(axis.ticks).toEqual([0, 10000, 20000, 30000, 40000]);
    expect(axis.ceiling).toBe(40000);
    expect(channels.peak).toBe(3);
    expect(channels.total).toBe(134658);
    expect(douyin.total).toBe(116292);
    expect(channels.days[4]).toEqual({ date: "2026-12-13", value: 24645 });
    expect(douyin.days[4]).toEqual({ date: "2026-12-13", value: 21284 });
  });

  test("闰日、跨年和不满七天的旧数据靠右对齐，缺失日不补 0", () => {
    const short = viewWeek([0, 12], new Date(2024, 2, 1));
    expect(short.days.slice(-3)).toEqual([
      { date: "2024-02-28", value: null },
      { date: "2024-02-29", value: 0 },
      { date: "2024-03-01", value: 12 },
    ]);
    const extra = viewWeek([999, 1, 2, 3, 4, 5, 6, 7], new Date(2026, 0, 2));
    expect(extra.days[0]).toEqual({ date: "2025-12-27", value: 1 });
    expect(extra.total).toBe(28);
  });

  test("空数据与零播放分开处理，并列峰值显示最近一天", () => {
    expect(viewWeek([], today).days.every(d => d.value == null)).toBe(true);
    const zero = viewWeek(Array(7).fill(0), today);
    expect(zero.peak).toBeNull();
    expect(zero.days.every(d => d.value === 0)).toBe(true);
    expect(viewWeek([3, 9, 1, 9, 0], today).peak).toBe(5);
    expect(viewWeek([NaN, -1, Infinity], today).total).toBe(0);
  });

  test("缩放后的刻度从零起，不溢出、无小数、可区分", () => {
    for (const max of [0, 1, 2, 5, 11, 61, 173, 8042, 25504, 99999, 1250001, 1234567890]) {
      const { ticks, ceiling } = viewAxis(max);
      expect(ticks[0]).toBe(0);
      expect(ticks.at(-1)).toBe(ceiling);
      expect(ticks.length).toBeLessThanOrEqual(5);
      expect(ticks.every(Number.isInteger)).toBe(true);
      expect(new Set(ticks.map(viewCount)).size).toBe(ticks.length);
      expect(ceiling).toBeGreaterThanOrEqual(Math.max(1, max));
    }
    expect(viewCount(35069)).toBe("3.51万");
    expect(viewCount(134658)).toBe("13.47万");
    expect(viewCount(54325678)).toBe("5433万");
    expect(viewCount(99999999)).toBe("1亿");
    expect(viewCount(-134658)).toBe("-13.47万");
    expect(viewCount(100000000)).toBe("1亿");
    expect(viewCount(0)).toBe("0");
  });

  test("鼠标在不同宽度的图上能选到同一天，边缘不越界", () => {
    for (const w of [287, 423, 530]) {
      for (let day = 0; day <= 6; day++) expect(viewIndex((day + 0.5) * w / 7, w)).toBe(day);
      expect(viewIndex(-1, w)).toBe(0);
      expect(viewIndex(w, w)).toBe(6);
    }
    expect(viewIndex(0, 0)).toBe(0);
  });
});
