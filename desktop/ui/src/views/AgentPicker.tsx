import { AGENT_IDS, type AgentChoice, type AgentId } from '../../../server/types';
import { AGENT_NAME } from '../meta';
import type { AgentInfo } from './Settings';

export function AgentGuide({ agents }: { agents: AgentInfo[] | null }) {
  if (!agents) return <small>正在检查本机助手…</small>;
  if (agents.some(a => a.available && a.loggedIn)) return null;
  const installed = agents.find(a => a.available);
  return <p role="status">还没有可用助手。请在终端{installed ? '登录' : <>安装 <code>npm install -g @openai/codex</code>，再登录</>}
    <code>{installed?.loginHint || 'codex login'}</code>，完成后重新打开拾帧。</p>;
}

export function AgentPicker({ agents, choice, onChange, disabled }: {
  agents: AgentInfo[] | null; choice: AgentChoice; onChange(choice: AgentChoice): void; disabled?: boolean;
}) {
  const models = agents?.find(a => a.id === choice.agent)?.models ?? [];
  const options = new Set(choice.model ? [choice.model, ...models] : models);
  return <div className="agent-picker">
    <select className="obsel" aria-label="助手" disabled={disabled} value={choice.agent}
      onChange={e => onChange({ agent: e.target.value as AgentId })}>
      {AGENT_IDS.map(id => <option key={id} value={id}>{AGENT_NAME[id]}</option>)}
    </select>
    <details><summary>高级设置</summary><select className="obsel" aria-label="模型" disabled={disabled} value={choice.model ?? ''}
      onChange={e => onChange({ ...choice, model: e.target.value || undefined })}>
      <option value="">命令行默认模型</option>
      {[...options].map(m => <option key={m}>{m}</option>)}
      {!agents && <option disabled>正在读取模型…</option>}
    </select></details>
    <AgentGuide agents={agents} />
  </div>;
}
