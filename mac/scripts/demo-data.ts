import { cpSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// 样例里的 12 月 15 日是「今天」。按日历移位，避免跨夏令时把凌晨的作品算到前一天。
const anchor = Date.parse("2026-12-15");

export function copyDemo(source: string, dir: string, now = new Date()) {
  cpSync(source, dir, { recursive: true });
  const offset = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - anchor;
  const shift = (date: string) => new Date(Date.parse(date) + offset).toISOString().slice(0, 10);
  const day = /\d{4}-\d{2}-\d{2}/g;
  for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    if (!name.endsWith(".json")) continue;
    const path = join(dir, name);
    // 包括排期的 map 键、id、各平台发布时间、制作轮次和版本时间。
    const json = readFileSync(path, "utf8").replace(day, shift)
      .replace(/(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\+08:00/g, (_, local) => new Date(local).toISOString());
    writeFileSync(path, json);
    const target = name.replace(day, shift);
    if (target !== name) renameSync(path, join(dir, target));
  }
}
