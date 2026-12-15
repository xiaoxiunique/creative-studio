import { Check, ChevronLeft, ChevronRight, Plus, Sparkles } from "lucide-react";
/**
 * 「＋ 新项目」（照 NewProjectSheet.swift）：定风格、比例、配音、模型，说想做什么，可以带素材；
 * 「开始做」后服务端起名建项目，这边切到新项目。素材和输入框一样马上上传（useAttachments），
 * 发出去的是文字后面每个上传路径一行（composeMessage）。
 */
import { useCallback, useContext, useEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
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

/** 风格卡片：统一 84×112（3:4），选中的（按钮 aria-pressed）描边、右上角打勾，名字单行省略 */
const STYLE_THUMB = "relative w-[84px] h-[112px] rounded-lg overflow-hidden ring-1 ring-border [&>img]:object-cover transition-shadow group-hover:ring-foreground/25 group-aria-pressed:ring-2 group-aria-pressed:ring-primary";
const STYLE = "relative group flex-none w-[84px] p-0 border-none bg-transparent flex flex-col gap-1.5 text-left text-xs text-muted-foreground aria-pressed:text-foreground aria-pressed:font-medium outline-none focus-visible:[&>div]:ring-2 focus-visible:[&>div]:ring-ring/50";
const CHECK = "absolute right-1.5 top-1.5 z-10 hidden size-4 rounded-full bg-primary p-0.5 text-primary-foreground group-aria-pressed:block";
const LABEL = "text-xs font-medium text-muted-foreground";
/** 次要设置一行：标签在左、控件在右 */
const ROW = "grid grid-cols-[56px_1fr] items-center gap-x-3 px-3 py-2";

/** 横向滚动的风格条：哪边还有内容，哪边就渐隐并亮起箭头 */
function useEdges() {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setEdges({ start: el.scrollLeft <= 1, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 });
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);
  const page = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * (ref.current.clientWidth - 84), behavior: "smooth" });
  return { ref, edges, measure, page };
}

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

  const strip = useEdges();
  const measureStrip = strip.measure;
  useEffect(measureStrip, [styles.length, measureStrip]);
  const fade = cn(
    !strip.edges.start && !strip.edges.end && "[mask-image:linear-gradient(to_right,transparent,black_28px,black_calc(100%-28px),transparent)]",
    !strip.edges.start && strip.edges.end && "[mask-image:linear-gradient(to_right,transparent,black_28px)]",
    strip.edges.start && !strip.edges.end && "[mask-image:linear-gradient(to_right,black_calc(100%-28px),transparent)]",
  );

  return (
    // 离开创作模式时先收起（弹层在 body 上，不跟着创作栏隐藏）；Esc 由上面的监听处理
    <Dialog open={active} onOpenChange={(open) => !open && !submitting && onClose()}>
      <DialogContent
        showCloseButton={false} aria-describedby={undefined} onEscapeKeyDown={(e) => e.preventDefault()}
        className="flex max-h-[min(720px,90vh)] flex-col gap-0 overflow-hidden p-0 [-webkit-app-region:no-drag] sm:max-w-[560px]"
      >
        <DialogHeader className="flex-row items-center px-5 pt-4 pb-2">
          <DialogTitle>新建项目</DialogTitle>
          <span className="flex-1" />
          <IconButton icon="close" label="取消" disabled={submitting} onClick={onClose} />
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 pt-1 pb-5">
          <section className="flex flex-col gap-2">
            <label htmlFor="new-project-request" className={LABEL}>想做什么</label>
            <Textarea
              id="new-project-request"
              className="min-h-[96px] resize-none leading-[1.5] field-sizing-content max-h-[200px]" rows={4} value={request} autoFocus
              placeholder="比如：讲讲 1898 年左拉的《我控诉》，一分钟，竖屏"
              onChange={(e) => setRequest(e.target.value)}
              onPaste={(e) => { const files = pastedFiles(e); if (files) attachments.add(files); }}
            />
            <AttachmentStrip attachments={attachments} />
          </section>

          <section className="flex flex-col gap-2">
            <div className="flex h-6 items-center">
              <h4 className={cn(LABEL, "m-0")}>风格</h4>
              <span className="flex-1" />
              {!(strip.edges.start && strip.edges.end) && (
                <>
                  <Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label="往前" disabled={strip.edges.start} onClick={() => strip.page(-1)}><ChevronLeft /></Button>
                  <Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label="往后" disabled={strip.edges.end} onClick={() => strip.page(1)}><ChevronRight /></Button>
                </>
              )}
            </div>
            <div ref={strip.ref} onScroll={strip.measure} className={cn("-mx-1 flex gap-3 overflow-x-auto px-1 pt-1 pb-1 [scrollbar-width:none]", fade)}>
              <button className={STYLE} aria-pressed={spec.style == null} title="自由发挥" onClick={() => setSpec((s) => ({ ...s, style: null }))}>
                <div className={cn(STYLE_THUMB, "grid place-items-center text-muted-foreground bg-muted")}><Sparkles className="size-6" /></div>
                <Check className={CHECK} />
                <span className="truncate">自由发挥</span>
              </button>
              {styles.map((style) => (
                <button key={style.id} className={STYLE} aria-pressed={spec.style === style.id} title={style.title} onClick={() => setSpec((s) => ({ ...s, style: style.id }))}>
                  <Check className={CHECK} />
                  <StyleThumb style={style} config={creation.config} />
                  <span className="truncate">{style.title}</span>
                </button>
              ))}
            </div>
            <p className="m-0 line-clamp-2 text-xs text-muted-foreground">{styleNote}</p>
          </section>

          <section className="flex flex-col gap-2">
            <h4 className={cn(LABEL, "m-0")}>设置</h4>
            <div className="divide-y rounded-lg border">
              <div className={ROW}>
                <span className={LABEL}>比例</span>
                <ToggleGroup type="single" variant="outline" size="sm" value={spec.ratio} onValueChange={(r) => r && setSpec((s) => ({ ...s, ratio: r }))}>
                  {RATIOS.map((r) => (
                    <ToggleGroupItem key={r} value={r} className="w-14">{r}</ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
              <div className={ROW}>
                <span className={LABEL}>配音</span>
                <Select value={spec.voice} onValueChange={(id) => setSpec((s) => ({ ...s, voice: id }))}>
                  <SelectTrigger size="sm" className="w-[240px]"><SelectValue placeholder="默认配音" /></SelectTrigger>
                  <SelectContent>
                    {voices.map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        <span>{v.title}</span>
                        {v.summary && <span className="text-xs text-muted-foreground">{v.summary}</span>}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {models.length > 1 && (
                <div className={ROW}>
                  <span className={LABEL}>{models.some(m => m.id.startsWith("agent:")) ? "制作 Agent" : "模型"}</span>
                  <div className="flex min-w-0 items-center gap-3">
                    {/* 默认模型的 id 是空串，Select 把空串当「没选」，界面上用 default 代替 */}
                    <Select value={spec.model || "default"} onValueChange={(id) => setSpec((s) => ({ ...s, model: id === "default" ? "" : id }))}>
                      <SelectTrigger size="sm" className="w-[240px]"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {models.map((m) => (
                          <SelectItem key={m.id || "default"} value={m.id || "default"}>{m.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <span className="min-w-0 text-xs text-muted-foreground">项目后续修改沿用本次选择</span>
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>

        <DialogFooter className="m-0 flex-row items-center px-5 py-3">
          <Button variant="outline" size="sm" disabled={submitting} onClick={() => fileInput.current?.click()}><Plus />素材</Button>
          <input
            ref={fileInput} type="file" multiple accept={ACCEPT} hidden
            onChange={(e) => {
              attachments.add(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
          {error ? <span className="text-destructive min-w-0 overflow-hidden text-ellipsis line-clamp-2 text-xs">{error}</span> : <span className="min-w-0 truncate text-muted-foreground text-xs">图片 / 视频也可以直接拖进来或粘贴</span>}
          <span className="flex-1" />
          <Button variant="outline" size="sm" disabled={submitting} onClick={onClose}>取消</Button>
          <Button size="sm" disabled={!ready} onClick={() => void submit()}>{submitting ? "正在建…" : "开始做"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
