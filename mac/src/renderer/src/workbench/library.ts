import type { AgentCheck, AgentId, LibraryConfig, LibraryFolder } from "@shared/library";

export const tools = {
  claude: { label: "Claude Code", install: "安装 Claude Code 命令行工具", url: "https://code.claude.com/docs/en/overview", login: "claude auth login" },
  codex: { label: "Codex", install: "安装 Codex CLI", url: "https://developers.openai.com/codex/cli/", login: "codex login" },
  bp: { label: "bp", install: "取得 bp 命令行工具后运行 bp init", url: "https://github.com/xiaoxiunique/creative-studio#配置作品库和-agent", login: "bp init" },
  agy: { label: "agy", install: "安装 Antigravity CLI", url: "https://antigravity.google/docs/cli/installation/", login: "agy login" },
};

export function canSelect(check: AgentCheck) {
  return check.status !== "missing" && check.status !== "signedOut";
}

export function suggestedAgent(agents: AgentCheck[], current: AgentId | null) {
  if (current) return current;
  return agents.find(a => a.status === "ready" || a.status === "configured")?.id ?? null;
}

export function canApply(config: LibraryConfig, folder: LibraryFolder | null, selected: AgentId | null, agents: AgentCheck[]) {
  return !!folder && folder.kind !== "occupied" && (folder.root !== config.root || selected !== config.agent)
    && agents.some(a => a.id === selected && canSelect(a));
}
