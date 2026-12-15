export type LibraryFolder = { root: string; kind: "empty" | "existing" | "occupied" };
export type AgentId = "claude" | "codex" | "bp" | "agy";
export type AgentStatus = "missing" | "ready" | "configured" | "unknown" | "signedOut";
export type AgentCheck = { id: AgentId; status: AgentStatus };
export type LibraryConfig = { root: string | null; agent: AgentId | null; ffmpeg: boolean };
