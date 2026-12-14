import { useEffect, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { CREDENTIAL_PLATFORMS, PLATFORMS, platformInfo, type AppState } from "@shared/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { RequestSummary } from "./components/RequestSummary";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { invoke, usePushed } from "./api";
import { IconButton, PlatformMark } from "./components";

interface LoginState {
  platform: (typeof PLATFORMS)[number]["id"];
  mode: "web" | "paste" | "protocol" | "chrome";
  relogin: { id: string; nickname: string } | null;
  phase: "web" | "saving" | "failed";
  message: string | null;
  authorization: string | null;
  url: string;
}

const BAR = "h-[52px] flex-none flex items-center gap-[8px] px-[12px] border-b-[0.5px] border-border bg-card";
const FOOTER = "h-[30px] flex-none mt-auto flex items-center gap-[6px] px-[12px] border-t-[0.5px] border-border bg-card text-xs text-muted-foreground";
const PASTE = "flex-1 p-[20px] flex flex-col gap-[10px] max-w-[900px]";

/** 登录窗口的工具栏和底栏；中间的平台页面是主进程挂的 WebContentsView */
export function LoginWindow() {
  const state = usePushed<LoginState>("login-state", () => invoke<LoginState | null>("login:state"));
  const [text, setText] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  if (!state) return <div className={BAR} />;
  const info = platformInfo(state.platform);
  const sendCode = async () => {
    setBusy(true);
    try {
      await invoke("login:xiaomifengSendCode", phone.trim());
    } finally {
      setBusy(false);
    }
  };
  const protocolLogin = async () => {
    setBusy(true);
    try {
      await invoke("login:xiaomifengLogin", phone.trim(), code.trim());
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="h-screen flex flex-col">
      <div className={BAR}>
        <PlatformMark platform={state.platform} size={24} />
        <strong className="truncate text-base">{state.relogin ? `重新登录「${state.relogin.nickname}」` : info.label}</strong>
        <span className="flex-1" />
        {/* 网页是独立的 WebContentsView，原生选单才能浮在它上面。 */}
        <label className="relative inline-flex items-center gap-2 rounded-lg px-3 py-2 hover:bg-muted focus-within:ring-1">
          {state.mode === 'web' ? '其他方式' : state.mode === 'protocol' ? '手机号登录' : state.mode === 'paste' ? '粘贴登录信息' : '从 Chrome 导入'}
          <ChevronDown size={16} />
          <select aria-label="登录方式" className="absolute inset-0 opacity-0" value={state.mode}
            onChange={e => invoke('login:mode', e.target.value)}>
            {!CREDENTIAL_PLATFORMS.includes(state.platform) && <option value="web">网页登录</option>}
            {state.platform === 'xiaomifeng' && <option value="protocol">手机号登录</option>}
            <option value="paste">粘贴登录信息</option>
            {!CREDENTIAL_PLATFORMS.includes(state.platform) && <option value="chrome">从 Chrome 导入</option>}
          </select>
        </label>
        {state.mode === "web" && <Button variant="outline" onClick={() => invoke("login:reload")}><RefreshCw />刷新</Button>}
      </div>
      {state.mode === "protocol" && (
        <div className={PASTE}>
          <p className="text-muted-foreground">用小蜜蜂账号的手机号接收短信验证码。</p>
          <Input className="flex-1 min-w-50" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="11 位手机号" inputMode="tel" />
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <Button variant="outline" className="self-start" disabled={busy || !/^1\d{10}$/.test(phone.trim())} onClick={() => void sendCode()}>发送验证码</Button>
            <Input className="flex-1 min-w-50" value={code} onChange={(e) => setCode(e.target.value)} placeholder="短信验证码" inputMode="numeric" />
            <Button className="self-start" disabled={busy || !/^1\d{10}$/.test(phone.trim()) || !code.trim()} onClick={() => void protocolLogin()}>登录</Button>
          </div>
        </div>
      )}
      {state.mode === "chrome" && <ChromeImport label={info.label} />}
      {state.mode === "paste" && (
        <div className={PASTE}>
          <details className="text-muted-foreground">
            <summary>如何导入</summary>
            {CREDENTIAL_PLATFORMS.includes(state.platform)
              ? "粘贴导出的完整登录凭据，保存在本机。"
              : `从浏览器复制${info.label}的登录信息并完整粘贴。在原浏览器退出登录后，这里也可能失效。`}
            {state.platform === "douyin" && "抖音发布请用网页登录。"}
          </details>
          <Textarea className="min-h-55 field-sizing-fixed text-sm" value={text} onChange={e => setText(e.target.value)} placeholder="粘贴登录信息" />
          <Button className="self-start" disabled={!text.trim()} onClick={() => invoke("login:paste", text)}>导入并识别</Button>
        </div>
      )}
      <div className={FOOTER}>
        <PlatformMark platform={state.platform} size={14} />
        <span className={state.phase === "failed" ? "text-destructive" : ""}>
          {state.message && !/Cookie|JSON|URS|Agent Port|devchrome|127[.]0|Error:/.test(state.message)
            ? state.message : state.phase === "failed" ? "登录失败" : state.mode === "web" ? "扫码或在下面登录" : info.label}
          {state.authorization && ` · ${state.authorization}`}
        </span>
        <span className="flex-1" />

      </div>
    </div>
  );
}

interface BrowserState {
  accountId: string;
  nickname: string;
  platform: (typeof PLATFORMS)[number]["id"];
  url: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  shortcuts: Array<{ title: string; url: string }>;
}

/** 平台页面窗口的工具栏：前进后退、地址、常用页面 */
export function BrowserWindowChrome({ accountId }: { accountId: string }) {
  const state = usePushed<BrowserState>("browser-state", () => invoke<BrowserState | null>("browser:state", accountId));
  const [editing, setEditing] = useState<string | null>(null);
  if (!state) return <div className={BAR} />;
  const command = (name: string, url?: string) => invoke("browser:command", accountId, name, url);
  return (
    <div className="h-screen flex flex-col">
      <div className={BAR}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="后退" disabled={!state.canGoBack} onClick={() => command("back")}><ChevronLeft /></Button>
          </TooltipTrigger>
          <TooltipContent>后退</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="前进" disabled={!state.canGoForward} onClick={() => command("forward")}><ChevronRight /></Button>
          </TooltipTrigger>
          <TooltipContent>前进</TooltipContent>
        </Tooltip>
        <IconButton icon="refresh" label="刷新" spinning={state.loading} onClick={() => command("reload")} />
        <Input className="flex-1 font-mono min-w-50" value={editing ?? state.url} onFocus={() => setEditing(state.url)}
          onChange={(e) => setEditing(e.target.value)} onBlur={() => setEditing(null)}
          onKeyDown={(e) => { if (e.key === "Enter" && editing) { void command("load", editing); (e.target as HTMLInputElement).blur(); } }} />
        {state.shortcuts.map((s) => <Button key={s.title} variant="outline" onClick={() => command("load", s.url)}>{s.title}</Button>)}
      </div>
      <div className={FOOTER}>
        <PlatformMark platform={state.platform} size={14} />
        <span>「{state.nickname}」的登录状态与检测和发布共用。</span>
      </div>
    </div>
  );
}

/** 写前确认小窗 */
const CONFIRM = "h-screen p-3 flex flex-col gap-1";

export function ConfirmWindow({ state }: { state: AppState }) {
  const request = state.mcp.pending[0];
  if (!request) return <div className={CONFIRM}><p className="text-muted-foreground">没有待确认的操作</p></div>;
  return (
    <div className={CONFIRM}>
      <RequestSummary key={request.id} request={request} />
      <div className="flex justify-end gap-[8px] mt-[6px]">
        <Button variant="outline" onClick={() => invoke("confirm:resolve", request.id, false)}>拒绝</Button>
        <Button onClick={() => invoke("confirm:resolve", request.id, true)}>允许</Button>
      </div>
    </div>
  );
}

interface DebugChrome { name: string; port: number }

/**
 * 从开着调试端口的 Chrome（devchrome 起的）导入登录态：列出正在运行的，点一个就读它的 Cookie 导入；
 * 也可以手填端口。导入后和粘贴 Cookie 一样，由登录窗口自己认人。
 */
function ChromeImport({ label }: { label: string }) {
  const [chromes, setChromes] = useState<DebugChrome[] | null>(null);
  const [port, setPort] = useState("9222");
  const [busy, setBusy] = useState<number | null>(null);
  const load = () => {
    setChromes(null);
    void invoke<DebugChrome[]>("login:chromes").then(setChromes).catch(() => setChromes([]));
  };
  useEffect(load, []);
  const take = async (p: number) => {
    setBusy(p);
    try {
      await invoke("login:importChrome", p);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className={PASTE}>
      <details className="text-muted-foreground">
        <summary>如何导入</summary>先在 Chrome 登录{label}，再选择对应的浏览器。退出原账号后，这里也会失效。
      </details>
      <div className="flex flex-col gap-2">
        {chromes == null && <span className="text-muted-foreground text-xs">正在查找 Chrome…</span>}
        {chromes?.length === 0 && <span className="text-muted-foreground text-xs">没有找到可导入的 Chrome</span>}
        {chromes?.map((c) => (
          <Button key={c.port} variant="outline" className="justify-start self-start" disabled={busy != null} onClick={() => void take(c.port)}>
            {busy === c.port ? "正在导入…" : `从「${c.name}」导入`}
          </Button>
        ))}
      </div>
      <Button variant="ghost" className="self-start" onClick={load}>重新查找</Button>
      <details><summary>高级</summary>
        <div className="flex items-center gap-2">
        <Input className="w-28" value={port} onChange={(e) => setPort(e.target.value)} placeholder="端口" inputMode="numeric" />
        <Button variant="outline" className="self-start" disabled={busy != null || !/^\d{2,5}$/.test(port.trim())} onClick={() => void take(Number(port.trim()))}>从这个端口导入</Button>
        </div>
      </details>
    </div>
  );
}
