import type { AgentChoice, AgentId } from '../types';
import { AGENT_IDS } from '../types';
import { BpAdapter } from './bp';
import { ClaudeAdapter } from './claude';
import { CodexAdapter } from './codex';
import { cliEnv, runCommand } from './run';
import type { AgentAdapter } from './types';

export { runCommand } from './run';

const CLAUDE_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-1'];
const CODEX_MODELS = ['gpt-6.3-astra'];

let override: AgentAdapter | null = null;
/** test hook: every getAgent() returns this adapter while set */
export function setAgentOverride(a: AgentAdapter | null) { override = a; }

/** 聊天要逐字出：Codex 只能整段返回，聊天改用 Claude Sonnet；制作仍用项目设置的助手。 */
export function chatAgent(production: AgentChoice): AgentChoice {
  return production.agent === 'codex' ? { agent: 'claude', model: 'claude-sonnet-5-5' } : production;
}

export function getAgent(choice: AgentChoice): AgentAdapter {
  if (override) return override;
  switch (choice.agent) {
    case 'claude': return new ClaudeAdapter();
    case 'codex': return new CodexAdapter();
    case 'bp': return new BpAdapter();
  }
}

async function bpModels(): Promise<string[]> {
  try {
    const { stdout } = await runCommand(['bp', 'models'], '/tmp', 15000, undefined, undefined, cliEnv('bp'));
    return stdout.split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((m) => m && m.includes('/'));
  } catch { return []; }
}

const LOGIN_HINT: Record<AgentId, string> = { claude: 'claude auth login', codex: 'codex login', bp: 'bp login opencode' };
type Runner = typeof runCommand;

export async function agentStatus(id: AgentId, run: Runner = runCommand): Promise<{ loggedIn: boolean; loginHint: string }> {
  const loginHint = LOGIN_HINT[id];
  try {
    if (id === 'claude') {
      const { stdout } = await run(['claude', 'auth', 'status'], '/tmp', 20000, undefined, undefined, cliEnv(id));
      return { loggedIn: JSON.parse(stdout).loggedIn === true, loginHint };
    }
    if (id === 'codex') {
      const { stdout, stderr } = await run(['codex', 'login', 'status'], '/tmp', 20000, undefined, undefined, cliEnv(id));
      return { loggedIn: /^logged in/im.test(stdout + stderr), loginHint };
    }
    const { stdout } = await run(['bp', 'models'], '/tmp', 20000, undefined, undefined, cliEnv(id));
    return { loggedIn: stdout.split('\n').some((l) => l.trim().split(/\s+/)[0]?.includes('/')), loginHint };
  } catch {
    return { loggedIn: false, loginHint };
  }
}

let preferred: AgentId | undefined;
export function preferredAgent() {
  return preferred ?? AGENT_IDS.find(id => Bun.which(id)) ?? AGENT_IDS[0];
}

export async function listAgents(): Promise<{ id: AgentId; available: boolean; loggedIn: boolean; loginHint: string; models: string[] }[]> {
  const agents = await Promise.all(AGENT_IDS.map(async (id) => {
    const available = Bun.which(id) !== null;
    const models = id === 'claude' ? CLAUDE_MODELS : id === 'codex' ? CODEX_MODELS : available ? await bpModels() : [];
    const status = available && id !== 'bp' ? await agentStatus(id)
      : { loggedIn: models.length > 0 && id === 'bp', loginHint: LOGIN_HINT[id] };
    return { id, available, ...status, models };
  }));
  preferred = agents.find(a => a.loggedIn)?.id;
  return agents;
}
