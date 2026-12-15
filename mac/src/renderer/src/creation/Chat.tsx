import { quoteLabel } from "./quoteLabel";
/**
 * 一个项目的对话（照 CreationChatView.swift）：我说的话、AI 的复述、一张从进度长成结果的卡；
 * 电脑上做的版本也按时间显示成结果卡。超过 50 轮先只显示最新的，往上「查看更早的消息」。
 * 拖文件到创作模式任何地方（CreationMode 接住）都会加进这里输入框的附件。
 * 发布（照 CreationChatView.swift）：每次都先选账号；各单发布的话、旧文案、现在的卡片按时间排进对话；
 * 有草稿在改时输入框里的话是改文案，说「发到抖音」这类话直接开始发布最新有视频的版本。
 * 舞台上引用的片段 / 此刻（`quotes`，CreationMode 按项目存）随下一句话发给 AI，发出去就清掉；带引用的话总是发给 AI。
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { blockInDemo } from "../workbench/DemoNotice";
import { AmuxError, uploadUrl } from "./client";
import { AgentBubble, MINE_BUBBLE, MINE_ROW, RunCard, SupersededLine } from "./Cards";
import { Composer, useAttachments } from "./Composer";
import type { Creation } from "./CreationMode";
import { AccountPicker, PublishLiveCard, PublishOldDraft, PublishRequest } from "./Publish";
import {
  chatRows, editingDraft, etaText, latestResultId, latestVideoVersion, PAGE_SIZE, platformLabel, publishIntent, routeMessage,
  seconds, splitAttachments, versionCover, versionTitle, visibleRuns, visiblePublications,
} from "./rules";
import { isActiveRun, type CreationProject, type CreationProjectDetail, type CreationPublication, type CreationQuote, type CreationRun, type PublishAccount } from "./types";

/** 选账号是为了开始一单，还是给一单换账号 */
type AccountPick =
  | { kind: "start"; version: string; request: string; platform: string | null; clear?: () => void }
  | { kind: "switch"; id: string };

const errorText = (e: unknown) => {
  const message = e instanceof Error ? e.message : String(e);
  return /[一-龥]/.test(message) && !/amux|127[.]0|Error:|https?:/.test(message) ? message : '操作失败，请重试';
};

export function Chat({ project, detail, managed, runs, creation, media, composerRef, dropRef, publishRef, onOpenVersion, onOpenQuote, onNotice, quotes, onQuotes }: {
  project: CreationProject; detail: CreationProjectDetail | undefined; managed: boolean;
  /** App 的轮次和电脑上做的版本，旧的在前 */
  runs: CreationRun[];
  creation: Creation;
  media: (path: string) => string | undefined;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  /** 拖进创作模式的文件交给这里的附件 */
  dropRef: RefObject<((files: File[]) => void) | null>;
  onOpenVersion: (version: string) => void;
  onOpenQuote: (quote: CreationQuote) => void;
  onNotice: (text: string) => void;
  /** 工具栏的「发布…」：从这里开始发布某一版（先选账号） */
  publishRef: RefObject<((version: string) => void) | null>;
  /** 舞台上引用了、还没发的 */
  quotes: CreationQuote[];
  onQuotes: (quotes: CreationQuote[]) => void;
}) {
  const name = project.name;
  const [limit, setLimit] = useState(PAGE_SIZE);
  const publications = detail?.publications ?? [];
  const versions = detail?.versionList ?? [];
  const shown = visibleRuns(runs, limit);
  const rows = chatRows(shown, visiblePublications(runs, shown, publications));
  const latestId = latestResultId(runs);
  const [pick, setPick] = useState<AccountPick | null>(null);
  /** 点了 ✕ 不再改的那单草稿 */
  const [leftDraft, setLeftDraft] = useState<string | null>(null);
  const draft = editingDraft(publications, leftDraft);
  const attachments = useAttachments(creation.upload, onNotice);
  const add = attachments.add;
  useEffect(() => {
    dropRef.current = add;
    return () => { if (dropRef.current === add) dropRef.current = null; };
  }, [dropRef, add]);

  // 新的一行、最后一轮的状态或复述变了就滚到底；「查看更早的消息」时保持在原处
  const scroller = useRef<HTMLDivElement>(null);
  const last = runs.at(-1);
  const pubs = publications.map((p) => `${p.id}${p.entries?.length ?? 0}${p.status}`).join(",");
  const tail = `${rows.at(-1)?.id}|${last?.status}|${last?.ack.length}|${detail ? 1 : 0}|${pubs}`;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [tail]);
  const heightBefore = useRef(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && heightBefore.current) el.scrollTop += el.scrollHeight - heightBefore.current;
    heightBefore.current = 0;
  }, [limit]);
  const showEarlier = () => {
    heightBefore.current = scroller.current?.scrollHeight ?? 0;
    setLimit((l) => l + PAGE_SIZE);
  };

  /** 发布的操作：失败像发消息失败一样提示，不往外抛 */
  const act = async (call: () => Promise<unknown>) => {
    try {
      await call();
    } catch (e) {
      onNotice(errorText(e));
    }
  };
  // 每次都问发到哪个账号，不记、不猜
  // 输入框里说的「发到抖音」：选了账号才清空输入框，关掉选账号的弹层话还在
  const startPublish = (version: string, request: string, platform: string | null = publishIntent(request), clear?: () => void) => {
    if (blockInDemo()) return;
    if (managed) return onNotice("这条作品按运营排期发布，请在排期里核对");
    setPick({ kind: "start", version, request, platform, clear });
  };
  const picked = (account: PublishAccount) => {
    const p = pick;
    setPick(null);
    if (p?.kind === "start") {
      if (managed) return onNotice("这条作品已加入运营排期，请在排期里核对");
      p.clear?.();
      setLeftDraft(null);
      void act(() => creation.startDraft(name, p.version, account, p.request));
    } else if (p?.kind === "switch") {
      void act(() => creation.publicationAction(name, p.id, "account", { accountId: account.accountId, nickname: account.nickname }));
    }
  };
  const pubAction = (p: CreationPublication, action: "redraft" | "confirm" | "verify" | "notposted", body?: Record<string, unknown>) =>
    act(() => creation.publicationAction(name, p.id, action, body));
  const cover = (version: string) => {
    const path = versionCover(versions.find((v) => v.version === version));
    return path ? media(path) : undefined;
  };

  useEffect(() => {
    const publish = (version: string) => startPublish(version, `发布${versionTitle(version)}`);
    publishRef.current = publish;
    return () => { if (publishRef.current === publish) publishRef.current = null; };
  });

  const send = async (message: string, clear: () => void) => {
    const route = routeMessage(message, splitAttachments(message).files.length > 0 || quotes.length > 0, draft, latestVideoVersion(versions));
    try {
      if (route.kind === "redraft") {
        // 草稿正在改：这句话是说文案的，不是说视频的
        await creation.publicationAction(name, route.draft.id, "redraft", { instruction: message });
      } else if (route.kind === "publish") {
        startPublish(route.version, message, route.platform, clear);
        return false;
      } else {
        await creation.send(name, message, quotes);
        onQuotes([]);
      }
      return true;
    } catch (e) {
      if (e instanceof AmuxError && e.status === 403 && blockInDemo()) return false;
      onNotice(route.kind === "redraft" ? errorText(e) : "没发出去，再试一次");
      return false;
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col relative">
      <div className="flex-1 overflow-y-auto pt-[16px] px-[16px] pb-[8px] flex flex-col gap-4" ref={scroller}>
        {runs.length > limit && <Button variant="link" className="h-auto self-center py-1" onClick={showEarlier}>查看更早的消息</Button>}
        {rows.map((row) => {
          switch (row.kind) {
            case "system":
              return <div key={row.id} className="self-center max-w-full truncate text-xs text-muted-foreground">{row.text}</div>;
            case "mine":
              return <MyMessage versions={versions} key={row.id} run={row.run} creation={creation} collapsed={row.collapsed} onOpenQuote={onOpenQuote} />;
            case "ack":
              return <AgentBubble key={row.id} text={row.run.ack} />;
            case "superseded":
              return <SupersededLine key={row.id} />;
            case "card":
              return (
                <RunCard
                  key={row.id} run={row.run} kind={project.kind}
                  version={detail?.versionList.find((v) => v.version === row.run.version)}
                  isFinal={row.run.version != null && project.finalVersion === row.run.version}
                  isLatestResult={latestId === row.run.id} media={media} onOpen={onOpenVersion}
                  onContinue={() => composerRef.current?.focus()}
                  onStop={() => void act(() => creation.stopRun(name, row.run.id))}
                  onRetry={() => { if (!blockInDemo()) void creation.retryRun(name, row.run.id).catch(() => onNotice("没重试成功，再试一次")); }}
                  publications={row.run.version ? publications.filter((p) => p.version === row.run.version) : []}
                />
              );
            case "pubRequest":
              return <PublishRequest key={row.id} publication={row.publication} index={row.index} />;
            case "pubOld":
              return <PublishOldDraft key={row.id} publication={row.publication} index={row.index} />;
            case "pubLive": {
              const p = row.publication;
              return (
                <PublishLiveCard
                  key={row.id} publication={p} cover={cover(p.version)}
                  actions={{
                    confirm: (title, desc, tags) => pubAction(p, "confirm", tags ? { title, desc, tags } : { title, desc }),
                    redraft: () => pubAction(p, "redraft"),
                    switchAccount: () => setPick({ kind: "switch", id: p.id }),
                    verify: () => pubAction(p, "verify"),
                    notPosted: () => pubAction(p, "notposted"),
                    anotherAccount: () => startPublish(p.version, "也发到另一个账号", null),
                  }}
                />
              );
            }
          }
        })}
      </div>
      <Composer
        attachments={attachments} quotes={quotes.map(q => ({ ...q, label: quoteLabel(q, versions) }))} onRemoveQuote={(i) => onQuotes(quotes.filter((_, j) => j !== i))}
        textareaRef={composerRef} onSend={send}
        draft={draft ? { label: `正在改：${platformLabel(draft.platform)}草稿`, onLeave: () => setLeftDraft(draft.id) } : undefined}
      />
      {pick && (
        <AccountPicker
          platform={pick.kind === "start" ? pick.platform : null}
          load={creation.publishAccounts} onPick={picked} onClose={() => setPick(null)}
        />
      )}
    </div>
  );
}

/** 标题下的一行：在做什么，或最新版本 */
export function subtitle(project: CreationProject, runs: CreationRun[], connection: Creation["connection"], showing?: string): string {
  if (connection === "offline") return "连接中…";
  const run = runs.findLast((r) => isActiveRun(r.status));
  if (run) {
    if (run.status === "starting" || run.status === "acking") return "正在输入…";
    if (run.status === "interrupting") return "正在停下上一轮…";
    const started = new Date(run.startedAt);
    const eta = etaText(run.etaSeconds, Number.isNaN(started.getTime()) ? new Date() : started);
    return eta === "" ? "正在改" : `正在改 · ${eta}`;
  }
  const latest = project.latest;
  if (!latest) return "还没有版本";
  if (showing && showing !== latest.version) return `正在查看${versionTitle(showing)} · 最新${versionTitle(latest.version)}`;
  return [versionTitle(latest.version), seconds(latest.duration)].filter((s) => s !== "").join(" · ");
}

/** 我说的话：带的照片 / 视频在上，文字和引用在气泡里 */
function MyMessage({ versions, run, creation, collapsed = false, onOpenQuote }: {
  versions: CreationProjectDetail['versionList']; run: CreationRun; creation: Creation; collapsed?: boolean;
  onOpenQuote: (quote: CreationQuote) => void;
}) {
  const [open, setOpen] = useState(false);
  const { text: full, files } = splitAttachments(run.text);
  // 又发了一次同一份说明：只露第一行，点开看全文
  const folded = collapsed && !open;
  const text = folded ? full.split("\n")[0] : full;
  const cfg = creation.config;
  return (
    <div className={MINE_ROW}>
      {cfg && files.map((f) => (
        <div key={f.name} className="w-[120px] h-[160px] rounded-xl overflow-hidden bg-black" title={f.kind === "video" ? "发送的视频" : "发送的图片"}>
          {f.kind === "video"
            ? <video className="w-full h-full object-cover block" src={`${uploadUrl(cfg, f.name)}#t=0.5`} preload="metadata" controls playsInline />
            : <img className="w-full h-full object-cover block" src={uploadUrl(cfg, f.name)} alt="" />}
        </div>
      ))}
      {(text !== "" || run.quotes.length > 0) && (
        <div className={cn(MINE_BUBBLE, "select-text")}>
          {text}
          {folded && (
            <span className="text-primary-foreground/80"> · 同一份说明，重新开始做 <Button variant="link" className="h-auto p-0 align-baseline text-inherit" onClick={() => setOpen(true)}>展开</Button></span>
          )}
          {run.quotes.length > 0 && (
            <div className="flex flex-wrap gap-[4px] mt-[6px]">
              {run.quotes.map((q, i) => (
                <button key={i} type="button" title="在舞台上查看引用" onClick={() => onOpenQuote(q)}
                  className="text-caption py-[1px] px-[7px] rounded-full bg-primary-foreground/15 hover:bg-primary-foreground/30 hover:underline">
                  {quoteLabel(q, versions)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
