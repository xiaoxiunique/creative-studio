import { ChevronDown, Globe, Lock, Check, X, Circle, CircleHelp, ArrowUpRight, type LucideIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmAction } from "../components/ConfirmAction";
/**
 * 对话里的发布（照 PublishCards.swift、PublicationList.swift）：用户对这单说的话、被替掉的旧文案、
 * 这单现在的卡片（草稿可改 → 发布中 → 结果），选账号的弹层，以及一版的发布记录。
 * 每次发布都先选账号，不记上次用的账号。
 */
import { useContext, useEffect, useState } from "react";
import { Badge as UiBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { invoke } from "../api";
import { PlatformMark, IconButton } from "../components";
import { CARD, CreationActive, MINE_BUBBLE, MINE_ROW } from "./Cards";
import { escapeCloses } from "./composing";
import { Thumb } from "./ProjectList";
import {
  draftNumber, draftProblem, parseTags, TAG_MAX, youtubeTagsLength, noAccountsText, platformLabel, PLATFORMS,
  publicationLine, publishedNote, publishStateLabel, titleCount, titleName, titleRange, audience, stageText, type PublishTone,
} from "./rules";
import { isActivePublication, type CreationPublication, type PublishAccount } from "./types";

const COUNT = "flex-none pt-[5px] text-caption tabular-nums";

/** 在这个账号的浏览器里打开发出去的帖子（仅自己可见的只有登录着的账号看得到） */
export function openPost(p: CreationPublication) {
  if (p.url) void invoke("account:openPage", p.accountId, p.url);
}

function PublishHeader({ platform, nickname, state, onAccount, className }: {
  platform: string; nickname: string | null; state: { text: string; tone: PublishTone };
  onAccount?: () => void; className?: string;
}) {
  const who = nickname == null ? platformLabel(platform) : `${platformLabel(platform)} · ${nickname}`;
  return (
    <div className={cn("flex items-center gap-[6px] text-xs text-muted-foreground min-w-0", className)}>
      <PlatformMark platform={platform} />
      {onAccount
        ? <button className="border-none bg-none p-0 min-h-0 font-normal text-xs text-muted-foreground overflow-hidden text-ellipsis hover:text-foreground" title={`换账号，现在是 ${nickname}`} onClick={onAccount}>{who} <ChevronDown className="inline" size={14} /></button>
        : <span className="truncate">{who}</span>}
      <span className="flex-1" />
      <UiBadge
        variant={state.tone === "bad" ? "destructive" : "secondary"}
        style={state.tone === "ok" || state.tone === "warn" ? { color: `var(--${state.tone === "ok" ? "success" : "warning"})`, background: `color-mix(in srgb, var(--${state.tone === "ok" ? "success" : "warning"}) 16%, transparent)` } : undefined}
      >{state.text}</UiBadge>
    </div>
  );
}

/** 用户对这单说的话，带上是给哪个账号的 */
export function PublishRequest({ publication, index }: { publication: CreationPublication; index: number }) {
  const entry = publication.entries?.[index];
  return (
    <div className={MINE_ROW}>
      <div className={cn(MINE_BUBBLE, "select-text")}>
        <span className="block text-caption font-semibold opacity-75 mb-[2px]">{platformLabel(publication.platform)} · {publication.nickname}</span>
        {entry?.text}
      </div>
    </div>
  );
}

/** 被后来一版替掉的文案：留着，灰、小 */
export function PublishOldDraft({ publication, index }: { publication: CreationPublication; index: number }) {
  const entry = publication.entries?.[index];
  return (
    <div className={cn(CARD, "opacity-45 gap-[4px]")}>
      <PublishHeader platform={publication.platform} nickname={null} state={{ text: `草稿 ${draftNumber(publication, index)}`, tone: "plain" }} />
      <b className="truncate">{entry?.title}</b>
    </div>
  );
}

/** 每个操作都交给服务端；结果由返回值和 socket 更新这张卡 */
export interface PublishActions {
  /** `tags` 只有 B 站才给 */
  confirm: (title: string, desc: string, tags?: string[]) => Promise<void>;
  redraft: () => Promise<void>;
  switchAccount: () => void;
  verify: () => Promise<void>;
  notPosted: () => Promise<void>;
  anotherAccount: () => void;
}

/** 这单现在的样子：草稿可以就地改，确认后变成进度，再变成留在这里的结果 */
export function PublishLiveCard({ publication: p, cover, actions }: {
  publication: CreationPublication; cover: string | undefined; actions: PublishActions;
}) {
  const [title, setTitle] = useState(p.title);
  const [desc, setDesc] = useState(p.desc);
  const [tagText, setTagText] = useState((p.tags ?? []).join(p.platform === "youtube" ? ", " : " "));
  const [busy, setBusy] = useState(false);
  const turns = p.entries?.length ?? 0;
  // 新的一版文案到了（或状态、服务端的文案变了）就换上；发布中保持用户确认时的样子
  useEffect(() => {
    if (p.status === "publishing") return;
    setTitle(p.title);
    setDesc(p.desc);
    setTagText((p.tags ?? []).join(p.platform === "youtube" ? ", " : " "));
  }, [turns, p.status, p.title, p.desc, JSON.stringify(p.tags)]);

  const run = (action: () => Promise<void>) => async () => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  const editable = p.status === "drafted" || p.status === "failed";
  const bilibili = p.platform === "bilibili";
  const youtube = p.platform === "youtube";
  /** 有单独标签栏的平台 */
  const tagged = bilibili || youtube;
  const tags = parseTags(tagText, p.platform);
  const problem = draftProblem(p.platform, title, desc, tags);
  const { min, max } = titleRange(p.platform);
  const count = titleCount(title);
  const coverView = <Thumb className="h-[72px] aspect-[var(--ratio,3/4)] max-w-[128px] flex-none rounded-lg overflow-hidden bg-muted" name={p.version} url={cover} />;
  const audienceNote = audience(p) === "公开" ? <><Globe size={14} />公开</> : <><Lock size={14} />仅自己可见</>;
  const summary = (
    <div className="flex items-start gap-[10px]">
      {coverView}
      <div className="flex-1 min-w-0 flex flex-col gap-[6px]">
        <b className="wrap-anywhere">{p.title}</b>
        <span className="text-muted-foreground text-xs wrap-anywhere line-clamp-3">{p.status === "published" ? publishedNote(p) : p.desc}</span>
      </div>
    </div>
  );

  let content;
  switch (p.status) {
    case "drafting":
      content = <div className="text-muted-foreground flex items-center gap-[8px] text-sm"><Spinner className="size-3" />AI 正在写标题和正文…</div>;
      break;
    case "draftfailed":
      content = (
        <>
          <div className="text-muted-foreground text-xs">没写出文案</div>
          <div className="flex gap-[8px] *:flex-1"><Button disabled={busy} onClick={run(actions.redraft)}>重写</Button></div>
        </>
      );
      break;
    case "drafted":
    case "failed":
      content = (
        <>
          {p.status === "failed" && <div className="text-xs text-destructive">上次没发成</div>}
          <div className="flex items-start gap-[10px]">
            {coverView}
            <div className="flex-1 min-w-0 flex flex-col gap-[6px]">
              <div className="flex items-start gap-[6px]">
                <Textarea
                  className="max-h-20 min-h-0 resize-none leading-[1.4] font-semibold" rows={1} value={title} placeholder={titleName(p.platform)}
                  onChange={(e) => setTitle(e.target.value)}
                />
                <span className={cn(COUNT, count < min || count > max ? "text-destructive" : "text-muted-foreground")}>{count}/{max}</span>
              </div>
              <Textarea
                className="max-h-60 min-h-[70px] resize-none text-sm leading-[1.4] text-muted-foreground" rows={4} value={desc} placeholder={p.platform === "channels" ? "描述" : p.platform === "bilibili" ? "简介" : youtube ? "说明" : "正文"}
                onChange={(e) => setDesc(e.target.value)}
              />
              {tagged && (
                <div className="flex items-start gap-[6px]">
                  <Input className="h-8 text-sm" value={tagText} placeholder={youtube ? "标签（可不填），用逗号分开" : "标签，用空格分开"} onChange={(e) => setTagText(e.target.value)} />
                  {youtube
                    ? <span className={cn(COUNT, youtubeTagsLength(tags) > 500 ? "text-destructive" : "text-muted-foreground")}>{youtubeTagsLength(tags)}/500</span>
                    : <span className={cn(COUNT, tags.length < 1 || tags.length > TAG_MAX ? "text-destructive" : "text-muted-foreground")}>{tags.length}/{TAG_MAX}</span>}
                </div>
              )}
            </div>
          </div>
          {problem && <div className="text-xs text-destructive">{problem}</div>}
          <div className="text-muted-foreground text-xs flex gap-1 items-center">
            {audienceNote}
            <Button variant="ghost" size="sm" className="ml-auto" disabled={busy} onClick={run(actions.redraft)}>重写</Button>
            <ConfirmAction title={`发布到${platformLabel(p.platform)} · ${p.nickname}？`} description={`${title.trim()}（${audience(p)}）`}
              action="确认发布" onConfirm={run(() => actions.confirm(title.trim(), desc, tagged ? tags : undefined))}>
              <Button variant={p.status === "failed" ? "default" : "outline"} size="sm" disabled={busy || problem != null}>
                {p.status === "failed" ? "重新发布" : "核对并发布…"}
              </Button>
            </ConfirmAction>
          </div>
        </>
      );
      break;
    case "publishing":
      content = (
        <>
          {summary}
          <div className="h-[4px] rounded-sm bg-fill-strong overflow-hidden">
            <div className="h-full w-[35%] rounded-sm bg-primary [transition:width_0.8s_ease-out] relative overflow-hidden animate-[cr-sweep_1.4s_ease-in-out_infinite] after:content-[''] after:absolute after:inset-0 after:bg-[linear-gradient(90deg,transparent,rgba(255,255,255,0.45),transparent)] after:animate-[cr-shine_1.4s_linear_infinite]" />
          </div>
          <div className="text-muted-foreground text-xs truncate">· {stageText(p.stage, "准备发布")}</div>
        </>
      );
      break;
    case "published":
      content = (
        <>
          {summary}
          {p.url && <Button variant="link" className="h-auto self-start p-0 text-sm" onClick={() => openPost(p)}>在{platformLabel(p.platform)}打开 <ArrowUpRight size={14} /></Button>}
          <div className="flex gap-[8px] *:flex-1"><Button variant="outline" onClick={actions.anotherAccount}>发到别的账号</Button></div>
        </>
      );
      break;
    case "unknown":
      content = (
        <>
          <div className="text-muted-foreground text-xs">不确定发没发出去</div>
          <div className="text-muted-foreground text-xs">先去{platformLabel(p.platform)} App 里看一眼，别重复发。</div>
          <div className="flex gap-[8px] *:flex-1">
            <Button variant="outline" disabled={busy} onClick={run(actions.verify)}>再核对一次</Button>
            <Button variant="outline" disabled={busy} onClick={run(actions.notPosted)}>确认没发出去</Button>
          </div>
        </>
      );
      break;
  }

  return (
    <div className={cn(CARD, "p-0 gap-0")}>
      <PublishHeader className="py-[9px] px-[12px] border-b-[0.5px] border-border"
        platform={p.platform} nickname={p.nickname} state={publishStateLabel(p)}
        onAccount={editable || p.status === "draftfailed" ? actions.switchAccount : undefined}
      />
      <div className="p-[12px] flex flex-col gap-[10px]">
        {content}
        {p.error && <details className="wrap-anywhere text-xs text-muted-foreground"><summary>详情</summary>{p.error}</details>}
      </div>
    </div>
  );
}

/** 发到哪个账号：按平台分组；`platform` 是用户点名的平台，只列它 */
export function AccountPicker({ platform, load, onPick, onClose }: {
  platform: string | null;
  load: () => Promise<PublishAccount[]>;
  onPick: (account: PublishAccount) => void;
  onClose: () => void;
}) {
  const [accounts, setAccounts] = useState<PublishAccount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fetch = () => {
    setError(null);
    load().then(setAccounts, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  useEffect(fetch, []);
  const active = useContext(CreationActive);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => escapeCloses(e, active) && onClose();
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose, active]);

  return (
    // 离开创作模式时先收起（弹层在 body 上，不跟着创作栏隐藏）；Esc 由上面的监听处理
    <Dialog open={active} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false} aria-describedby={undefined} onEscapeKeyDown={(e) => e.preventDefault()}
        className="flex max-h-[85vh] flex-col gap-3 overflow-y-auto [-webkit-app-region:no-drag] sm:max-w-[360px]"
      >
        <DialogHeader className="flex-row items-center">
          <DialogTitle>发到哪个账号</DialogTitle>
          <span className="flex-1" />
          <IconButton icon="close" label="关闭" onClick={onClose} />
        </DialogHeader>
        {accounts ? (
          PLATFORMS.filter((p) => platform == null || p === platform).map((p) => {
            const list = accounts.filter((a) => a.platform === p);
            return (
              <section key={p}>
                <PublishHeader platform={p} nickname={null} state={{ text: "公开", tone: "plain" }} />
                {list.map((a) => (
                  <Button key={a.accountId} variant="outline" className="h-auto w-full justify-start gap-2 py-2" disabled={!a.selectable} onClick={() => onPick(a)}>
                    <span>{a.nickname}</span>
                    <span className="flex-1" />
                    {!a.selectable && <span className="text-muted-foreground text-xs">{a.statusLabel}</span>}
                  </Button>
                ))}
                {list.length === 0 && <div className="text-muted-foreground text-xs">{noAccountsText(p)}</div>}
              </section>
            );
          })
        ) : error ? (
          <div>
            <div className="text-muted-foreground text-xs">无法加载账号</div>
            <div><Button variant="outline" onClick={fetch}>重试</Button></div>
          </div>
        ) : (
          <Skeleton className="h-12 w-full" />
        )}
      </DialogContent>
    </Dialog>
  );
}

const PUB_LINE = "flex items-center gap-[6px] text-muted-foreground text-xs text-left border-none bg-none p-0 whitespace-normal min-h-0 font-normal";

const ICON: Partial<Record<CreationPublication["status"], [LucideIcon, string]>> = {
  published: [Check, "text-success"], failed: [X, "text-destructive"], draftfailed: [X, "text-destructive"], unknown: [CircleHelp, "text-warning"],
};

/** 一版发到了哪些账号，一个账号一行；已发布且有链接的点开帖子 */
export function PublicationList({ publications }: { publications: CreationPublication[] }) {
  if (publications.length === 0) return null;
  return (
    <div className="flex flex-col gap-[4px] pl-[4px]">
      {publications.map((p) => {
        const [StatusIcon, tone] = ICON[p.status] ?? [Circle, "text-muted-foreground"];
        const line = (
          <>
            {isActivePublication(p.status) ? <Spinner className="size-3 text-muted-foreground" /> : <StatusIcon className={tone} size={14} />}
            <PlatformMark platform={p.platform} size={16} />
            <span>{publicationLine(p)}</span>
            {p.status === "published" && p.url && <ArrowUpRight size={14} />}
          </>
        );
        return p.status === "published" && p.url
          ? <button key={p.id} className={PUB_LINE} title={`在${platformLabel(p.platform)}打开`} onClick={() => openPost(p)}>{line}</button>
          : <div key={p.id} className={PUB_LINE}>{line}</div>;
      })}
    </div>
  );
}
