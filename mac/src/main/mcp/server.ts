import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { ports } from "../../ports";
import { isPlatformId, type McpCall, type McpConfig, type McpStatus, type PlatformId, type ToolInfo } from "@shared/types";
import { database } from "../db";
import { log } from "../log";
import { aiGuide } from "@shared/guide";
import { loadMcpConfig, loadSettings, saveMcpConfig } from "../settings";
import { requestConfirmation } from "./confirm";
import { TOOLS, isVisible, toolSchema, type Tool, type ToolContext } from "./tools";
import { brokerPublicView } from "../platforms/xianyu/brokerActions";

/// MCP 服务：JSON-RPC 2.0 over HTTP，只监听 127.0.0.1。
/// 端点 /mcp 公共（全部工具），/mcp/<平台> 只含公共工具 + 该平台工具，公共工具在平台端点下默认只看该平台账号。
/// 写工具默认直接执行；打开「写前确认」的执行前要用户点允许。每次调用记进 mcp_call_log。

export const SERVER_NAME = "shushu-desktop";
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

class McpServer {
  config: McpConfig = loadMcpConfig();
  status: McpStatus = { state: "stopped" };
  private server: Server | null = null;
  private listener: () => void = () => {};

  onChange(listener: () => void) {
    this.listener = listener;
  }

  get baseUrl() {
    return `http://127.0.0.1:${this.config.port}`;
  }

  tools(endpoint: PlatformId | null = null): Tool[] {
    return TOOLS.filter((tool) => isVisible(tool, endpoint));
  }

  toolInfos(): ToolInfo[] {
    return TOOLS.map(({ name, description, kind, platform }) => ({ name, description, kind, platform }));
  }

  isEnabled = (tool: Tool) => !this.config.disabledTools.includes(tool.name);
  needsConfirmation = (tool: Tool) => tool.kind === "write" && this.config.confirmedTools.includes(tool.name);

  start() {
    this.apply(loadMcpConfig(), false);
  }

  apply(next: McpConfig, persist = true) {
    const restart = !this.server || next.port !== this.config.port || next.isEnabled !== this.config.isEnabled;
    this.config = next;
    if (persist) saveMcpConfig(next);
    if (!next.isEnabled) this.stop();
    else if (restart) {
      this.stop();
      this.launch();
    }
    this.listener();
  }

  restart() {
    this.stop();
    if (this.config.isEnabled) this.launch();
  }

  stop() {
    this.server?.close();
    this.server = null;
    this.status = { state: "stopped" };
    this.listener();
  }

  private launch() {
    const port = this.config.port;
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      this.status = { state: "failed", message: "端口需在 1024–65535 之间" };
      return;
    }
    this.status = { state: "starting" };
    const server = createServer((req, res) => void this.handle(req, res));
    server.on("error", (error: NodeJS.ErrnoException) => {
      if (this.server !== server) return;
      this.server = null;
      this.status = { state: "failed", message: error.code === "EADDRINUSE" ? `端口 ${port} 已被占用，换一个端口后重试` : `监听失败：${error.message}` };
      this.listener();
    });
    server.listen(port, "127.0.0.1", () => {
      if (this.server !== server) return;
      this.status = { state: "running" };
      log.info("MCP", `listening on ${this.baseUrl}/mcp`);
      this.listener();
    });
    this.server = server;
  }

  /** /mcp → 公共；/mcp/<平台> → 平台；其它 → 不匹配 */
  static route(path: string): { matched: boolean; platform: PlatformId | null } {
    const trimmed = path.split("?")[0].replace(/\/$/, "") || "/";
    if (trimmed === "/mcp") return { matched: true, platform: null };
    const rest = trimmed.startsWith("/mcp/") ? trimmed.slice(5) : "";
    return isPlatformId(rest) ? { matched: true, platform: rest } : { matched: false, platform: null };
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const reply = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...headers });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    if (req.method === "OPTIONS") return reply(204);
    const broker = brokerRoute(req.method ?? "GET", req.url ?? "/", !this.config.requiresToken || req.headers.authorization === `Bearer ${this.config.token}`);
    if (broker) return reply(broker.status, broker.body);
    const route = McpServer.route(req.url ?? "/");
    if (!route.matched) return reply(404, { error: "POST /mcp 或 /mcp/<平台>" });
    if (req.method !== "POST") return reply(405, undefined, { Allow: "POST" });
    if (this.config.requiresToken && req.headers.authorization !== `Bearer ${this.config.token}`) {
      return reply(401, rpcError(null, -32001, "unauthorized: 需要 Authorization: Bearer <令牌>，令牌在 App → MCP 服务"));
    }
    let message: Record<string, any>;
    try {
      message = JSON.parse(await readBody(req));
    } catch {
      return reply(200, rpcError(null, -32700, "parse error"));
    }
    const { id, method, params = {} } = message;
    if (id === undefined || id === null) return reply(202);
    switch (method) {
      case "initialize": {
        const version = PROTOCOL_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0];
        return reply(200, rpcResult(id, {
          protocolVersion: version, capabilities: { tools: {} },
          serverInfo: { name: route.platform ? `${SERVER_NAME}-${route.platform}` : SERVER_NAME, version: ports().system.appVersion() },
          instructions: aiGuide(`http://127.0.0.1:${loadSettings().cdpPort}`),
        }));
      }
      case "ping":
        return reply(200, rpcResult(id, {}));
      case "tools/list":
        return reply(200, rpcResult(id, { tools: this.tools(route.platform).filter(this.isEnabled).map(toolSchema) }));
      case "tools/call":
        return reply(200, await this.callTool(id, params, route.platform, clientName(String(req.headers["user-agent"] ?? ""))));
      default:
        return reply(200, rpcError(id, -32601, `method not found: ${method}`));
    }
  }

  private async callTool(id: unknown, params: Record<string, any>, endpoint: PlatformId | null, client: string) {
    const tool = this.tools(endpoint).find((t) => t.name === params.name);
    if (!tool || !this.isEnabled(tool)) return rpcError(id, -32602, `unknown tool: ${params.name}`);
    const args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
    const context: ToolContext = { endpoint, client, accountId: typeof args.accountId === "string" ? args.accountId : null };
    const started = Date.now();
    let note: string | null = null;
    this.inFlight++;
    try {
      if (this.needsConfirmation(tool)) {
        const allowed = await requestConfirmation(client, tool.name, tool.summary?.(args) ?? tool.name);
        if (!allowed) throw new Error("用户拒绝了这次操作");
        note = "你允许了";
      }
      const payload = await tool.run(args, context);
      this.log(tool.name, endpoint, context, true, started, note);
      return rpcResult(id, { content: [{ type: "text", text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2) }] });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log(tool.name, endpoint, context, false, started, [note, message].filter(Boolean).join(" · "));
      return rpcResult(id, { content: [{ type: "text", text: message }], isError: true });
    } finally {
      this.inFlight--;
    }
  }

  /** 正在跑的工具调用数（发布、读数据……），自动更新等它归零再重启 */
  private inFlight = 0;
  busy(): boolean {
    return this.inFlight > 0;
  }

  private log(tool: string, endpoint: PlatformId | null, context: ToolContext, ok: boolean, started: number, note: string | null) {
    const durationMs = Date.now() - started;
    database().prepare(`INSERT INTO mcp_call_log (at, client, endpoint, tool, accountId, ok, durationMs, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(started, context.client, endpoint ? `/mcp/${endpoint}` : "/mcp", tool, context.accountId, ok ? 1 : 0, durationMs, note || null);
    log.info("MCP", `${tool} ${ok ? "ok" : "failed"} ${durationMs}ms`);
    this.listener();
  }

  calls(): { recent: McpCall[]; today: number; failures: number } {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const recent = (database().prepare("SELECT * FROM mcp_call_log ORDER BY at DESC LIMIT 50").all() as any[])
      .map((row) => ({ ...row, ok: row.ok === 1 })) as McpCall[];
    const today = (database().prepare("SELECT COUNT(*) AS n FROM mcp_call_log WHERE at >= ?").get(start.getTime()) as { n: number }).n;
    const failures = (database().prepare("SELECT COUNT(*) AS n FROM mcp_call_log WHERE at >= ? AND ok = 0").get(start.getTime()) as { n: number }).n;
    return { recent, today, failures };
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** claude-code/2.1.3 (...) → claude-code */
export function clientName(userAgent: string): string {
  const first = userAgent.split(" ")[0] ?? "";
  return first.split("/")[0] || "未知客户端";
}

const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result });
const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

export const routeOf = McpServer.route;
export const mcp = new McpServer();

/** 闲鱼中介的只读接口（以后口袋工坊的手机工作台经代理读）：GET /xianyu/broker?accountId=，和 MCP 用同一个令牌；不是这个路径返回 null */
export function brokerRoute(method: string, url: string, authorized: boolean): { status: number; body: unknown } | null {
  const parsed = new URL(url, "http://127.0.0.1");
  if (parsed.pathname.replace(/\/$/, "") !== "/xianyu/broker") return null;
  if (method !== "GET") return { status: 405, body: { error: "只支持 GET" } };
  if (!authorized) return { status: 401, body: { error: "unauthorized: 需要 Authorization: Bearer <令牌>，令牌在 App → MCP 服务" } };
  const accountId = parsed.searchParams.get("accountId");
  if (!accountId) return { status: 400, body: { error: "缺少 accountId" } };
  return { status: 200, body: brokerPublicView(accountId) };
}
