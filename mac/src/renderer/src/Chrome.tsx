import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { CREDENTIAL_PLATFORMS, PLATFORMS, platformInfo, type AppState } from "@shared/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { invoke, useAppState, usePushed } from "./api";
import { IconButton, PlatformBadge } from "./components";

interface LoginState {
  platform: (typeof PLATFORMS)[number]["id"];
  mode: "web" | "paste" | "protocol" | "chrome";
  relogin: { id: string; nickname: string } | null;
  phase: "web" | "saving" | "failed";
  message: string | null;
  authorization: string | null;
  url: string;
}

const HINT: Record<string, string> = {
  xiaohongshu: "在下面的页面里扫码或手机号登录小红书，登录后自动识别账号",
  douyin: "在下面的抖音创作者中心扫码登录，登录后自动识别账号；之后的检测和发布都在这个浏览器环境里",
  xianyu: "在下面的页面里登录闲鱼（淘宝账号），登录后自动识别账号",
  channels: "电脑上的微信开着时页面会显示「微信快捷登录」，点它后在微信里允许；也可以扫码",
  xiaomifeng: "用小蜜蜂账号手机号接收短信验证码，走 URS 协议登录；也可以切到「粘贴凭据」导入安卓端导出的 state.json",
  zuiyou: "最右没有网页登录：粘贴 zuiyou_account.json（androids/zuiyou/tools/zuiyou.py 的 import / login 生成）",
  threads: "在下面的页面登录 Threads（Instagram 账号），登录后自动识别账号",
  weibo: "点下面的「微信登录」再点「微信快捷登录」，或用微博 App 扫码，登录后自动识别账号",
  wechat_mp: "点登录框里的「微信快捷登录」（电脑上的微信要开着），或切到扫码，用公众号管理员的微信登录，登录后自动识别账号",
  toutiao: "勾选协议后点「微信登录」再点「微信快捷登录」，或用今日头条 App 扫码，登录后自动识别账号",
  kuaishou: "点「微信快捷登录」或用微信扫码，登录后会自动进创作者中心并识别账号",
  bilibili: "在下面的页面扫码或密码登录哔哩哔哩，登录后自动识别账号",
  youtube: "在下面的页面登录 Google 账号进入 YouTube Studio，登录后自动识别频道；Google 提示「此浏览器或应用可能不安全」时切到「粘贴 Cookie」",
};

const BAR = "h-[52px] flex-none flex items-center gap-[8px] px-[12px] border-b-[0.5px] border-line bg-panel";
const FOOTER = "h-[30px] flex-none mt-auto flex items-center gap-[6px] px-[12px] border-t-[0.5px] border-line bg-panel text-[12px] text-fg-muted";
const PASTE = "flex-1 p-[20px] flex flex-col gap-[10px] max-w-[900px]";

const CREDENTIAL_HINT = "把 SDK 导出的 JSON 完整粘贴到下面，点「导入并识别」。这只是本机保存的登录凭据，不会上传；文件权限 0600。";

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
        {state.relogin ? (
          <span className="flex items-center gap-[6px] font-semibold"><PlatformBadge platform={state.platform} /> 重新登录「{state.relogin.nickname}」</span>
        ) : (
          <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={state.platform} onValueChange={(v) => v && invoke("login:select", v)}>
            {PLATFORMS.map((p) => (
              <ToggleGroupItem key={p.id} value={p.id}>
                <PlatformBadge platform={p.id} size={14} /> {p.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
        <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={state.mode} onValueChange={(v) => v && invoke("login:mode", v)}>
          {!CREDENTIAL_PLATFORMS.includes(state.platform) && (
            <ToggleGroupItem value="web">网页登录</ToggleGroupItem>
          )}
          {state.platform === "xiaomifeng" && (
            <ToggleGroupItem value="protocol">手机号登录</ToggleGroupItem>
          )}
          <ToggleGroupItem value="paste">
            {CREDENTIAL_PLATFORMS.includes(state.platform) ? "粘贴凭据" : "粘贴 Cookie"}
          </ToggleGroupItem>
          {!CREDENTIAL_PLATFORMS.includes(state.platform) && (
            <ToggleGroupItem value="chrome">从 Chrome 导入</ToggleGroupItem>
          )}
        </ToggleGroup>
        <span className="flex-1" />
        {state.mode === "web" && !CREDENTIAL_PLATFORMS.includes(state.platform) && <Button variant="outline" onClick={() => invoke("login:reload")}>↻ 刷新</Button>}
      </div>
      {state.mode === "protocol" && (
        <div className={PASTE}>
          <p className="text-fg-muted">用小蜜蜂账号手机号接收短信验证码。发码、验证码登录、换社区登录态都走 URS 协议，不打开网页；验证码有频率限制，发不出去时等一会儿再试。</p>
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
          <p className="text-fg-muted">
            {CREDENTIAL_PLATFORMS.includes(state.platform)
              ? `${info.label}：${CREDENTIAL_HINT}`
              : `从浏览器复制 ${info.label} 的 Cookie（name=value; name2=value2），会写进这个账号新的浏览器环境再识别。别的浏览器的 Cookie 换到这里，平台网页可能认成未登录（接口照常可用），能扫码就优先网页登录。`}
            {state.platform === "douyin" && " 抖音不建议用 Cookie 添加：写操作要的安全密钥不在 Cookie 里，请用网页登录。"}
            {state.platform === "youtube" && " YouTube：在你平时用的 Chrome 里登录 youtube.com，用 Cookie-Editor 之类的扩展在 youtube.com 页面导出（JSON 或 Header String）整段粘贴；之后别在那个 Chrome 里退出登录，否则这里也会失效。"}
          </p>
          <Textarea className="min-h-55 field-sizing-fixed font-mono text-xs md:text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder={CREDENTIAL_PLATFORMS.includes(state.platform) ? '{ "token": "…", "init_id": "…" }' : "a1=…; web_session=…"} />
          <Button className="self-start" disabled={!text.trim()} onClick={() => invoke("login:paste", text)}>导入并识别</Button>
        </div>
      )}
      <div className={FOOTER}>
        <PlatformBadge platform={state.platform} size={14} />
        <span className={state.phase === "failed" ? "text-bad" : ""}>
          {state.message ?? HINT[state.platform]}
          {state.authorization && ` · ${state.authorization}`}
        </span>
        <span className="flex-1" />
        <span className="text-fg-muted font-mono text-[12px]">{state.url.slice(0, 80)}</span>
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
        <PlatformBadge platform={state.platform} size={14} />
        <span>「{state.nickname}」的浏览器环境：和登录、检测、发布是同一个，登录态和平台安全密钥都在里面；窗口开着不影响后台检测和 MCP</span>
      </div>
    </div>
  );
}

/** 闲鱼客服 IM 窗口的工具栏和底栏；中间是主进程挂的官方 IM 页面 */
export function XianyuImWindowChrome({ accountId }: { accountId: string }) {
  const state = useAppState();
  const status = state?.xianyuIm.find((item) => item.accountId === accountId) ?? null;
  const live = Boolean(status?.injected);
  return (
    <div className="h-screen flex flex-col">
      <div className={BAR}>
        <PlatformBadge platform="xianyu" size={16} />
        <span className="text-[13px] font-semibold">闲鱼客服</span>
        <span className="inline-flex items-center gap-[5px] text-[11.5px]" style={{ color: live ? "#16a34a" : "#71717a" }}>
          <span className="inline-block size-[7px] rounded-full" style={{ background: live ? "#16a34a" : "#71717a" }} />
          {live ? "已连接" : status?.open ? "等待注入" : "窗口未打开"}
        </span>
        {status && (
          <span className="text-fg-muted text-[11.5px] truncate">
            收到 {status.inbound} · 自动回复 {status.outbound} · 未读会话 {status.unread}{status.pending > 0 ? ` · 待发 ${status.pending}` : ""}
          </span>
        )}
        <span className="flex-1" />
        <Button variant="ghost" size="sm" onClick={() => void invoke("xianyuIm:reload", accountId)}>刷新</Button>
        <Button variant="ghost" size="sm" onClick={() => void invoke("xianyuIm:inject", accountId)}>重新注入</Button>
        <Button variant="ghost" size="sm" onClick={() => void invoke("xianyuIm:hide", accountId)}>收到后台</Button>
        <Button variant="ghost" size="sm" className="text-bad" onClick={() => void invoke("xianyuIm:close", accountId)}>停止</Button>
      </div>
      <div className={FOOTER}>
        <PlatformBadge platform="xianyu" size={14} />
        {status?.lastError
          ? <span className="text-bad truncate">{status.lastError}</span>
          : <span className="truncate">关掉窗口只是收到后台，自动回复照常；登录态和账号共用。</span>}
        <span className="flex-1" />
        {status?.conversation && <span className="text-[11.5px] text-fg-muted truncate max-w-[360px]">正在看：{status.conversation}</span>}
      </div>
    </div>
  );
}

/** 写前确认小窗 */
const CONFIRM = "p-[16px] flex flex-col gap-[6px]";

export function ConfirmWindow({ state }: { state: AppState }) {
  const request = state.mcp.pending[0];
  if (!request) return <div className={CONFIRM}><p className="text-fg-muted">没有待确认的操作</p></div>;
  return (
    <div className={CONFIRM}>
      <strong className="text-warn">▲ {request.client} 请求执行写操作</strong>
      <p>{request.summary}</p>
      <p className="text-fg-muted text-[12px]">工具 {request.tool} · 2 分钟内不处理按拒绝{state.mcp.pending.length > 1 ? ` · 还有 ${state.mcp.pending.length - 1} 个在排队` : ""}</p>
      <div className="flex justify-end gap-[8px] mt-[6px]">
        <Button variant="outline" onClick={() => invoke("confirm:resolve", request.id, false)}>拒绝</Button>
        <Button autoFocus onClick={() => invoke("confirm:resolve", request.id, true)}>允许</Button>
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
      <p className="text-fg-muted">
        先在一个开着调试端口的 Chrome（devchrome 启动的那种）里打开{label}并登录好，再在这里选它：会读出那个 Chrome 里{label}的 Cookie，
        写进这个账号新的浏览器环境再识别。之后别在那个 Chrome 里退出{label}，否则这里也会失效。
      </p>
      <div className="flex flex-col gap-2">
        {chromes == null && <span className="text-fg-muted text-[12px]">正在找调试 Chrome…</span>}
        {chromes?.length === 0 && <span className="text-fg-muted text-[12px]">没找到正在运行的调试 Chrome，用 devchrome 启动一个，或在下面填端口</span>}
        {chromes?.map((c) => (
          <Button key={c.port} variant="outline" className="justify-start self-start" disabled={busy != null} onClick={() => void take(c.port)}>
            {busy === c.port ? "正在导入…" : `从「${c.name}」导入`}<span className="text-fg-muted text-[12px]">127.0.0.1:{c.port}</span>
          </Button>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <Input className="w-28" value={port} onChange={(e) => setPort(e.target.value)} placeholder="端口" inputMode="numeric" />
        <Button variant="outline" className="self-start" disabled={busy != null || !/^\d{2,5}$/.test(port.trim())} onClick={() => void take(Number(port.trim()))}>从这个端口导入</Button>
        <Button variant="ghost" className="self-start" onClick={load}>重新查找</Button>
      </div>
    </div>
  );
}
