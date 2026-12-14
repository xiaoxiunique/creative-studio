/**
 * 「＋ 新项目」（照 NewProjectSheet.swift）：定风格、比例、配音、模型，说想做什么，可以带素材；
 * 「开始做」后服务端起名建项目，这边切到新项目。素材和输入框一样马上上传（useAttachments），
 * 发出去的是文字后面每个上传路径一行（composeMessage）。
 */
import { useContext, useEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { IconButton } from "../components";
import { mediaUrl, models as listModels, type AmuxConfig } from "./client";
import { pastedFiles } from "../files";
import { ACCEPT, AttachmentStrip, useAttachments } from "./Composer";
import { CreationActive } from "./Cards";
import { canSend, escapeCloses } from "./composing";
import type { Creation } from "./CreationMode";
import { placeholderGradient, Thumb } from "./ProjectList";
import { composeMessage } from "./rules";
import { DEFAULT_SPEC, FALLBACK_VOICES, RATIOS, pickVoice, type CreationModel, type CreationSpec, type CreationStyle, type CreationVoice } from "./types";

/** 选中的风格（按钮 aria-pressed）描蓝边、右上角打勾 */
const STYLE_THUMB = "relative w-[96px] h-[128px] rounded-lg overflow-hidden border-[0.5px] border-border [&>img]:object-cover group-aria-pressed:border-[3px] group-aria-pressed:border-primary group-aria-pressed:after:content-['✓'] group-aria-pressed:after:absolute group-aria-pressed:after:top-[5px] group-aria-pressed:after:right-[5px] group-aria-pressed:after:w-[18px] group-aria-pressed:after:h-[18px] group-aria-pressed:after:rounded-full group-aria-pressed:after:bg-primary group-aria-pressed:after:text-primary-foreground group-aria-pressed:after:text-caption group-aria-pressed:after:grid group-aria-pressed:after:place-items-center";
const STYLE = "group flex-none w-[96px] p-0 whitespace-normal border-none bg-transparent flex flex-col gap-[6px] text-left text-xs min-h-0 font-normal";
const SECTION = "flex flex-col gap-[8px]";
const SECTION_TITLE = "m-0 text-sm font-semibold text-muted-foreground";

function StyleThumb({ style, config }: { style: CreationStyle; config: AmuxConfig | null }) {
  if (config && !style.cover && style.output) {
    return (
      <div className={STYLE_THUMB} style={{ background: placeholderGradient(style.project) }}>
        <video className="w-full h-full object-cover block" src={`${mediaUrl(config, style.project, style.output)}#t=3`} preload="metadata" muted playsInline />
      </div>
    );
  }
  return <Thumb className={STYLE_THUMB} name={style.project} url={config && style.cover ? mediaUrl(config, style.project, style.cover) : undefined} />;
}

export function NewProject({ creation, dropRef, onClose, onCreated }: {
  creation: Creation;
  /** 开着时拖进创作栏的文件交给这里 */
  dropRef: RefObject<((files: File[]) => void) | null>;
  onClose: () => void;
  onCreated: (name: string) => void;
}) {
  const [spec, setSpec] = useState<CreationSpec>(DEFAULT_SPEC);
  const [styles, setStyles] = useState<CreationStyle[]>([]);
  const [voices, setVoices] = useState<CreationVoice[]>([]);
  const [models, setModels] = useState<CreationModel[]>([]);
  const [request, setRequest] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attachments = useAttachments(creation.upload, setError);
  const fileInput = useRef<HTMLInputElement>(null);
  const ready = request.trim() !== "" && canSend(request, attachments.items, submitting);

  useEffect(() => {
    let live = true;
    creation.voices()
      .then((list) => (list.length ? list : FALLBACK_VOICES))
      .catch(() => FALLBACK_VOICES)
      .then((list) => {
        if (!live) return;
        setVoices(list);
        setSpec((s) => ({ ...s, voice: pickVoice(s.voice, list) }));
      });
    creation.styles().then((list) => live && setStyles(list)).catch(() => {});
    // 老的 amux 没有这个接口：不显示模型，用默认
    listModels().then((list) => live && setModels(list)).catch(() => {});
    return () => { live = false; };
  }, [creation.voices, creation.styles]);

  const add = attachments.add;
  useEffect(() => {
    dropRef.current = add;
    return () => { if (dropRef.current === add) dropRef.current = null; };
  }, [dropRef, add]);

  const active = useContext(CreationActive);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => escapeCloses(e, active, submitting) && onClose();
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose, submitting, active]);

  const submit = async () => {
    if (!ready) return;
    setSubmitting(true);
    setError(null);
    try {
      const name = await creation.create(composeMessage(request, attachments.items.map((a) => a.path!)), [], spec);
      attachments.clear();
      onCreated(name);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSubmitting(false);
    }
  };

  const picked = spec.style ? styles.find((s) => s.id === spec.style) : undefined;
  const styleNote = picked ? picked.summary : "不参考仓库里已有的视频，按内容重新设计。";

  return (
    // 离开创作模式时先收起（弹层在 body 上，不跟着创作栏隐藏）；Esc 由上面的监听处理
    <Dialog open={active} onOpenChange={(open) => !open && !submitting && onClose()}>
      <DialogContent
        showCloseButton={false} aria-describedby={undefined} onEscapeKeyDown={(e) => e.preventDefault()}
        className="flex max-h-[90vh] flex-col gap-3 overflow-y-auto [-webkit-app-region:no-drag] sm:max-w-[480px]"
      >
        <DialogHeader className="flex-row items-center">
          <DialogTitle>新建项目</DialogTitle>
          <span className="flex-1" />
          <IconButton icon="close" label="取消" disabled={submitting} onClick={onClose} />
        </DialogHeader>

        <section className={SECTION}>
          <h4 className={SECTION_TITLE}>风格</h4>
          <div className="flex gap-[10px] overflow-x-auto pb-[4px]">
            <button className={STYLE} aria-pressed={spec.style == null} onClick={() => setSpec((s) => ({ ...s, style: null }))}>
              <div className={cn(STYLE_THUMB, "grid place-items-center text-2xl text-muted-foreground bg-[linear-gradient(135deg,color-mix(in_srgb,var(--foreground)_14%,transparent),color-mix(in_srgb,var(--foreground)_6%,transparent))]")}>✦</div>
              <span className={cn("line-clamp-2", spec.style == null && "font-semibold")}>自由发挥</span>
            </button>
            {styles.map((style) => (
              <button key={style.id} className={STYLE} aria-pressed={spec.style === style.id} onClick={() => setSpec((s) => ({ ...s, style: style.id }))}>
                <StyleThumb style={style} config={creation.config} />
                <span className={cn("line-clamp-2", spec.style === style.id && "font-semibold")}>{style.title}</span>
              </button>
            ))}
          </div>
          <p className="text-muted-foreground text-xs">{styleNote}</p>
        </section>

        <section className={SECTION}>
          <h4 className={SECTION_TITLE}>比例</h4>
          <ToggleGroup type="single" variant="outline" className="flex-wrap" value={spec.ratio} onValueChange={(r) => r && setSpec((s) => ({ ...s, ratio: r }))}>
            {RATIOS.map((r) => (
              <ToggleGroupItem key={r} value={r}>{r}</ToggleGroupItem>
            ))}
          </ToggleGroup>
        </section>

        <section className={SECTION}>
          <h4 className={SECTION_TITLE}>配音</h4>
          <ToggleGroup type="single" variant="outline" className="flex-wrap" value={spec.voice} onValueChange={(id) => id && setSpec((s) => ({ ...s, voice: id }))}>
            {voices.map((v) => (
              <ToggleGroupItem key={v.id} value={v.id} className="h-auto flex-col items-start gap-px py-1.5">
                <span>{v.title}</span>
                {v.summary && <small className="text-muted-foreground text-[10.5px] font-normal">{v.summary}</small>}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </section>

        {models.length > 1 && (
          <section className={SECTION}>
            <h4 className={SECTION_TITLE}>模型</h4>
            {/* 默认模型的 id 是空串，ToggleGroup 把空串当「没选」，界面上用 default 代替 */}
            <ToggleGroup type="single" variant="outline" className="flex-wrap" value={spec.model || "default"}
              onValueChange={(id) => id && setSpec((s) => ({ ...s, model: id === "default" ? "" : id }))}>
              {models.map((m) => (
                <ToggleGroupItem key={m.id || "default"} value={m.id || "default"}>{m.label}</ToggleGroupItem>
              ))}
            </ToggleGroup>
            <p className="text-muted-foreground text-xs">项目以后每一轮修改都用这个模型。</p>
          </section>
        )}

        <section className={SECTION}>
          <h4 className={SECTION_TITLE}>想做什么</h4>
          <Textarea
            className="min-h-[84px] resize-y leading-[1.45] field-sizing-fixed" rows={4} value={request} autoFocus
            placeholder="比如：做一个 30 秒的搬小书宣传片，节奏轻快"
            onChange={(e) => setRequest(e.target.value)}
            onPaste={(e) => { const files = pastedFiles(e); if (files) attachments.add(files); }}
          />
          <AttachmentStrip attachments={attachments} />
        </section>

        <DialogFooter className="flex-row items-center">
          <Button variant="outline" size="sm" disabled={submitting} onClick={() => fileInput.current?.click()}>＋ 素材</Button>
          <input
            ref={fileInput} type="file" multiple accept={ACCEPT} hidden
            onChange={(e) => {
              attachments.add(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
          {error ? <span className="text-destructive overflow-hidden text-ellipsis line-clamp-2 text-xs">{error}</span> : <span className="text-muted-foreground text-xs">图片 / 视频也可以直接拖进来或粘贴</span>}
          <span className="flex-1" />
          <Button variant="outline" size="sm" disabled={submitting} onClick={onClose}>取消</Button>
          <Button size="sm" disabled={!ready} onClick={() => void submit()}>{submitting ? "正在建…" : "开始做"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
