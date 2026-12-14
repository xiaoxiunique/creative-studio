import { expect, test } from "bun:test";
import { formatMemory, summarizeUsage } from "../src/shared/usage";

const metrics = [
  { pid: 1, type: "Browser", cpu: 3.5, memoryKB: 200 * 1024 },
  { pid: 2, type: "GPU", cpu: 10, memoryKB: 100 * 1024 },
  { pid: 3, type: "Tab", cpu: 20, memoryKB: 300 * 1024 },
  { pid: 4, type: "Tab", cpu: 1, memoryKB: 150 * 1024 },
  { pid: 5, type: "Utility", cpu: 0, memoryKB: 50 * 1024 },
];
const pages = [
  { pid: 3, url: "https://www.goofish.com/im?id=1" },
  { pid: 4, url: "https://channels.weixin.qq.com/platform/" },
  { pid: 4, url: "https://channels.weixin.qq.com/platform/post" },
];

test("合计所有进程的 CPU 和内存，数进程和网页", () => {
  const usage = summarizeUsage(metrics, pages);
  expect(usage.cpu).toBe(34.5);
  expect(usage.memoryMB).toBe(800);
  expect(usage.processes).toBe(5);
  expect(usage.pages).toBe(3);
});

test("按内存从大到小列出：网页进程用网站名，同一进程的几个网页合成一行，其它用进程类型", () => {
  const top = summarizeUsage(metrics, pages).top;
  expect(top[0]).toEqual({ label: "www.goofish.com", cpu: 20, memoryMB: 300 });
  expect(top[1]).toEqual({ label: "主进程", cpu: 3.5, memoryMB: 200 });
  expect(top[2]).toEqual({ label: "channels.weixin.qq.com ×2", cpu: 1, memoryMB: 150 });
  expect(top.map((row) => row.label)).toContain("GPU");
});

test("本地页面（薯薯自己的界面）显示成「薯薯界面」", () => {
  const top = summarizeUsage([{ pid: 9, type: "Tab", cpu: 1, memoryKB: 1024 }], [{ pid: 9, url: "file:///Applications/x.app/index.html" }]).top;
  expect(top[0].label).toBe("薯薯界面");
});

test("内存显示：不到 1 GB 用 MB 取整，以上用 GB 保留一位", () => {
  expect(formatMemory(812.4)).toBe("812 MB");
  expect(formatMemory(1536)).toBe("1.5 GB");
});
