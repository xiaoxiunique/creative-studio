import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@shared/health";
import { aiGuide } from "@shared/guide";
import { PLATFORMS, platformInfo, type AppState, type McpConfig, type PlatformId, type ToolInfo } from "@shared/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { invoke } from "./api";
import { Empty, KindTag, PlatformMark } from "./components";

const apply = (config: McpConfig) => invoke("mcp:apply", config);
const TABLE = "table bg-card border border-border rounded-xl overflow-hidden";
const TR = "flex items-start gap-[12px] py-[7px] px-[12px] border-t-[0.5px] border-border";
const NAME = "w-[210px] flex-none font-semibold wrap-anywhere";

export function McpPage({ state }: { state: AppState }) {
  const { mcp } = state;
  const [endpoint, setEndpoint] = useState<PlatformId | null>(null);
  const [showToken, setShowToken] = useState(false);
  const config = mcp.config;
  const path = endpoint ? `/mcp/${endpoint}` : "/mcp";
  const url = mcp.baseUrl + path;
  const alias = endpoint ? `shizhen-${endpoint}` : "shizhen";
  const command = `claude mcp add --transport http ${alias} ${url}` + (config.requiresToken ? ` --header "Authorization: Bearer ${config.token}"` : "");
  const json = JSON.stringify({ mcpServers: { [alias]: { type: "http", url, ...(config.requiresToken ? { headers: { Authorization: `Bearer ${config.token}` } } : {}) } } }, null, 2);
  const visible = (tool: ToolInfo) => !tool.platform || !endpoint || tool.platform === endpoint;
  const enabled = (tool: ToolInfo) => !config.disabledTools.includes(tool.name);
  const shown = mcp.tools.filter(visible);
  const status = mcp.status;
  return (
    <div className="pt-[4px] px-[24px] pb-[30px] max-w-[1180px]">
      <div className="flex items-center gap-[6px] mb-[16px]">
        <div><h1>MCP 服务</h1><div className="text-muted-foreground">把账号能力交给 AI Agent</div></div>
        <span className="flex-1" />
        <label className="inline-flex items-center gap-[6px]">启用 <Switch checked={config.isEnabled} onCheckedChange={(checked) => apply({ ...config, isEnabled: checked })} /></label>
      </div>

      <div className="flex items-start gap-[24px] p-[14px] bg-muted-foreground/6 border-[0.5px] border-border rounded-lg mb-[14px]">
        <div className="flex flex-col gap-[3px] font-medium"><div className="text-muted-foreground text-xs">状态</div>
          {status.state === "running" ? <span className="text-success">● 运行中</span>
            : status.state === "failed" ? <span className="text-destructive">{status.message} <Button variant="outline" size="sm" onClick={() => invoke("mcp:restart")}>重试</Button></span>
            : status.state === "starting" ? "启动中…" : <span className="text-muted-foreground">已关闭</span>}
        </div>
        <div className="flex flex-col gap-[3px] font-medium"><div className="text-muted-foreground text-xs">地址（仅本机）</div><span className="font-mono text-xs select-text">{mcp.baseUrl}</span></div>
        <div className="flex flex-col gap-[3px] font-medium"><div className="text-muted-foreground text-xs">访问令牌</div>
          <span className="inline">
            <span className="font-mono text-xs select-text">{showToken ? config.token : config.token.slice(0, 7) + "••••••" + config.token.slice(-4)}</span>
            <Button variant="outline" size="sm" onClick={() => setShowToken(!showToken)}>{showToken ? "隐藏" : "显示"}</Button>
            <Button variant="outline" size="sm" onClick={() => invoke("shell:copy", config.token)}>复制</Button>
            <Button variant="outline" size="sm" onClick={() => invoke("mcp:regenerateToken")}>重新生成</Button>
          </span>
        </div>
        <div className="flex flex-col gap-[3px] font-medium"><div className="text-muted-foreground text-xs">今日调用</div>{mcp.todayCalls} 次 · 失败 {mcp.todayFailures}</div>
        <span className="flex-1" />
        <label className="inline-flex items-center gap-[6px]"><span className="text-muted-foreground text-xs">需要令牌</span>
          <Switch checked={config.requiresToken} onCheckedChange={(checked) => apply({ ...config, requiresToken: checked })} /></label>
      </div>

      {mcp.pending.map((request) => (
        <Alert key={request.id} className="mb-2.5 flex items-center gap-3">
          <TriangleAlert />
          <div className="flex-1"><AlertTitle>{request.client} 请求执行写操作</AlertTitle><AlertDescription>{request.tool} · {request.summary}</AlertDescription></div>
          <Button variant="outline" onClick={() => invoke("confirm:resolve", request.id, false)}>拒绝</Button>
          <Button onClick={() => invoke("confirm:resolve", request.id, true)}>允许</Button>
        </Alert>
      ))}

      <h3 className="mt-[18px] mb-[10px] flex gap-[10px] items-baseline">端点 <span className="text-muted-foreground text-xs">工具名在各端点一致，平台端点只是过滤；Agent 只管一个平台时接平台端点，工具列表更短</span></h3>
      <div className="grid grid-cols-[repeat(5,1fr)] gap-[8px]">
        {[null, ...PLATFORMS.map((p) => p.id)].map((id) => {
          const tools = mcp.tools.filter((t) => !t.platform || !id || t.platform === id);
          return (
            <button key={id ?? "all"} className={cn("text-left rounded-lg flex flex-col gap-[4px] whitespace-normal border bg-card hover:bg-muted/50", endpoint === id ? "p-[9px] border-2 border-primary" : "p-[10px]")} onClick={() => setEndpoint(id)}>
              <div className="flex items-center gap-[6px] font-semibold">{id ? <PlatformMark platform={id} /> : <PlatformMark platform="all" />} {id ? platformInfo(id).label : "公共 · 全部平台"}</div>
              <div className="font-mono text-xs text-muted-foreground">{id ? `/mcp/${id}` : "/mcp"}</div>
              <div className="text-muted-foreground text-xs">{tools.filter(enabled).length} / {tools.length} 个工具已启用</div>
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-[8px] mt-[8px] bg-command text-command-foreground p-[10px] rounded-lg">
        <span className="font-mono text-xs truncate select-text">{command}</span>
        <span className="flex-1" />
        <Button variant="secondary" size="sm" onClick={() => invoke("shell:copy", command)}>复制命令</Button>
        <Button variant="secondary" size="sm" onClick={() => invoke("shell:copy", json)}>通用 JSON</Button>
      </div>

      <h3 className="mt-[18px] mb-[10px] flex gap-[10px] items-baseline">给 AI 的使用说明 <span className="text-muted-foreground text-xs">接上 MCP 的客户端会自动读到（initialize 的 instructions）；也可以调 get_usage_guide。不读的 AI，把这段发给它</span>
        <span className="flex-1" /><Button variant="outline" size="sm" onClick={() => invoke("shell:copy", aiGuide(state.cdpUrl))}>复制说明</Button></h3>
      <pre className="whitespace-pre-wrap bg-card border border-border rounded-xl py-[12px] px-[14px] m-0 [font:12px/1.6_ui-monospace,Menlo,monospace] select-text max-h-[260px] overflow-auto">{aiGuide(state.cdpUrl)}</pre>

      <h3 className="mt-[18px] mb-[10px] flex gap-[10px] items-baseline">工具 <span className="text-muted-foreground text-xs">{path} 可用 {shown.length} 个 · 打开「写前确认」的写工具执行前要在这里点「允许」</span></h3>
      <div className={TABLE}>
        <div className="flex items-start gap-[12px] py-[7px] px-[12px] text-muted-foreground text-xs"><span className="w-[40px]">启用</span><span className={NAME}>工具</span><span className="flex-1">说明</span><span className="w-[70px] flex-none">类型</span><span className="w-[64px] flex-none">写前确认</span></div>
        {[null, ...PLATFORMS.map((p) => p.id)].map((group) => {
          const tools = shown.filter((t) => t.platform === group);
          if (tools.length === 0) return null;
          return (
            <div key={group ?? "common"}>
              <div className={cn(TR, "font-semibold bg-muted-foreground/6")}>{group ? platformInfo(group).label : "公共（账号、登录态、页面租用，所有端点都有）"}</div>
              {tools.map((tool) => (
                <div key={tool.name} className={cn(TR, !enabled(tool) && "opacity-55")}>
                  <span className="w-[40px]"><Checkbox checked={enabled(tool)} onCheckedChange={(checked) => apply({
                    ...config, disabledTools: checked === true ? config.disabledTools.filter((n) => n !== tool.name) : [...config.disabledTools, tool.name],
                  })} /></span>
                  <span className={cn(NAME, "font-mono text-xs")}>{tool.name}</span>
                  <span className="flex-1 text-muted-foreground">{tool.description}</span>
                  <span className="w-[70px] flex-none"><KindTag kind={tool.kind} /></span>
                  <span className="w-[64px] flex-none">{tool.kind === "write" ? (
                    <Checkbox checked={config.confirmedTools.includes(tool.name)} onCheckedChange={(checked) => apply({
                      ...config, confirmedTools: checked === true ? [...config.confirmedTools, tool.name] : config.confirmedTools.filter((n) => n !== tool.name),
                    })} />
                  ) : <span className="text-muted-foreground">—</span>}</span>
                </div>
              ))}
            </div>
          );
        })}
      </div>

      <h3 className="mt-[18px] mb-[10px] flex gap-[10px] items-baseline">租用中的页面 <span className="text-muted-foreground text-xs">AI 用 browser_acquire_page 租的独立页面；调试端口 http://127.0.0.1:{state.settings.cdpPort}</span></h3>
      {state.pages.length === 0 ? <Empty>没有租用中的页面（0 个）</Empty> : (
        <div className={TABLE}>
          {state.pages.map((page) => (
            <div key={page.pageId} className={cn(TR, "first:border-t-0")}>
              <span className={cn("font-mono text-xs", NAME)}>{page.pageId}</span>
              <span className="flex-1">{page.owner} · {page.accountId} · <span className="text-muted-foreground font-mono text-xs">{page.url.slice(0, 80)}</span></span>
              <span className="w-[70px] flex-none text-muted-foreground">{formatDateTime(page.acquiredAt)}</span>
              <span className="flex gap-1.5"><Button variant="outline" size="sm" onClick={() => invoke("page:show", page.pageId, true)}>显示</Button><Button variant="outline" size="sm" onClick={() => invoke("page:release", page.pageId)}>归还</Button></span>
            </div>
          ))}
        </div>
      )}

      <h3 className="mt-[18px] mb-[10px] flex gap-[10px] items-baseline">调用记录 <span className="text-muted-foreground text-xs">最近 {mcp.recentCalls.length} 条</span></h3>
      {mcp.recentCalls.length === 0 ? <Empty>还没有调用（0 次）。把上面的命令加到 Claude Code 等客户端后，调用会出现在这里</Empty> : (
        <div className={TABLE}>
          {mcp.recentCalls.map((call) => (
            <div key={call.id} className={cn(TR, "first:border-t-0")}>
              <span className="font-mono text-xs w-[90px] flex-none">{formatDateTime(call.at)}</span>
              <span className="w-[100px] flex-none">{call.client}</span>
              <span className={cn("font-mono text-xs", NAME)}>{call.tool}</span>
              <span className="flex-1 text-muted-foreground">{call.accountId ?? "—"}{call.note ? ` · ${call.note}` : ""}</span>
              <span className={call.ok ? "text-success" : "text-destructive"}>{call.ok ? "成功" : "失败"}</span>
              <span className="text-muted-foreground w-[70px] flex-none">{call.durationMs}ms</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
