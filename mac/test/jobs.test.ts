import { expect, test } from "bun:test";
import { JobBoard } from "../src/main/jobs";

test("后台任务：开始就有任务号、状态 running；做完 done 带结果，出错 failed 带原因；过期的查不到", async () => {
  let now = 1000;
  const board = new JobBoard(() => now, 60_000);
  let finish: (value: string) => void = () => {};
  const id = board.start("publish", () => new Promise<string>((resolve) => { finish = resolve; }));
  expect(board.get(id)).toMatchObject({ id, kind: "publish", state: "running" });
  finish("ok");
  await Promise.resolve(); await Promise.resolve();
  expect(board.get(id)).toMatchObject({ state: "done", result: "ok" });
  const bad = board.start("rewrite", async () => { throw new Error("bp 没回"); });
  await Promise.resolve(); await Promise.resolve();
  expect(board.get(bad)).toMatchObject({ state: "failed", error: "bp 没回" });
  now += 61_000;
  expect(board.get(id)).toBeNull();
});
