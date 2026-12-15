import { localDate } from "./board";

/** Public posts grouped by publication date, oldest first. A missing day isn't a zero. */
export function viewWeek(values: number[], today: Date) {
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + i);
    const value = values[values.length - 7 + i];
    return { date: localDate(date), value: Number.isFinite(value) && value >= 0 ? value : null };
  });
  const total = days.reduce((n, day) => n + (day.value ?? 0), 0);
  const max = Math.max(...days.map(day => day.value ?? 0));
  const peak = max > 0 ? days.findLastIndex(day => day.value === max) : null;
  return { days, total, max, peak };
}

/** The same zero-based axis for every account, with at most four intervals. */
export function viewAxis(max: number) {
  const rough = Math.max(1, max / 4);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.ceil(([1, 2, 2.5, 5].find(n => n * power >= rough) ?? 10) * power);
  const count = Math.max(1, Math.ceil(max / step));
  return { ceiling: count * step, ticks: Array.from({ length: count + 1 }, (_, i) => i * step) };
}

export function viewCount(n: number) {
  if (Math.abs(n) < 10000) return n.toLocaleString("zh-CN");
  const [divisor, unit] = Math.abs(n) >= 1e8 ? [1e8, "亿"] : [1e4, "万"];
  const scaled = Math.abs(n) / divisor;
  const precision = scaled >= 1000 ? 1 : scaled >= 100 ? 10 : 100;
  const rounded = Math.sign(n) * Math.round(Math.abs(n) / (divisor / precision)) / precision;
  return Math.abs(rounded) === 10000 && unit === "万" ? Math.sign(n) + "亿" : rounded + unit;
}

export function viewIndex(x: number, width: number) {
  if (width <= 0) return 0;
  return Math.min(6, Math.max(0, Math.floor(7 * x / width)));
}
