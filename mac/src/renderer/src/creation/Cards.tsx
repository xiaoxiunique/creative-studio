import { Check, Play, TriangleAlert } from "lucide-react";
/**
 * 对话里 AI 那边的一轮（照 ChatItems.swift 的 RunCard）：同一张卡从「正在改」长成结果；
 * 进度卡（阶段、进度条、预计时间）、结果卡（视频、改了什么、继续改 / 满意、发布、这一版的发布记录）、失败卡（重试）。
 */
import { createContext } from "react";
import { Badge } from "@/components/ui/badge";
import { Md } from "@/components/Md";
import { ConfirmAction } from "../components/ConfirmAction";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { useNow } from "../api";
import { Thumb } from "./ProjectList";
import { PublicationList } from "./Publish";
import { deltaText, etaText, stageText, versionCover, versionTitle } from "./rules";
import type { CreationKind, CreationPublication, CreationRun, CreationVersion } from "./types";

/** 创作模式正显示着；隐藏时不自动播视频（由 CreationMode 提供） */
export const CreationActive = createContext(true);

/** 我的话：浅灰气泡。限宽放在外层 MINE_ROW：外层是收缩宽度，气泡的百分比上限按它算，会比自己的内容还窄，一两个字就折行 */
export const MINE_BUBBLE = "max-w-full whitespace-pre-wrap wrap-anywhere text-sm leading-[1.6] bg-primary text-primary-foreground rounded-xl py-[8px] px-[12px]";
export const MINE_ROW = "self-end flex flex-col items-end gap-[6px] max-w-[85%]";
/** AI 的话是正文，按 Markdown 排：段落和列表自己换行，不再按原文的换行 */
export const AI_BUBBLE = "self-start max-w-full p-0 whitespace-normal wrap-anywhere text-sm leading-[1.6]";
export const CARD = "self-stretch bg-card border-[0.5px] border-border rounded-xl py-[12px] px-[14px] flex flex-col gap-[8px]";

export function AgentBubble({ text }: { text: string }) {
  return <Md className={cn(AI_BUBBLE, "select-text")} text={text} />;
}

/** 被打断、按新要求合并重来的一轮 */
export function SupersededLine() {
  return <div className="self-center text-muted-foreground text-xs">已打断，按新要求重来</div>;
}

const DOT = "w-[7px] h-[7px] rounded-full bg-muted-foreground animate-[cr-typing_1.1s_ease-in-out_infinite]";

/** 复述到来之前的「正在输入」 */
function TypingDots() {
  return <div className="self-start max-w-full p-0 inline-flex gap-[4px]" aria-label="正在输入">
      <i className={DOT} /><i className={cn(DOT, "[animation-delay:0.15s]")} /><i className={cn(DOT, "[animation-delay:0.3s]")} />
    </div>;
}

export function RunCard({ run, kind, version, isFinal, isLatestResult, media, onOpen, onSatisfied, onContinue, onRetry, onStop, publications, onPublish }: {
  run: CreationRun; kind: CreationKind; version: CreationVersion | undefined;
  isFinal: boolean; isLatestResult: boolean; media: (path: string) => string | undefined;
  /** 点结果的封面：在舞台上播这一版 */
  onOpen: (version: string) => void;
  onSatisfied: (version: string) => void; onContinue: () => void; onRetry: () => void;
  onStop: () => void;
  /** 这一版发到了哪些账号 */
  publications: CreationPublication[];
  /** 「发布」只在最新的、有视频的结果下面 */
  onPublish?: () => void;
}) {
  switch (run.status) {
    case "starting":
    case "acking":
      return (
        <div className="flex items-center justify-between">
          {run.ack === "" ? <TypingDots /> : <span />}
          <StopButton onStop={onStop} />
        </div>
      );
    case "working":
    case "interrupting":
      return <ProgressCard run={run} onStop={onStop} />;
    case "done":
      return (
        <div className="self-stretch flex flex-col gap-[8px]">
          <div className={CARD}>
            <div className="flex items-center gap-[12px]">
              <ResultThumb run={run} kind={kind} version={version} media={media} onOpen={onOpen} />
              <div className="flex items-center gap-[6px] flex-wrap">
                <b>{run.version ? versionTitle(run.version) : "新版本"}</b>
                {deltaText(run.durationDelta) && <span className="text-muted-foreground text-xs">{deltaText(run.durationDelta)}</span>}
                {isFinal && <Badge variant="secondary" className="bg-success/15 text-success">已定稿</Badge>}
              </div>
            </div>
            <Changes changes={run.changes} />
            {isLatestResult && !isFinal && run.version && (
              <div className="flex gap-[8px] *:flex-1">
                <Button variant="outline" onClick={onContinue}>继续改</Button>
                <Button onClick={() => onSatisfied(run.version!)}>满意</Button>
              </div>
            )}
          </div>
          {onPublish && isFinal && <Button className="w-full" onClick={onPublish}>发布</Button>}
          <PublicationList publications={publications} />
        </div>
      );
    case "replied":
      return <AgentBubble text={run.reply === "" ? "好的。" : run.reply} />;
    case "failed":
    case "interrupted":
      return (
        <div className={CARD}>
          <div className="wrap-anywhere"><TriangleAlert size={16} className="inline mr-2" />{run.status === "interrupted" ? "制作已中断" : "这一轮没做成"}
            {run.error && <details className="mt-1"><summary>详情</summary>{run.error}</details>}</div>
          {run.retryable && <div className="flex gap-[8px] *:flex-1"><Button onClick={onRetry}>重试</Button></div>}
        </div>
      );
    case "superseded":
      return <SupersededLine />;
  }
}

/** 这一版改了什么，打勾的一条条 */
export function Changes({ changes }: { changes: string[] }) {
  if (changes.length === 0) return null;
  return (
    <ul className="m-0 p-0 list-none flex flex-col gap-[5px] text-foreground/82 text-sm leading-[1.5]">
      {changes.map((c, i) => <li key={i} className="pl-5 relative"><Check className="absolute left-0 top-0.5 text-success" size={14} />{c}</li>)}
    </ul>
  );
}

function StopButton({ onStop }: { onStop: () => void }) {
  return (
    <ConfirmAction title="停止这一轮制作？" description="保留已有版本和对话。停止后，可以重试这一轮或提出新的修改要求。"
      action="停止制作" danger onConfirm={onStop}>
      <Button variant="outline" size="xs">停止</Button>
    </ConfirmAction>
  );
}

function ProgressCard({ run, onStop }: { run: CreationRun; onStop: () => void }) {
  const now = useNow(1000);
  const started = new Date(run.startedAt);
  const eta = etaText(run.etaSeconds, Number.isNaN(started.getTime()) ? new Date(now) : started, new Date(now));
  return (
    <div className={CARD}>
      <div className="flex items-center gap-[6px] flex-wrap">
        <b>{run.status === "interrupting" ? "正在停下" : "正在改"}</b>
        <span className="flex-1" />
        {run.status !== "interrupting" && <>
          <span className="text-muted-foreground text-xs tabular-nums">{eta}</span>
          <StopButton onStop={onStop} />
        </>}
      </div>
      <Progress value={Math.max(0.02, Math.min(1, run.progress)) * 100} />
      <div className="text-muted-foreground text-xs truncate">{stageText(run.stage, "正在理解你的要求")}</div>
    </div>
  );
}

/** 结果的封面（或图片）：点一下在舞台上播这一版（带声音） */
function ResultThumb({ run, kind, version, media, onOpen }: {
  run: CreationRun; kind: CreationKind; version: CreationVersion | undefined;
  media: (path: string) => string | undefined; onOpen: (version: string) => void;
}) {
  const cover = versionCover(version);
  const url = cover ? media(cover) : undefined;
  const playable = kind !== "image" && (version?.outputs.length ?? 0) > 0;
  return (
    <button className="relative h-[64px] flex-none p-0 min-h-0 rounded-sm overflow-hidden bg-transparent shadow-[0_0_0_0.5px_var(--border)] enabled:hover:brightness-[0.92]" disabled={!run.version} onClick={() => run.version && onOpen(run.version)} title={playable ? "在舞台上播放" : "在舞台上看"}>
      <Thumb className="h-full aspect-[var(--ratio,3/4)] max-w-[114px] bg-muted" name={run.id} url={url} />
      {playable && <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[24px] h-[24px] rounded-full grid place-items-center bg-black/45 backdrop-blur-[6px] text-white pointer-events-none"><Play size={12} fill="currentColor" /></span>}
    </button>
  );
}
