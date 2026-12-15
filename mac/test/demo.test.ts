import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { copyDemo } from "../scripts/demo-data";
import { localDate } from "../src/renderer/src/ops/board";
import { reviewIndex } from "../src/renderer/src/ops/review";
import { toOpsItem, toTopic } from "../src/renderer/src/ops/types";

test("演示样例按启动当天平移，跨月仍有三类待办、前后周排期和近七天数据", () => {
  const source = resolve(import.meta.dir, "../../demo");
  const dir = mkdtempSync(join(tmpdir(), "shizhen-fixture-"));
  try {
    const schedule = "ops/island.json";
    const original = readFileSync(join(source, schedule), "utf8");
    copyDemo(source, dir, new Date(2032, 1, 29, 1, 30));
    const read = (name: string) => readFileSync(join(dir, name), "utf8");
    const { items } = JSON.parse(read(schedule));
    const plan = toTopic(Bun.TOML.parse(read("operations/island/plan.toml")));
    const review = reviewIndex([{ plan, items: Object.values(items).map(toOpsItem) }]);
    expect(review.pending.map(w => w.action)).toEqual(["confirm", "retry", "redo"]);
    expect(items["2032-02-29#1"]).toMatchObject({
      id: "2032-02-29#1", postAt: "2032-02-29T19:30", status: "review", project: "coastal-rail",
    });
    expect(items["2032-02-21#1"].status).toBe("posted");
    expect(items["2032-03-06#1"].status).toBe("planned");
    const latest = JSON.parse(read("projects/demo/coastal-rail/builds/v003/manifest.json"));
    expect(latest.created).toStartWith("2032-02-29");
    expect(latest.segments.map((s: { change: string }) => s.change)).toEqual(["same", "changed", "same", "changed"]);
    for (const { platform } of plan.accounts) {
      const posts = JSON.parse(read(`operations/island/metrics/2032-02-29-${platform}.json`));
      expect(localDate(new Date(posts[0].publishedAt))).toBe("2032-02-29");
      expect(posts.some((p: { publishedAt: string }) => localDate(new Date(p.publishedAt)) === "2032-02-23")).toBe(true);
    }
    writeFileSync(join(dir, schedule), "{}");
    expect(readFileSync(join(source, schedule), "utf8")).toBe(original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
