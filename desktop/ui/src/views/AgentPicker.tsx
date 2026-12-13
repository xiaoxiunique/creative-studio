import { useId } from 'react';
import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import { AGENT_IDS, type AgentChoice, type AgentId } from '../../../server/types';
import { Button } from '../components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../components/ui/collapsible';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Field, FieldLabel } from '../components/ui/field';
import { AGENT_NAME } from '../meta';
import type { AgentInfo } from './Settings';

export function AgentGuide({ agents }: { agents: AgentInfo[] | null }) {
  if (!agents) return <small role="status">正在检查这台 Mac 上的制作助手…</small>;
  if (agents.some(a => a.available && a.loggedIn)) return null;
  const installed = agents.find(a => a.available);
  return <div className="agent-guide" role="status">
    <p>先在这台 Mac 上{installed ? '登录' : '安装并登录'}制作助手，就能开始创作。</p>
    <Collapsible>
      <CollapsibleTrigger asChild><Button type="button" variant="link" size="sm">查看设置方法</Button></CollapsibleTrigger>
      <CollapsibleContent>打开「终端」，{!installed && <>运行 <code>npm install -g @openai/codex</code>，再</>}
        运行 <code>{installed?.loginHint || 'codex login'}</code>。登录后重新打开拾帧。</CollapsibleContent>
    </Collapsible>
  </div>;
}

export function AgentPicker({ agents, choice, onChange, disabled }: {
  agents: AgentInfo[] | null; choice: AgentChoice; onChange(choice: AgentChoice): void; disabled?: boolean;
}) {
  const id = useId();
  const models = agents?.find(a => a.id === choice.agent)?.models ?? [];
  const options = new Set(choice.model ? [choice.model, ...models] : models);
  return <div className="agent-picker">
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button type="button" variant="secondary" className="group" disabled={disabled}>
          <SlidersHorizontal data-icon="inline-start" />制作选项
          <ChevronDown data-icon="inline-end" className="group-aria-expanded:rotate-180" />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="agent-fields">
        <Field>
          <FieldLabel htmlFor={id}>制作助手</FieldLabel>
          <Select value={choice.agent} disabled={disabled} onValueChange={agent => onChange({ agent: agent as AgentId })}>
            <SelectTrigger id={id} className="w-full min-w-0" aria-label="助手"><SelectValue /></SelectTrigger>
            <SelectContent><SelectGroup>
              {AGENT_IDS.map(id => <SelectItem key={id} value={id}>{AGENT_NAME[id]}</SelectItem>)}
            </SelectGroup></SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor={id + '-model'}>模型</FieldLabel>
          <Select value={choice.model ? 'model:' + choice.model : 'auto'} disabled={disabled}
            onValueChange={model => onChange({ ...choice, model: model === 'auto' ? undefined : model.slice('model:'.length) })}>
            <SelectTrigger id={id + '-model'} className="w-full min-w-0" aria-label="模型"><SelectValue placeholder="跟随助手设置" /></SelectTrigger>
            <SelectContent><SelectGroup>
              <SelectItem value="auto">跟随助手设置</SelectItem>
              {[...options].map(m => <SelectItem key={m} value={'model:' + m}>{m}</SelectItem>)}
            </SelectGroup></SelectContent>
          </Select>
        </Field>
      </CollapsibleContent>
    </Collapsible>
    <AgentGuide agents={agents} />
  </div>;
}
