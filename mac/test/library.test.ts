import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { inspectLibrary } from "../src/main/library";
import { agentGroups, canApply, canSelect, suggestedAgent, tools } from "../src/renderer/src/workbench/library";
import type { AgentCheck, LibraryConfig } from "../src/shared/library";

test("选择目录只预览，不改现有文件", async () => {
  const root = mkdtempSync(join(tmpdir(), "first-run-"));
  try {
    expect((await inspectLibrary(root)).kind).toBe("empty");
    writeFileSync(join(root, ".DS_Store"), "");
    expect((await inspectLibrary(root)).kind).toBe("empty");
    writeFileSync(join(root, "AGENTS.md"), "我的制作规则");
    expect((await inspectLibrary(root)).kind).toBe("occupied");
    mkdirSync(join(root, "projects"));
    expect((await inspectLibrary(root)).kind).toBe("existing");
    expect(readdirSync(root).sort()).toEqual([".DS_Store", "AGENTS.md", "projects"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const agents: AgentCheck[] = [
  { id: "claude", status: "signedOut" }, { id: "codex", status: "ready" },
  { id: "bp", status: "configured" }, { id: "agy", status: "missing" },
];
const config: LibraryConfig = { root: "/old", agent: "bp", ffmpeg: true };

test("优先推荐能用的制作工具，重新检测不替用户换选择", () => {
  expect(suggestedAgent(agents, null)).toBe("codex");
  expect(suggestedAgent(agents, "bp")).toBe("bp");
  expect(suggestedAgent(agents.slice(3), null)).toBeNull();
  expect(canSelect({ id: "agy", status: "unknown" })).toBe(true);
});

test("只保存有效的变更，非空普通目录不能初始化", () => {
  const folder = { root: "/old", kind: "existing" } as const;
  expect(canApply(config, folder, "bp", agents)).toBe(false);
  expect(canApply(config, folder, "codex", agents)).toBe(true);
  expect(canApply(config, { ...folder, root: "/new", kind: "empty" }, "bp", agents)).toBe(true);
  expect(canApply(config, { ...folder, root: "/new", kind: "occupied" }, "codex", agents)).toBe(false);
  expect(canApply(config, folder, "agy", agents)).toBe(false);
  expect(canApply(config, folder, "claude", agents)).toBe(false);
});

test("引导与设置只给常用工具提供安装说明，其他工具仅在已安装时显示", () => {
  const missing = agents.map(a => ({ ...a, status: "missing" as const }));
  const { primary, others } = agentGroups(missing);
  expect(primary.map(a => a.id)).toEqual(["claude", "codex"]);
  expect(others).toEqual([]);
  expect(primary.map(a => new URL(tools[a.id].url!).hostname)).toEqual(["code.claude.com", "developers.openai.com"]);
  expect(tools.bp.url).toBeUndefined();
  expect(tools.agy.url).toBeUndefined();
  expect(agentGroups(agents).others.map(a => a.id)).toEqual(["bp"]);
  expect(agentGroups([{ id: "agy", status: "signedOut" }]).others).toHaveLength(1);
  expect(suggestedAgent(agents.slice(2), null)).toBeNull();
  expect(suggestedAgent(agents, "agy")).toBe("codex");
});
