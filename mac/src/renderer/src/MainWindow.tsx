import { useEffect, useState } from "react";
import { Plus, TriangleAlert, Users, CircleAlert, Clock } from "lucide-react";
import { formatCount, formatDateTime, formatRelative, formatSigned } from "@shared/health";
import {
  ACTIVE_PLATFORMS, ERROR_ALERT_THRESHOLD, PLATFORMS, platformInfo,
  type AccountSummary, type AppState, type MetricRow, type PlatformId,
} from "@shared/types";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { invoke, useNow, type Route } from "./api";
import { Avatar, HEALTH_COLOR, Card, Empty, IconButton, MoreMenu, PlatformMark, StatusPill, TrendChart } from "./components";
import { Icon, type IconName } from "./icons";
import { ImportFromShushu } from "./ImportFromShushu";
import { LoginWechatDialog } from "./LoginWechatDialog";
import { Dialog, DialogContent, DialogTitle } from "./components/ui/dialog";

const openLogin = (platform: PlatformId, reloginId: string | null = null) => invoke("login:open", platform, reloginId);
const check = (id: string) => invoke("account:check", id);
const PAGE = "pt-[4px] px-[24px] pb-[30px] max-w-[1180px]";
const SIDE_ITEM = "flex items-center gap-[8px] w-full min-h-[32px] hover:bg-fill py-[5px] px-[10px] rounded-lg text-left text-sm font-normal";
const COUNT = "text-muted-foreground text-xs tabular-nums";
const ICON = "w-[18px] text-center text-muted-foreground";
const SECTION = "text-muted-foreground text-xs font-normal pt-[14px] px-[8px] pb-[4px]";

export function MainWindow({ state, route, navigate }: { state: AppState; route: Route; navigate: (to: string) => void }) {
  const path = route.path;
  let content;
  if (path === "/attention") content = <Overview state={state} attentionOnly navigate={navigate} />;
  else if (path.startsWith("/platform/")) {
    const platform = path.slice("/platform/".length) as PlatformId;
    content = <PlatformPage key={platform} state={state} platform={platform} selected={route.query.get("account")} navigate={navigate} />;
  }
  else content = <Overview state={state} attentionOnly={false} navigate={navigate} />;
  return (
    <div className="flex h-full">
      <Sidebar state={state} path={path} navigate={navigate} />
      <div className="flex-1 min-w-0 flex flex-col bg-background">
        <div className="flex-none h-[24px] [-webkit-app-region:drag]" />
        <main className="flex-1 overflow-y-auto">{content}</main>
      </div>
    </div>
  );
}

function Sidebar({ state, path, navigate }: { state: AppState; path: string; navigate: (to: string) => void }) {
  const attention = state.summaries.filter((s) => s.needsAttention).length;
  const next = state.nextAutoCheckAt ? new Date(state.nextAutoCheckAt) : null;
  const item = (to: string, label: string, right?: React.ReactNode, icon?: React.ReactNode) => (
    <button className={cn(SIDE_ITEM, (path === to || (to !== "/" && path.startsWith(to))) && "bg-select")} onClick={() => navigate(to)}>
      {icon}
      <span className="flex-1">{label}</span>
      {right}
    </button>
  );
  return (
    <nav className="w-[clamp(200px,17vw,232px)] flex-none bg-side border-r-[0.5px] border-border pt-[14px] px-[10px] pb-[10px] flex flex-col gap-px overflow-y-auto [-webkit-app-region:drag] *:[-webkit-app-region:no-drag]">
      <h3 className="text-base px-2 mb-3 mt-1">账号</h3>
      {item("/", "全部账号", <span className={COUNT}>{state.summaries.length}</span>, <Users size={16} className={ICON} />)}
      {item("/attention", "需要处理", <span className={cn(COUNT, attention > 0 && "text-destructive")}>{attention}</span>, <CircleAlert size={16} className={ICON} />)}
      <div className={SECTION}>平台</div>
      {ACTIVE_PLATFORMS.map((p) => {
        const list = state.summaries.filter((s) => s.account.platform === p.id);
        const bad = list.filter((s) => s.needsAttention).length;
        return (
          <div key={p.id}>
            {item(`/platform/${p.id}`, p.label, (
              <span className={COUNT}>{bad > 0 && <b className="text-destructive">{bad} · </b>}{list.length}</span>
            ), <PlatformMark platform={p.id} />)}
          </div>
        );
      })}
      {next && <div className="mt-auto text-muted-foreground text-xs p-2 flex items-center gap-2">
        <Clock size={16} />下次检测 {String(next.getHours()).padStart(2, "0")}:{String(next.getMinutes()).padStart(2, "0")}
      </div>}
    </nav>
  );
}

function Toolbar({ title, subtitle, children }: { title: string; subtitle?: string; children?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-[6px] mb-[16px]">
      <div>
        <h1>{title}</h1>
        {subtitle && <div className="text-muted-foreground">{subtitle}</div>}
      </div>
      <span className="flex-1" />
      {children}
    </div>
  );
}

function CheckAllButton({ platform, disabled }: { platform: PlatformId | null; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <IconButton icon="refresh" label={busy ? "检测中…" : platform ? `检测全部${platformInfo(platform).label}账号` : "检测全部账号"}
      spinning={busy} disabled={busy || disabled} onClick={async () => {
        setBusy(true);
        try {
          await invoke("account:checkAll", platform);
        } finally {
          setBusy(false);
        }
      }} />
  );
}

// MARK: - 概览

function Overview({ state, attentionOnly, navigate }: { state: AppState; attentionOnly: boolean; navigate: (to: string) => void }) {
  useNow();
  const count = (health: string) => state.summaries.filter((s) => s.health === health).length;
  const groups = PLATFORMS.map((p) => [p.id, state.summaries.filter((s) => s.account.platform === p.id && (!attentionOnly || s.needsAttention))] as const)
    .filter(([, rows]) => rows.length > 0);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  return (
    <div className={PAGE}>
      <Toolbar title={attentionOnly ? "需要处理" : "全部账号"} subtitle={attentionOnly ? "已失效、需验证、封禁、连续检测出错的账号" : "按平台分组"}>
        {!attentionOnly && <Button variant="outline" onClick={() => setImporting(true)}>从薯薯导入</Button>}
        <CheckAllButton platform={null} />
        <Button onClick={() => setAdding(true)}><Plus data-icon="inline-start" /> 添加账号</Button>
      </Toolbar>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="sm:max-w-[580px] p-6">
          <DialogTitle>添加账号</DialogTitle>
          <div className="grid grid-cols-5 gap-2">
            {ACTIVE_PLATFORMS.map(p => (
              <button key={p.id} className="flex flex-col items-center gap-2 rounded-xl py-4 hover:bg-muted focus-visible:bg-muted"
                onClick={() => { setAdding(false); void openLogin(p.id); }}>
                <PlatformMark platform={p.id} size={32} />{p.label}
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      <ImportFromShushu summaries={state.summaries} open={importing} onOpenChange={setImporting} />
      {!attentionOnly && (
        <div className="grid grid-cols-[repeat(4,1fr)] gap-[10px] mb-[18px]">
          <Tile title="全部账号" value={state.summaries.length} note={`${new Set(state.summaries.map((s) => s.account.platform)).size} 个平台`} />
          <Tile title="有效" value={count("ok")} color={HEALTH_COLOR.ok} />
          <Tile title="已失效 / 需验证" value={count("expired") + count("verify") + count("banned")} note={`失效 ${count("expired")} · 验证 ${count("verify")}`} color={HEALTH_COLOR.expired} />
          <Tile title="检测出错" value={count("error")} note="不算失效，会自动重试" color={HEALTH_COLOR.error} />
        </div>
      )}
      {groups.length === 0 && (
        <Empty>{attentionOnly ? "没有需要处理的账号（0 个）" : "还没有账号（0 个）。点右上角「添加账号」在内嵌浏览器里登录"}</Empty>
      )}
      {groups.map(([platform, rows]) => (
        <div key={platform} className="mb-[18px]">
          <div className="flex items-center gap-[8px] mb-[6px]">
            <PlatformMark platform={platform} />
            <h3>{platformInfo(platform).label}</h3>
            <span className="text-muted-foreground">{rows.length} 个账号</span>
          </div>
          <div className="bg-card border border-border rounded-xl overflow-hidden">
            {rows.map((summary) => (
              <OverviewRow key={summary.account.id} summary={summary} pages={pageCount(state, summary.account.id)}
                onOpen={() => navigate(`/platform/${platform}?account=${encodeURIComponent(summary.account.id)}`)} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function Tile({ title, value, note, color }: { title: string; value: number; note?: string; color?: string }) {
  return (
    <div className="bg-muted rounded-xl p-[12px]">
      <div className="text-muted-foreground flex items-center gap-1.5">{color && <span className="inline-block size-[7px] rounded-full" style={{ background: color }} />} {title}</div>
      <div className="text-2xl font-semibold tabular-nums mt-1">{value}{note && <span className="text-muted-foreground text-xs font-normal"> {note}</span>}</div>
    </div>
  );
}

function OverviewRow({ summary, pages, onOpen }: { summary: AccountSummary; pages: { total: number; busy: boolean }; onOpen: () => void }) {
  const { account } = summary;
  const [key, title] = platformInfo(account.platform).tiles[0];
  return (
    <div className="grid grid-cols-[28px_minmax(112px,2fr)_minmax(96px,1fr)_minmax(84px,1fr)_minmax(96px,1fr)_84px] min-[1200px]:grid-cols-[28px_minmax(128px,2fr)_minmax(96px,1fr)_minmax(84px,1fr)_minmax(96px,1fr)_96px_84px] items-center gap-3 px-4 py-3 border-t first:border-t-0 hover:bg-muted" role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => e.target === e.currentTarget && e.key === "Enter" && onOpen()}>
      <Avatar account={account} />
      <span className="font-semibold truncate">{account.nickname}</span>
      <span><StatusPill health={summary.health} /></span>
      <span className="text-muted-foreground">{summary.checking ? "检测中…" : formatRelative(summary.checks[0]?.checkedAt)}</span>
      <span className="tabular-nums">{title} {formatCount(summary.metrics[key])}</span>
      <span className="hidden min-[1200px]:inline-flex items-center gap-[4px] text-muted-foreground text-xs" title="这个账号开着的浏览器页面：后台页、平台页面窗口、AI 租用的页面">
        {pages.total > 0 && <><span className="inline-block size-[7px] rounded-full" style={{ background: pages.busy ? "var(--primary)" : "var(--faint)" }} /> {pages.total} 个页面</>}
      </span>
      <span className="text-right" onClick={(e) => e.stopPropagation()}><RowAction summary={summary} /></span>
    </div>
  );
}

function RowAction({ summary }: { summary: AccountSummary }) {
  const { account } = summary;
  switch (summary.health) {
    case "expired": return <Button size="sm" onClick={() => openLogin(account.platform, account.id)}>重新登录</Button>;
    case "verify": return <Button variant="outline" size="sm" onClick={() => invoke("account:openPage", account.id)}>去验证</Button>;
    case "error":
    case "unchecked": return <Button variant="outline" size="sm" disabled={summary.checking} onClick={() => check(account.id)}>重试</Button>;
    default: return null;
  }
}

// MARK: - 平台页

function PlatformPage({ state, platform, selected, navigate }: { state: AppState; platform: PlatformId; selected: string | null; navigate: (to: string) => void }) {
  const info = platformInfo(platform);
  const accounts = state.summaries.filter((s) => s.account.platform === platform);
  const current = accounts.find((s) => s.account.id === selected) ?? accounts[0];
  return (
    <div className={PAGE}>
      <Toolbar title={info.label} subtitle={`${accounts.length} 个账号 · ${accounts.filter((s) => s.needsAttention).length} 个需要处理`}>
        <CheckAllButton platform={platform} disabled={accounts.length === 0} />
      </Toolbar>
      {accounts.length > 0 && (
        <Tabs className="mb-4" value={current?.account.id} onValueChange={(id) => navigate(`/platform/${platform}?account=${encodeURIComponent(id)}`)}>
          <div className="flex items-center gap-1 overflow-x-auto border-b pb-1">
            <TabsList variant="line">
              {accounts.map((s) => (
                <TabsTrigger key={s.account.id} value={s.account.id}>
                  <Avatar account={s.account} size={18} />
                  {s.account.nickname}
                  <span className="inline-block size-[7px] rounded-full" style={{ background: HEALTH_COLOR[s.health] }} />
                </TabsTrigger>
              ))}
            </TabsList>
            <IconButton icon="plus" label={`添加${info.label}账号`} onClick={() => openLogin(platform)} />
          </div>
        </Tabs>
      )}
      {current ? <AccountDetail key={current.account.id} summary={current} state={state} /> : (
        <div className="grid place-items-center gap-[12px] py-[80px]">
          <PlatformMark platform={platform} size={40} />
          <h3>还没有{info.label}账号（0 个）</h3>
          <Button onClick={() => openLogin(platform)}>登录{info.label}账号</Button>
        </div>
      )}
    </div>
  );
}

function AccountDetail({ summary, state }: { summary: AccountSummary; state: AppState }) {
  const { account, health } = summary;
  const info = platformInfo(account.platform);
  const last = summary.checks[0];
  const [removing, setRemoving] = useState(false);
  const [choosingWechat, setChoosingWechat] = useState(false);
  return (
    <div className="flex flex-col gap-[18px] max-w-[920px]">
      <div className="flex items-start gap-4">
        <Avatar account={account} size={52} />
        <div className="flex flex-col gap-[4px] min-w-0">
          <div className="flex items-center gap-[8px]"><h2>{account.nickname}</h2><PlatformMark platform={account.platform} /></div>
          <div className="flex items-center gap-[8px]">
            <StatusPill health={health} />
            <span className="text-muted-foreground truncate max-w-[520px]">
              {summary.checking ? "检测中…" : last ? `${formatDateTime(last.checkedAt)} 检测` : "还没检测"}
            </span>
            <IconButton icon="refresh" label="立即检测" spinning={summary.checking} disabled={summary.checking} onClick={() => check(account.id)} />
          </div>
        </div>
        <span className="flex-1" />
        <MoreMenu items={[
          { label: `打开${info.label}页面`, icon: "external", onSelect: () => void invoke("account:openPage", account.id) },
          { label: "复制账号 ID", icon: "copy", onSelect: () => void invoke("shell:copy", account.handle || account.uid) },
          { label: "重新登录", icon: "login", onSelect: () => void openLogin(account.platform, account.id) },
          ...(account.platform === "channels" && state.settings.linkTarget ? [{
            label: "同步登录到另一台电脑", icon: "refresh" as const,
            onSelect: () => void invoke("link:push", account.id),
          }] : []),
          ...(summary.autoRenew === null ? [] : [{
            label: summary.autoRenew ? "关掉自动续登录" : "打开自动续登录", icon: "refresh" as const,
            onSelect: () => void invoke("account:autoRenew", account.id, !summary.autoRenew),
          }]),
          // 用电脑上的微信授权续登录的平台：开着几个微信时指定用哪个
          ...(summary.autoRenew === null || account.platform === "douyin" ? [] : [{
            label: account.extra?.loginWechat ? `授权用的微信：${account.extra.loginWechat}` : "授权用的微信…", icon: "login" as const,
            onSelect: () => setChoosingWechat(true),
          }]),
          { label: "删除账号", icon: "trash", danger: true, onSelect: () => setRemoving(true) },
        ]} />
      </div>
      <LoginWechatDialog account={account} open={choosingWechat} onOpenChange={setChoosingWechat} />
      <AlertDialog open={removing} onOpenChange={setRemoving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除「{account.nickname}」？</AlertDialogTitle>
            <AlertDialogDescription>只删除本机记录和这个账号的浏览器环境，不影响平台上的账号。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void invoke("account:remove", account.id)}>删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Problem summary={summary} />
      <StatsCard summary={summary} />
      <BrowserPagesCard summary={summary} state={state} />
    </div>
  );
}

/** 只在出问题时出现：说明 + 一个主操作 */
function Problem({ summary }: { summary: AccountSummary }) {
  const { account, health } = summary;
  const label = platformInfo(account.platform).label;
  const detail = summary.checks[0]?.detail;
  let title: string, text: string, action: { label: string; run: () => void } | null;
  switch (health) {
    case "expired":
      title = "登录已失效"; text = `重新登录后，检测和平台工具才能继续用。`;
      action = { label: "重新登录", run: () => void openLogin(account.platform, account.id) };
      break;
    case "verify":
      title = "需要身份验证"; text = `在${label}页面里完成一次验证。`;
      action = { label: "去验证", run: () => void invoke("account:openPage", account.id) };
      break;
    case "banned":
      title = "账号受限"; text = ""; action = null;
      break;
    case "error":
      title = "上次检测没有完成"; text = summary.consecutiveErrors >= ERROR_ALERT_THRESHOLD
        ? `已连续 ${summary.consecutiveErrors} 次出错，下一轮自动检测时再试。这不代表登录失效。`
        : `10 分钟后自动重试，这不代表登录失效。`;
      action = { label: "重试", run: () => void check(account.id) };
      break;
    default:
      return null;
  }
  return (
    <Alert variant={health === "expired" || health === "banned" ? "destructive" : "default"} className="has-data-[slot=alert-action]:pr-24">
      <TriangleAlert />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        {text}
        {detail && <details className="wrap-anywhere"><summary>详情</summary>{detail}</details>}
      </AlertDescription>
      {action && <AlertAction><Button size="sm" disabled={summary.checking} onClick={action.run}>{action.label}</Button></AlertAction>}
    </Alert>
  );
}

function StatsCard({ summary }: { summary: AccountSummary }) {
  const info = platformInfo(summary.account.platform);
  const [history, setHistory] = useState<MetricRow[]>([]);
  const [trendIndex, setTrendIndex] = useState(0);
  const lastCheckId = summary.checks[0]?.id;
  useEffect(() => {
    void invoke<MetricRow[]>("account:metricHistory", summary.account.id).then(setHistory);
  }, [summary.account.id, lastCheckId]);
  const trend = info.trends[Math.min(trendIndex, info.trends.length - 1)];
  const points = history.filter((row) => row.metric === trend.key).map((row) => ({ day: row.day, value: row.value }));
  const values = points.map((p) => p.value);
  const allZero = values.length > 0 && values.every((v) => v === 0);
  const sum = values.reduce((a, b) => a + b, 0);
  let subtitle = "近 30 天 · 每次检测账号时更新";
  if (summary.health === "expired") {
    const ok = summary.checks.find((c) => c.result === "ok");
    if (ok) subtitle += `，失效后停在 ${formatDateTime(ok.checkedAt).slice(0, 5)}`;
  }
  return (
    <Card title="账号数据" subtitle={subtitle} accessory={
      <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={String(trendIndex)} onValueChange={(v) => v && setTrendIndex(Number(v))}>
        {info.trends.map((t, i) => (
          <ToggleGroupItem key={t.key} value={String(i)}>{t.title}</ToggleGroupItem>
        ))}
      </ToggleGroup>
    }>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-[10px]">
        {info.tiles.map(([key, title]) => {
          const series = history.filter((row) => row.metric === key);
          return (
            <div key={key} className="bg-muted rounded-xl p-[10px]">
              <div className="text-muted-foreground text-xs">{title}</div>
              <div className="text-xl font-semibold">{formatCount(summary.metrics[key])}</div>
              <div className="text-muted-foreground text-xs">{delta(series)}</div>
            </div>
          );
        })}
      </div>
      {points.length === 0 ? (
        <div className="text-muted-foreground min-h-[80px] grid place-items-center text-center">
          还没有「{trend.title}」的逐日数据：每次检测会记下当天的值，{summary.account.platform === "douyin" ? "抖音的播放 / 净增粉丝来自数据中心" : "过几天就能看到趋势"}
        </div>
      ) : (
        <>
          <div className="text-muted-foreground">
            {trend.daily
              ? <>近 30 天{trend.title}合计 <b>{trend.key === "net_followers" ? formatSigned(sum) : formatCount(sum)}</b>　日均 <b>{formatCount(Math.round(sum / values.length))}</b></>
              : <>最新 <b>{formatCount(values[values.length - 1])}</b>　共 {points.length} 天的记录</>}
            {allZero && `　近 30 天${trend.title}都是 0`}
          </div>
          <TrendChart points={points} title={trend.title} signed={trend.key === "net_followers"} />
        </>
      )}
    </Card>
  );
}

/** 窗口内最早一天到最新一天的变化 */
function delta(series: MetricRow[]): string {
  if (series.length === 0) return "还没有记录";
  const first = series[0], last = series[series.length - 1];
  if (first.day === last.day) return `${first.day.slice(5)} 起记录`;
  const change = last.value - first.value;
  const span = Math.round((Date.parse(last.day) - Date.parse(first.day)) / 86400_000);
  return `近 ${span} 天 ${change > 0 ? "增加 " : change < 0 ? "减少 " : ""}${change === 0 ? "0" : formatCount(Math.abs(change))}`;
}

function pageCount(state: AppState, accountId: string) {
  const worker = state.workers.find((w) => w.accountId === accountId);
  const total = (worker ? 1 : 0) + state.browserWindows.filter((w) => w.accountId === accountId).length
    + state.pages.filter((p) => p.accountId === accountId).length;
  return { total, busy: worker?.busy ?? false };
}

const shortUrl = (url: string) => (url && url !== "about:blank" ? url.replace(/^https?:\/\//, "").slice(0, 70) : "空白页");

/** 这个账号开着的浏览器页面（后台页、平台页面窗口、AI 租用的页面），都在它自己的浏览器环境里。只列开着的，操作悬停才出现 */
function BrowserPagesCard({ summary, state }: { summary: AccountSummary; state: AppState }) {
  const id = summary.account.id;
  const label = platformInfo(summary.account.platform).label;
  const worker = state.workers.find((w) => w.accountId === id);
  const window = state.browserWindows.find((w) => w.accountId === id);
  const leases = state.pages.filter((p) => p.accountId === id);
  const rows: React.ReactNode[] = [];
  if (worker) rows.push(
    <PageRow key="worker" icon="cpu" title="后台页" status={worker.busy ? "运行中" : "空闲"} busy={worker.busy} url={worker.url}
      hint="检测、平台工具、发布在这里跑；空闲 10 分钟自动关">
      <IconButton icon={worker.visible ? "eyeOff" : "eye"} label={worker.visible ? "隐藏" : "显示"} onClick={() => invoke("worker:show", id, !worker.visible)} />
    </PageRow>,
  );
  if (window) rows.push(
    <PageRow key="window" icon="window" title={`${label}页面`} status="已打开" url={window.url} hint="你打开的页面窗口">
      <IconButton icon="external" label="切到窗口" onClick={() => invoke("account:openPage", id)} />
      <IconButton icon="close" label="关闭" onClick={() => invoke("browser:close", id)} />
    </PageRow>,
  );
  for (const lease of leases) rows.push(
    <PageRow key={lease.pageId} icon="bot" title="借用的页面" status="AI 在用" url={lease.url} hint={`AI 租用的页面 ${lease.pageId}`}>
      <IconButton icon={lease.visible ? "eyeOff" : "eye"} label={lease.visible ? "隐藏" : "显示"} onClick={() => invoke("page:show", lease.pageId, !lease.visible)} />
      <IconButton icon="close" label="收回" onClick={() => invoke("page:release", lease.pageId)} />
    </PageRow>,
  );
  return (
    <Card title="浏览器页面" subtitle={rows.length ? `${rows.length} 个开着` : undefined}
      accessory={!window && <Button variant="link" className="h-auto p-0" onClick={() => invoke("account:openPage", id)}>打开{label}页面</Button>}>
      {rows.length ? <div className="flex flex-col -my-[4px]">{rows}</div> : (
        <div className="text-muted-foreground text-xs">没有开着的页面。检测、发布时会自动开后台页；AI 借用的页面也会列在这里。</div>
      )}
    </Card>
  );
}

function PageRow({ icon, title, status, busy, url, hint, children }: {
  icon: IconName; title: string; status: string; busy?: boolean; url: string; hint: string; children: React.ReactNode;
}) {
  return (
    <div className="group flex items-center gap-[10px] h-[38px] border-t-[0.5px] border-border first:border-t-0" title={hint}>
      <span className="text-muted-foreground inline-grid"><Icon name={icon} /></span>
      <span className="w-[96px] flex-none font-semibold truncate">{title}</span>
      <span className={cn("w-[70px] flex-none inline-flex items-center gap-[6px] text-xs", busy ? "text-primary" : "text-muted-foreground")}>{busy && <span className="w-[6px] h-[6px] rounded-full bg-primary animate-[pulse_1.2s_ease-in-out_infinite]" />}{status}</span>
      <span className="font-mono text-xs text-muted-foreground flex-1 truncate">{shortUrl(url)}</span>
      <span className="inline-flex gap-[2px] opacity-0 [transition:opacity_0.12s] group-hover:opacity-100 group-focus-within:opacity-100">{children}</span>
    </div>
  );
}
