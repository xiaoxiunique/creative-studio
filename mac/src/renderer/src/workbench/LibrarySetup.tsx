import { useEffect, useState } from "react";
import { ArrowRight, ArrowUpRight, Check, ChevronLeft, CircleAlert, Folder, FolderOpen, RefreshCw, TriangleAlert } from "lucide-react";
import type { AgentCheck, AgentId, LibraryConfig, LibraryFolder } from "@shared/library";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { bridge, invoke } from "../api";
import { request } from "../creation/client";
import { Brand, PlatformMark } from "../components";
import { agentGroups, canApply, canSelect, suggestedAgent, tools } from "./library";

type Destination = "accounts" | "creation";
type Done = (mode: Destination) => void;
type Status = { ok: boolean; status: number; data: LibraryConfig; error?: string };

export async function libraryStatus() {
  if (bridge.demo) return null;
  // 后端刚被拉起时可能还没有监听。离线、远程和旧版本后端均保留原来的工作台。
  for (let i = 0; ; i++) {
    const result = await invoke<Status | null>("library:status");
    if (!result || result.status !== 0 || i === 8) return result;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

function useLibrary(config: LibraryConfig) {
  const [folder, setFolder] = useState<LibraryFolder | null>(config.root ? { root: config.root, kind: "existing" } : null);
  const [agent, setAgent] = useState<AgentId | null>(config.agent);
  const [agents, setAgents] = useState<AgentCheck[]>([]);
  const [ffmpeg, setFfmpeg] = useState(config.ffmpeg);
  const [checking, setChecking] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function detect() {
    setChecking(true);
    setError("");
    try {
      const result = await request<{ agents: AgentCheck[]; ffmpeg: boolean }>("GET", "/api/setup/agents");
      setAgents(result.agents);
      setAgent(current => suggestedAgent(result.agents, current));
      setFfmpeg(result.ffmpeg);
    } catch {
      setError("未能检测制作工具，请重新检测。");
    } finally {
      setChecking(false);
    }
  }
  useEffect(() => { void detect(); }, []);
  async function choose() {
    try {
      const next = await invoke<LibraryFolder | null>("library:choose");
      if (next) { setFolder(next); setError(""); }
    } catch {
      setError("读不到这个目录，请检查访达中的权限后重试。");
    }
  }
  async function save(onDone: Done, mode: Destination) {
    if (!folder || saving) return;
    setSaving(true);
    setError("");
    try {
      await request("POST", "/api/setup", { root: folder.root, agent });
      onDone(mode);
    } catch (e) {
      setError(e instanceof Error ? e.message : "没有保存成功，请重试。");
      setSaving(false);
    }
  }
  const ready = !checking && !saving && canApply(config, folder, agent, agents);
  return { folder, choose, agent, setAgent, agents, ffmpeg, checking, detect, saving, save, error, ready };
}
type Form = ReturnType<typeof useLibrary>;

function Directory({ form }: { form: Form }) {
  const { folder, choose } = form;
  return <section className="rounded-xl border bg-card">
    <div className="flex min-h-20 items-center gap-4 px-5 py-4">
      <FolderOpen className="size-8 shrink-0 text-muted-foreground" strokeWidth={1.5} />
      <div className="min-w-0 flex-1">
        <h3 className="text-base font-medium">{folder ? folder.root.split("/").pop() || "/" : "作品库目录"}</h3>
        <p className="mt-1 select-text break-all text-xs leading-5 text-muted-foreground">{folder?.root ?? "选择本机文件夹，也可以在访达中创建一个新文件夹。"}</p>
      </div>
      <Button variant="outline" disabled={form.saving} onClick={choose}>{folder ? "更换目录…" : "选择目录…"}</Button>
    </div>
    {folder && <div className={cn("flex items-center gap-2 border-t px-5 py-3 text-sm", folder.kind === "occupied" ? "text-destructive" : "text-muted-foreground")}>
      {folder.kind === "occupied" ? <CircleAlert size={16} /> : <Check size={16} className="text-success" />}
      {folder.kind === "existing" ? "已找到 projects 文件夹，将沿用现有作品库。" : folder.kind === "empty"
        ? "空目录。保存时会添加制作规则、构建脚本和项目文件夹。" : "目录中已有其他文件，请改选空目录或含 projects 的作品库。"}
    </div>}
  </section>;
}

function Dependencies({ form }: { form: Form }) {
  if (form.ffmpeg) return null;
  return <div className="flex items-start gap-2 rounded-lg bg-fill-warning p-3 text-sm leading-6 text-warning">
    <TriangleAlert size={17} className="mt-1 shrink-0" />
    <p>起步模板需要 ffmpeg 和 ffprobe。可用 Homebrew 安装 <code className="select-text">brew install ffmpeg</code>，
      <a className="underline" href="https://formulae.brew.sh/formula/ffmpeg" target="_blank" rel="noreferrer">查看安装说明</a>。安装后请重新检测。</p>
  </div>;
}

function AgentPicker({ form }: { form: Form }) {
  const { primary, others } = agentGroups(form.agents);
  const option = (a: AgentCheck) => {
    const tool = tools[a.id];
    const enabled = canSelect(a);
    return <div key={a.id} className="flex min-h-[66px] items-center gap-3 border-t px-5">
      <label className={cn("flex flex-1 items-center gap-3 self-stretch", enabled ? "cursor-pointer" : "text-muted-foreground")}>
        <input type="radio" className="size-4 accent-primary" name="agent" aria-label={tool.label}
          checked={form.agent === a.id} disabled={!enabled || form.saving} onChange={() => form.setAgent(a.id)} />
        <span className="flex flex-col gap-0.5">
          <b className="font-medium">{tool.label}</b>
          {a.id === "agy" && <span className="text-xs text-muted-foreground">手动发布需要切换到 Claude Code 或 Codex。</span>}
          {a.status === "signedOut" && <span className="text-xs">请先运行 <code className="select-text">{tool.login}</code>，然后重新检测。</span>}
          {a.status === "missing" && <span className="text-xs">{tool.install}</span>}
        </span>
      </label>
      <span className={cn("text-xs text-muted-foreground", (a.status === "ready" || a.status === "configured") && "text-success")}>
        {{ ready: "已安装 · 已登录", configured: "已安装 · 已配置模型", signedOut: "已安装 · 未登录", unknown: "已安装 · 登录状态未知", missing: "未安装" }[a.status]}
      </span>
      {a.status === "missing" && tool.url && <a className="flex items-center gap-0.5 text-xs hover:underline" href={tool.url} target="_blank" rel="noreferrer">安装说明<ArrowUpRight size={13} /></a>}
    </div>;
  };
  return <section className="overflow-hidden rounded-xl border bg-card">
    <div className="flex items-center justify-between gap-2 px-5 py-2.5">
      <h3 className="font-medium">默认 Agent</h3>
      <Button size="sm" variant="ghost" disabled={form.checking || form.saving} onClick={form.detect}>
        <RefreshCw className={cn("size-3.5", form.checking && "animate-spin")} />{form.checking ? "正在检测…" : "重新检测"}
      </Button>
    </div>
    {primary.map(option)}
    {others.length > 0 && <div role="group" aria-label="其他">
      <h4 className="border-t bg-muted/50 px-5 py-2 text-xs font-medium text-muted-foreground">其他</h4>
      {others.map(option)}
    </div>}
  </section>;
}

function ErrorLine({ form }: { form: Form }) {
  return form.error ? <p role="alert" className="text-sm text-destructive">{form.error}</p> : null;
}

const steps = ["作品库", "默认 Agent", "平台账号"];
const titles = ["选择作品库目录", "谁来做第一条片？", "登录平台账号"];
const descriptions = [
  "脚本、素材和每一版成片都保存在这里。可以从空目录开始，也可以接着做已有项目。",
  "默认 Agent 负责制片、计划对话、选题排期和发布。新项目可以单独指定制作工具。",
  "登录后可以核对账号、文案和时间再发布。只想先做片，可以跳过这一步。",
];

export function FirstRun({ config, onDone }: { config: LibraryConfig; onDone: Done }) {
  const form = useLibrary(config);
  const [step, setStep] = useState(0);
  return <div className="workbench flex h-screen">
    <aside className="flex w-[clamp(232px,22vw,300px)] flex-none flex-col border-r bg-side px-7 pb-7 pt-16 [-webkit-app-region:drag]">
      <div className="mb-12 flex items-center gap-3"><Brand size={42} /><strong className="text-xl">拍板</strong></div>
      <ol className="space-y-1.5 [-webkit-app-region:no-drag]">
        {steps.map((label, i) => <li key={label}>
          <button aria-current={i === step ? "step" : undefined} disabled={i >= step || form.saving} onClick={() => setStep(i)}
            className={cn("flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm", i === step && "bg-select font-medium", i > step && "text-muted-foreground", i < step && "hover:bg-fill")}>
            <span className={cn("grid size-6 place-items-center rounded-full border text-xs tabular-nums", i === step && "border-primary bg-primary text-primary-foreground")}>
              {i < step ? <Check size={14} /> : i + 1}
            </span>{label}
          </button>
        </li>)}
      </ol>
      <p className="mt-auto text-xs leading-5 text-muted-foreground">之后可在「设置 → 作品库」更换目录和默认 Agent。</p>
    </aside>
    <main className="flex min-w-0 flex-1 flex-col overflow-auto bg-background">
      <div className="h-12 shrink-0 [-webkit-app-region:drag]" />
      <div className="mx-auto flex w-full max-w-[760px] flex-1 flex-col px-10 pb-12 pt-[clamp(16px,7vh,80px)]">
        <h1 className="text-[28px] font-semibold tracking-tight">{titles[step]}</h1>
        <p className="mb-7 mt-2 text-sm leading-6 text-muted-foreground">{descriptions[step]}</p>
        <div className="flex flex-col gap-4" key={step}>
          {step === 0 && <>
            <Directory form={form} />
            <div className="flex gap-3 px-1 pt-1 text-sm leading-6 text-muted-foreground">
              <Folder size={17} className="mt-1 shrink-0" />
              <div><p className="font-medium text-foreground">第一次做片</p>选空目录后，拍板会准备一份起步模板。Agent 写分镜和插图，Mac 负责排字幕、配音和合成。</div>
            </div>
          </>}
          {step === 1 && <>
            <AgentPicker form={form} />
            {!form.checking && !form.agents.some(canSelect) && <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <span>暂时没有可用的制作工具。安装并登录后，点「重新检测」。</span>
              <Button variant="link" onClick={() => onDone("accounts")}>先管理账号</Button>
            </div>}
          </>}
          {step === 2 && <>
            <section className="rounded-xl border bg-card p-5">
              <div className="mb-4 flex items-center gap-3">{["douyin", "channels", "xiaohongshu", "bilibili", "kuaishou", "youtube"].map(p => <PlatformMark key={p} platform={p} size={32} />)}</div>
              <h3 className="text-base font-medium">发布时再选账号</h3>
              <p className="mt-1 text-sm leading-6 text-muted-foreground">在「账号」里添加你要用的平台。拍板会自动连接本机的发布服务，运营时钟默认关闭。</p>
            </section>
            <dl className="grid grid-cols-[100px_minmax(0,1fr)] gap-y-3 px-1 py-2 text-sm">
              <dt className="text-muted-foreground">作品库</dt><dd className="break-all">{form.folder?.root}</dd>
              <dt className="text-muted-foreground">默认 Agent</dt><dd>{form.agent && tools[form.agent].label}</dd>
            </dl>
          </>}
          {step < 2 && <Dependencies form={form} />}
          <ErrorLine form={form} />
        </div>
        <div className="mt-auto pt-8">
          <div className="flex items-center gap-3 border-t pt-5">
            {step > 0 && <Button variant="ghost" disabled={form.saving} onClick={() => setStep(step - 1)}><ChevronLeft />上一步</Button>}
            <span className="flex-1" />
            {step < 2 ? <Button disabled={step === 0 ? !form.folder || form.folder.kind === "occupied" : !form.ready} onClick={() => setStep(step + 1)}>下一步<ArrowRight /></Button>
              : <>
                <Button variant="outline" disabled={!form.ready} onClick={() => form.save(onDone, "accounts")}>去账号登录</Button>
                <Button disabled={!form.ready} onClick={() => form.save(onDone, "creation")}>{form.saving ? "正在保存…" : "跳过，进入创作"}<ArrowRight /></Button>
              </>}
          </div>
        </div>
      </div>
    </main>
  </div>;
}

function EditLibrary({ config, onDone }: { config: LibraryConfig; onDone: Done }) {
  const form = useLibrary(config);
  return <div className="flex max-w-[760px] flex-col gap-4">
    <Directory form={form} />
    <AgentPicker form={form} />
    <Dependencies form={form} />
    <p className="text-sm text-muted-foreground">更换目录会切换项目和运营计划，原目录的内容会保留。更换默认 Agent 后，新项目、运营计划和手动发布会使用新选择。已有项目的制作工具保持不变。</p>
    <ErrorLine form={form} />
    <div><Button disabled={!form.ready} onClick={() => form.save(onDone, "creation")}>{form.saving ? "正在保存…" : "保存并进入创作"}</Button></div>
  </div>;
}

export function LibrarySettings({ onDone }: { onDone: Done }) {
  const [status, setStatus] = useState<Status | null>();
  useEffect(() => { void libraryStatus().then(setStatus).catch(() => setStatus(null)); }, []);
  if (status === undefined) return <p>正在读取设置…</p>;
  if (!status?.ok) return <p>{status?.error || "请在连接本机拍板服务后设置作品库。"}</p>;
  return <EditLibrary config={status.data} onDone={onDone} />;
}
