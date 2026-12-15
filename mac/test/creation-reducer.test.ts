import { describe, expect, mock, test } from "bun:test";
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { applyEvent, emptyState, projectsToReload, replaceRuns, sortedProjects, upsertPublication } from "../src/renderer/src/creation/reducer";
import {
  isActiveRun, parseEvent, toDetail, toPublishAccount, toVoice,
  type CreationProject, type CreationPublication, type CreationRun, type RunStatus,
} from "../src/renderer/src/creation/types";

// 照 iOSTests/CreationReducerTests.swift、CreationDecodingTests.swift 翻过来

const empty = emptyState;

function run(id: string, status: RunStatus, extra: Partial<CreationRun> = {}): CreationRun {
  return {
    id, kind: "feedback", text: "t", quotes: [], mergedFrom: [], status, ack: "",
    stage: null, progress: 0.1, etaSeconds: 60, changes: [], reply: "", version: null, durationDelta: null,
    error: null, retryable: false, startedAt: "2026-10-28T10:00:00.000Z", endedAt: null, ...extra,
  };
}

function p(name: string, updatedAt = "2026-10-28T10:00:00.000Z", r: CreationRun | null = null): CreationProject {
  return {
    name, tier: "demo", title: name, kind: "video", versions: 1, latest: null,
    finalVersion: null, run: r, lastMessage: null, updatedAt,
  };
}

const working = run("w", "working");

describe("reducer", () => {
  test("hello 之后有进行中一轮的项目排最前，其余按 updatedAt", () => {
    const s = applyEvent(empty, { type: "hello", projects: [p("a", "2026-11-04T01:00:00Z"), p("b", "2026-11-04T03:00:00Z"), p("c", "2026-11-04T02:00:00Z", working)] });
    expect(s.projects.map((x) => x.name)).toEqual(["c", "b", "a"]);
    expect(s.runsByProject.c?.map((r) => r.id)).toEqual(["w"]);
  });

  test("run 事件按 id 替换；结束后项目上的 run 清空", () => {
    let s = { ...empty, projects: [p("x")] };
    s = applyEvent(s, { type: "run", project: "x", run: run("r1", "starting") });
    s = applyEvent(s, { type: "run", project: "x", run: run("r1", "working") });
    expect(s.runsByProject.x?.map((r) => r.status)).toEqual(["working"]);
    expect(s.projects[0]?.run?.id).toBe("r1");
    expect(s.projects[0]?.lastMessage).toBe("t");

    s = applyEvent(s, { type: "run", project: "x", run: run("r1", "done") });
    expect(s.projects[0]?.run).toBeNull();
  });

  test("ack 只追加到 starting/acking 的那一轮", () => {
    let s = applyEvent(empty, { type: "run", project: "x", run: run("r1", "starting") });
    s = applyEvent(s, { type: "ack", project: "x", runId: "r1", delta: "好，" });
    s = applyEvent(s, { type: "ack", project: "x", runId: "r1", delta: "我会" });
    expect(s.runsByProject.x?.[0]?.ack).toBe("好，我会");
    expect(s.runsByProject.x?.[0]?.status).toBe("acking");

    s = applyEvent(s, { type: "run", project: "x", run: run("r1", "working", { ack: "好，我会提速" }) });
    const before = s;
    s = applyEvent(s, { type: "ack", project: "x", runId: "r1", delta: "晚到的" });
    expect(s.runsByProject.x?.[0]?.ack).toBe("好，我会提速");
    expect(s).toBe(before);

    const done = applyEvent(empty, { type: "run", project: "x", run: run("r2", "done", { ack: "完" }) });
    expect(applyEvent(done, { type: "ack", project: "x", runId: "r2", delta: "多" }).runsByProject.x?.[0]?.ack).toBe("完");
  });

  test("不改传入的 state", () => {
    const s = applyEvent(empty, { type: "run", project: "x", run: run("r1", "starting") });
    applyEvent(s, { type: "ack", project: "x", runId: "r1", delta: "好" });
    expect(s.runsByProject.x?.[0]?.ack).toBe("");
    expect(empty.runsByProject).toEqual({});
  });

  test("重连后的 hello 替换 ack，不追加", () => {
    let s = applyEvent(empty, { type: "run", project: "x", run: run("r1", "acking", { ack: "好，我" }) });
    s = applyEvent(s, { type: "hello", projects: [p("x", undefined, run("r1", "acking", { ack: "好，我会提速" }))] });
    expect(s.runsByProject.x?.[0]?.ack).toBe("好，我会提速");
    expect(s.runsByProject.x?.length).toBe(1);
    expect(s.projects.map((x) => x.name)).toEqual(["x"]);
  });

  test("被合并的一轮保留，新一轮追加在后", () => {
    let s = applyEvent(empty, { type: "run", project: "x", run: run("a", "working") });
    s = applyEvent(s, { type: "run", project: "x", run: run("a", "superseded") });
    s = applyEvent(s, { type: "run", project: "x", run: run("b", "starting", { mergedFrom: ["a"] }) });
    expect(s.runsByProject.x?.map((r) => r.id)).toEqual(["a", "b"]);
    expect(s.runsByProject.x?.[0]?.status).toBe("superseded");
  });

  test("sortedProjects：进行中的在前", () => {
    const sorted = sortedProjects([
      p("old", "2026-10-20T00:00:00.000Z"),
      p("new", "2026-10-28T00:00:00.000Z"),
      p("busy", "2026-10-01T00:00:00.000Z", run("r", "working")),
    ]);
    expect(sorted.map((x) => x.name)).toEqual(["busy", "new", "old"]);
  });

  test("REST 快照不会把已流式收到的 ack 变短", () => {
    let s = applyEvent(empty, { type: "run", project: "x", run: run("r1", "acking", { ack: "好，我会把节奏" }) });
    s = applyEvent(s, { type: "hello", projects: [p("x", undefined, run("r1", "acking", { ack: "好，我会" }))] });
    expect(s.runsByProject.x?.[0]?.ack).toBe("好，我会把节奏");
    s = replaceRuns(s, "x", [run("r1", "acking", { ack: "好" })]);
    expect(s.runsByProject.x?.[0]?.ack).toBe("好，我会把节奏");
  });

  test("hello 标出离线期间结束了一轮的项目", () => {
    let s = applyEvent(empty, { type: "run", project: "x", run: run("r1", "working") });
    s = applyEvent(s, { type: "run", project: "y", run: run("r2", "working") });
    s = applyEvent(s, { type: "run", project: "z", run: run("r3", "done") });
    const hello = [p("x"), p("y", undefined, run("r2", "working")), p("z")];
    expect(projectsToReload(hello, s)).toEqual(["x"]);
  });

  test("publication 事件不动 state；详情里按 id 替换或插到最前", () => {
    const pub = (id: string, status: CreationPublication["status"]): CreationPublication => ({
      id, version: "v001", platform: "xiaohongshu", accountId: "a", nickname: "n", status,
      title: "", desc: "", createdAt: "2026-10-28T10:00:00.000Z",
    });
    expect(applyEvent(empty, { type: "publication", project: "x", publication: pub("1", "drafting") })).toBe(empty);
    const detail = toDetail({ ...p("x"), publications: [pub("1", "drafting")] });
    expect(upsertPublication(detail, pub("1", "drafted")).publications.map((x) => x.status)).toEqual(["drafted"]);
    expect(upsertPublication(detail, pub("2", "drafting")).publications.map((x) => x.id)).toEqual(["2", "1"]);
  });
});

describe("解码", () => {
  const runJSON = {
    id: "r1", kind: "feedback", text: "改快一点",
    quotes: [
      { kind: "segment", version: "v011", label: "02_hook · v011", segment: "02_hook", t0: 3.0, t1: 8.1, file: "segments/02_hook.mjs" },
      { kind: "frame", version: "v011", label: "成片 7.2s", at: 7.2, imagePath: "/up/a.jpg" },
    ],
    mergedFrom: [], status: "working", ack: "好，我会提速", stage: "调整节奏", progress: 0.35, etaSeconds: 60,
    changes: [], reply: "", version: null, durationDelta: null, error: null, retryable: false,
    startedAt: "2026-10-28T10:00:00.000Z", endedAt: null,
  };

  test("RunStatus 的进行中判断", () => {
    expect((["starting", "acking", "working", "interrupting"] as RunStatus[]).every(isActiveRun)).toBe(true);
    expect((["done", "replied", "superseded", "failed", "interrupted"] as RunStatus[]).some(isActiveRun)).toBe(false);
  });

  test("事件按 type 分辨，不认识的和缺字段的给 null", () => {
    expect(parseEvent({ type: "hello", projects: [] })).toEqual({ type: "hello", projects: [] });
    const ev = parseEvent({ type: "run", project: "x", run: runJSON });
    expect(ev?.type).toBe("run");
    if (ev?.type !== "run") throw new Error("not run");
    expect(ev.project).toBe("x");
    expect(ev.run.id).toBe("r1");
    expect(ev.run.quotes[1]?.at).toBe(7.2);
    expect(parseEvent({ type: "ack", project: "x", runId: "r1", delta: "好" })).toEqual({ type: "ack", project: "x", runId: "r1", delta: "好" });
    expect(parseEvent({ type: "publication", project: "x", publication: { id: "1" } })?.type).toBe("publication");
    expect(parseEvent({ type: "foo" })).toBeNull();
    expect(parseEvent({ type: "ack", project: "x" })).toBeNull();
    expect(parseEvent({ type: "hello" })).toBeNull();
    expect(parseEvent("nope")).toBeNull();
    expect(parseEvent(null)).toBeNull();
  });

  test("项目详情：项目字段平铺在顶层，缺的给缺省", () => {
    const d = toDetail({
      ...p("x"), kind: "image", finalVersion: "v002", brief: "# 测试",
      versionList: [{ version: "v002", created: "c", note: "n", duration: 7.0, outputs: [], images: ["builds/v002/a.png"],
        docs: ["builds/v002/publish_xhs.md"], segments: [{ id: "01", t0: 3.0, dur: 4.0, change: "new", file: "builds/v002/segments/01.mp4" }], final: true }],
    });
    expect(d.kind).toBe("image");
    expect(d.finalVersion).toBe("v002");
    expect(d.brief).toBe("# 测试");
    expect(d.versionList[0]?.segments[0]?.t0).toBe(3.0);
    expect(d.versionList[0]?.final).toBe(true);
    expect(d.publications).toEqual([]);
    expect(d.opsDay).toBeNull();

    const bare = toDetail(p("y"));
    expect([bare.brief, bare.versionList, bare.publications, bare.opsDay]).toEqual(["", [], [], null]);
  });

  test("发布账号的 platform 缺省是小红书", () => {
    const base = { accountId: "a", nickname: "全占", status: "ok", statusLabel: "正常", selectable: true };
    expect(toPublishAccount(base).platform).toBe("xiaohongshu");
    expect(toPublishAccount({ ...base, platform: "channels" }).platform).toBe("channels");
  });

  test("配音的 summary 缺省为空串", () => {
    expect(toVoice({ id: "xiaoxiao", title: "晓晓（女）" })).toEqual({ id: "xiaoxiao", title: "晓晓（女）", summary: "" });
  });
});

describe("client 的地址", () => {
  // api.ts 一引入就读 window.shizhen，这里换成桩，再动态引入 client
  const calls: unknown[][] = [];
  let reply: unknown = { ok: true, status: 200, data: {} };
  mock.module("../src/renderer/src/api", () => ({
    invoke: async (...args: unknown[]) => { calls.push(args); return reply; },
    bridge: { on: () => () => {} },
    useNow: () => Date.now(),
  }));
  const load = () => import("../src/renderer/src/creation/client");

  test('项目标签保存到对应项目，使用服务端清理后的标签，支持清空', async () => {
    const { setProjectTags } = await load();
    const tags = [' 日常 ', '日常', ''];
    reply = { ok: true, status: 200, data: { tags: ['日常'] } };
    expect(await setProjectTags('a/b', tags)).toEqual(['日常']);
    expect(calls.at(-1)).toEqual(['amux:request', 'POST', '/api/creation/projects/a%2Fb/tags', { tags }]);
    reply = { ok: true, status: 200, data: { tags: [] } };
    expect(await setProjectTags('a/b', [])).toEqual([]);
    expect(calls.at(-1)?.at(-1)).toEqual({ tags: [] });
  });

  test("媒体地址：每段编码，令牌放 query", async () => {
    const { mediaUrl, uploadUrl, eventsUrl } = await load();
    const cfg = { httpBase: "http://h:8787", wsBase: "ws://h:8787", token: "t" };
    expect(mediaUrl(cfg, "x", "builds/v002/out.mp4")).toBe("http://h:8787/api/creation/media/x/builds/v002/out.mp4?token=t");
    const noToken = { ...cfg, token: "" };
    expect(mediaUrl(noToken, "x", "a b.png")).toBe("http://h:8787/api/creation/media/x/a%20b.png");
    expect(mediaUrl(noToken, "项 目", "a/#b?.png")).toBe("http://h:8787/api/creation/media/%E9%A1%B9%20%E7%9B%AE/a/%23b%3F.png");
    expect(uploadUrl(cfg, "a b.mp4")).toBe("http://h:8787/api/creation/uploads/a%20b.mp4?token=t");
    expect(eventsUrl(cfg)).toBe("ws://h:8787/api/creation/ws?token=t");
    expect(eventsUrl({ ...cfg, wsBase: "wss://h", token: "" })).toBe("wss://h/api/creation/ws");
  });

  test("请求走 amux:request；失败抛 AmuxError", async () => {
    const { messages, send, AmuxError } = await load();
    reply = { ok: true, status: 200, data: { runs: [{ id: "r1" }] } };
    expect((await messages("a/b")).map((r) => r.id)).toEqual(["r1"]);
    expect(calls.at(-1)).toEqual(["amux:request", "GET", "/api/creation/projects/a%2Fb/messages", undefined]);

    reply = { ok: true, status: 200, data: { runId: "r2", interrupted: "r1" } };
    expect(await send("x", "改快", [])).toEqual({ runId: "r2", interrupted: "r1" });
    expect(calls.at(-1)).toEqual(["amux:request", "POST", "/api/creation/projects/x/messages", { text: "改快", quotes: [] }]);

    reply = { ok: false, status: 0, data: null, error: "连不上 amux" };
    const err = await messages("x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AmuxError);
    expect(err).toMatchObject({ status: 0, message: "连不上 amux" });
  });
});

describe('创作项目列表和版本条', () => {
  test('恢复标签筛选；标签消失回到全部，无标签时隐藏筛选栏', async () => {
    const { ProjectList, useProjectList } = await import('../src/renderer/src/creation/ProjectList');
    const { useReview } = await import('../src/renderer/src/ops/useReview');
    const render = (projects: CreationProject[]) => renderToStaticMarkup(createElement(function List() {
      const review = useReview(false, projects, null);
      return createElement(ProjectList, {
        list: useProjectList(projects, review.pending), review,
        selected: null, collapsed: false, config: null, connection: 'live', error: null,
        onNew() {}, onSelect() {}, onRetry() {},
      });
    }));
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true, value: { getItem: (key: string) => key === 'creation.tab' ? '日常' : null },
    });
    try {
      const filtered = render([{ ...p('作品甲'), tags: ['日常', '出行'] }, p('作品乙')]);
      expect(filtered).toContain('aria-label="按项目标签筛选"');
      expect(filtered).toMatch(/aria-pressed="true"[^>]*>日常/);
      expect(filtered).toContain('其他');
      expect(filtered).toContain('作品甲');
      expect(filtered).not.toContain('作品乙');
      const fallback = render([{ ...p('作品乙'), tags: ['出行'] }]);
      expect(fallback).toMatch(/aria-pressed="true"[^>]*>全部/);
      expect(fallback).toContain('作品乙');
      const plain = render([{ ...p('作品乙'), tags: [] }]);
      expect(plain).not.toContain('按项目标签筛选');
      expect(plain).toContain('作品乙');
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original);
      else Reflect.deleteProperty(globalThis, 'localStorage');
    }
  });

  test('缺版时保留真实编号并提示，不伪造可点击的旧版；无封面的旧版仍可对比', async () => {
    const { Stage } = await import('../src/renderer/src/creation/Stage');
    const render = (...ids: string[]) => {
      const versions = ids.map(version => ({
        version, created: '', note: '', outputs: ['out.mp4'], images: [], docs: [], segments: [], final: false,
      }));
      return renderToStaticMarkup(createElement(Stage, {
        project: p('作品'), versions, current: versions[0], runs: [], loaded: true,
        media: path => path, onSelectVersion() {}, onSelectOutput() {}, onNotice() {}, quotes: [], onQuote() {},
      }));
    };
    const single = render('v002');
    expect(single).toContain('第 1 版暂不可用');
    expect(single).toContain('第 2 版');
    expect(single.match(/aria-pressed=/g)).toHaveLength(1);
    expect(single).not.toContain('对比');
    const skipped = render('v003', 'v001');
    expect(skipped).toContain('第 2 版暂不可用');
    expect(skipped).toContain('和第 1 版对比');
    const complete = render('v002', 'v001');
    expect(complete).not.toContain('暂不可用');
    expect(complete.match(/aria-pressed=/g)).toHaveLength(2);
    expect(complete).toContain('和上一版对比');
    expect(render('v005', 'v002')).toContain('有 3 个版本暂不可用');
    expect(render('v001')).not.toContain('暂不可用');
    expect(render('preview')).not.toContain('暂不可用');
  });
});

test("自动重试的实时事件不替换项目列表的最后一句", () => {
  const project = { ...p("x"), lastMessage: "保留海浪声" };
  const next = applyEvent({ ...empty, projects: [project] }, {
    type: "run", project: "x", run: run("a", "working", { systemNotice: "已自动重试", text: "内部重试指令" }),
  });
  expect(next.projects[0].lastMessage).toBe("保留海浪声");
  expect(next.projects[0].run?.id).toBe("a");
});
