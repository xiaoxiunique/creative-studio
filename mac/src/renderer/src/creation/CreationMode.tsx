/**
 * 创作模式：左边项目列表；右边顶上工具栏（标题、满意、发布…），
 * 下面中间是舞台（大播放器、分段条、各版缩略图），最右一栏「对话 / 详情」。
 * 舞台上引用的片段 / 此刻按项目存在这里，交给对话的输入框随下一句发出；引用时切到对话、光标进输入框。
 * 选中的项目等导航状态只放在 React 里，不进 URL hash（工作台把 hash 变化当成账号模式的跳转）。
 * 切到别的模式时这一栏只是隐藏：把里面的视频全停下，回来时只续播自动播放的那个（最新结果）。
 */
import { memo, useEffect, useMemo, useRef, useState, type DragEvent, type RefObject } from 'react';
import { Check, PanelLeft, Plus, Send, Tag } from "lucide-react";
import { Empty, MoreMenu } from "../components";
import { ConfirmAction } from "../components/ConfirmAction";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { bridge } from "../api";
import { blockInDemo } from "../workbench/DemoNotice";
import { cameBack } from "../amuxSocket";
import { mediaUrl } from "./client";
import { CreationActive } from "./Cards";
import { Chat, subtitle } from "./Chat";
import { Details } from "./Details";
import { NewProject } from "./NewProject";
import { carriesFiles } from "./composing";
import { ProjectList, useProjectList } from "./ProjectList";
import { ReviewDialog, ReviewPanel } from "./ReviewPanel";
import { useReview } from "../ops/useReview";
import { nextAction, statusLabel } from "../ops/board";
import { isWorking, type Work } from "../ops/review";
import { ProjectTagsDialog } from './ProjectTagsDialog';
import { Stage, type StageSelection } from './Stage';
import { addQuote, builtElsewhere, finalState, mergedRuns, quoteTarget, versionTitle } from "./rules";
import { isActiveRun, type CreationQuote } from "./types";
import type { useCreation } from "./useCreation";

export type Creation = ReturnType<typeof useCreation>;

interface CreationProps {
  creation: Creation;
  openRequest: { name: string } | null;
}

export function CreationMode({ active, ...props }: CreationProps & { active: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const { creation } = props;
  const review = useReview(active && creation.connection === "live", creation.projects, creation.config);
  const list = useProjectList(creation.projects, review.pending);
  const reviewing = list.scope === "pending";

  // 切模式只处理播放、快捷键和弹层，不让项目列表、舞台和对话一起重画。
  useEffect(() => {
    if (!active) {
      root.current?.querySelectorAll('video').forEach(v => v.pause());
      return;
    }
    if (reviewing) root.current?.querySelectorAll("video").forEach(v => v.pause());
    else root.current?.querySelectorAll<HTMLVideoElement>('video[data-autoplay]').forEach(v => void v.play().catch(() => {}));
  }, [active, reviewing]);

  useEffect(() => {
    if (!active) return;
    const toggle = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      if (e.metaKey && e.key === '0') {
        e.preventDefault();
        setCollapsed(value => !value);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.target instanceof Element && e.target.closest("input,textarea,select,[contenteditable=true]")) return;
      if (e.key === "/") {
        e.preventDefault();
        setCollapsed(false);
        requestAnimationFrame(() => root.current?.querySelector<HTMLInputElement>('input[aria-label="搜索项目"]')?.focus());
      }
      if (reviewing && list.queue.length && (e.key === "j" || e.key === "k")) {
        e.preventDefault();
        const index = list.queue.indexOf(list.focus);
        list.select(list.queue[(index + (e.key === "j" ? 1 : -1) + list.queue.length) % list.queue.length].key);
      }
    };
    window.addEventListener('keydown', toggle);
    return () => window.removeEventListener('keydown', toggle);
  }, [active, reviewing, list]);

  return (
    <CreationActive.Provider value={active && (!reviewing || bridge.demo)}>
      <CreationPanel {...props} review={review} list={list} root={root} collapsed={collapsed} setCollapsed={setCollapsed} />
    </CreationActive.Provider>
  );
}

const CreationPanel = memo(function CreationPanel({ creation, openRequest, review, list, root, collapsed, setCollapsed }: CreationProps & {
  list: ReturnType<typeof useProjectList>;
  review: ReturnType<typeof useReview>;
  root: RefObject<HTMLDivElement | null>;
  collapsed: boolean;
  setCollapsed: (value: boolean) => void;
}) {
  const { projects, config } = creation;
  const [selected, setSelected] = useState<string | null>(null);
  const [inspecting, inspect] = useState<Work | null>(null);
  const inspected = inspecting && review.byKey.get(inspecting.key);
  const reviewing = list.scope === "pending";
  /** 舞台上的版本，按项目记；没选过就是最新版 */
  const [versions, setVersions] = useState<Record<string, string | undefined>>({});
  /** 右栏看对话还是详情 */
  const [tab, setTab] = useState<"chat" | "details">("chat");
  /** 输入框里引用了、还没发的，按项目记 */
  const [quotes, setQuotes] = useState<Record<string, CreationQuote[]>>({});
  const [selection, setSelection] = useState<StageSelection>();
  const publishRef = useRef<((version: string) => void) | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  /** 打开的项目的输入框接拖进来的文件 */
  const dropRef = useRef<((files: File[]) => void) | null>(null);
  /** 「＋ 新项目」开着时，拖进来的文件当它的素材 */
  const [creating, setCreating] = useState(false);
  const newDropRef = useRef<((files: File[]) => void) | null>(null);
  const [dragging, setDragging] = useState(0);

  useEffect(() => {
    if (inspecting && !inspected) {
      inspect(null);
      setNotice("排期已更新，请重新查看");
    }
  }, [inspecting, inspected]);

  // 运营和待办都可以回到同一个项目，即使先前在看另一个筛选范围。
  useEffect(() => {
    if (!openRequest) return;
    list.change("all");
    setSelected(openRequest.name);
    setTab("chat");
  }, [openRequest]);
  useEffect(() => {
    if (reviewing) return;
    const pool = list.shown.length ? list.shown : projects;
    if (selected && pool.some(p => p.name === selected)) return;
    setSelected(pool[0]?.name ?? null);
  }, [projects, selected, reviewing, list.shown]);

  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // 打开一个项目：拉它的对话和详情
  useEffect(() => {
    let current = true;
    setSelection(prev => prev?.project === selected ? prev : undefined);
    setFailed(null);
    if (selected) void creation.load(selected).catch(() => { if (current) setFailed(selected); });
    return () => { current = false; };
  }, [selected, creation.load, attempt]);

  // amux 断开又连上：重拉打开的项目（断线时没拉成的详情会一直停在「加载中…」）
  const lastConnection = useRef(creation.connection);
  useEffect(() => {
    const before = lastConnection.current;
    lastConnection.current = creation.connection;
    if (selected && cameBack(before, creation.connection)) void creation.load(selected).catch(() => {});
  }, [creation.connection, selected, creation.load]);

  // 最新一轮做完（离开进行中的状态）可能出了新版本，重拉详情（手机上 runs.last?.status 变了就拉）
  const lastStatus = selected ? creation.runs(selected).at(-1)?.status : undefined;
  const watched = useRef<{ name: string | null; active: boolean }>({ name: null, active: false });
  useEffect(() => {
    const active = lastStatus != null && isActiveRun(lastStatus);
    const before = watched.current;
    watched.current = { name: selected, active };
    if (selected && before.name === selected && before.active && !active) void creation.load(selected).catch(() => {});
  }, [selected, lastStatus, creation.load]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  const listed = projects.find((p) => p.name === selected);
  const detail = selected ? creation.detail(selected) : undefined;
  const work = selected ? review.byProject.get(selected) : undefined;
  const linked = work || detail?.opsDay;
  const origin = work ? work.plan.product || work.plan.name : detail?.opsDay?.plan || (detail ? "手动创作" : "");
  const opsDay = work ? { ...work.item, plan: work.plan.name, nickname: work.plan.accounts[0]?.nickname ?? work.plan.nickname } : detail?.opsDay;
  const action = work && nextAction(work.item, work.plan.autoPublish);
  // 定稿只认一处：运营的条目跟运营确认的版本走，下面各处的 ✓ / 已定稿都按它
  const fin = finalState(listed ?? { finalVersion: null }, detail?.versionList ?? [], opsDay ?? null);
  const project = useMemo(() => listed && { ...listed, finalVersion: fin.version }, [listed, fin.version]);
  const rawRuns = selected ? creation.runs(selected) : [];
  const runs = useMemo(
    () => mergedRuns(rawRuns, builtElsewhere(detail?.versionList ?? [], rawRuns)),
    [rawRuns, detail?.versionList],
  );

  const name = selected ?? "";
  const media = (path: string) => (config ? mediaUrl(config, name, path) : undefined);
  const versionList = useMemo(
    () => (detail?.versionList ?? []).map((v) => ({ ...v, final: v.version === fin.version })),
    [detail?.versionList, fin.version],
  );
  const current = versionList.find((v) => v.version === versions[name]) ?? versionList[0];
  const selectVersion = (next: Omit<StageSelection, 'project'>) => {
    setVersions(all => ({ ...all, [name]: next.version === versionList[0]?.version ? undefined : next.version }));
    setSelection({ ...next, project: name });
  };
  const openQuote = (quote: CreationQuote) => {
    const target = quoteTarget(quote, versionList);
    if (!target) return setNotice('这条引用对应的版本或片段已不可用');
    selectVersion(target);
  };
  const isFinal = current != null && current.version === fin.version;
  const canPublish = current != null && current.outputs.length > 0 && !linked;
  /** 整个项目移到 Mac 的废纸篓（amux 那边做），可以从访达里放回；在做视频 / 在发布的删不了 */
  const [removing, setRemoving] = useState<string | null>(null);
  const [editingTags, setEditingTags] = useState<string | null>(null);
  const satisfied = (v: string) => {
    if (!blockInDemo()) creation.setFinal(name, v).catch(() => setNotice("没定稿成功，再试一次"));
  };
  const focusComposer = () => {
    setTab("chat");
    requestAnimationFrame(() => composerRef.current?.focus());
  };
  const projectQuotes = quotes[name] ?? [];
  const setProjectQuotes = (list: CreationQuote[]) => setQuotes((all) => ({ ...all, [name]: list }));
  const quote = (q: CreationQuote) => {
    setQuotes((all) => ({ ...all, [name]: addQuote(all[name] ?? [], q) }));
    focusComposer();
  };

  const openFromReview = (project: string, quote?: CreationQuote) => {
    list.change("all");
    setSelected(project);
    setTab("chat");
    const versions = creation.detail(project)?.versionList ?? [];
    const target = quote && quoteTarget(quote, versions);
    // 对最新版本提意见后继续跟着新版走。明确回看旧版时才固定版本。
    const pinned = target && target.version !== versions[0]?.version ? target.version : undefined;
    setVersions(all => ({ ...all, [project]: pinned }));
    setSelection(target ? { project, ...target } : undefined);
    if (quote) {
      setQuotes(all => ({ ...all, [project]: addQuote(all[project] ?? [], quote) }));
      focusComposer();
    }
  };

  // 文件拖到这一栏任何地方都交给打开的项目（「＋ 新项目」开着时交给它）；都没有就什么也不做（也不让窗口跳到那个文件）
  const takesFiles = (e: DragEvent) => (!reviewing || creating) && carriesFiles(Array.from(e.dataTransfer.types));
  const onDrop = (e: DragEvent) => {
    if (!takesFiles(e)) return;
    e.preventDefault();
    setDragging(0);
    (creating ? newDropRef : dropRef).current?.(Array.from(e.dataTransfer.files));
  };

  return (
    <div
      className="flex h-full relative" ref={root}
      onDragEnter={(e) => { if (takesFiles(e)) setDragging((n) => n + 1); }}
      onDragLeave={(e) => { if (takesFiles(e)) setDragging((n) => Math.max(0, n - 1)); }}
      onDragOver={(e) => {
        if (!takesFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = project || creating ? "copy" : "none";
      }}
      onDrop={onDrop}
    >
      <ProjectList collapsed={collapsed} onNew={() => setCreating(true)}
        list={list} review={review} selected={selected} onSelect={setSelected} config={config}
        connection={creation.connection} error={creation.error} onRetry={creation.retry}
      />
      {reviewing && <ReviewPanel list={list} creation={creation} review={review}
        onOpen={openFromReview} onInspect={inspect} onToggle={() => setCollapsed(!collapsed)} />}
      {inspected && <ReviewDialog key={inspected.key} work={inspected}
        creation={creation} reload={review.reload} onClose={() => inspect(null)} />}
      {/* 审片时保留原项目的输入、附件和滚动位置。 */}
      <div className={cn("flex-1 min-w-0 flex flex-col relative bg-background", reviewing && "hidden")} inert={reviewing}>
        <header className="h-16 flex-none flex items-center gap-2 px-4 border-b [-webkit-app-region:drag] [&>button]:[-webkit-app-region:no-drag]">
          <Button variant="ghost" size="icon" aria-label="切换项目列表" title="切换项目列表（⌘0）" onClick={() => setCollapsed(!collapsed)}><PanelLeft /></Button>
          <div className="flex flex-col min-w-0 leading-[1.25]">
            <h3 className="text-xl font-semibold truncate">{project ? project.title || "未命名项目" : "创作"}</h3>
            {project && (
              <span className={cn("text-xs truncate", runs.some((r) => r.status === "working") ? "text-primary" : "text-muted-foreground")}>
                {[origin, subtitle(project, runs, creation.connection, current?.version)].filter(Boolean).join(" · ")}
              </span>
            )}
          </div>
          <span className="flex-1" />
          {project && current && (isFinal
            ? <Badge variant="secondary" className="bg-success/15 text-success">{linked ? "运营已确认" : "已定稿"}</Badge>
            : <>
              {fin.version && fin.stale && (
                <Badge variant="secondary">{versionTitle(fin.version)}{linked ? "运营已确认" : "已定稿"} · 有更新</Badge>
              )}
              {!linked && (
                <Button variant="outline" onClick={() => satisfied(current.version)} title={`将${versionTitle(current.version)}标记为定稿`}>
                  <Check />{fin.version ? "定这一版" : "满意，定稿"}
                </Button>
              )}
            </>)}
          {project && work && (
            action === "confirm" && work.item.latestVersion !== current?.version
              ? <Button variant="outline" onClick={() => {
                list.change("pending");
                list.select(work.key);
              }}>查看最新成片</Button>
              : <Button variant={action === "none" ? "outline" : "default"}
                disabled={!!review.error || creation.connection !== "live" || (action === "confirm" && isWorking(project))}
                onClick={() => { root.current?.querySelectorAll("video").forEach(v => v.pause()); inspect(work); }}>
                {action === "confirm" ? "核对发布" : action === "retry" ? "核对结果" : action === "redo" ? "重做视频"
                  : statusLabel(work.item, work.plan.autoPublish) + " · 排期"}
              </Button>
          )}
          {project && canPublish && (
            <Button variant={isFinal ? "default" : "outline"} onClick={() => { setTab("chat"); publishRef.current?.(current.version); }}><Send />发布…</Button>
          )}
          {project && <>
            <Button variant="ghost" size="icon" aria-label="编辑项目标签" title="编辑项目标签" onClick={() => { if (!blockInDemo()) setEditingTags(project.name); }}><Tag /></Button>
            <MoreMenu items={[
              { label: '删除项目', icon: 'trash', danger: true, onSelect: () => { if (!blockInDemo()) setRemoving(project.name); } },
            ]} />
            {editingTags === project.name && (
              <ProjectTagsDialog project={project} onSave={creation.setProjectTags} onClose={() => setEditingTags(null)} />
            )}
            <ConfirmAction open={removing === project.name} onOpenChange={() => setRemoving(null)} danger action="移到废纸篓"
              title={`把「${project.title || '未命名项目'}」移到废纸篓？`} description="整个项目会移到 Mac 的废纸篓，可以从访达里放回。"
              onConfirm={() => void creation.remove(project.name)
                .then(() => setNotice('已移到废纸篓'))
                .catch(() => setNotice('没能删除项目'))} />
          </>}
        </header>
        {project ? (
          <div className="flex-1 min-h-0 flex">
            {failed === project.name && !detail ? (
              <div className="m-auto">
                <Empty>项目加载失败<Button variant="outline" className="mx-auto flex mt-3" onClick={() => setAttempt(n => n + 1)}>重试</Button></Empty>
              </div>
            ) : <Stage
              key={project.name} project={project} versions={versionList} current={current} runs={runs} loaded={detail != null}
              media={media} onSelectVersion={version => selectVersion({ version })} quotes={projectQuotes} onQuote={quote}
              selection={selection?.project === name && selection.version === current?.version ? selection : undefined}
              onSelectOutput={output => current && setSelection({ project: name, version: current.version, output })}
              onNotice={setNotice}
            />}
            <aside className="w-[clamp(320px,28vw,380px)] flex-none border-l-[0.5px] border-border flex flex-col min-h-0 bg-background">
              <div className="h-[44px] flex-none flex items-center justify-start px-[16px] border-b-[0.5px] border-border">
                <Tabs value={tab} onValueChange={(v) => setTab(v as "chat" | "details")}>
                  <TabsList variant="line">
                    <TabsTrigger value="chat">对话</TabsTrigger>
                    <TabsTrigger value="details">详情</TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>
              {/* 对话一直挂着（输入框里的字、附件、滚动位置不丢），看详情时只是藏起来 */}
              <div className="flex-1 min-h-0 flex flex-col" style={tab === "chat" ? undefined : { display: "none" }}>
                <Chat
                  key={project.name} project={project} detail={detail} managed={!!linked} runs={runs} creation={creation}
                  media={media} composerRef={composerRef} dropRef={dropRef} publishRef={publishRef} onOpenQuote={openQuote}
                  onOpenVersion={version => selectVersion({ version, play: true })}
                  onNotice={setNotice} quotes={projectQuotes} onQuotes={setProjectQuotes}
                />
              </div>
              {tab === "details" && (
                <div className="flex-1 min-h-0 flex flex-col">
                  <Details
                    project={project} detail={detail} runs={runs} current={current} media={media}
                    onContinue={focusComposer}
                  />
                </div>
              )}
            </aside>
          </div>
        ) : (
          <div className="m-auto">
            {creation.connection === 'offline' ? <Empty>连不上拍板服务</Empty>
              : !projects.length && creation.connection === "live" && !creation.error &&
              <Empty>还没有创作项目<Button className="mx-auto mt-4 flex" onClick={() => setCreating(true)}><Plus />新项目</Button></Empty>}
          </div>
        )}
        {notice && <div className="absolute left-1/2 bottom-[40px] -translate-x-1/2 py-[7px] px-[16px] rounded-full bg-command/82 backdrop-blur-[12px] text-white text-xs pointer-events-none z-5">{notice}</div>}
      </div>
      {creating && (
        <NewProject
          creation={creation} dropRef={newDropRef} onClose={() => setCreating(false)}
          onCreated={(name) => {
            setCreating(false);
            list.change("all");
            setSelected(name);
            setTab("chat");
          }}
        />
      )}
      {(project || creating) && dragging > 0 && <div className={cn("absolute inset-0 z-7 grid place-items-center border-2 border-dashed border-primary rounded-xl m-[8px] bg-primary/10 text-primary font-semibold pointer-events-none", creating && "z-60")}>{creating ? "松开，把图片 / 视频加到素材里" : "松开，把图片 / 视频加到消息里"}</div>}
    </div>
  );
});
