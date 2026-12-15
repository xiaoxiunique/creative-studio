import type { AgentCheck, AgentId, LibraryConfig, LibraryFolder } from "@shared/library";

export const tools: Record<AgentId, { label: string; login: string; install?: string; url?: string }> = {
  claude: { label: "Claude Code", install: "安装 Claude Code 命令行工具", url: "https://code.claude.com/docs/en/setup", login: "claude auth login" },
  codex: { label: "Codex", install: "安装 Codex CLI", url: "https://developers.openai.com/codex/cli/", login: "codex login" },
  bp: { label: "bp", login: "bp init" },
  agy: { label: "agy", login: "agy login" },
};

export function agentGroups(agents: AgentCheck[]) {
  const primary = agents.filter(a => a.id === "claude" || a.id === "codex");
  const others = agents.filter(a => (a.id === "bp" || a.id === "agy") && a.status !== "missing");
  return { primary, others };
}

export function canSelect(check: AgentCheck) {
  return check.status !== "missing" && check.status !== "signedOut";
}

export function suggestedAgent(agents: AgentCheck[], current: AgentId | null) {
  const { primary, others } = agentGroups(agents);
  if (current && [...primary, ...others].some(a => a.id === current)) return current;
  return primary.find(a => a.status === "ready")?.id ?? null;
}

export function canApply(config: LibraryConfig, folder: LibraryFolder | null, selected: AgentId | null, agents: AgentCheck[]) {
  return !!folder && folder.kind !== "occupied" && (folder.root !== config.root || selected !== config.agent)
    && agents.some(a => a.id === selected && canSelect(a));
}
