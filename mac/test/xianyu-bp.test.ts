import { afterEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBpSystem, defaultXianyuReplyConfig } from "../src/shared/xianyu-reply";
import { XianyuBpEngine, askBpOnce, listBpModels, testXianyuBp } from "../src/main/platforms/xianyu/bp";

const FAKE = [process.execPath, join(import.meta.dir, "fixtures", "fake-bp.ts")];
const config = (value: Partial<ReturnType<typeof defaultXianyuReplyConfig>["bp"]> = {}) => ({
  ...defaultXianyuReplyConfig().bp, enabled: true, ...value,
});
const SYSTEM = buildBpSystem({ ...defaultXianyuReplyConfig().bp, items: { "1": { title: "搬小书", profile: "卖搬小书，199 永久", specs: [] } } }, "1");
const memory = () => {
  const map = new Map<string, string>();
  return { get: (key: string) => map.get(key) ?? null, set: (key: string, value: string) => void map.set(key, value), map };
};

const engines: XianyuBpEngine[] = [];
const engine = (store = memory(), extra: Partial<ConstructorParameters<typeof XianyuBpEngine>[0]> = {}) => {
  const value = new XianyuBpEngine({ command: FAKE, dataDir: mkdtempSync(join(tmpdir(), "xybp-")), store, ...extra });
  engines.push(value);
  return value;
};
afterEach(() => {
  for (const value of engines.splice(0)) value.closeAll();
});

test("起 bp --rpc：不给工具、带客服资料和模型，拿回回复", async () => {
  const answer = await engine().ask("acc", "买家A", "看参数", config({ model: "go3/deepseek-v4.1-flash" }), SYSTEM);
  expect(answer.ok).toBe(true);
  const seen = JSON.parse((answer as { text: string }).text) as { args: string[]; model: string; prompt: boolean; rules: boolean };
  expect(seen.args).toEqual(expect.arrayContaining(["--rpc", "--no-tools", "--system-file", "--model", "--cwd"]));
  expect(seen.model).toBe("go3/deepseek-v4.1-flash");
  expect(seen.prompt).toBe(true);
  expect(seen.rules).toBe(true);
});

test("同一个买家接着聊用同一个 bp 会话，不同买家各一个", async () => {
  const e = engine();
  expect(await e.ask("acc", "买家A", "第几轮", config(), SYSTEM)).toMatchObject({ ok: true, text: expect.stringContaining("第1轮") });
  expect(await e.ask("acc", "买家A", "第几轮", config(), SYSTEM)).toMatchObject({ ok: true, text: expect.stringContaining("第2轮") });
  expect(await e.ask("acc", "买家B", "第几轮", config(), SYSTEM)).toMatchObject({ ok: true, text: expect.stringContaining("第1轮") });
});

test("薯薯重启后用 --resume 接上这个买家原来的会话", async () => {
  const store = memory();
  const first = await engine(store).ask("acc", "买家A", "第几轮", config(), SYSTEM) as { text: string };
  const session = first.text.split("会话")[1];
  const again = await engine(store).ask("acc", "买家A", "第几轮", config(), SYSTEM) as { text: string };
  expect(again.text).toContain(`会话${session}`);
});

test("bp 觉得不用回（[不回复]）就返回空", async () => {
  expect(await engine().ask("acc", "买家A", "好的", config(), SYSTEM)).toEqual({ ok: true, text: null });
});

test("bp 说资料里没有（[问卖家]）：不回买家，标出来要卖家自己回", async () => {
  expect(await engine().ask("acc", "买家A", "这个不知道", config(), SYSTEM)).toEqual({ ok: true, text: null, askSeller: true });
});

test("bp 吐出工具调用（DSML）不当回复：返回失败，绝不会发给买家；一次性问也一样", async () => {
  const answer = await engine().ask("acc", "买家A", "乱调工具", config(), SYSTEM);
  expect(answer.ok).toBe(false);
  expect((answer as { error: string }).error).toContain("工具调用");
  const once = await askBpOnce(config(), SYSTEM, "乱调工具", FAKE, true);
  expect(once.ok).toBe(false);
});

test("bp 报错、超时都返回失败，不会卡住", async () => {
  expect(await engine().ask("acc", "买家A", "出错", config(), SYSTEM)).toEqual({ ok: false, error: "模型报错了" });
  const slow = await engine().ask("acc", "买家A", "慢", config({ timeoutMs: 300 }), SYSTEM);
  expect(slow).toEqual({ ok: false, error: "bp 超时（0.3 秒没答完）" });
});

test("bp 不在本机时说清楚", async () => {
  const e = engine(memory(), { command: ["/no/such/bp"] });
  expect(await e.ask("acc", "买家A", "在吗", config(), SYSTEM)).toMatchObject({ ok: false, error: expect.stringContaining("bp") });
});

test("测试按钮：一次性问一句", async () => {
  expect(await testXianyuBp(config(), SYSTEM, FAKE)).toEqual({ ok: true, text: "回:你好，在吗？" });
});

test("列出 bp 的模型", async () => {
  expect(await listBpModels(FAKE)).toEqual(["go3/deepseek-v4.1-flash", "公司/claude-opus-5-5"]);
});
