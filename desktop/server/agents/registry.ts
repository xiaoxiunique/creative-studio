import type { AgentChoice, AgentId } from '../types';
import { AGENT_IDS } from '../types';
import { BpAdapter } from './bp';
import { ClaudeAdapter } from './claude';
import { CodexAdapter } from './codex';
import { runCommand } from './run';
import type { AgentAdapter } from './types';

export { runCommand } from './run';

const CLAUDE_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-1'];
const CODEX_MODELS = ['gpt-6.3-astra'];

let override: AgentAdapter | null = null;
/** test hook: every getAgent() returns this adapter while set */
export function setAgentOverride(a: AgentAdapter | null) { override = a; }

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
    const { stdout } = await runCommand(['bp', 'models'], '/tmp', 15000);
    return stdout.split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((m) => m && m.includes('/'));
  } catch { return []; }
}

export async function listAgents(): Promise<{ id: AgentId; available: boolean; models: string[] }[]> {
  return Promise.all(AGENT_IDS.map(async (id) => {
    const available = Bun.which(id) !== null;
    const models = id === 'claude' ? CLAUDE_MODELS : id === 'codex' ? CODEX_MODELS : available ? await bpModels() : [];
    return { id, available, models };
  }));
}
