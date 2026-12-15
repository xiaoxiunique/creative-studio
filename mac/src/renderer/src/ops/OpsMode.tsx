import { Check, ChevronDown, Plus } from 'lucide-react';
import { Empty } from '../components';
import { Skeleton } from '@/components/ui/skeleton';
/** 运营模式：顶上是选题切换（一个选题 = 每个平台一个账号，切账号就是切选题）、自动发布、设置；
 * 下面四个 tab：概览（账号数据、今天、接下来）、排期、已发、和运营聊。点任意一条弹出详情。
 * 照 2026-11-12 和用户一起定的 HTML 原型 v5 做 */
import { useEffect, useState } from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { platformLabel } from "../creation/rules";
import * as client from "./client";
import { needsYou, postedItems } from "./board";
import { ItemDialog } from "./ItemDialog";
import { NewTopic } from "./NewTopic";
import { OpsChat } from "./OpsChat";
import { Overview } from "./Overview";
import { PlatformBadge, useMedia } from "./parts";
import { Published } from "./Published";
import { TopicSettings } from "./TopicSettings";
import type { Topic, TopicDetail } from "./types";
import { useOps } from "./useOps";
import { WeekCalendar } from "./WeekCalendar";
import { RoutineView } from "./RoutineView";
import { Assistant, AssistantButton, useAssistantOpen } from "./Assistant";
import type { RoutineId } from "@shared/routines";
import { invoke } from "../api";

/** 选题下拉里的「日常任务」：名字和待处理条数，1 分钟刷新 */
type RoutineItem = { id: RoutineId; name: string; task: string; attention: number };
function useRoutines(active: boolean): RoutineItem[] {
  const [list, setList] = useState<RoutineItem[]>([]);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const load = () => void invoke<RoutineItem[]>("routine:list").then((value) => { if (alive) setList(value); }).catch(() => {});
    load();
    const timer = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(timer); };
  }, [active]);
  return list;
}
const taskLabel = (task: string) => task.replace('（在 Peek 里预览）', '').replace('（你点了才发）', '');
const ROUTINE_KEY = "ops.routine";

type View = "overview" | "schedule" | "published" | "chat";

const TAB = "flex-none px-[12px] text-sm";
const COUNT = "ml-[4px] rounded-full px-[6px] text-caption font-semibold leading-[18px]";

export function OpsMode({ active }: { active: boolean }) {
  const ops = useOps(active);
  const routines = useRoutines(active);
  // 选中的日常任务主题；null 是在看视频选题
  const [routine, setRoutineState] = useState<RoutineId | null>(() => localStorage.getItem(ROUTINE_KEY) as RoutineId | null);
  const setRoutine = (id: RoutineId | null) => {
    setRoutineState(id);
    if (id) localStorage.setItem(ROUTINE_KEY, id);
    else localStorage.removeItem(ROUTINE_KEY);
  };
  const [view, setView] = useState<View>("overview");
  const [open, setOpen] = useState<string | null>(null);
  const [redo, setRedo] = useState(false);
  const [creating, setCreating] = useState(false);
  const [settings, setSettings] = useState(false);
  const detail = ops.detail;
  const topic = detail?.plan;
  const openItem = detail?.items.find((i) => i.id === open) ?? null;
  const openMedia = useMedia(openItem ? [openItem] : []);
  const [assistant, setAssistant] = useAssistantOpen();
  const assistantButton = <AssistantButton open={assistant} onToggle={() => setAssistant(!assistant)} />;

  return (
    // 右边是运营助手面板；窗口窄时它盖在内容上
    <div className="@container relative flex h-full min-h-0 bg-background text-foreground">
    <div className="flex min-w-0 flex-1 flex-col">
      {ops.error && ops.detail && (
        <div className="flex gap-4 items-start border-b bg-fill-destructive px-6 py-2 text-destructive">
          <details className="flex-1 min-w-0 wrap-anywhere">
            <summary>运营数据加载失败 · 详情</summary>{ops.error}
          </details>
          <Button variant="outline" size="xs" onClick={ops.refresh}>重试</Button>
        </div>
      )}
      {routine && topic && detail ? (
        <>
          <header className="flex shrink-0 items-center gap-4 px-6 pb-2 pt-4 [-webkit-app-region:drag] *:[-webkit-app-region:no-drag]">
            <TopicSwitcher topics={ops.topics} current={topic} detail={detail} routines={routines} routine={routine}
              onSelect={(n) => { setRoutine(null); ops.select(n); setOpen(null); }} onRoutine={setRoutine} onNew={() => setCreating(true)} />
            <div className="flex-1" />
            {assistantButton}
          </header>
          <RoutineView id={routine} />
        </>
      ) : !topic || !detail ? (
        <>
        <header className="flex shrink-0 items-center justify-end gap-4 px-6 pb-2 pt-4 [-webkit-app-region:drag] *:[-webkit-app-region:no-drag]">
          {assistantButton}
        </header>
        <div className="m-auto">
          {ops.error ? <Empty>
            <details className="wrap-anywhere"><summary>运营数据加载失败 · 详情</summary>{ops.error}</details>
            <Button variant="outline" className="mx-auto mt-3 flex" onClick={ops.refresh}>重试</Button>
          </Empty> : ops.loaded && ops.topics.length === 0
            ? <Empty>还没有选题<Button className="mt-4 mx-auto flex" onClick={() => setCreating(true)}><Plus />新选题</Button></Empty>
            : <Skeleton className="h-40 w-80" />}
        </div>
        </>
      ) : (
        <>
          <header className="flex shrink-0 items-center gap-4 px-6 pb-2 pt-4 [-webkit-app-region:drag] *:[-webkit-app-region:no-drag]">
            <TopicSwitcher topics={ops.topics} current={topic} detail={detail} routines={routines} routine={null}
              onSelect={(n) => { ops.select(n); setOpen(null); }} onRoutine={setRoutine} onNew={() => setCreating(true)} />
            <div className="flex-1" />
            <AutoPublish topic={topic} detail={detail} act={ops.act} />
            {assistantButton}
            <Button variant="outline" className="h-[32px] px-[14px] text-sm" onClick={() => setSettings(true)}>选题设置</Button>
          </header>
          <Tabs value={view} onValueChange={(v) => setView(v as View)} className="shrink-0 border-b px-[24px]">
            <TabsList variant="line" className="h-[42px] gap-[4px] p-0 group-data-horizontal/tabs:h-[42px]">
              <TabsTrigger value="overview" className={TAB}>概览</TabsTrigger>
              <TabsTrigger value="schedule" className={TAB}>
                排期{needsYou(detail.items, detail.autoPublish) > 0 && <span className={COUNT + " bg-fill-warning text-warning"}>{needsYou(detail.items, detail.autoPublish)} 待处理</span>}
              </TabsTrigger>
              <TabsTrigger value="published" className={TAB}>
                已发<span className={COUNT + " bg-muted text-muted-foreground"}>{postedItems(detail.items).length}</span>
              </TabsTrigger>
              <TabsTrigger value="chat" className={TAB}>和运营聊{detail.agentBusy && <span className="ml-[6px] size-[6px] rounded-full bg-primary" />}</TabsTrigger>
            </TabsList>
          </Tabs>
          {/* 聊天自己管滚动（输入框固定在底下），别的页整页滚 */}
          <div className={view === "chat" ? "flex min-h-0 flex-1 flex-col" : "min-h-0 flex-1 overflow-auto px-6 pb-[40px] pt-[22px]"}>
            {view === "overview" && <Overview detail={detail} onOpen={(id, startRedo = false) => { setRedo(startRedo); setOpen(id); }} onSchedule={() => setView("schedule")} />}
            {view === "schedule" && <WeekCalendar items={detail.items} autoPublish={detail.autoPublish} planAt={topic.planAt} onOpen={setOpen} />}
            {view === "published" && <Published detail={detail} onOpen={setOpen} onSchedule={() => setView("schedule")} />}
            {view === "chat" && <OpsChat name={topic.name} messages={detail.messages} busy={detail.agentBusy} act={ops.act} />}
          </div>
          {openItem && (
            <ItemDialog
              key={openItem.id /* 换一条就重新来过：上一条写的原因、文案不带过去 */}
              topic={topic} item={openItem} media={openMedia[openItem.id]} autoPublish={detail.autoPublish}
              startRedo={redo} onClose={() => { setOpen(null); setRedo(false); }} act={ops.act}
            />
          )}
          <Sheet open={settings} onOpenChange={setSettings}>
            <SheetContent className="w-[480px] gap-0 p-0 data-[side=right]:sm:max-w-[480px]">
              <SheetTitle className="border-b px-6 py-[18px] text-base font-semibold">选题设置</SheetTitle>
              <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-[18px]"><TopicSettings topic={topic} act={ops.act} /></div>
            </SheetContent>
          </Sheet>
        </>
      )}
      {creating && <NewTopic onClose={() => setCreating(false)} onCreated={(name) => { setCreating(false); ops.select(name); }} act={ops.act} />}
    </div>
    {assistant && <Assistant onClose={() => setAssistant(false)} onSettled={() => void ops.refresh()} />}
    </div>
  );
}

/** 左上角的选题名，点开列出所有选题和各自发到哪些账号 */
function TopicSwitcher({ topics, current, detail, routines, routine, onSelect, onRoutine, onNew }: {
  topics: Topic[]; current: Topic; detail: TopicDetail; routines: RoutineItem[]; routine: RoutineId | null;
  onSelect: (name: string) => void; onRoutine: (id: RoutineId) => void; onNew: () => void;
}) {
  const platforms = [...new Set(current.accounts.map((a) => platformLabel(a.platform)))];
  const chosen = routine ? routines.find((r) => r.id === routine) : null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" className="-ml-[8px] flex min-w-0 items-center gap-2 rounded-lg px-3 py-2 text-left bg-muted hover:bg-select">
          <span className="truncate text-xl font-semibold">{routine ? chosen?.name ?? "日常任务" : current.product}</span>
          <ChevronDown size={16} className="shrink-0" />
          {routine ? <span className="truncate text-sm text-muted-foreground">{taskLabel(chosen?.task ?? "")}</span> : <span className="truncate text-sm text-muted-foreground">
            {(platforms.length ? platforms : ["还没选账号"]).join(" · ")} · 每天 {current.perDay || 1} 条
            {detail.generating ? " · 正在做视频" : ""}{detail.agentBusy ? " · 运营 AI 在干活" : ""}
          </span>}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-[320px] p-[6px]">
        <DropdownMenuGroup>
          {topics.map((t) => (
            <DropdownMenuItem key={t.name} className="flex-col items-start gap-[6px] rounded-lg px-[10px] py-[8px]" onSelect={() => onSelect(t.name)}>
              <div className="text-sm font-semibold">
                {!routine && t.name === current.name ? <Check className="inline mr-1" size={16} /> : null}{t.product}<span className="ml-[6px] text-xs font-normal text-muted-foreground">每天 {t.perDay || 1} 条</span>
              </div>
              <div className="flex flex-wrap gap-[6px]">
                {t.accounts.length === 0 && <span className="text-xs text-muted-foreground">还没选账号</span>}
                {t.accounts.map((a) => <PlatformBadge key={a.accountId} platform={a.platform}>{platformLabel(a.platform)} · {a.nickname}</PlatformBadge>)}
              </div>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        {routines.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <div className="px-[10px] pb-[2px] pt-[6px] text-xs text-muted-foreground">日常任务</div>
            <DropdownMenuGroup>
              {routines.map((r) => (
                <DropdownMenuItem key={r.id} className="flex-col items-start gap-[2px] rounded-lg px-[10px] py-[8px]" onSelect={() => onRoutine(r.id)}>
                  <div className="text-sm font-semibold">
                    {r.id === routine ? <Check className="inline mr-1" size={16} /> : null}{r.name}
                    {r.attention > 0 && <span className="ml-[6px] rounded-full bg-fill-warning px-[6px] text-caption font-semibold text-warning">{r.attention} 待处理</span>}
                  </div>
                  <div className="line-clamp-2 text-xs text-muted-foreground">{taskLabel(r.task)}</div>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem className="rounded-lg px-[10px] py-[8px] text-sm" onSelect={onNew}><Plus />新选题</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 自动发布开关：开和关都先说清楚后果再改 */
function AutoPublish({ topic, detail, act }: { topic: Topic; detail: TopicDetail; act: (f: () => Promise<unknown>) => Promise<void> }) {
  const [ask, setAsk] = useState<null | boolean>(null);
  const confirmed = detail.items.filter((i) => i.status === "confirmed").length;
  return (
    <>
    <label className="flex cursor-pointer items-center gap-[8px] rounded-full bg-muted px-[12px] py-[6px] text-sm" title={detail.autoPublish ? "开：做完按时自动发" : "关：做好后等你确认"}>
      自动发布
      <Switch checked={detail.autoPublish} onCheckedChange={(on) => setAsk(on)} />
    </label>
    <AlertDialog open={ask !== null} onOpenChange={(o) => !o && setAsk(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{ask ? "打开自动发布？" : "关掉自动发布？"}</AlertDialogTitle>
            <AlertDialogDescription>
              {ask
                ? "以后做好的视频不等你确认，到点直接发。"
                : confirmed > 0 ? `已确认的 ${confirmed} 条会退回待确认，要你再点一次确认才会发。` : "以后做好的视频要你确认才会发。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => { const on = !!ask; void act(() => client.setAuto(topic.name, on)); }}>{ask ? "打开" : "关掉"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
