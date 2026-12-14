import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CronJob, CronSchedule } from "@shared/cron";
import {
  ROUTINES, backfillView, bxsView, countReplyCandidates, localDay, pocketView, scriptOf, stepStates,
  type RoutineContent, type RoutineDetail, type RoutineId,
} from "@shared/routines";
import { cronInvoke } from "./cron";

/// 运营的「日常任务」主题：从 CronBox 拿每一步的计划和运行记录，从各项目自己的文件读队列、已发、数据。
/// 全部只读，不触发任何发布、写稿、回复。纯逻辑在 shared/routines.ts。

const STATE = join(homedir(), ".local/state");
const BXS_REPLIES = join(homedir(), "projects/devs/opensource/video/operations/bxs-wx/replies");
const CREATION = join(process.env.SHIZHEN_CONFIG_DIR || join(homedir(), ".config/shizhen"), "creation");

async function readJson(path: string, problems: string[]): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    problems.push(`读不了 ${path.replace(homedir(), "~")}：${(error as NodeJS.ErrnoException).code === "ENOENT" ? "文件不在" : "格式不对"}`);
    return null;
  }
}

async function readText(path: string, problems: string[]): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    problems.push(`读不了 ${path.replace(homedir(), "~")}`);
    return "";
  }
}

/** 最近 14 天的微博回复候选文件（replies/YYYY-MM-DD.md） */
async function replyFiles(now: Date): Promise<{ day: string; candidates: number }[]> {
  const days = Array.from({ length: 14 }, (_, i) => localDay(now.getTime() - i * 86_400_000));
  const files = await Promise.all(days.map(async (day) => {
    const text = await readFile(join(BXS_REPLIES, `${day}.md`), "utf8").catch(() => null);
    return text === null ? null : { day, candidates: countReplyCandidates(text) };
  }));
  return files.filter((file): file is { day: string; candidates: number } => file !== null);
}

/** 拾帧服务端创作项目的发布记录（~/.config/shizhen/creation/*.json）；1 分钟内复用 */
let creationCache: { at: number; projects: { name: string; publications: unknown }[] } | null = null;
async function creationProjects(problems: string[]): Promise<{ name: string; publications: unknown }[]> {
  if (creationCache && Date.now() - creationCache.at < 60_000) return creationCache.projects;
  let names: string[];
  try {
    names = (await readdir(CREATION)).filter((name) => name.endsWith(".json"));
  } catch {
    problems.push("读不了拾帧服务端的创作项目（~/.config/shizhen/creation）");
    return [];
  }
  const projects = await Promise.all(names.map(async (file): Promise<{ name: string; publications: unknown } | null> => {
    try {
      const data = JSON.parse(await readFile(join(CREATION, file), "utf8")) as { publications?: unknown };
      return { name: file.replace(/\.json$/, ""), publications: data.publications ?? [] };
    } catch {
      return null;
    }
  }));
  const list = projects.filter((project): project is { name: string; publications: unknown } => project !== null);
  creationCache = { at: Date.now(), projects: list };
  return list;
}

async function content(id: RoutineId, now: Date, problems: string[]): Promise<RoutineContent> {
  if (id === "pocket-wx") {
    const [queue, stats] = await Promise.all([
      readJson(join(STATE, "pocket-wx/queue.json"), problems),
      readText(join(STATE, "pocket-wx/stats.jsonl"), problems),
    ]);
    return pocketView(queue, stats, now);
  }
  if (id === "bxs-wx") {
    const [queue, replies, files] = await Promise.all([
      readJson(join(STATE, "bxs-wx/queue.json"), problems),
      readJson(join(STATE, "bxs-wx/weibo-replies.json"), problems),
      replyFiles(now),
    ]);
    return bxsView(queue, replies, files, now);
  }
  return backfillView(await creationProjects(problems), now);
}

export async function routineDetail(id: RoutineId): Promise<RoutineDetail> {
  const def = ROUTINES.find((routine) => routine.id === id);
  if (!def) throw new Error(`没有这个日常任务：${id}`);
  const now = new Date();
  const problems: string[] = [];
  let schedules: CronSchedule[] = [];
  let jobs: CronJob[] = [];
  try {
    schedules = await cronInvoke("list_schedules") as CronSchedule[];
    const mine = schedules.filter((schedule) => def.steps.some((step) => scriptOf(schedule).endsWith(step.script)));
    const scripts = [...new Map(mine.map((schedule) => [scriptOf(schedule), schedule])).values()];
    const lists = await Promise.all(scripts.map((schedule) => cronInvoke("list_jobs_for_script", {
      scriptPath: scriptOf(schedule).slice(schedule.base_dir.length + 1), baseDir: schedule.base_dir, limit: 60,
    }) as Promise<CronJob[]>));
    jobs = lists.flat();
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  const { steps, runs, attention } = stepStates(def, schedules, jobs, now);
  const view = await content(id, now, problems);
  return { id, name: def.name, task: def.task, steps, runs, problems, ...view, attention: [...attention, ...view.attention] };
}

/** 选题下拉要的：每个主题的名字和「需要你处理」的条数 */
export async function routineList(): Promise<{ id: RoutineId; name: string; task: string; attention: number }[]> {
  return await Promise.all(ROUTINES.map(async (def) => {
    const detail = await routineDetail(def.id).catch(() => null);
    return { id: def.id, name: def.name, task: def.task, attention: detail?.attention.length ?? 0 };
  }));
}
