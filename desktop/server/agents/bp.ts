import { CliAdapter } from './run';
import type { AgentRunOptions } from './types';

export class BpAdapter extends CliAdapter {
  id = 'bp' as const;
  constructor(bin = ['bp']) { super(bin); }
  protected args(o: AgentRunOptions) {
    return ['-p', o.prompt, '--json', '--no-session', ...(o.model ? ['--model', o.model] : [])];
  }
  protected finalText(events: any[]) {
    const m = events.filter((e) => e.type === 'message_end' && e.message?.role === 'assistant').at(-1)?.message;
    return m?.parts?.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('');
  }
}
