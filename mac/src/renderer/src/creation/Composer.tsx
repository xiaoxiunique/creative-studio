/**
 * 创作的输入框（照 CreationComposer.swift）：Enter 发送、Shift+Enter 换行，组字时回车不发；
 * 拖进对话区、粘贴（⌘V，截图也行）或点「素材」选的图片 / 视频马上由主进程上传，每个附件显示缩略图和进度，没传完不能发；
 * 发出去的是文字后面每个上传路径一行（`composeMessage`）。发送失败草稿留着。
 * 舞台上引用的片段 / 此刻排在输入框上面，✕ 去掉；只带引用不写字也能发。
 * 有发布草稿在改时上面一个「正在改：小红书草稿」，点 ✕ 回到改视频（Chat 决定这句话发去哪）。
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { localPathOf, pastedFiles } from "../files";
import { IconButton } from "../components";
import { attachmentKind, canSend, shouldSend, type AttachmentKind } from "./composing";
import { composeMessage } from "./rules";
import type { CreationQuote } from "./types";

export interface Attachment {
  id: string;
  kind: AttachmentKind;
  /** 本机文件的 blob 地址，做缩略图 */
  preview: string;
  /** 0…1 */
  progress: number;
  /** 传完后在 Mac 上的路径；null 是还在传 */
  path: string | null;
}

/** 附件列表：加进来就开始上传，失败的去掉并提示 */
export function useAttachments(upload: (localPath: string, onProgress: (f: number) => void) => Promise<string>, onError: (text: string) => void) {
  const [items, setItems] = useState<Attachment[]>([]);
  const live = useRef<Attachment[]>([]);
  live.current = items;
  // 离开这个项目时释放还没发出去的缩略图
  useEffect(() => () => live.current.forEach((a) => URL.revokeObjectURL(a.preview)), []);

  const update = (id: string, f: (a: Attachment) => Attachment) => setItems((all) => all.map((a) => (a.id === id ? f(a) : a)));

  /** 拖进来、点「素材」选的、粘贴的都走这里；粘贴的截图没有本机路径，先存成临时文件（localPathOf） */
  const add = (files: File[]) => {
    for (const file of files) {
      const kind = attachmentKind(file.name);
      if (!kind) {
        onError("只能放 jpg / png 图片或 mov / mp4 / m4v 视频");
        continue;
      }
      const item: Attachment = { id: crypto.randomUUID(), kind, preview: URL.createObjectURL(file), progress: 0, path: null };
      setItems((all) => [...all, item]);
      localPathOf(file)
        .then((local) => upload(local, (progress) => update(item.id, (a) => ({ ...a, progress }))))
        .then((path) => update(item.id, (a) => ({ ...a, path, progress: 1 })))
        .catch(() => {
          remove(item.id);
          onError(kind === "video" ? "视频没传上去，再试一次" : "图片没传上去，再试一次");
        });
    }
  };

  function remove(id: string) {
    const gone = live.current.find((a) => a.id === id);
    if (gone) URL.revokeObjectURL(gone.preview);
    setItems((all) => all.filter((a) => a.id !== id));
  }

  const clear = () => {
    live.current.forEach((a) => URL.revokeObjectURL(a.preview));
    setItems([]);
  };

  return { items, add, remove, clear };
}

export type Attachments = ReturnType<typeof useAttachments>;

export const ACCEPT = ".jpg,.jpeg,.png,.mov,.mp4,.m4v";

/** 附件缩略图一排：没传完的显示进度，✕ 去掉 */
export function AttachmentStrip({ attachments }: { attachments: Attachments }) {
  if (attachments.items.length === 0) return null;
  return (
    <div className="flex gap-[6px] overflow-x-auto">
      {attachments.items.map((a) => (
        <div key={a.id} className="relative w-[56px] h-[56px] flex-none rounded-lg overflow-hidden bg-black" title={a.kind === "video" ? "视频" : "图片"}>
          {a.kind === "video"
            ? <video className="w-full h-full object-cover block" src={a.preview} muted preload="metadata" />
            : <img className="w-full h-full object-cover block" src={a.preview} alt="" />}
          {a.path == null && (
            <>
              <span className="absolute inset-0 grid place-items-center bg-black/45 text-white text-caption font-semibold tabular-nums">{a.progress > 0 ? `${Math.floor(a.progress * 100)}%` : "读取中"}</span>
              <span className="absolute left-0 bottom-0 h-[3px] bg-primary [transition:width_0.2s]" style={{ width: `${a.progress * 100}%` }} />
            </>
          )}
          <button className="absolute top-[2px] right-[2px] w-[18px] h-[18px] min-h-0 p-0 rounded-full bg-black/60 text-white text-[9px] leading-[18px]" aria-label="移除" onClick={() => attachments.remove(a.id)}>✕</button>
        </div>
      ))}
    </div>
  );
}

/** 引用一排：截了图的此刻带缩略图，✕ 去掉 */
function QuoteChips({ quotes, onRemove }: { quotes: CreationQuote[]; onRemove: (index: number) => void }) {
  if (quotes.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-[6px] mb-[8px]">
      {quotes.map((q, i) => (
        <span key={i} className="inline-flex items-center gap-[5px] max-w-full pt-[2px] pr-[4px] pb-[2px] pl-[8px] rounded-full bg-select text-xs" title={q.label}>
          {q.image && <img className="w-[22px] h-[22px] -ml-[4px] rounded-full object-cover" src={q.image} alt="" />}
          <span className="truncate">{q.label}</span>
          <button className="w-[18px] h-[18px] rounded-full text-muted-foreground text-caption hover:bg-muted hover:text-foreground" aria-label={`去掉引用 ${q.label}`} onClick={() => onRemove(i)}>✕</button>
        </span>
      ))}
    </div>
  );
}

export function Composer({ attachments, quotes, onRemoveQuote, textareaRef, onSend, draft }: {
  attachments: Attachments;
  /** 舞台上引用的，随这句话一起发 */
  quotes: CreationQuote[];
  onRemoveQuote: (index: number) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** 交给服务端；返回 true 才清空草稿。要等别的事（选账号）的返回 false，等到了再调 `clear` */
  onSend: (message: string, clear: () => void) => Promise<boolean>;
  /** 正在改的发布草稿 */
  draft?: { label: string; onLeave: () => void };
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const ready = canSend(text, attachments.items, sending, quotes.length);

  const send = async () => {
    if (!ready) return;
    setSending(true);
    const clear = () => {
      setText("");
      attachments.clear();
    };
    const ok = await onSend(composeMessage(text, attachments.items.map((a) => a.path!)), clear);
    setSending(false);
    if (ok) clear();
  };

  return (
    <div className="flex-none mt-[6px] mx-[14px] mb-[14px] bg-card rounded-xl pt-[12px] px-[14px] pb-[10px] flex flex-col gap-[8px] shadow-[0_0_0_1px_var(--border),0_4px_16px_rgba(0,0,0,0.05)]">
      {draft && (
        <div className="flex items-center gap-1.5">
          <Badge style={{ background: "#ff2442" }}>{draft.label}</Badge>
          <IconButton icon="close" label="不改草稿了" onClick={draft.onLeave} />
        </div>
      )}
      <QuoteChips quotes={quotes} onRemove={onRemoveQuote} />
      <AttachmentStrip attachments={attachments} />
      <Textarea
        className="max-h-[140px] min-h-[38px] resize-none rounded-none border-0 bg-transparent p-0 text-sm leading-[1.45] shadow-none focus-visible:ring-0 dark:bg-transparent"
        ref={textareaRef} rows={1} value={text} placeholder={quotes.length > 0 ? "说说引用的这里想怎么改…" : "说说想怎么改，或者把视频 / 图片拖进来、粘贴进来…"}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => { const files = pastedFiles(e); if (files) attachments.add(files); }}
        onKeyDown={(e) => {
          if (!shouldSend({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) return;
          e.preventDefault();
          void send();
        }}
      />
      <div className="flex items-center gap-[8px] text-xs">
        <Button variant="outline" size="sm" onClick={() => fileInput.current?.click()}>＋ 素材</Button>
        <input
          ref={fileInput} type="file" multiple accept={ACCEPT} hidden
          onChange={(e) => {
            attachments.add(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <span className="text-muted-foreground text-xs">拖进来或 ⌘V 粘贴就上传 · Enter 发送，Shift+Enter 换行</span>
        <span className="flex-1" />
        <Button size="sm" disabled={!ready} onClick={() => void send()}>{sending ? "发送中…" : "发送"}</Button>
      </div>
    </div>
  );
}
