/// 运行日志：打印到控制台，同时在内存里保留最近 1000 条（MCP get_logs 读）。
export interface LogEntry {
  at: number;
  level: "info" | "error";
  tag: string;
  message: string;
}

const entries: LogEntry[] = [];

function append(level: LogEntry["level"], tag: string, message: string) {
  entries.push({ at: Date.now(), level, tag, message });
  if (entries.length > 1000) entries.splice(0, entries.length - 1000);
  (level === "error" ? console.error : console.log)(`[${tag}] ${message}`);
}

export const log = {
  info: (tag: string, message: string) => append("info", tag, message),
  error: (tag: string, message: string) => append("error", tag, message),
  recent: (limit = 200) => entries.slice(-limit),
};
